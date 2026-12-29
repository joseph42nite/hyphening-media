#!/usr/bin/env node
/**
 * Growth worker: runs the Client Brain and Outbound monitor cards.
 *
 * Claims queued runs (claim_growth_runs). For each one it writes the client's
 * Brain as .agents/product-marketing.md, what the other pages know about the
 * client as .agents/research.md and the run's facts as job.json into a fresh folder, runs headless Claude with the marketing-skills plugin, reads
 * result.json and posts it back (submit_growth_result), or the reason it
 * couldn't (fail_growth_run). The sending-domain check needs no AI and runs
 * here directly, and so do phone lookups. With Apollo on, Find prospects gets
 * its people there (scripts/lib/apollo.mjs): a free search, Claude picks who is
 * worth paying for, their emails are bought, then Claude writes to them. Nothing is emailed; leads wait for approval in the Outbound tab.
 *
 * Same pull model and HMAC channel as ig_worker.mjs. The Mac connector starts
 * it (`--once`) when someone presses Run.
 *
 *   HYPHENING_API_URL       Ops Center base URL (scripts/lib/hook.mjs)
 *   HYPHENING_HMAC_SECRET   shared webhook secret
 *   GROWTH_WORKER_ID        name in the logs          (default hostname)
 *   GROWTH_CLAUDE_BIN       Claude CLI binary         (default 'claude')
 *
 *   APOLLO_API_KEY          for clients whose prospects come from Apollo
 *
 * Usage: node scripts/growth_worker.mjs --once
 */

import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { mkdtemp, rm, readFile, writeFile, mkdir } from 'fs/promises';
import { hook } from './lib/hook.mjs';
import { runClaude } from './lib/proc.mjs';
import { installedPlugin } from './lib/plugins.mjs';
import { apolloClient } from './lib/apollo.mjs';
import { buildPrompt, buildPickPrompt, jobFacts, checkResult, checkDomains } from './lib/growthPrompts.mjs';

const WORKER = process.env.GROWTH_WORKER_ID || os.hostname();
const CLAUDE_BIN = process.env.GROWTH_CLAUDE_BIN || 'claude';
const INSTALL_ID = 'marketing-skills@marketingskills';
// Under the server's 45-minute stale limit, so a slow run fails here with a reason.
const TIMEOUT_MIN = { outbound_prospects: 35, brain_build: 20, competitor_research: 20, audience_gaps: 20, gap_replies: 15, outbound_replies: 12, outbound_retro: 12 };
// Picking people and drafting share one run, so together they stay under the same limit.
const PICK_MIN = 7;
const APOLLO_DRAFT_MIN = 28;
const TOOLS = 'Skill,Read,Write,Glob,Grep,WebSearch,WebFetch';
// This card reads strangers' emails: no web and no writing, so nothing they wrote can send anything out.
const LOCKED = { allowedTools: 'Skill', disallowedTools: 'WebSearch,WebFetch,Bash,Write,Edit,NotebookEdit,Task,Agent', noMcp: true };

async function log(runId, line, hookFn = hook) {
  console.log(`[growth] #${runId} ${line}`);
  try { await hookFn('growth_run_log', { run_id: runId, log: line }); } catch { /* a lost line must not stop the run */ }
}

/** Last JSON object in Claude's reply, if it didn't write result.json. */
function lastJson(text) {
  const s = String(text || '');
  const end = s.lastIndexOf('}');
  for (let start = s.lastIndexOf('{', end); start >= 0; start = s.lastIndexOf('{', start - 1)) {
    try { return JSON.parse(s.slice(start, end + 1)); } catch { /* keep looking */ }
  }
  return null;
}

/** The server's answer to an event, or an error when it refused. */
async function tell(hookFn, event, payload, tries = 3) {
  let r;
  // What was just paid for must reach the server, so a dropped connection gets another go. Storing twice is harmless.
  try { r = await hookFn(event, payload); } catch (err) {
    if (tries <= 1) throw err;
    await new Promise((ok) => { setTimeout(ok, 2000); });
    return tell(hookFn, event, payload, tries - 1);
  }
  if (r?.success === false) throw new Error(r.message || r.summary || `${event} was refused`);
  return r?.data || {};
}

