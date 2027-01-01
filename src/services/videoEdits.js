/**
 * Video Monitor: approved scripts cut into reels overnight, approved in the
 * morning, then exported for Instagram and for Premiere Pro.
 *
 * Staff attach footage to a script; the Mac (scripts/video_worker.mjs) claims
 * the job over the signed webhook, cuts it to the script, and sends back a small
 * preview and one picture per scene. Approving deletes those from the website and
 * queues the export; the finished files stay here for KEEP_DAYS so the editor can
 * download them, and on the Mac for good. Footage never touches the website.
 *
 * ready -> queued -> running -> review -> approved -> exporting -> done
 *                      ^-- changes asked --'         (failed from either step)
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import db from '../../database.js';
import { getMode } from './automationMode.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const FILES_DIR = process.env.VIDEO_FILES_DIR || path.join(ROOT, 'data', 'video-edits');
const BRANDS_DIR = path.join(ROOT, 'video-brands');

/** One video takes the Mac most of an hour, and blogs and SEO share the night. */
export const PER_NIGHT = 1;
/** Finished files leave the website after this long; the Mac keeps them. */
export const KEEP_DAYS = 7;
/** Silent this long (the worker logs every step), a job is dead. The longest step is drawing the captions. */
export const STALE_MINUTES = 90;
/** The database shares this disk: videos never take the last of it. */
export const MIN_FREE_BYTES = 800 * 1024 ** 2;
const MAX_LOG_CHARS = 8000;
const MAX_FILE_BYTES = 1024 ** 3;
const FILE_NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/i;
/** A script is ready to edit once the client has approved it. */
const APPROVED = ['Client Approved', 'Posted'];

const parse = (s, fallback) => { try { return s == null ? fallback : JSON.parse(s); } catch { return fallback; } };
const clean = (v, max) => { const s = v == null ? '' : String(v).trim(); return s ? s.slice(0, max) : null; };

export const getVideoRow = (id) => db.prepare('SELECT * FROM video_edits WHERE id = ?').get(id);
export const folderOf = (id) => path.join(FILES_DIR, String(Number(id)));

// ------------------------------------------------------------------ files
function removeFiles(id) {
  fs.rmSync(folderOf(id), { recursive: true, force: true });
}

/** Absolute path of a stored file, or null. Names never contain a slash. */
export function filePath(id, name) {
  if (!Number.isInteger(Number(id)) || !FILE_NAME.test(String(name || ''))) return null;
  const p = path.join(folderOf(id), name);
  return fs.existsSync(p) ? p : null;
}

const freeBytes = () => { const s = fs.statfsSync(FILES_DIR); return s.bavail * s.bsize; };

function expire(id) {
  removeFiles(id);
  db.prepare("UPDATE video_edits SET files_json = NULL, files_expire_at = NULL, updated_at = datetime('now') WHERE id = ?").run(id);
}

/** When the disk runs low, the oldest finished downloads go early (the Mac keeps them). False when that isn't enough. */
export function makeRoom(exceptId, free = freeBytes) {
  while (free() < MIN_FREE_BYTES) {
    const old = db.prepare("SELECT id FROM video_edits WHERE files_json IS NOT NULL AND files_expire_at IS NOT NULL AND status = 'done' AND id <> ? ORDER BY files_expire_at LIMIT 1").get(exceptId);
    if (!old) return false;
    expire(old.id);
  }
  return true;
}

