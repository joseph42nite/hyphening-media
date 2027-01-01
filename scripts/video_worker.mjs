#!/usr/bin/env node
/**
 * Video worker: cuts filmed footage to its approved script (Video Monitor).
 *
 * Claims one job at a time over the signed webhook (claim_video_edit).
 *   cut     footage from Google Drive -> words (TinyASR) -> the best take of each
 *           script line -> pauses, restarts and fillers out -> captions
 *           in the brand's font -> the finished
 *           video on this Mac; a small preview and a picture per line go to the
 *           website for approval.
 *   export  after approval: the finished video and a zip for Premiere Pro go to
 *           Google Drive (lib/driveFolder.mjs); the website gets only the links.
 *           Nothing is rendered again.
 *
 * Footage arrives in full colour: nothing is graded and faces and skin are never
 * retouched. The picture is only turned upright, cropped and zoomed. Nothing is posted anywhere.
 *
 * The Mac connector starts it (`--once`). It cuts only at night (00:30-05:30 IST), what
 * someone clicked; approved videos are exported at any time. `--now` cuts by day too.
 *
 *   VIDEO_DIR         where videos are kept     (default ~/Projects/hyphening-videos)
 *   VIDEO_WORKER_ID   name in the logs          (default hostname)
 *   VIDEO_MODEL       model for highlighted words and change notes (default claude-opus-5-6)
 *   VIDEO_PYTHON      Python 3 with numpy       (default /usr/bin/python3)
 *   VIDEO_CLAUDE_BIN  Claude CLI binary         (default 'claude')
 *   see scripts/lib/hook.mjs for the website address and secret
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { hook } from './lib/hook.mjs';
import { run, runClaude, jsonBetweenTags, tail } from './lib/proc.mjs';
import { listVideos, download } from './lib/drive.mjs';
import { checkDrive, saveToDrive, closeDrive } from './lib/driveFolder.mjs';
import * as plan from './lib/videoPlan.mjs';
import { W, H, layOut, captionGroups, captionPage, srt, premiereXml } from './lib/videoOutputs.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BRANDS = path.resolve(HERE, '../video-brands');
const HOME = (p) => p.replace(/^~/, os.homedir());
const VIDEOS = HOME(process.env.VIDEO_DIR || '~/Projects/hyphening-videos');
const WORKER = process.env.VIDEO_WORKER_ID || os.hostname();
const MODEL = process.env.VIDEO_MODEL || 'claude-opus-5-6';
const CLAUDE = process.env.VIDEO_CLAUDE_BIN || 'claude';
const PYTHON = process.env.VIDEO_PYTHON || '/usr/bin/python3'; // the one with numpy installed
const HYPERFRAMES = 'hyperframes@0.8.170'; // the version the brand looks were approved on
const MAX_FOOTAGE_GB = 25;
const KEEP_FREE_GB = 15;
const HANDLE_SECONDS = 2; // spare footage either side of each part, so the editor can move a cut
const PIECE = 2 * 1024 * 1024;
const MIN = 60_000;
const BT709 = ['-color_range', 'tv', '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'bt709'];

const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const write = (p, v) => fs.writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v, null, 1));
const slug = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'video';

async function exec(cmd, args, opts = {}) {
  const r = await run(cmd, args, { timeoutMs: 20 * MIN, killTree: true, ...opts });
  if (r.code !== 0) throw new Error(`${path.basename(cmd)} failed: ${tail(r.err || r.out, 400)}`);
  return r.out;
}
// Low priority: the same Mac is writing blogs at night, and someone is using it by day.
const ffmpeg = (args, opts) => exec('nice', ['-n', '10', 'ffmpeg', '-v', 'error', '-nostdin', '-y', ...args], opts);
const audioTool = async (what, job) => JSON.parse(await exec(PYTHON, [path.join(HERE, 'video/audio.py'), what], { input: JSON.stringify(job) }));

async function probe(file) {
  const j = JSON.parse(await exec('ffprobe', ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height,r_frame_rate,color_transfer:stream_side_data=rotation', '-of', 'json', file]));
  const v = j.streams.find((s) => s.codec_type === 'video');
  if (!v) return null;
  const [a, b] = v.r_frame_rate.split('/').map(Number);
  return {
    seconds: Number(j.format.duration), rate: a / (b || 1), audio: j.streams.some((s) => s.codec_type === 'audio'),
    rotation: Number(v.side_data_list?.find((s) => s.rotation !== undefined)?.rotation || 0), width: v.width, height: v.height,
    transfer: v.color_transfer,
  };
}

/** HyperFrames needs Node 22 or newer, while Hyphening runs on 20: put a newer one from nvm first. */
function newerNodePath() {
  if (Number(process.versions.node.split('.')[0]) >= 22) return process.env.PATH;
  const nvm = HOME('~/.nvm/versions/node');
  const best = (fs.existsSync(nvm) ? fs.readdirSync(nvm) : []).map((d) => ({ d, v: d.slice(1).split('.').map(Number) })).filter((x) => x.v[0] >= 22).sort((a, b) => b.v[0] - a.v[0] || b.v[1] - a.v[1])[0];
  if (!best) throw new Error('Drawing captions needs Node 22 or newer on the Mac (nvm install 24).');
  return `${path.join(nvm, best.d, 'bin')}:${process.env.PATH}`;
}