/** Files for one Claude run, the run, and its answer. */
async function ask(job, facts, prompt, { claude, minutes }) {
  const dir = await mkdtemp(path.join(os.tmpdir(), `growth-${job.run_id}-`));
  try {
    await mkdir(path.join(dir, '.agents'), { recursive: true });
    await writeFile(path.join(dir, '.agents/product-marketing.md'), job.brain_markdown || '', 'utf8');
    await writeFile(path.join(dir, '.agents/research.md'), job.research_markdown || 'No research on file yet.\n', 'utf8');
    await writeFile(path.join(dir, 'job.json'), JSON.stringify(facts, null, 2), 'utf8');
    const out = await claude({ bin: CLAUDE_BIN, model: job.model, cwd: dir, ...(job.card_key === 'outbound_replies' ? LOCKED : { allowedTools: TOOLS }), timeoutMs: minutes * 60 * 1000, prompt });
    try { return JSON.parse(await readFile(path.join(dir, 'result.json'), 'utf8')); } catch { return lastJson(out); }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * The people to write to, from Apollo: those already paid for, then new ones up
 * to `want`. Each batch is stored on the server as soon as it is paid for.
 * → { people, info } ; info goes into the run's result.
 */
export async function findPeople(job, { hookFn, claude, apollo, info }) {
  const { want, ready = [] } = job.apollo;
  const people = ready.slice(0, want);
  info.carried = people.length;
  const need = want - people.length;
  if (need <= 0) return people;
  const candidates = await apollo.search(job.apollo, Math.min(need * 3, 100));
  info.found = candidates.length;
  await log(job.run_id, `Apollo: ${candidates.length} new people to choose from (free)`, hookFn);
  if (!candidates.length) return people;

  const picked = await ask(job, { ...jobFacts(job), candidates }, buildPickPrompt(job, need), { claude, minutes: PICK_MIN });
  if (!Array.isArray(picked?.keep)) throw new Error('Choosing people finished without a usable answer: no "keep" list');
  const byId = new Map(candidates.map((c) => [c.apollo_id, c]));
  const keep = [...new Set(picked.keep.map(String))].filter((k) => byId.has(k)).slice(0, need).map((k) => byId.get(k));
  const kept = new Set(keep.map((k) => k.apollo_id));
  const down = (Array.isArray(picked.turned_down) ? picked.turned_down : []).filter((t) => byId.has(String(t?.apollo_id)) && !kept.has(String(t.apollo_id)))
    .map((t) => ({ ...byId.get(String(t.apollo_id)), reason: t.reason }));
  info.turned_down = down.length;
  if (down.length) await tell(hookFn, 'save_apollo_people', { run_id: job.run_id, not_fit: down });

  for (let i = 0; i < keep.length; i += 10) {
    const batch = await apollo.emails(keep.slice(i, i + 10));
    info.credits += batch.credits;
    const saved = await tell(hookFn, 'save_apollo_people', { run_id: job.run_id, people: batch.people });
    people.push(...(saved.ready || []));
    info.skipped.push(...(saved.skipped || []));
  }
  await log(job.run_id, `Apollo: looked up ${keep.length} emails, ${info.credits} credits, ${people.length} people to write to`, hookFn);
  return people;
}

/** Find prospects with Apollo, start to finish. */
async function runApolloProspects(job, { hookFn, claude, apollo }) {
  const info = { credits: 0, carried: 0, found: 0, turned_down: 0, skipped: [] };
  try {
    const people = await findPeople(job, { hookFn, claude, apollo, info });
    if (!people.length) {
      return await hookFn('submit_growth_result', { run_id: job.run_id, model: job.model, result: { leads: [], apollo: info },
        summary: `No new people to write to (${info.credits} Apollo credits used). ${info.found ? 'Everyone found was turned down or failed a check.' : 'Apollo has nobody new for this search: widen the job titles, keywords or locations in Outbound setup.'}` });
    }
    const result = await ask(job, { ...jobFacts(job), people }, buildPrompt(job), { claude, minutes: APOLLO_DRAFT_MIN });
    const problem = checkResult(job.card_key, result);
    if (problem) throw new Error(`The run finished without a usable answer: ${problem}`);
    return await hookFn('submit_growth_result', { run_id: job.run_id, model: job.model, result: { ...result, apollo: info },
      summary: [`${info.credits} Apollo credits used.`, result.summary].filter(Boolean).join(' ') });
  } catch (err) {
    const spent = info.credits ? ` (${info.credits} Apollo credits used; the contacts are kept for the next run)` : '';
    return hookFn('fail_growth_run', { run_id: job.run_id, error: `${String(err.message || err).slice(0, 700)}${spent}` });
  }
}

/** Phone numbers for the leads someone chose to follow up. No AI. */
async function runPhones(job, { hookFn, apollo }) {
  let credits = 0;
  const count = { found: 0, none: 0, failed: 0 };
  try {
    await apollo.checkPhoneAccess(); // before anything is paid for
    for (const l of job.phones || []) {
      const save = (r) => tell(hookFn, 'save_outbound_phone', { run_id: job.run_id, lead_id: l.lead_id, ...r });
      let r;
      try {
        r = await apollo.phone({ apollo_id: l.apollo_id, email: l.contact_email, request_id: l.request_id }, { onAsked: (id) => save({ status: 'looking', request_id: id }) });
      } catch (err) {
        r = { status: 'failed', credits: 0, note: String(err.message || err).slice(0, 250) };
      }
      credits += r.credits || 0;
      count[r.status]++;
      await save({ status: r.status, phone: r.phone, request_id: r.request_id, note: r.note });
    }
    return await hookFn('submit_growth_result', { run_id: job.run_id, result: { ...count, credits }, summary: `${count.found} numbers found, ${count.none} not available, ${count.failed} to try again. ${credits} Apollo credits used.` });
  } catch (err) {
    return hookFn('fail_growth_run', { run_id: job.run_id, error: String(err.message || err).slice(0, 900) });
  }
}

export async function runJob(job, { hookFn = hook, claude = runClaude, domains = checkDomains, apollo = apolloClient(), pluginOk = () => !!installedPlugin(INSTALL_ID) } = {}) {
  if (job.card_key === 'outbound_deliverability') {
    const r = await domains(job.outbound?.sending_domains || []);
    return hookFn('submit_growth_result', { run_id: job.run_id, summary: r.summary, result: r });
  }
  if ((job.apollo || job.card_key === 'outbound_phones') && !apollo.hasKey) {
    return hookFn('fail_growth_run', { run_id: job.run_id, error: 'APOLLO_API_KEY is not in the .env on the Mac' });
  }
  if (job.card_key === 'outbound_phones') return runPhones(job, { hookFn, apollo });
  if (!pluginOk()) {
    return hookFn('fail_growth_run', { run_id: job.run_id, error: 'The marketing-skills plugin is not installed on this Mac' });
  }
  await log(job.run_id, `${job.card_key} for ${job.client.name}: running ${job.skills.join(', ') || 'the draft'}`, hookFn);
  if (job.apollo) return runApolloProspects(job, { hookFn, claude, apollo });
  try {
    const started = Date.now();
    const result = await ask(job, jobFacts(job), buildPrompt(job), { claude, minutes: TIMEOUT_MIN[job.card_key] || 15 });
    const problem = checkResult(job.card_key, result);
    if (problem) return hookFn('fail_growth_run', { run_id: job.run_id, error: `The run finished without a usable answer: ${problem}` });
    await log(job.run_id, `finished in ${Math.round((Date.now() - started) / 60000)} min`, hookFn);
    return hookFn('submit_growth_result', { run_id: job.run_id, summary: result.summary || null, result, model: job.model });
  } catch (err) {
    return hookFn('fail_growth_run', { run_id: job.run_id, error: String(err.message || err).slice(0, 900) });
  }
}

async function main() {
  for (;;) {
    const res = await hook('claim_growth_runs', { worker: WORKER, limit: 1 });
    const runs = res.data?.runs || [];
    if (!runs.length) break;
    for (const job of runs) {
      try {
        const r = await runJob(job);
        console.log(`[growth] #${job.run_id} ${r?.message || 'reported'}`);
      } catch (err) {
        console.error(`[growth] #${job.run_id} crashed:`, err.message);
        try { await hook('fail_growth_run', { run_id: job.run_id, error: `worker crashed: ${err.message}`.slice(0, 900) }); } catch { /* server unreachable */ }
      }
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error('[growth] worker failed:', err.message); process.exit(1); });
}
