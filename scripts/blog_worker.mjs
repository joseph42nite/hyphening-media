#!/usr/bin/env node
/**
 * Night blog worker.
 *
 * Pulls queued blog runs from the Ops Center (claim_blog_runs), writes each
 * post with the claude-blog plugin in one headless Claude run, checks it
 * itself (quality gate, cover image, duplicate title), renders narration if
 * the client has audio on, and posts the draft back (submit_blog_draft). It
 * never publishes: 007 approves in the Blog tab and the server publishes.
 * Same pull model and HMAC channel as seo_worker.mjs.
 *
 * Runs on the Mac with the Claude CLI, the claude-blog plugin, the vault and
 * Kokoro. The Mac connector starts it (`--once`) when the 01:00 IST schedule
 * or a "Draft now" click queues a run.
 *
 *   HYPHENING_API_URL      Ops Center base URL        (default http://localhost:3000)
 *   HYPHENING_HMAC_SECRET  shared webhook secret      (required)
 *   BLOG_WORKER_ID         name in the logs           (default hostname)
 *   BLOG_CLAUDE_BIN        Claude CLI binary          (default 'claude')
 *   BLOG_MODEL             model that writes the post (default claude-sonnet-5-5)
 *   BLOG_PYTHON            Python with the plugin's dependencies (default: Leiter's blogvenv)
 *   BLOG_TIMEOUT_MINUTES   one post's Claude run      (default 45)
 *   VAULT_DIR              vault root                 (default /Volumes/Mac Valhalla/Vault)
 *   GEMINI_API_KEY         covers from Gemini (lib/geminiImage.mjs); without it Antigravity draws them overnight
 *   GEMINI_IMAGE_MODEL     Gemini image model         (default gemini-2.5-flash-image)
 *   COVERS_VIA_ANTIGRAVITY=0  don't leave cover requests for Antigravity (lib/coverQueue.mjs)
 *
 * Usage:
 *   node scripts/blog_worker.mjs --once     # drain the queue and exit (it always does;
 *                                           # --once is accepted for the connector's sake)
 */

import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'fs/promises';
import { existsSync } from 'fs';
import dotenv from 'dotenv';
import { appendNightReport } from './lib/nightReport.mjs';
import { hook, API } from './lib/hook.mjs';
import { installedRoot } from './lib/plugins.mjs';
import { run } from './lib/proc.mjs';
import { coverPrompt, generateCover, shrink } from './lib/geminiImage.mjs';
import * as coverQueue from './lib/coverQueue.mjs';
import { loadManifest } from './lib/deployManifest.mjs';
import { readRepoPosts, readRepoPost } from './lib/repoBlog.mjs';
import { fetchPost, htmlToMarkdown, refreshSection } from './lib/blogRefresh.mjs';
import { writerBriefSection, tabooHits, tabooBlockers } from './lib/writerBrief.mjs';
import { audienceStep, cleanAudienceQuestions } from './lib/audienceResearch.mjs';
import { countryName, countrySection, targetCountry } from './lib/countries.mjs';
import { countLongDashes, fixLongDashes, fixLongDashesDeep } from './lib/longDashes.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
dotenv.config({ path: path.join(REPO, '.env') });

const SECRET = process.env.HYPHENING_HMAC_SECRET || process.env.OPENCLAW_HMAC_SECRET;
const WORKER = process.env.BLOG_WORKER_ID || os.hostname();
const CLAUDE_BIN = process.env.BLOG_CLAUDE_BIN || 'claude';
const MODEL = process.env.BLOG_MODEL || 'claude-sonnet-5-5';
const HOME = os.homedir();
// The installed version (what Claude Code's skills load), not the marketplace
// checkout, which moves ahead of it on every marketplace refresh.
const PLUGIN = installedRoot('claude-blog@agricidaniel-blog') || path.join(HOME, '.claude/plugins/marketplaces/agricidaniel-blog');
const PYTHON = process.env.BLOG_PYTHON || path.join(HOME, '.openmausbot/workspaces/3ee73451-c9f3-402f-9f9a-2677050c11e5/blogvenv/bin/python');
const VAULT = process.env.VAULT_DIR || '/Volumes/Mac Valhalla/Vault';
const AUDIO_QUEUE = path.join(VAULT, 'Companies/Hyphening/Content/_audio-queue');
const KOKORO = path.join(HOME, '.hyphening-tts/kokoro-render');
const ALLOWED_TOOLS = 'WebSearch,WebFetch,Skill,Read,Write,Edit,Glob,Grep';
const CLAUDE_TIMEOUT_MS = (Number(process.env.BLOG_TIMEOUT_MINUTES) || 45) * 60 * 1000;