// ------------------------------------------------------------------ footage
async function getFootage(job, dir, log) {
  const local = path.join(dir, 'footage');
  fs.mkdirSync(local, { recursive: true });
  const isVideo = (f) => /\.(mp4|mov|mxf|m4v)$/i.test(f) && !f.startsWith('.');
  if (!job.footage_link) {
    const files = fs.readdirSync(local).filter(isVideo).sort();
    if (!files.length) throw new Error(`No footage yet. Put the clips in ${local} on the Mac, or paste a Google Drive link.`);
    return files.map((name) => ({ name, file: path.join(local, name) }));
  }
  const files = await listVideos(job.footage_link);
  if (!files.length) throw new Error('There are no videos behind that Google Drive link.');
  const shared = path.join(VIDEOS, 'footage'); // one shoot holds several scripts, so clips are downloaded once
  fs.mkdirSync(shared, { recursive: true });
  const at = (f) => path.join(shared, `${f.id}-${f.name.replace(/[^\w.-]+/g, '_')}`);
  const need = files.filter((f) => !(fs.existsSync(at(f)) && fs.statSync(at(f)).size === f.size)).reduce((n, f) => n + f.size, 0) / 1e9;
  const disk = fs.statfsSync(shared);
  const free = (disk.bavail * disk.bsize) / 1e9;
  if (need > MAX_FOOTAGE_GB) throw new Error(`That link holds ${need.toFixed(0)} GB of new footage (${files.length} clips); the limit is ${MAX_FOOTAGE_GB} GB. Link the clip or folder for this script only.`);
  if (need > free - KEEP_FREE_GB) throw new Error(`Not enough space on the Mac: ${need.toFixed(1)} GB to download, ${free.toFixed(0)} GB free.`);
  if (need > 0) await log(`Downloading ${need.toFixed(1)} GB of footage from Google Drive.`);
  for (const f of files) {
    await download(f, at(f));
    if (need > 1) await log(`Have ${f.name}.`);
  }
  return files.map((f) => ({ name: f.name, file: at(f) }));
}

/** The words said in a clip, kept next to it so a second cut doesn't listen again. */
async function wordsOf(file, language, context) {
  const saved = `${file}.${language}.words.json`;
  if (!fs.existsSync(saved)) {
    const args = [file, '--lang', language, '--out', `${saved}.part`];
    await exec(HOME('~/.local/bin/tinyasr'), context ? [...args, '--context', context] : args, { timeoutMs: 40 * MIN });
    fs.renameSync(`${saved}.part`, saved);
  }
  return read(saved).filter((w) => plan.norm(w.text));
}

/** One line heard on its own: the recogniser catches short words it skipped in the whole clip. */
async function listenAgain(clip, take, text, work, language, drop, misheard) {
  const from = Math.max(0, clip.words[take.from].start - 1);
  const to = clip.words[take.to].end + 1;
  const wav = path.join(work, 'again.wav');
  fs.rmSync(`${wav}.${language}.words.json`, { force: true });
  await ffmpeg(['-ss', from.toFixed(3), '-i', clip.file, '-t', (to - from).toFixed(3), '-vn', '-ac', '1', '-ar', '16000', wav]);
  const words = await wordsOf(wav, language);
  const best = plan.findTakes(text, words)[0];
  // Only as a second opinion on the same words: a restart that was cut must not come back.
  return best && !drop.length ? plan.saidLine(text, best, words, plan.extrasIn(best, words).drop, misheard) : null;
}

// ------------------------------------------------------------------ picture
async function findFaces(pictures) {
  const bin = path.join(VIDEOS, '.tools/faces');
  const src = path.join(HERE, 'video/faces.swift');
  if (!fs.existsSync(bin) || fs.statSync(bin).mtimeMs < fs.statSync(src).mtimeMs) {
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    await exec('swiftc', ['-O', src, '-o', bin]);
  }
  return (await exec(bin, pictures)).trim().split('\n').map((l) => JSON.parse(l).sort((a, b) => b.w * b.h - a.w * a.h)[0] || null);
}
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** Which way up the clip is and where the face is. */
async function lookAt(clip, work, from, to) {
  const shots = [0.2, 0.5, 0.8].map((f, i) => ({ t: from + (to - from) * f, file: path.join(work, `look-${clip.index}-${i}.jpg`) }));
  for (const s of shots) await ffmpeg(['-ss', s.t.toFixed(2), '-i', clip.file, '-frames:v', '1', '-vf', 'scale=960:-2', s.file]);
  const faces = (await findFaces(shots.map((s) => s.file))).filter(Boolean);
  const roll = faces.length ? median(faces.map((f) => f.roll)) : 0;
  const turn = Math.abs(roll) < 0.8 ? null : Math.abs(roll) > 2.4 ? 'flip' : roll < 0 ? 'ccw' : 'cw';
  return { turn, faces };
}