/** One piece of a file from the Mac: { edit_id, worker_id, name, offset, data (base64) }. */
export function receiveVideoFile({ edit_id, worker_id, name, offset, data } = {}) {
  const row = getVideoRow(edit_id);
  if (!row || !['running', 'exporting'].includes(row.status)) return { success: false, summary: `Video #${edit_id} is not being worked on` };
  if (row.worker !== worker_id) return { success: false, summary: `Video #${edit_id} belongs to another worker` };
  if (!FILE_NAME.test(String(name || ''))) return { success: false, summary: 'Bad file name' };
  const buf = Buffer.from(String(data || ''), 'base64');
  const at = Number(offset);
  const dest = path.join(folderOf(row.id), name);
  const have = fs.existsSync(dest) ? fs.statSync(dest).size : 0;
  if (at + buf.length > MAX_FILE_BYTES) return { success: false, summary: 'File is too large' };
  // 0 starts the file again. A piece sent twice (its answer got lost) is written in the same place.
  if (!Number.isInteger(at) || at < 0 || at > have) return { success: false, summary: `Expected byte ${have}, got ${offset}` };
  fs.mkdirSync(folderOf(row.id), { recursive: true });
  if (!makeRoom(row.id)) return { success: false, summary: 'The website is out of disk space' };
  const fd = fs.openSync(dest, at === 0 ? 'w' : 'r+');
  try { fs.writeSync(fd, buf, 0, buf.length, at); } finally { fs.closeSync(fd); }
  db.prepare("UPDATE video_edits SET updated_at = datetime('now') WHERE id = ?").run(row.id);
  return { success: true, summary: `${name}: ${at + buf.length} bytes` };
}

/** Finished files past their week leave the website. */
export function deleteExpiredFiles() {
  const rows = db.prepare("SELECT id FROM video_edits WHERE files_expire_at IS NOT NULL AND files_expire_at < datetime('now') AND status = 'done'").all();
  for (const r of rows) expire(r.id);
  return rows.length;
}

// ------------------------------------------------------------------ brands
/** The looks in video-brands/: [{ key, name }]. */
export function listBrands() {
  if (!fs.existsSync(BRANDS_DIR)) return [];
  return fs.readdirSync(BRANDS_DIR)
    .map((key) => ({ key, brand: parse(fs.existsSync(path.join(BRANDS_DIR, key, 'brand.json')) ? fs.readFileSync(path.join(BRANDS_DIR, key, 'brand.json'), 'utf8') : null, null) }))
    .filter((b) => b.brand)
    .map(({ key, brand }) => ({ key, name: brand.name || key }));
}

export function setBrand(clientId, brand, by) {
  if (!db.prepare('SELECT 1 FROM crm_clients WHERE id = ?').get(clientId)) return { status: 404, error: 'Client not found' };
  if (brand && !listBrands().some((b) => b.key === brand)) return { status: 400, error: 'That brand look does not exist' };
  db.prepare(`
    INSERT INTO video_settings (client_id, brand, updated_by) VALUES (?, ?, ?)
    ON CONFLICT(client_id) DO UPDATE SET brand = excluded.brand, updated_by = excluded.updated_by, updated_at = datetime('now')
  `).run(clientId, brand || null, by || null);
  return { success: true };
}

// ------------------------------------------------------------------ the page
function serialize(r) {
  return {
    script_id: r.script_id, client_id: r.client_id, client_name: r.client_name, title: r.title, month: r.month,
    script_text: r.current_text, reference_video_link: r.reference_video_link, brand: r.brand,
    // The script was edited after this cut was made, so the cut may not match it.
    script_changed: !!r.script_text && r.script_text !== r.current_text,
    edit: r.id ? {
      id: r.id, status: r.status, footage_link: r.footage_link, revision: r.revision,
      change_notes: parse(r.change_notes, []), result: parse(r.result_json, null),
      files: parse(r.files_json, null), files_expire_at: r.files_expire_at, mac_folder: r.mac_folder,
      failed_step: r.failed_step, error: r.error, log: r.log ? r.log.split('\n').filter(Boolean) : [],
      approved_by: r.approved_by, approved_at: r.approved_at, queued_at: r.queued_at, started_at: r.started_at,
      finished_at: r.finished_at, updated_at: r.updated_at,
    } : null,
  };
}

/** Clients a video editor holds a video task for; null means every client. */
export function clientsFor(user) {
  if (user.role !== 'ops_video_editor') return null;
  return db.prepare("SELECT DISTINCT client_id FROM kanban_tasks WHERE assigned_to = ? AND task_type = 'video'").all(user.id).map((r) => r.client_id);
}