if (!SECRET) {
  console.error('[blog-worker] HYPHENING_HMAC_SECRET is not set. Every request would 401.');
  process.exit(1);
}


async function log(runId, line) {
  console.log(`[blog-worker] #${runId} ${line}`);
  try { await hook('blog_run_log', { run_id: runId, log: line }); } catch { /* a lost log line must not kill the run */ }
}


/** Published posts on Hyphening's own blog, for duplicates and internal links. */
async function hypheningLivePosts() {
  const posts = [];
  for (let page = 1; page <= 10; page++) {
    const res = await fetch(`${API}/api/blog?limit=50&page=${page}`);
    if (!res.ok) break;
    const data = await res.json();
    const batch = data.posts || [];
    posts.push(...batch.map(p => ({ title: p.title, url: `${API}/blog/${p.slug}`, cover: p.cover_image_url })));
    if (batch.length < 50) break;
  }
  return posts;
}

/**
 * Posts already on a site whose blog lives in its repo (repo_file), read from
 * the repo's posts file, so the writer can avoid duplicates and link to them.
 * Dr. Divya's site has 338; the prompt lists up to 400 titles.
 */
async function repoLivePosts(repoPath) {
  if (!repoPath || !existsSync(repoPath)) return [];
  const { manifest } = await loadManifest(repoPath);
  if (manifest?.blog?.type !== 'repo_file') return [];
  try { return await readRepoPosts(repoPath, manifest.blog); } catch { return []; }
}

/** One post in that repo, as Markdown, for a refresh. */
async function repoPost(repoPath, slug) {
  const { manifest } = await loadManifest(repoPath);
  const post = await readRepoPost(repoPath, manifest.blog, slug);
  if (!post) throw new Error(`the post /${slug} is not in the site's repo`);
  return { title: post.title, content: htmlToMarkdown(post.content) };
}

const slugify = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
const normTitle = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * The prompt. The model writes files; the worker checks them and talks to
 * the Ops Center. Same reasoning as seo_worker.mjs: asking a model to sign
 * and POST is unreliable, asking it to write two files is not.
 */
