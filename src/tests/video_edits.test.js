import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

process.env.VIDEO_FILES_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'video-edits-'));
const { default: db } = await import('../../database.js');
const v = await import('../services/videoEdits.js');
const { default: router } = await import('../routes/videoEdits.js');
const { KNOWN_EVENTS, executeEvent } = await import('../routes/webhooks.js');
const { setMode } = await import('../services/automationMode.js');
const { sectionsFor } = await import('../services/today.js');
const { outstandingCount } = await import('../services/tabNotifications.js');

// One transaction, rolled back at the end: the local database is left as it was.
beforeAll(() => { db.exec('BEGIN'); db.prepare('DELETE FROM video_edits').run(); });
afterAll(() => { db.exec('ROLLBACK'); fs.rmSync(process.env.VIDEO_FILES_DIR, { recursive: true, force: true }); });

const LINK = 'https://drive.google.com/drive/folders/1KqxmKUh2s7kvJCVGIpF5jzJ1YgowExac';
const admin = { id: 1, role: 'admin' };
const W = 'mac';
const newClient = () => db.prepare("INSERT INTO crm_clients (name, client_type, is_active) VALUES (?, 'marketing', 1)").run(`Video client ${Math.random()}`).lastInsertRowid;
const newScript = (clientId, status = 'Client Approved', format = 'reel') => db.prepare(`
  INSERT INTO marketing_scripts (client_id, month, title, script_text, format, status) VALUES (?, '2027-01', 'Acne', 'This is adult acne.', ?, ?)
`).run(clientId, format, status).lastInsertRowid;
const ready = (clientId = newClient()) => {
  v.setBrand(clientId, 'dr-divya', 'jo');
  return v.setFootage({ scriptId: newScript(clientId), link: LINK, by: 'jo' }).id;
};
const send = (edit_id, name, text, worker_id = W, offset = 0) => v.receiveVideoFile({ edit_id, worker_id, name, offset, data: Buffer.from(text).toString('base64') });
const status = (id) => v.getVideoRow(id).status;
/** Claim jobs until this one comes up. */
const claim = (id) => { let j; do { j = v.claimVideo(W); } while (j && j.edit_id !== id); return j; };
const cut = (id) => {
  const job = claim(id);
  send(id, 'preview.mp4', 'video');
  send(id, 'scene-1.jpg', 'pic');
  return { job, res: v.submitVideoCut({ edit_id: id, worker_id: W, mac_folder: '/x', result: { duration: 12, preview: 'preview.mp4', scenes: [{ file: 'scene-1.jpg', at: 1, text: 'This is adult acne.' }] } }) };
};

describe('access', () => {
  it('needs a login, and only an admin may approve or pick a brand', () => {
    expect(router.stack.map((l) => l.name)).toContain('authenticate');
    const guard = (p) => router.stack.find((l) => l.route?.path === p).route.stack[0].handle;
    const allowed = (p, role) => { let ok = false; guard(p)({ user: { role } }, { status: () => ({ json: () => {} }) }, () => { ok = true; }); return ok; };
    for (const p of ['/:id/approve', '/brand']) {
      expect(allowed(p, 'admin')).toBe(true);
      expect(allowed(p, 'ops_social_media_manager')).toBe(false);
    }
    expect(allowed('/:id/run', 'ops_video_editor')).toBe(false);
    expect(allowed('/:id/files/:name', 'ops_video_editor')).toBe(true);
    expect(allowed('/', 'api_readonly')).toBe(false);
  });

  it("shows a video editor only clients they have a video task for", () => {
    const mine = newClient(); const other = newClient();
    const a = newScript(mine); const b = newScript(other);
    const uid = db.prepare("INSERT INTO users (email, name, role, password_hash) VALUES (?, 'Ed', 'ops_video_editor', 'x')").run(`ed${Math.random()}@test`).lastInsertRowid;
    const user = { id: uid, role: 'ops_video_editor' };
    expect(v.listVideos(user)).toEqual([]);
    db.prepare("INSERT INTO kanban_tasks (client_id, title, task_type, assigned_to) VALUES (?, 'Edit', 'video', ?)").run(mine, uid);
    const ids = v.listVideos(user).map((x) => x.script_id);
    expect(ids).toContain(a);
    expect(ids).not.toContain(b);
  });
});