/** Every approved reel script of an active marketing client, with its video if one was started. */
export function listVideos(user) {
  failStaleVideos();
  const only = clientsFor(user);
  if (only && !only.length) return [];
  return db.prepare(`
    SELECT v.*, s.id AS script_id, s.client_id, s.title, s.month, s.script_text AS current_text, s.reference_video_link,
           c.name AS client_name, vs.brand
    FROM marketing_scripts s
    JOIN crm_clients c ON c.id = s.client_id AND c.is_active = 1 AND c.client_type = 'marketing'
    LEFT JOIN video_edits v ON v.script_id = s.id
    LEFT JOIN video_settings vs ON vs.client_id = s.client_id
    WHERE COALESCE(s.format, 'reel') != 'long_format'
      AND (v.id IS NOT NULL OR (
        SELECT COALESCE(MAX(t.status), s.status) FROM marketing_content_script_relation r
        JOIN marketing_content_tracker t ON t.id = r.content_id WHERE r.script_id = s.id
      ) = 'Client Approved')
      ${only ? `AND s.client_id IN (${only.map(() => '?').join(',')})` : ''}
    ORDER BY s.month DESC, s.id DESC
    LIMIT 200
  `).all(...(only || [])).map(serialize);
}

export function getVideo(id) {
  const r = db.prepare(`
    SELECT v.*, s.title, s.month, s.script_text AS current_text, s.reference_video_link, c.name AS client_name, vs.brand
    FROM video_edits v JOIN marketing_scripts s ON s.id = v.script_id JOIN crm_clients c ON c.id = v.client_id
    LEFT JOIN video_settings vs ON vs.client_id = v.client_id WHERE v.id = ?
  `).get(id);
  return r ? serialize(r) : null;
}

// ------------------------------------------------------------------ what staff do
const scriptStatus = (id) => db.prepare(`
  SELECT COALESCE(t.status, s.status) AS status FROM marketing_scripts s
  LEFT JOIN marketing_content_script_relation r ON r.script_id = s.id
  LEFT JOIN marketing_content_tracker t ON t.id = r.content_id WHERE s.id = ?
`).get(id)?.status;

/** Attach (or change) a script's footage. An empty link means the files are put on the Mac by hand. */
export function setFootage({ scriptId, link, by }) {
  const script = db.prepare('SELECT id, client_id FROM marketing_scripts WHERE id = ?').get(scriptId);
  if (!script) return { status: 404, error: 'Script not found' };
  const url = clean(link, 500);
  if (url && !/^https:\/\/(drive|docs)\.google\.com\/\S*[-\w]{20,}/.test(url)) return { status: 400, error: 'Paste a Google Drive link to the folder or the clip' };
  const row = db.prepare('SELECT * FROM video_edits WHERE script_id = ?').get(script.id);
  if (!row) {
    if (!APPROVED.includes(scriptStatus(script.id))) return { status: 409, error: 'The client has not approved this script yet' };
    const id = db.prepare('INSERT INTO video_edits (client_id, script_id, footage_link, requested_by) VALUES (?, ?, ?, ?)').run(script.client_id, script.id, url, by || null).lastInsertRowid;
    return { id };
  }
  if (!['ready', 'queued', 'review', 'failed'].includes(row.status)) return { status: 409, error: `This video is ${row.status}; its footage can't change now` };
  db.prepare(`
    UPDATE video_edits SET footage_link = ?, status = CASE WHEN status = 'queued' THEN 'queued' ELSE 'ready' END,
      error = NULL, failed_step = NULL, updated_at = datetime('now') WHERE id = ?
  `).run(url, row.id);
  return { id: row.id };
}