function buildPrompt(job, livePosts) {
  const { config, topic, refresh } = job;
  const c = config.client;
  const p = config.pipeline;
  const o = config.onboarding;
  const prefs = config.preferences;
  const healthcare = p.blog_compliance_profile === 'healthcare';
  const brief = String(p.blog_writer_brief || '').trim();
  // A refresh keeps the readers its post already has.
  const country = refresh ? null : targetCountry(topic, p.blog_countries);
  // A drawn cover (Gemini now, or Antigravity overnight) needs the scene from the writer.
  // A refresh keeps the cover it has.
  const geminiCover = !refresh && (!!process.env.GEMINI_API_KEY || coverQueue.enabled());

  return [
    `You are ${refresh ? 'refreshing ONE live blog post' : 'writing ONE blog post'} for **${c.name}** (client_id ${c.id}), for their blog at ${p.blog_site_url || c.website_url || 'their website'}.`,
    'Work only in the current directory: write files only here. Do not publish anything, call any webhook or API that writes, open any .env file, or touch any git repository. You have web search, web fetch, the claude-blog skills and file tools; there is no shell.',
    '',
    ...(refresh ? refreshSection(refresh, job.previous_rejections) : [
    '## Topic',
    `- Topic: ${topic?.topic || '(none given: pick the strongest gap from the brand keywords)'}`,
    topic?.target_keyword ? `- Target keyword: ${topic.target_keyword}` : '',
    topic?.notes ? `- Notes: ${topic.notes}` : '',
    job.previous_rejections?.length ? `- An earlier draft of this topic was REJECTED. Fix these:\n${job.previous_rejections.map(r => `  - ${r}`).join('\n')}` : '',
    ]),
    '',
    ...countrySection(country, c.name),
    '## Brand and voice (from the client\'s onboarding)',
    '```json',
    JSON.stringify(o, null, 2),
    '```',
    prefs?.blog_pref_topics_avoid ? `Topics the client asked us to avoid: ${prefs.blog_pref_topics_avoid}` : '',
    p.blog_author_name ? `Byline: ${p.blog_author_name}.` : '',
    p.blog_reviewer_name ? `Reviewed by: ${p.blog_reviewer_name}.` : '',
    '',
    ...writerBriefSection(brief, c.name),
    '## Steps (use the claude-blog plugin skills; each one is required)',
    '1. `blog-cannibalization`-style check: compare the topic with the live posts below; if it overlaps one, take a clearly different angle and say which in evidence.',
    '2. `blog-brief`: real WebSearch, then WebFetch the top 3-5 ranking pages (headings, length, gaps) and People Also Ask.',
    `3. ${audienceStep({ healthcare, country: country ? countryName(country) : null })}`,
    '4. `blog-outline`: link 2-4 of the LIVE posts below and one service/treatment page on the client\'s site. Write these internal links as root-relative paths (`/blog/some-post`), not full URLs.',
    `5. \`blog-write\` in the voice above, answer-first, about 1,000-1,500 words${p.blog_languages?.length > 1 ? ', in English (translations are separate)' : ''}. Never use a long dash (—), in the post or in meta.json: use a comma, a colon or a full stop.`,
    '6. `blog-factcheck`: every statistic and factual claim has a real source you opened, cited INLINE where the claim is, as a Markdown link (`[Source name](https://...)`). Prefer primary and official sources; use at least 3. No invented numbers, quotes, credentials or first-hand experience.',
    healthcare ? `7. Healthcare compliance: read "${path.join(VAULT, 'Shared/Healthcare Advertising Compliance.md')}" and follow it. No health, efficacy or before/after claims without a source. No guarantees.` : '7. (General client: no compliance step beyond honesty.)',
    '8. `blog-seo-check`: title, meta title (60 chars max), meta description (155 chars max), one H1, logical H2s, slug, alt text.',
    brief
      ? '9. `blog-geo`: answer-first sections. Add an FAQ only if the writer brief allows one; end the post the way the brief says.'
      : '9. `blog-geo`: answer-first sections and a short FAQ from real questions people ask.',
    `10. \`blog-schema\`: BlogPosting JSON-LD${healthcare ? ' (with the reviewer if given)' : ''}; FAQPage only if the FAQ is real.`,
    geminiCover
      ? [
        `11. Cover: an image model draws it from your \`cover_prompt\`, so write it as a detailed art direction of 3-5 sentences: (a) the subject: a concrete scene or object that fits THIS post, not a generic one; (b) composition and camera angle (e.g. overhead flat lay, low wide angle, isometric); (c) lighting and mood; (d) colours: ${p.blog_cover_style ? 'take them from the cover style below' : "the brand's own colours from its website, by hex if you know them"}. When the post centres on numbers, a trend, a comparison or a process, add a chart or diagram to the scene and say what it shows (a rising bar chart, a line climbing then levelling, a flow from forwarder to airline, a route across a map), drawn as shapes only: image models garble figures, so no numbers or words in it. No text in the image, no real people${healthcare ? ', and for this clinic no patients, faces, skin close-ups or before/after' : ''}. Give alt text that describes the cover. Do not pick a stock photo (no Unsplash or other photo sites).`,
        p.blog_cover_style ? `    Cover style for ${c.name}: ${p.blog_cover_style}` : '',
      ].filter(Boolean).join('\n')
      : refresh ? '11. Cover: none, the post keeps the one it has.' : '11. Cover: none from you (no stock photos); give only alt text describing what a cover for this post would show.',
    p.blog_audio_enabled ? '12. Audio: a spoken summary of the post, 180-230 words (the narrator refuses anything over two minutes), plain sentences, no headings or URLs.' : '',
    '',
    '## Live posts (for duplicates and internal links)',
    livePosts.length ? livePosts.slice(0, 400).map(l => `- ${l.title} — ${l.url}`).join('\n') + (livePosts.length > 400 ? `\n(and ${livePosts.length - 400} older posts)` : '') : `(none listed: fetch ${p.blog_site_url || c.website_url} yourself to find them)`,
    '',
    '## Output: write exactly these files in the current directory, then stop',
    brief
      ? '- `post.md`: the article only, starting with `# Title`, ending with the closing section the writer brief asks for and then `## Sources` (a numbered list of Markdown links). No front matter, no notes.'
      : '- `post.md`: the article only, starting with `# Title` and ending with `## FAQ` and then `## Sources` (a numbered list of Markdown links). No front matter, no notes.',
    p.blog_audio_enabled ? '- `audio_script.txt`: the spoken summary.' : '',
    '- `meta.json`:',
    '```json',
    JSON.stringify({
      title: 'string', slug: 'kebab-case', excerpt: '1-2 sentences', meta_title: '<=60 chars', meta_description: '<=155 chars',
      meta_keywords: 'comma, separated', category: 'string', tags: ['string'],
      internal_links: [{ url: 'https://...', anchor: 'string' }],
      cover_alt: 'string',
      ...(geminiCover ? { cover_prompt: 'art direction for the image model: subject, composition, light and mood, colours, and a chart if the post needs one' } : {}),
      schema_json: { '@context': 'https://schema.org', '@type': 'BlogPosting' },
      evidence: { serp_urls: ['https://...'], sources_checked: 0, closest_live_posts: ['string'], angle: 'string', skills_run: ['blog-brief'] },
      audience_questions: [{ question: 'as people ask it, in your words', urls: ['https://...'] }],
      blockers: ['only what 007 must check or fix before publishing: an unverified claim, a source you could not open, a missing fact; empty if none'],
      notes: ['how you worked, plainly (tools you could not use, pages you skipped); not problems with the post'],
    }, null, 2),
    '```',
  ].filter(s => s !== '').join('\n');
}