/** Upright, 1080x1920 and steady frame rate: what both the video and Premiere use. */
async function prepareClip({ clip, fps, look, from, to, out, sound }) {
  const upright = { ccw: 'transpose=2,', cw: 'transpose=1,', flip: 'hflip,vflip,' }[look.turn] || '';
  const video = ['-r', String(fps), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-g', '12', '-pix_fmt', 'yuv420p', ...BT709];
  const input = ['-ss', from.toFixed(4), '-i', clip.file];
  let filter = upright;
  // iPhone HDR: brought to normal range, or it looks grey everywhere else.
  if (['arib-std-b67', 'smpte2084'].includes(clip.transfer)) filter += 'zscale=t=linear:npl=203,format=gbrpf32le,zscale=p=bt709,tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv,format=yuv420p,';
  // Fill 9:16. A wide shot is cropped around the face, not the middle.
  const face = look.faces.length ? median(look.faces.map((f) => f.x + f.w / 2)) : 0.5;
  const x = look.turn ? 0.5 : face;
  filter += `scale=${W}:${H}:force_original_aspect_ratio=increase:flags=lanczos:out_range=tv,crop=${W}:${H}:'min(max(iw*${x.toFixed(4)}-${W / 2},0),iw-${W})':(ih-${H})/2,setsar=1`;
  await ffmpeg([...input, '-i', sound, '-t', (to - from).toFixed(4), '-map', '0:v:0', '-map', '1:a:0', '-vf', filter, ...video, '-c:a', 'pcm_s16le', out], { timeoutMs: 80 * MIN });
}

// ------------------------------------------------------------------ sound
/** A clip's sound as 48 kHz stereo. A microphone on one side only is put on both. */
async function soundOf(clip, out) {
  await ffmpeg(['-i', clip.file, '-vn', '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', out]);
  const levels = [...(await run('ffmpeg', ['-hide_banner', '-nostdin', '-i', out, '-af', 'astats=measure_overall=none:measure_perchannel=RMS_level', '-f', 'null', '-'])).err.matchAll(/RMS level dB:\s*(-?[\d.]+|-inf)/g)].map((m) => (m[1] === '-inf' ? -120 : Number(m[1])));
  if (levels.length === 2 && Math.abs(levels[0] - levels[1]) > 15) {
    const side = levels[0] > levels[1] ? 'c0' : 'c1';
    await ffmpeg(['-i', out, '-af', `pan=stereo|c0=${side}|c1=${side}`, '-c:a', 'pcm_s16le', `${out}.one.wav`]);
    fs.renameSync(`${out}.one.wav`, out);
  }
}

// ------------------------------------------------------------------ the cut
async function cut(job, brand, dir, log) {
  const work = path.join(dir, 'work');
  const out = path.join(dir, `version-${job.revision}`);
  fs.mkdirSync(work, { recursive: true });
  fs.mkdirSync(path.join(out, 'media'), { recursive: true });
  const warnings = [];
  const notes = [];

  const script = plan.spokenLines(job.script_text);
  if (!script.length) throw new Error('No spoken lines were found in the script.');

  // 1. Footage, and what is said in it.
  const clips = [];
  for (const f of await getFootage(job, dir, log)) {
    const info = await probe(f.file);
    if (info?.audio && info.seconds > 1) clips.push({ ...f, ...info });
  }
  if (!clips.length) throw new Error('None of the clips has sound, so there is nothing to match to the script.');
  await log(`Listening to ${clips.length} clip${clips.length === 1 ? '' : 's'} (${Math.round(clips.reduce((n, c) => n + c.seconds, 0) / 60)} min).`);
  for (const c of clips) c.words = await wordsOf(c.file, brand.language || 'en', job.title);

  // 2. The best take of every line, then the highlighted words and any change notes.
  let chosen = plan.chooseTakes(script, clips);
  const extras = plan.unscripted(clips, chosen.all, 2);
  let tweaks;
  try {
    const answer = await runClaude({ bin: CLAUDE, model: MODEL, cwd: work, disallowedTools: 'Bash,Read,Write,Edit,WebFetch,WebSearch,Glob,Grep,Task', noMcp: true, timeoutMs: 8 * MIN, prompt: plan.tweakPrompt({ lines: script, all: chosen.all, clips, extras, notes: job.change_notes, client: job.client.name }) });
    const json = jsonBetweenTags(answer);
    if (!json) throw new Error('no settings in the answer');
    tweaks = plan.cleanTweaks(json, script.length, extras.map((x) => x.id));
  } catch (err) {
    // A first cut can do without Claude. A change request can't: the change would silently be missing.
    if (job.change_notes.length) throw new Error(`Could not read the change notes with Claude: ${err.message}`);
    await log(`Claude did not answer (${err.message.slice(0, 120)}); highlighted words picked by length.`);
    tweaks = plan.cleanTweaks({}, script.length);
  }
  if (!tweaks.keywords.length) tweaks.keywords = plan.fallbackKeywords(script);
  for (const c of tweaks.cannot) warnings.push(`Could not do: ${c}`);
  if (Object.keys(tweaks.choose).length) chosen = plan.chooseTakes(script, clips, tweaks.choose);

  let lines = [];
  const own = plan.ownWords(script, chosen.picks, extras.filter((x) => !tweaks.add.some((a) => a.id === x.id)), clips);
  const usedExtras = new Set();
  for (const [i, text] of script.entries()) {
    if (tweaks.skip.includes(i)) continue;
    let take = chosen.picks[i];
    if (!take && own[i]) {
      const { clip, from, to, extras: ids } = own[i];
      take = { clip, from, to, pairs: [], own: true };
      ids.forEach((id) => usedExtras.add(id));
    }
    if (!take) { warnings.push(`Not found in the footage: "${text}"`); continue; }
    const words = clips[take.clip].words;
    const { drop } = plan.extrasIn(take, words);
    // Captions show what was said. The script only corrects spelling.
    let said = take.own ? { text: words.slice(take.from, take.to + 1).map((w) => w.text).join(' '), respelled: [], missing: [] } : plan.saidLine(text, take, words, drop, tweaks.misheard[i]);
    if (said.missing.length) {
      // The recogniser can miss a short word. Listen again to just this line before leaving it out.
      const again = await listenAgain(clips[take.clip], take, text, work, brand.language || 'en', drop, tweaks.misheard[i]);
      if (again && again.missing.length < said.missing.length) said = again;
    }
    const caption = tweaks.captions[i] || said.text;
    if (tweaks.captions[i]) notes.push(`Caption ${i + 1} is written as you asked: "${caption}"`);
    else if (!plan.sameWords(said.text, text)) warnings.push(`Line ${i + 1} was said differently, and the caption follows what was said. Caption: "${said.text}" Script: "${text}"`);
    if (!tweaks.captions[i]) for (const [heard, written] of said.respelled) warnings.push(`Line ${i + 1}: heard "${heard}", written "${written}" as in the script. Please listen.`);
    if (drop.length) notes.push(`Cut a restart or filler: "${drop.map((k) => words[k].text).join(' ')}"`);
    if (chosen.all[i].length > 1) notes.push(`Line ${i + 1} was said ${chosen.all[i].length} times; used take ${chosen.all[i].indexOf(take) + 1}.`);
    lines.push({ n: i + 1, text: caption, clip: take.clip, words: [], windows: plan.windowsOf(take, words, drop), take });
  }
  for (const add of tweaks.add) {
    const x = extras.find((e) => e.id === add.id);
    const take = { clip: x.clip, from: x.from, to: x.to, pairs: Array.from({ length: x.to - x.from + 1 }, (_, k) => [k, x.from + k]) };
    const line = { n: add.after + 0.5, text: x.text, clip: x.clip, windows: plan.windowsOf(take, clips[x.clip].words), take };
    const at = lines.findIndex((l) => l.n > add.after);
    lines.splice(at < 0 ? lines.length : at, 0, line);
  }
  if (!lines.length) throw new Error('None of the script was found in the footage. Is this the right clip for this script?');
  const spoken = (l) => l.text.split(/\s+/).length;
  const found = lines.reduce((n, l) => n + spoken(l), 0) / script.reduce((n, l) => n + l.split(/\s+/).length, 0);
  if (found < 0.4 && !tweaks.skip.length) throw new Error(`Only ${Math.round(found * 100)}% of the script was found in the footage. Is this the right clip for this script?`);
  for (const x of extras.filter((e) => lines.some((l) => l.clip === e.clip) && !tweaks.add.some((a) => a.id === e.id) && !usedExtras.has(e.id)).slice(0, 8)) notes.push(`Left out, not in the script: "${x.text}"`);

  // 3. Only the clips used. The caption text may be edited, so its words are timed against the take again.
  const used = [...new Set(lines.map((l) => l.clip))].map((i) => clips[i]);
  used.forEach((c, index) => { c.index = index + 1; });
  const fps = [24, 25, 30].reduce((a, b) => { const r = used[0].rate > 40 ? used[0].rate / 2 : used[0].rate; return Math.abs(b - r) < Math.abs(a - r) ? b : a; });
  for (const l of lines) {
    const words = clips[l.clip].words;
    const again = plan.findTakes(l.text, words.slice(l.take.from, l.take.to + 1), 0)[0];
    const take = again ? { from: l.take.from, to: l.take.to, pairs: again.pairs.map(([a, b]) => [a, b + l.take.from]) } : { from: l.take.from, to: l.take.to, pairs: [] };
    l.words = plan.timeWords(l.text, take, words);
    l.clip = used.indexOf(clips[l.clip]);
  }

  // 4. Cut the pauses, then listen to the result: if a word went missing, cut more gently.
  const wavs = [];
  for (const c of used) { const w = path.join(work, `sound-${c.index}.wav`); await soundOf(c, w); wavs.push(w); }
  const rough = path.join(work, 'rough.wav');
  const expected = lines.flatMap((l) => l.take).flatMap((t, i) => { const c = used[lines[i].clip]; const gone = new Set(plan.extrasIn(t, c.words).drop); return c.words.slice(t.from, t.to + 1).filter((_, k) => !gone.has(t.from + k)).map((w) => w.text); });
  let timeline;
  let lost = [];
  for (const sensitivity of [0, 4, 8]) {
    for (let i = 0; i < used.length; i++) {
      const mine = lines.filter((l) => l.clip === i);
      const parts = await audioTool('segments', { wav: wavs[i], windows: mine.flatMap((l) => l.windows), fps, max_gap: tweaks.max_gap ?? brand.cut?.max_gap ?? 0.08, sensitivity });
      let k = 0;
      for (const l of mine) l.segments = l.windows.flatMap(() => parts[k++]);
    }
    lines = lines.filter((l) => l.segments.length);
    timeline = layOut(lines, fps, tweaks.zoom);
    await audioTool('mix', { wavs, segments: timeline.segments.map((s) => [s.clip, s.in, s.out]), fps, out: rough });
    fs.rmSync(`${rough}.${brand.language || 'en'}.words.json`, { force: true });
    const heard = await wordsOf(rough, brand.language || 'en', job.title);
    const take = plan.findTakes(expected.join(' '), heard, -9)[0];
    const ok = new Set((take?.pairs || []).filter(([a, b]) => plan.findTakes(expected[a], [heard[b]], 0.4).length).map((p) => p[0]));
    lost = expected.filter((_, i) => !ok.has(i));
    if (lost.length <= Math.max(1, expected.length * 0.03)) break;
  }
  if (lost.length) notes.push(`Listen for these words, the check could not hear them clearly after the cut: ${lost.slice(0, 12).join(', ')}`);
  const before = used.reduce((n, c) => n + c.seconds, 0);
  await log(`Cut to ${(timeline.frames / fps).toFixed(1)} s from ${before.toFixed(0)} s of footage, ${timeline.segments.length} pieces.`);

  // 5. One loudness for everything, then each clip's picture and sound, with spare footage either side.
  const loud = Number([...(await run('ffmpeg', ['-hide_banner', '-nostdin', '-i', rough, '-af', 'ebur128', '-f', 'null', '-'])).err.matchAll(/I:\s*(-?[\d.]+) LUFS/g)].at(-1)?.[1]);
  const gain = Number.isFinite(loud) ? Math.min(30, (brand.cut?.loudness ?? -14) - loud) : 0;
  const media = [];
  const looks = [];
  for (let i = 0; i < used.length; i++) {
    const c = used[i];
    const mine = timeline.segments.filter((s) => s.clip === i);
    const first = Math.max(0, Math.min(...mine.map((s) => s.in)) - HANDLE_SECONDS * fps);
    const last = Math.min(Math.floor(c.seconds * fps), Math.max(...mine.map((s) => s.out)) + HANDLE_SECONDS * fps);
    const file = path.join(work, `clip-${c.index}-${first}-${last}-${fps}.mov`);
    const look = await lookAt(c, work, first / fps, last / fps);
    looks.push(look);
    const sound = path.join(work, `level-${c.index}.wav`);
    await ffmpeg(['-ss', (first / fps).toFixed(4), '-i', wavs[i], '-t', ((last - first) / fps).toFixed(4), '-af', `volume=${gain.toFixed(2)}dB,alimiter=limit=0.84:level=false:latency=true`, '-ar', '48000', '-c:a', 'pcm_s16le', sound]);
    wavs[i] = sound;
    if (!fs.existsSync(file)) {
      await prepareClip({ clip: c, fps, look, from: first / fps, to: last / fps, out: `${file}.part.mov`, sound });
      fs.renameSync(`${file}.part.mov`, file);
    }
    for (const s of mine) { s.in -= first; s.out -= first; }
    const name = `media/clip-${c.index}.mov`;
    // The picture is kept from an earlier version; the sound level may have changed.
    await ffmpeg(['-i', file, '-i', sound, '-map', '0:v:0', '-map', '1:a:0', '-c', 'copy', path.join(out, name)]);
    media.push({ file: name, frames: last - first, source: c.name });
  }

  // 6. Captions: below the face, never on it.
  const size = tweaks.caption_size ?? brand.captions.size;
  let top = tweaks.caption_top ?? brand.captions.top;
  const shots = [];
  for (const l of lines) { const f = path.join(work, `face-${shots.length}.jpg`); const s = timeline.segments.find((x) => x.start === l.start); await ffmpeg(['-ss', ((s.in + 2) / fps).toFixed(3), '-i', path.join(out, media[s.clip].file), '-frames:v', '1', '-vf', 'scale=540:-2', f]); shots.push(f); }
  const faces = (await findFaces(shots)).filter(Boolean);
  const zoom = { wide: 1, tight: 1, ...brand.zoom };
  if (faces.length) {
    const chin = H / 2 + (Math.max(...faces.map((f) => f.y + f.h)) - 0.5) * H * Math.max(zoom.wide, zoom.tight) + (zoom.y || 0);
    // The words are centred in a 220 px box, so a one-line caption starts about 65 px down.
    if (chin > top + 40 && !tweaks.caption_top) { top = Math.min(1450, Math.round(chin + 10)); notes.push('Captions moved down to stay clear of the face.'); }
    if (chin > top + 65) warnings.push('The captions may touch the face in some shots.');
  } else warnings.push('No face was found in the shots, so caption placement was not checked.');
  const tailFrames = brand.endcard && tweaks.endcard ? Math.round((tweaks.endcard_seconds ?? brand.endcard.seconds) * fps) : 0;
  const groups = tweaks.captions_on ? captionGroups(lines.flatMap((l) => l.timed), { fps, max: brand.captions.max_words, end: timeline.frames }) : [];
  const page = path.join(work, 'captions');
  fs.rmSync(page, { recursive: true, force: true });
  fs.mkdirSync(page, { recursive: true });
  fs.cpSync(path.join(BRANDS, job.brand), path.join(page, 'brand'), { recursive: true });
  write(path.join(page, 'index.html'), captionPage({ brand, groups, keywords: tweaks.keywords, frames: timeline.frames, tail: tailFrames, fps, top, size }));
  const total = timeline.frames + tailFrames;
  const layer = path.join(out, 'media/captions.mov');
  await log(`Drawing the captions (${groups.length}).`);
  // Detached: the night connector closes at 05:30, and HyperFrames would stop the drawing with it.
  const frames = path.join(work, 'caption-frames');
  fs.rmSync(frames, { recursive: true, force: true });
  await exec('nice', ['-n', '10', 'npx', '--yes', HYPERFRAMES, 'render', '--format', 'png-sequence', '--fps', String(fps), '--workers', '2', '--quiet', '-o', frames], { cwd: page, timeoutMs: 80 * MIN, env: { PATH: newerNodePath(), HYPERFRAMES_RENDER_DETACHED: '1' } });
  // ProRes 4444 keeps the see-through background, and Premiere reads it. At q 8 it is half HyperFrames' own size, and quicker.
  await ffmpeg(['-framerate', String(fps), '-pattern_type', 'glob', '-i', path.join(frames, '*.png'), '-c:v', 'prores_ks', '-profile:v', '4444', '-vendor', 'apl0', '-alpha_bits', '8', '-q:v', '8',
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv', '-pix_fmt', 'yuva444p10le', layer], { timeoutMs: 40 * MIN });
  const drawn = Math.round((await probe(layer)).seconds * fps);
  if (Math.abs(drawn - total) > 1) throw new Error(`The caption layer has ${drawn} frames, it should have ${total}`);
  fs.rmSync(frames, { recursive: true, force: true });

  // 7. Put it together. Each line on its own first: a take out of order would otherwise fill the memory.
  const parts = [];
  for (const [n, l] of lines.entries()) {
    const segs = timeline.segments.filter((s) => s.line === n);
    const lo = Math.min(...segs.map((s) => s.in));
    const hi = Math.max(...segs.map((s) => s.out));
    const chain = segs.map((s, i) => {
      const z = zoom[s.zoom];
      const w = Math.round((W * z) / 2) * 2;
      const h = Math.round((H * z) / 2) * 2;
      const x = Math.min(Math.max((w - W) / 2 - (s.zoom === 'tight' ? zoom.tight_x || 0 : 0), 0), w - W);
      const y = Math.min(Math.max((h - H) / 2 - (zoom.y || 0), 0), h - H);
      return `[s${i}]trim=start_frame=${s.in - lo}:end_frame=${s.out - lo},setpts=PTS-STARTPTS,scale=${w}:${h}:flags=lanczos,crop=${W}:${H}:${x}:${y},setsar=1[p${i}]`;
    });
    const file = path.join(work, `part-${n}.mp4`);
    await ffmpeg(['-ss', Math.max(0, (lo - 0.5) / fps).toFixed(5), '-i', path.join(out, media[l.clip].file), '-t', ((hi - lo + 2) / fps).toFixed(4), '-filter_complex',
      `[0:v]setpts=N/${fps}/TB,split=${segs.length}${segs.map((_, i) => `[s${i}]`).join('')};${chain.join(';')};${segs.map((_, i) => `[p${i}]`).join('')}concat=n=${segs.length}:v=1:a=0[v]`,
      '-map', '[v]', '-an', '-r', String(fps), '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '12', '-pix_fmt', 'yuv420p', ...BT709, file]);
    parts.push(file);
  }
  write(path.join(work, 'parts.txt'), parts.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n'));
  const sound = path.join(work, 'final.wav');
  await audioTool('mix', { wavs, segments: timeline.segments.map((s) => [s.clip, s.in, s.out]), fps, tail_frames: tailFrames, out: sound });
  const final = path.join(out, `${slug(job.title)}.mp4`);
  await log('Putting the video together.');
  await ffmpeg(['-f', 'concat', '-safe', '0', '-i', path.join(work, 'parts.txt'), '-i', layer, '-i', sound, '-filter_complex',
    `[0:v]setpts=N/${fps}/TB,fps=${fps},tpad=stop_mode=clone:stop=${tailFrames + 5}[a];[1:v]setpts=N/${fps}/TB,fps=${fps}[b];[a][b]overlay=format=auto:eof_action=pass,format=yuv420p[v]`,
    '-map', '[v]', '-map', '2:a', '-frames:v', String(total), '-r', String(fps), '-c:v', 'libx264', '-preset', 'medium', '-crf', '17', ...BT709, '-c:a', 'aac', '-b:a', '256k', '-movflags', '+faststart', final], { timeoutMs: 60 * MIN });
  const made = await probe(final);
  if (Math.abs(made.seconds - total / fps) > 0.15) throw new Error(`The finished video is ${made.seconds.toFixed(2)} s long, it should be ${(total / fps).toFixed(2)} s`);

  // 8. What the website shows: a small preview, and each line's picture with its captions on.
  const review = path.join(work, 'review');
  fs.rmSync(review, { recursive: true, force: true });
  fs.mkdirSync(review);
  await ffmpeg(['-i', final, '-vf', 'scale=540:-2', '-c:v', 'libx264', '-preset', 'medium', '-crf', '27', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', path.join(review, 'preview.mp4')]);
  const scenes = lines.map((l) => ({ at: (l.start + (l.end - l.start) * 0.6) / fps, text: l.text }));
  if (tailFrames) scenes.push({ at: (timeline.frames + tailFrames * 0.7) / fps, text: 'End card' });
  for (const [i, s] of scenes.entries()) {
    s.file = `scene-${i + 1}.jpg`;
    await ffmpeg(['-ss', s.at.toFixed(3), '-i', final, '-frames:v', '1', '-vf', 'scale=540:-2', '-q:v', '4', path.join(review, s.file)]);
  }
  write(path.join(out, 'cut.json'), { title: job.title, fps, frames: timeline.frames, tail: tailFrames, media, segments: timeline.segments, groups, zoom, final: path.basename(final), tweaks, warnings, notes });
  for (const f of ['preview.mp4', ...scenes.map((s) => s.file)]) await send(job, path.join(review, f), f);
  for (const p of parts) fs.rmSync(p, { force: true });
  // Better to hear it now than after approving, when the preview is gone.
  await checkDrive().catch((err) => warnings.unshift(`Approve only once Google Drive is ready. ${err.message}`));
  return { duration: made.seconds, footage_seconds: Math.round(before), preview: 'preview.mp4', scenes, warnings, notes };
}

// ------------------------------------------------------------------ the export
const README = (c) => `${c.title}

To open it in Premiere Pro
1. Unzip this folder somewhere it can stay (moving it later breaks the links).
2. In Premiere: File > Import, and pick timeline.xml.
3. If Premiere asks where the media is, point it to clip-1.mov in the media folder. It finds the rest by itself.

What is in the timeline
- V1: every cut as its own clip, with its zoom as Scale and Position in Motion. The clips have about ${HANDLE_SECONDS} s spare at each end of the part used.
- V2: captions.mov, the captions and the end card on a see-through background. Hide it to make your own.
- A1 and A2: the sound, already levelled.
captions.srt has the same captions as text, if you want to restyle them in Premiere. The brand's logo and fonts are in the brand folder: install the .ttf files before opening the timeline.

The sequence is ${W} x ${H} at ${c.fps} frames a second. The colours are as filmed. Please don't retouch skin.
`;

async function exportVideo(job, brand, dir, log) {
  const out = path.join(dir, `version-${job.revision}`);
  if (!fs.existsSync(path.join(out, 'cut.json'))) throw new Error(`The approved version is no longer on the Mac: ${out}`);
  const reels = await checkDrive();
  const c = read(path.join(out, 'cut.json'));
  const layer = { file: 'media/captions.mov', frames: c.frames + c.tail };
  write(path.join(out, 'timeline.xml'), premiereXml({ title: c.title, fps: c.fps, clips: c.media, segments: c.segments, frames: c.frames, tail: c.tail, overlay: layer, zoom: c.zoom }));
  write(path.join(out, 'captions.srt'), srt(c.groups, c.fps));
  write(path.join(out, 'READ ME.txt'), README(c));
  fs.cpSync(path.join(BRANDS, job.brand), path.join(out, 'brand'), { recursive: true });
  const zip = path.join(dir, `${slug(c.title)}-premiere.zip`);
  fs.rmSync(zip, { force: true });
  await exec('zip', ['-q', '-r', '-1', zip, 'timeline.xml', 'captions.srt', 'READ ME.txt', 'media', 'brand'], { cwd: out });
  // The version is in the name, so a later version never replaces one the editor is using.
  const files = [{ from: path.join(out, c.final), name: `${slug(c.title)}-v${job.revision}.mp4` }, { from: zip, name: `${slug(c.title)}-premiere-v${job.revision}.zip` }];
  await log(`Saving ${(files.reduce((n, f) => n + fs.statSync(f.from).size, 0) / 1e6).toFixed(0)} MB to Google Drive.`);
  const saved = await saveToDrive(files, { client: job.client.name, title: c.title }, reels);
  fs.rmSync(zip, { force: true }); // everything in it is still in the version's folder
  // The versions that were sent back, and working files: a later change makes them again from the footage.
  for (const d of fs.readdirSync(dir)) if (/^version-\d+$/.test(d) && d !== `version-${job.revision}`) fs.rmSync(path.join(dir, d), { recursive: true, force: true });
  fs.rmSync(path.join(dir, 'work'), { recursive: true, force: true });
  return saved;
}

/** One file to the website, in pieces small enough for the signed channel. */
async function send(job, file, name) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const buf = Buffer.alloc(PIECE);
    for (let offset = 0; offset < size; offset += PIECE) {
      const n = fs.readSync(fd, buf, 0, PIECE, offset);
      const r = await hook('video_edit_file', { edit_id: job.edit_id, worker_id: WORKER, name, offset, data: buf.subarray(0, n).toString('base64') });
      if (r.success === false) throw new Error(`The website refused ${name}: ${r.summary || r.message}`);
    }
  } finally { fs.closeSync(fd); }
}

async function work(job) {
  const log = async (line) => {
    console.log(`[video-worker] #${job.edit_id} ${line}`);
    try { await hook('video_edit_log', { edit_id: job.edit_id, worker_id: WORKER, log: line }); } catch { /* a lost log line must not stop the video */ }
  };
  const started = Date.now();
  // Still alive: a long grade or render says nothing for a while, and silence counts as dead.
  const alive = setInterval(() => log(`Still working (${Math.round((Date.now() - started) / MIN)} min).`), 20 * MIN);
  try {
    if (!/^[a-z0-9-]+$/.test(job.brand || '') || !fs.existsSync(path.join(BRANDS, job.brand, 'brand.json'))) throw new Error(`The brand look "${job.brand}" is not on the Mac. Run git pull there.`);
    const brand = read(path.join(BRANDS, job.brand, 'brand.json'));
    const dir = path.join(VIDEOS, `${job.edit_id}-${slug(job.title)}`);
    fs.mkdirSync(dir, { recursive: true });
    const report = { edit_id: job.edit_id, worker_id: WORKER, mac_folder: dir };
    const r = job.step === 'export'
      ? await hook('finish_video_export', { ...report, files: await exportVideo(job, brand, dir, log) })
      : await hook('submit_video_cut', { ...report, result: await cut(job, brand, dir, log) });
    if (r.success === false) throw new Error(r.summary || 'The website refused the result');
    await log(`Done in ${Math.round((Date.now() - started) / MIN)} min.`);
  } catch (err) {
    console.error(`[video-worker] #${job.edit_id} failed:`, err);
    await hook('fail_video_edit', { edit_id: job.edit_id, worker_id: WORKER, error: err.message });
  } finally { clearInterval(alive); }
}

/** Cutting takes most of the Mac, so it waits for the night. */
function isNight(now = new Date()) {
  const ist = new Date(now.getTime() + 330 * MIN);
  const m = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return m >= 30 && m < 330;
}

for (;;) {
  const r = await hook('claim_video_edit', { worker_id: WORKER, exports_only: !isNight() && !process.argv.includes('--now') });
  const job = r.data?.job;
  if (!job) { console.log('[video-worker] Nothing waiting.'); break; }
  await work(job);
}
if (await closeDrive()) console.log('[video-worker] Closed Google Drive.');