/** Queue one video now: a first cut, a cut again, or a failed export again. */
export function queueVideo(id) {
  const row = getVideoRow(id);
  if (!row) return { status: 404, error: 'Video not found' };
  if (!['ready', 'failed'].includes(row.status)) return { status: 409, error: `This video is already ${row.status}` };
  if (!db.prepare('SELECT brand FROM video_settings WHERE client_id = ?').get(row.client_id)?.brand) return { status: 409, error: 'Pick a brand look for this client first' };
  const status = row.failed_step === 'export' ? 'approved' : 'queued';
  db.prepare("UPDATE video_edits SET status = ?, error = NULL, failed_step = NULL, queued_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(status, id);
  return { status: 200, queued: status };
}

/** Changes asked for: the next cut gets every note so far, so an earlier one isn't undone. */
export function requestChanges(id, note, by) {
  const row = getVideoRow(id);
  if (!row) return { status: 404, error: 'Video not found' };
  const text = clean(note, 2000);
  if (!text) return { status: 400, error: 'Say what should change' };
  // A finished one too: the client may ask for something after it was approved.
  if (!['review', 'done'].includes(row.status)) return { status: 409, error: 'Only a video waiting for approval, or a finished one, can be sent back' };
  const notes = [...parse(row.change_notes, []), { revision: row.revision, note: text, by: by || null, at: new Date().toISOString() }];
  db.prepare("UPDATE video_edits SET status = 'queued', change_notes = ?, queued_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(notes), id);
  return { success: true };
}

/** Approve: the preview and scene pictures leave the website now, and the export is queued. */
export function approveVideo(id, { revision, by } = {}) {
  const row = getVideoRow(id);
  if (!row) return { status: 404, error: 'Video not found' };
  if (row.status !== 'review') return { status: 409, error: 'Only a video waiting for approval can be approved' };
  if (Number(revision) !== row.revision) return { status: 409, error: 'A newer cut is ready. Look at that one first.' };
  const result = parse(row.result_json, {});
  db.prepare(`
    UPDATE video_edits SET status = 'approved', approved_by = ?, approved_at = datetime('now'), queued_at = datetime('now'),
      result_json = ?, updated_at = datetime('now') WHERE id = ?
  `).run(by || null, JSON.stringify({ ...result, preview: null, scenes: (result.scenes || []).map(({ at, text }) => ({ at, text })) }), id);
  removeFiles(id);
  return { success: true };
}

// ------------------------------------------------------------------ the night and the Mac
/** 02:00 IST, Auto only: queue the videos that have waited longest. Changes asked for were queued already and count. */
export function queueVideoNight() {
  deleteExpiredFiles();
  failStaleVideos();
  if (getMode('video') !== 'auto') return { queued: 0, reason: 'video is on Manual' };
  const busy = db.prepare("SELECT COUNT(*) AS n FROM video_edits WHERE status IN ('queued', 'running')").get().n;
  if (busy >= PER_NIGHT) return { queued: 0, reason: `${busy} already queued` };
  const rows = db.prepare(`
    SELECT v.id FROM video_edits v JOIN video_settings vs ON vs.client_id = v.client_id AND vs.brand IS NOT NULL
    JOIN crm_clients c ON c.id = v.client_id AND c.is_active = 1
    WHERE v.status = 'ready' ORDER BY v.created_at, v.id LIMIT ?
  `).all(PER_NIGHT - busy);
  for (const r of rows) queueVideo(r.id);
  return { queued: rows.length, reason: rows.length ? null : 'no video has footage waiting' };
}

export function failStaleVideos() {
  return db.prepare(`
    UPDATE video_edits SET failed_step = CASE status WHEN 'exporting' THEN 'export' ELSE 'cut' END, status = 'failed',
      error = 'The Mac stopped before finishing. Try again.', finished_at = datetime('now'), updated_at = datetime('now')
    WHERE status IN ('running', 'exporting') AND updated_at < datetime('now', ?)
  `).run(`-${STALE_MINUTES} minutes`).changes;
}

/** The next job for the Mac. Exports first: they are short and someone is waiting. */
export function claimVideo(workerId) {
  failStaleVideos();
  const claim = db.transaction(() => {
    const row = db.prepare("SELECT * FROM video_edits WHERE status IN ('approved', 'queued') ORDER BY status = 'queued', queued_at, id LIMIT 1").get();
    if (!row) return null;
    const step = row.status === 'approved' ? 'export' : 'cut';
    const script = db.prepare('SELECT title, script_text FROM marketing_scripts WHERE id = ?').get(row.script_id);
    const text = step === 'cut' ? script.script_text : row.script_text;
    db.prepare(`
      UPDATE video_edits SET status = ?, worker = ?, script_text = ?, log = NULL, error = NULL,
        started_at = datetime('now'), finished_at = NULL, updated_at = datetime('now') WHERE id = ?
    `).run(step === 'cut' ? 'running' : 'exporting', workerId, text, row.id);
    // A new cut replaces the old preview; an export that failed halfway starts clean.
    removeFiles(row.id);
    return {
      edit_id: row.id, step, title: script.title, script_text: text, footage_link: row.footage_link, revision: row.revision + (step === 'cut' ? 1 : 0),
      change_notes: parse(row.change_notes, []),
      client: db.prepare('SELECT id, name FROM crm_clients WHERE id = ?').get(row.client_id),
      brand: db.prepare('SELECT brand FROM video_settings WHERE client_id = ?').get(row.client_id)?.brand || null,
    };
  });
  return claim.immediate();
}

const working = (p) => {
  const row = getVideoRow(p?.edit_id);
  return row && ['running', 'exporting'].includes(row.status) && row.worker === p.worker_id ? row : null;
};
const notWorking = (p) => ({ success: false, summary: `Video #${p?.edit_id} is not being worked on by ${p?.worker_id}` });

export function appendVideoLog(p) {
  const row = working(p);
  if (!row) return notWorking(p);
  const time = new Date(Date.now() + 330 * 60000).toISOString().slice(11, 16);
  const log = `${row.log ? `${row.log}\n` : ''}${time} ${String(p.log || '').slice(0, 500)}`.slice(-MAX_LOG_CHARS);
  db.prepare("UPDATE video_edits SET log = ?, updated_at = datetime('now') WHERE id = ?").run(log, row.id);
  return { success: true, summary: 'Logged' };
}

/** A cut is ready to look at: { duration, preview, scenes: [{ file, at, text }], warnings, notes, mac_folder }. */
export function submitVideoCut(p) {
  const row = working(p);
  if (!row || row.status !== 'running') return notWorking(p);
  const r = p.result || {};
  const missing = [r.preview, ...(r.scenes || []).map((s) => s.file)].filter((f) => !filePath(row.id, f));
  if (!r.preview || !r.scenes?.length || missing.length) return { success: false, summary: `Files missing on the website: ${missing.join(', ') || 'preview or scenes'}` };
  db.prepare(`
    UPDATE video_edits SET status = 'review', revision = revision + 1, result_json = ?, mac_folder = ?,
      finished_at = datetime('now'), updated_at = datetime('now') WHERE id = ?
  `).run(JSON.stringify(r), clean(p.mac_folder, 500), row.id);
  return { success: true, summary: `Video #${row.id} is waiting for approval` };
}

/** The final files are on the website: { files: [name], mac_folder }. */
export function finishVideoExport(p) {
  const row = working(p);
  if (!row || row.status !== 'exporting') return notWorking(p);
  const names = Array.isArray(p.files) ? p.files : [];
  if (!names.length || names.some((n) => !filePath(row.id, n))) return { success: false, summary: 'Final files missing on the website' };
  const files = names.map((name) => ({ name, bytes: fs.statSync(filePath(row.id, name)).size }));
  db.prepare(`
    UPDATE video_edits SET status = 'done', files_json = ?, files_expire_at = datetime('now', ?), mac_folder = ?,
      finished_at = datetime('now'), updated_at = datetime('now') WHERE id = ?
  `).run(JSON.stringify(files), `+${KEEP_DAYS} days`, clean(p.mac_folder, 500), row.id);
  return { success: true, summary: `Video #${row.id} is finished` };
}

export function failVideo(p) {
  const row = working(p);
  if (!row) return notWorking(p);
  removeFiles(row.id);
  db.prepare(`
    UPDATE video_edits SET status = 'failed', failed_step = ?, error = ?, finished_at = datetime('now'), updated_at = datetime('now') WHERE id = ?
  `).run(row.status === 'exporting' ? 'export' : 'cut', clean(p.error, 1000) || 'Unknown error', row.id);
  return { success: true, summary: `Video #${row.id} marked failed` };
}