/** `](https://example.com/` or `](https://www.example.com/` for the client's own host. */
function sameSiteLink(host) {
  const bare = host.replace(/^www\./, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`\\]\\(https?://(www\\.)?${bare}/`, 'g');
}

/** Score with the plugin's own analyzer. It needs front matter, which post.md deliberately lacks. */
async function qualityScore(dir, meta, body, bar, { author, siteHost }) {
  if (!existsSync(PYTHON)) return { score: null, note: `quality gate skipped: no Python at ${PYTHON}` };
  const file = path.join(dir, 'score.md');
  const fm = `---\ntitle: ${JSON.stringify(meta.title)}\ndescription: ${JSON.stringify(meta.meta_description || meta.excerpt || '')}\n`
    + `date: ${new Date().toISOString().slice(0, 10)}\nauthor: ${JSON.stringify(author)}\n---\n\n`;
  // The analyzer only counts relative links as internal; full URLs to the
  // client's own site are internal links too.
  const scored = siteHost ? body.replace(sameSiteLink(siteHost), '](/') : body;
  await writeFile(file, fm + scored, 'utf8');
  const res = await run(PYTHON, ['-I', path.join(PLUGIN, 'scripts/quality_gate.py'), '--format', 'json', '--threshold', String(bar), file]);
  try {
    const data = JSON.parse(res.out);
    const checked = data.checked?.[0] || {};
    return { score: Number.isFinite(checked.score) ? Math.round(checked.score) : null, issues: (checked.issues || []).map(i => i.issue).slice(0, 10) };
  } catch {
    return { score: null, note: `quality gate gave no JSON: ${(res.err || res.out).slice(0, 200)}` };
  }
}

/** The first sentences of `text` that fit in `max` words. */
function trimToWords(text, max) {
  const sentences = text.replace(/\s+/g, ' ').trim().match(/[^.!?]+[.!?]+(\s|$)/g) || [text];
  let out = '';
  for (const sentence of sentences) {
    if ((out + sentence).split(/\s+/).filter(Boolean).length > max) break;
    out += sentence;
  }
  return out.trim() || text.split(/\s+/).slice(0, max).join(' ');
}