describe('which scripts are listed', () => {
  it('approved reels only', () => {
    const c = newClient();
    const yes = newScript(c);
    const no = [newScript(c, 'Draft'), newScript(c, 'Posted'), newScript(c, 'Client Approved', 'long_format')];
    const ids = v.listVideos(admin).map((x) => x.script_id);
    expect(ids).toContain(yes);
    for (const n of no) expect(ids).not.toContain(n);
  });

  it('takes footage only for an approved script, and only a Drive link', () => {
    const c = newClient();
    expect(v.setFootage({ scriptId: newScript(c, 'Draft'), link: LINK }).status).toBe(409);
    expect(v.setFootage({ scriptId: newScript(c), link: 'https://evil.example/drive.google.com/abcdefghijklmnopqrstuvwxyz' }).status).toBe(400);
    expect(v.setFootage({ scriptId: newScript(c), link: '' }).id).toBeTruthy();
  });
});

describe('from footage to finished files', () => {
  let id;
  it('will not run without a brand look', () => {
    const r = v.setFootage({ scriptId: newScript(newClient()), link: LINK });
    expect(v.queueVideo(r.id).error).toMatch(/brand/);
  });

  it('cuts, and waits for approval', () => {
    id = ready();
    expect(v.queueVideo(id).queued).toBe('queued');
    expect(v.queueVideo(id).status).toBe(409);
    const { job, res } = cut(id);
    expect(job).toMatchObject({ step: 'cut', revision: 1, brand: 'dr-divya', footage_link: LINK, script_text: 'This is adult acne.' });
    expect(res.success).toBe(true);
    expect(status(id)).toBe('review');
    expect(outstandingCount('videos')).toBeGreaterThan(0);
    expect(sectionsFor('admin')).toContain('videos_review');
    expect(sectionsFor('ops_social_media_manager')).not.toContain('videos_review');
  });

  it('refuses a cut whose pictures never arrived', () => {
    const other = ready();
    v.queueVideo(other);
    claim(other);
    expect(v.submitVideoCut({ edit_id: other, worker_id: W, result: { preview: 'preview.mp4', scenes: [{ file: 'scene-1.jpg' }] } }).success).toBe(false);
    expect(status(other)).toBe('running');
    v.failVideo({ edit_id: other, worker_id: W, error: 'no' });
  });

  it('sends every note so far with the next cut, and removes the old preview', () => {
    expect(v.requestChanges(id, '  ').status).toBe(400);
    v.requestChanges(id, 'Drop the second line', 'jo');
    expect(cut(id).job.change_notes.map((n) => n.note)).toEqual(['Drop the second line']);
    v.requestChanges(id, 'Captions lower', 'jo');
    const job = claim(id);
    expect(job.revision).toBe(3);
    expect(job.change_notes).toHaveLength(2);
    expect(v.filePath(id, 'preview.mp4')).toBeNull();
    send(id, 'preview.mp4', 'v'); send(id, 'scene-1.jpg', 'p');
    v.submitVideoCut({ edit_id: id, worker_id: W, result: { preview: 'preview.mp4', scenes: [{ file: 'scene-1.jpg', at: 1, text: 'x' }] } });
  });

  it('approving the version you saw deletes its pictures at once', () => {
    expect(v.approveVideo(id, { revision: 2 }).status).toBe(409);
    expect(v.filePath(id, 'scene-1.jpg')).toBeTruthy();
    expect(v.approveVideo(id, { revision: 3, by: 'jo' }).success).toBe(true);
    expect(fs.existsSync(v.folderOf(id))).toBe(false);
    expect(v.getVideo(id).edit.result.scenes[0].file).toBeUndefined();
  });

  it('exports before new cuts, and a failed export is not cut again', () => {
    const waiting = ready();
    v.queueVideo(waiting);
    let job = v.claimVideo(W);
    expect(job).toMatchObject({ edit_id: id, step: 'export', revision: 3 });
    v.failVideo({ edit_id: id, worker_id: W, error: 'disk full' });
    expect(v.getVideoRow(id)).toMatchObject({ status: 'failed', failed_step: 'export' });
    expect(v.queueVideo(id).queued).toBe('approved');
    job = claim(id);
    expect(job.step).toBe('export');
    expect(v.finishVideoExport({ edit_id: id, worker_id: W, files: ['a.zip'] }).success).toBe(false);
    send(id, 'a.zip', 'zip');
    expect(v.finishVideoExport({ edit_id: id, worker_id: W, files: ['a.zip'] }).success).toBe(true);
    expect(v.getVideo(id).edit.files).toEqual([{ name: 'a.zip', bytes: 3 }]);
  });

  it('deletes finished files after their week', () => {
    expect(v.deleteExpiredFiles()).toBe(0);
    db.prepare("UPDATE video_edits SET files_expire_at = datetime('now', '-1 minute') WHERE id = ?").run(id);
    expect(v.deleteExpiredFiles()).toBe(1);
    expect(fs.existsSync(v.folderOf(id))).toBe(false);
    expect(v.getVideo(id).edit.files).toBeNull();
  });
});