/** Kokoro narration via the vault's audio queue. Returns { mp3 } or { problem }. */
async function renderAudio(clientName, slug, script) {
  if (!existsSync(KOKORO)) return { problem: 'audio skipped: Kokoro renderer not installed' };
  const folder = path.join(AUDIO_QUEUE, clientName, slug);
  await mkdir(folder, { recursive: true });
  await writeFile(path.join(folder, 'script.txt'), script.trim() + '\n', 'utf8');
  // Foreground: a render can take 15+ minutes and nothing else needs the Mac at night.
  await run(KOKORO, [clientName, slug], { timeoutMs: 40 * 60 * 1000 });
  let report = {};
  try { report = JSON.parse(await readFile(path.join(folder, 'report.json'), 'utf8')); } catch { /* handled below */ }
  if (report.status !== 'ok') return { problem: `audio not used: render status ${report.status || 'missing'}${report.issues?.length ? ` (${report.issues.slice(0, 2).join('; ')})` : ''}` };
  return { mp3: await readFile(path.join(folder, 'narration.mp3')) };
}


async function runJob(job) {
  const started = Date.now();
  const { config } = job;
  const name = config.client.name;
  const fail = async (error) => {
    await log(job.run_id, `Failed: ${error}`);
    await hook('fail_blog_run', { run_id: job.run_id, error });
    await appendNightReport(`FAILED · ${name} · ${job.refresh ? `refresh of /${job.refresh.slug}` : job.topic?.topic || 'no topic'} · ${error}`);
  };

  if (!config.client.is_active || !config.flags.blog_enabled) return fail('client inactive or Blog switched off');
  const { refresh } = job;
  await log(job.run_id, refresh ? `Refreshing ${refresh.url} for ${name} with ${MODEL}.` : `Writing "${job.topic?.topic || 'next topic'}" for ${name} with ${MODEL}.`);

  const dir = await mkdtemp(path.join(os.tmpdir(), 'blog-run-'));
  try {
    const target = config.pipeline.blog_publish_target;
    const livePosts = target === 'hyphening_webhook' ? await hypheningLivePosts()
      : target === 'repo_file' ? await repoLivePosts(config.pipeline.repo_path) : [];
    let before = null;
    if (refresh) {
      before = refresh.content ? { title: refresh.title, content: refresh.content }
        : target === 'repo_file' ? await repoPost(config.pipeline.repo_path, refresh.slug) : await fetchPost(refresh.url);
      await writeFile(path.join(dir, 'current-post.md'), `# ${before.title}\n\n${before.content}\n`, 'utf8');
      // The post itself is no duplicate of its refresh.
      for (let i = livePosts.length - 1; i >= 0; i--) if (livePosts[i].url.replace(/\/+$/, '').endsWith(`/${refresh.slug}`)) livePosts.splice(i, 1);
    }
    await writeFile(path.join(dir, 'prompt.md'), buildPrompt(job, livePosts), 'utf8');

    // Only what writing a post needs: search, fetch, the plugin's skills, and
    // files in this temp directory. No shell; the worker runs the checks itself.
    // In -p mode any other tool is refused rather than prompted.
    const res = await run(CLAUDE_BIN, ['-p', '--output-format', 'text', '--model', MODEL, '--allowedTools', ALLOWED_TOOLS],
      { input: await readFile(path.join(dir, 'prompt.md'), 'utf8'), timeoutMs: CLAUDE_TIMEOUT_MS, cwd: dir });
    if (res.code !== 0) return fail(`claude exited ${res.code}: ${(res.err || res.out).trim().slice(-400)}`);

    let meta;
    let body;
    try {
      meta = JSON.parse(await readFile(path.join(dir, 'meta.json'), 'utf8'));
      body = await readFile(path.join(dir, 'post.md'), 'utf8');
    } catch {
      return fail(`the run did not write post.md and meta.json. Last output: ${res.out.trim().slice(-300)}`);
    }
    // Fixed here rather than trusted to the prompt, before anything is scored.
    const dashes = countLongDashes(body) + countLongDashes(JSON.stringify(meta));
    body = fixLongDashes(body);
    meta = fixLongDashesDeep(meta);
    if (dashes) await log(job.run_id, `Took out ${dashes} long dash${dashes === 1 ? '' : 'es'}.`);
    if (!meta.title || body.trim().length < 1500) return fail('post.md is missing or too short');

    const blockers = Array.isArray(meta.blockers) ? meta.blockers.filter(Boolean).map(String) : [];
    const slug = slugify(meta.slug || meta.title);

    // Our checks, not the model's word for it.
    const bar = config.pipeline.quality_bar;
    const siteUrl = config.pipeline.blog_site_url || config.client.website_url || '';
    const quality = await qualityScore(dir, meta, body, bar, {
      author: config.pipeline.blog_author_name || name,
      siteHost: siteUrl ? new URL(siteUrl).hostname : null,
    });
    if (quality.note) blockers.push(quality.note);
    else if (quality.score < bar) blockers.push(`quality score ${quality.score} is below the bar of ${bar}`);
    // Covers are our own, drawn and stored as .webp: Gemini now when there is
    // a key, else Antigravity overnight. No stock photos: until its cover is
    // attached a draft can't be approved (approveBlogRun refuses it).
    let coverUrl = null;
    let generated = false;
    if (!refresh && process.env.GEMINI_API_KEY && meta.cover_prompt) {
      await log(job.run_id, 'Drawing the cover with Gemini...');
      const img = await generateCover(coverPrompt(meta.cover_prompt, {
        healthcare: config.pipeline.blog_compliance_profile === 'healthcare',
        brand: config.onboarding?.brand_positioning || '',
        style: config.pipeline?.blog_cover_style || '',
      }));
      if (img.buf) {
        const stored = await hook('attach_blog_cover', {
          run_id: job.run_id, image_base64: img.buf.toString('base64'), cover_alt: meta.cover_alt, source: `gemini:${img.model}`,
        }).catch((err) => ({ success: false, summary: err.message }));
        if (stored?.data?.cover_image_url) {
          coverUrl = stored.data.cover_image_url;
          generated = true;
          await log(job.run_id, `Cover drawn by ${img.model}.`);
        } else {
          await log(job.run_id, `Cover not stored (${stored?.summary || 'no reply'}); Antigravity draws it overnight.`);
        }
      } else {
        await log(job.run_id, `${img.problem}; Antigravity draws it overnight.`);
      }
    }
    if (!refresh && !generated && !(coverQueue.enabled() && meta.cover_prompt)) {
      blockers.push(meta.cover_prompt
        ? 'no cover: Gemini has no key or failed and Antigravity covers are off (COVERS_VIA_ANTIGRAVITY=0)'
        : 'no cover: the draft gave no cover_prompt to draw from');
    }
    const healthcareCover = config.pipeline.blog_compliance_profile === 'healthcare';
    const dup = livePosts.find(l => normTitle(l.title) === normTitle(meta.title));
    if (dup) blockers.push(`same title as a live post: ${dup.url}`);
    if ((meta.meta_title || '').length > 60) blockers.push(`meta title is ${meta.meta_title.length} characters (max 60)`);
    if ((meta.meta_description || '').length > 155) blockers.push(`meta description is ${meta.meta_description.length} characters (max 155)`);
    // The client's banned words, checked here rather than trusted to the prompt.
    blockers.push(...tabooBlockers(tabooHits(
      [body, meta.title, meta.meta_title, meta.meta_description, meta.excerpt, meta.meta_keywords],
      config.onboarding?.brand_taboo_phrases,
    )));

    await hook('submit_blog_draft', {
      run_id: job.run_id, model: MODEL, ...(before ? { refresh_before: before } : {}),
      title: meta.title, slug, excerpt: meta.excerpt, content: body,
      category: meta.category, tags: meta.tags, meta_title: meta.meta_title, meta_description: meta.meta_description,
      meta_keywords: meta.meta_keywords, internal_links: meta.internal_links,
      cover_image_url: coverUrl, cover_alt: meta.cover_alt, schema_json: meta.schema_json,
      quality_score: quality.score, blockers,
      evidence: {
        ...(meta.evidence || {}), quality_issues: quality.issues || [], duration_seconds: Math.round((Date.now() - started) / 1000),
        audience_questions: cleanAudienceQuestions(meta.audience_questions),
        worker_notes: Array.isArray(meta.notes) ? meta.notes.filter(Boolean).map(String) : [],
      },
    });

    if (!refresh && !generated && coverQueue.enabled() && meta.cover_prompt) {
      await coverQueue.requestCover({
        runId: job.run_id, client: name, title: meta.title, topic: job.topic?.topic,
        prompt: coverPrompt(meta.cover_prompt, { healthcare: healthcareCover, brand: config.onboarding?.brand_positioning || '', style: config.pipeline?.blog_cover_style || '' }),
      });
      await log(job.run_id, 'Cover requested from Antigravity (drawn overnight); the post can be approved once it is attached.');
    }

    if (config.pipeline.blog_audio_enabled) {
      let script = '';
      try { script = await readFile(path.join(dir, 'audio_script.txt'), 'utf8'); } catch { /* reported below */ }
      if (!script.trim()) {
        await log(job.run_id, 'No audio script written; post saved without audio.');
      } else {
        await log(job.run_id, 'Rendering narration with Kokoro...');
        let audio = await renderAudio(name, slug, script);
        // The renderer refuses scripts over ~120 s. Trim at a sentence end to
        // about 230 words and try once more rather than lose the narration.
        if (!audio.mp3 && /too long/i.test(audio.problem || '')) {
          await log(job.run_id, 'Script too long for the narrator; trimming and rendering again...');
          audio = await renderAudio(name, slug, trimToWords(script, 230));
        }
        if (audio.mp3) {
          await hook('attach_blog_audio', { run_id: job.run_id, mp3_base64: audio.mp3.toString('base64') });
          await log(job.run_id, 'Narration attached.');
        } else {
          await log(job.run_id, audio.problem);
        }
      }
    }

    const scoreText = quality.score == null ? 'no score' : `${quality.score}/${bar}`;
    await log(job.run_id, `Done in ${Math.round((Date.now() - started) / 60000)} min: "${meta.title}" (${scoreText}${blockers.length ? `, ${blockers.length} problem(s)` : ''}).`);
    const firstProblems = blockers.slice(0, 2).map(b => (b.length > 110 ? `${b.slice(0, 107)}...` : b)).join('; ');
    await appendNightReport(`READY · ${name} · "${meta.title}" · ${scoreText}${blockers.length ? ` · ${blockers.length} problem(s): ${firstProblems}` : ''}`);
  } catch (err) {
    try { await fail(err.message.slice(0, 1000)); } catch (inner) {
      console.error(`[blog-worker] #${job.run_id} could not report its own failure: ${inner.message}`);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** The health check gates the whole night: blocked means nothing gets written. */
async function healthBlocked() {
  const script = path.join(REPO, 'scripts/health-check.sh');
  if (!existsSync(script)) return null;
  const res = await run('bash', [script, '--write']);
  return res.code === 2 ? (res.out.split('\n').find(l => l.includes('[BLOCKED]')) || 'health check BLOCKED').trim() : null;
}

async function main() {
  console.log(`[blog-worker] ${WORKER} -> ${API}, model ${MODEL}`);
  // Covers Antigravity drew since the last pass go onto their drafts first.
  if (coverQueue.enabled()) {
    const attached = await coverQueue.attachDrawn(
      (runId, buf) => hook('attach_blog_cover', { run_id: runId, image_base64: buf.toString('base64'), source: 'antigravity' }),
      { shrink },
    ).catch((err) => { console.error(`[blog-worker] cover queue: ${err.message}`); return []; });
    for (const a of attached) {
      await log(a.run_id, a.status === 'attached' ? 'Antigravity cover attached.' : `Antigravity cover not used (${a.status}${a.note ? `: ${a.note}` : ''}).`);
      if (a.status === 'attached') await appendNightReport(`COVER · run #${a.run_id} · drawn by Antigravity`);
    }
  }

  const blocked = await healthBlocked();
  let handled = 0;
  for (;;) {
    const res = await hook('claim_blog_runs', { worker_id: WORKER, limit: 1 });
    const runs = res?.data?.runs || [];
    if (runs.length === 0) break;
    for (const job of runs) {
      handled++;
      if (blocked) {
        await hook('fail_blog_run', { run_id: job.run_id, error: `Health check: ${blocked}` });
        await appendNightReport(`FAILED · ${job.config.client.name} · health check: ${blocked}`);
      } else {
        await runJob(job);
      }
    }
  }
  console.log(`[blog-worker] Handled ${handled} run(s).`);
}

main().catch(err => { console.error('[blog-worker] Fatal:', err); process.exit(1); });