describe('files from the Mac', () => {
  it('joins pieces, accepts one sent twice, refuses gaps, strangers and paths', () => {
    const id = ready();
    v.queueVideo(id);
    claim(id);
    expect(send(id, 'f.zip', 'abc').success).toBe(true);
    expect(send(id, 'f.zip', 'def', W, 3).success).toBe(true);
    expect(send(id, 'f.zip', 'def', W, 3).success).toBe(true);
    expect(fs.readFileSync(v.filePath(id, 'f.zip'), 'utf8')).toBe('abcdef');
    expect(send(id, 'f.zip', 'x', W, 9).success).toBe(false);
    expect(send(id, 'f.zip', 'x', 'someone-else').success).toBe(false);
    for (const bad of ['../x', 'a/b', '.env', '']) expect(send(id, bad, 'x').success).toBe(false);
    expect(v.filePath(id, '../../ops_dashboard.db')).toBeNull();
    v.failVideo({ edit_id: id, worker_id: W, error: 'x' });
    expect(send(id, 'f.zip', 'x').success).toBe(false);
  });

  it('marks a job the Mac stopped talking about as failed', () => {
    const id = ready();
    v.queueVideo(id);
    claim(id);
    db.prepare("UPDATE video_edits SET updated_at = datetime('now', '-91 minutes') WHERE id = ?").run(id);
    v.failStaleVideos();
    expect(v.getVideoRow(id)).toMatchObject({ status: 'failed', failed_step: 'cut' });
  });
});

it('gives up the oldest downloads when the disk runs low, never the one being sent', () => {
  db.prepare('DELETE FROM video_edits').run();
  const done = (days) => { const id = ready(); db.prepare("UPDATE video_edits SET status = 'done', files_json = '[]', files_expire_at = datetime('now', ?) WHERE id = ?").run(`+${days} days`, id); return id; };
  const newer = done(6); const older = done(1); const sending = done(0);
  const answers = [0, v.MIN_FREE_BYTES];
  expect(v.makeRoom(sending, () => answers.shift())).toBe(true);
  expect(v.getVideoRow(older).files_json).toBe(null);
  expect(v.getVideoRow(newer).files_json).toBe('[]');
  expect(v.makeRoom(sending, () => 0)).toBe(false);
  expect(v.getVideoRow(sending).files_json).toBe('[]');
});

describe('the night', () => {
  it('queues one on Auto, none on Manual', () => {
    db.prepare('DELETE FROM video_edits').run();
    ready(); ready();
    setMode('video', 'manual');
    expect(v.queueVideoNight().queued).toBe(0);
    setMode('video', 'auto');
    expect(v.queueVideoNight().queued).toBe(1);
    expect(v.queueVideoNight().queued).toBe(0);
  });
});

it('the signed events reach the service', () => {
  for (const e of ['claim_video_edit', 'video_edit_file', 'video_edit_log', 'submit_video_cut', 'finish_video_export', 'fail_video_edit']) expect(KNOWN_EVENTS).toContain(e);
  const job = executeEvent('claim_video_edit', { worker_id: W }).data.job;
  expect(job.step).toBe('cut');
  expect(executeEvent('video_edit_log', { edit_id: job.edit_id, worker_id: W, log: 'hello' }).success).toBe(true);
  expect(v.getVideo(job.edit_id).edit.log[0]).toMatch(/hello$/);
});
