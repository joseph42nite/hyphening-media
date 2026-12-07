/**
 * The video editor reads scripts, read-only, and only for clients they hold a
 * video task for. Every write route stays admin and social media manager.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

process.env.JWT_ACCESS_SECRET ||= 'video-editor-scripts-test-secret';
const { default: db } = await import('../../database.js');
const { default: router } = await import('../routes/marketing.js');

// One transaction, rolled back at the end: the local database is left as it was.
let editor, assigned, unassigned;
beforeAll(() => {
  db.exec('BEGIN');
  editor = Number(db.prepare("INSERT INTO users (email, password_hash, name, role, is_active) VALUES ('ve-scripts@test.localhost', 'x', 'VE test', 'ops_video_editor', 1)").run().lastInsertRowid);
  assigned = Number(db.prepare("INSERT INTO crm_clients (name, client_type) VALUES ('VE assigned', 'marketing')").run().lastInsertRowid);
  unassigned = Number(db.prepare("INSERT INTO crm_clients (name, client_type) VALUES ('VE unassigned', 'marketing')").run().lastInsertRowid);
  db.prepare("INSERT INTO kanban_tasks (title, client_id, assigned_to, task_type) VALUES ('Cut reel', ?, ?, 'video')").run(assigned, editor);
  for (const c of [assigned, unassigned]) {
    db.prepare("INSERT INTO marketing_scripts (client_id, month, title, script_text) VALUES (?, '2026-12', 'Hook test', 'Line one')").run(c);
  }
});
afterAll(() => db.exec('ROLLBACK'));

// Runs the route's own middleware chain (authorize, then the handler).
function call(method, path, clientId, extraParams = {}) {
  const layer = router.stack.find(l => l.route?.path === path && l.route.methods[method.toLowerCase()]);
  if (!layer) throw new Error(`no route ${method} ${path}`);
  const handlers = layer.route.stack.map(s => s.handle);
  const out = { status: 200, body: null };
  const req = { method, user: { id: editor, role: 'ops_video_editor' }, params: { id: String(clientId), ...extraParams }, query: {}, body: {} };
  const res = { status(s) { out.status = s; return this; }, json(b) { out.body = b; return this; } };
  let i = 0;
  const next = () => { const h = handlers[i++]; if (h) h(req, res, next); };
  next();
  return out;
}

describe('video editor and scripts', () => {
  it('can list scripts for a client they cut videos for', () => {
    const r = call('GET', '/:id/marketing/scripts', assigned);
    expect(r.status).toBe(200);
    expect(r.body.scripts.map(s => s.title)).toContain('Hook test');
  });

  it('cannot list scripts for a client with no video task', () => {
    expect(call('GET', '/:id/marketing/scripts', unassigned).status).toBe(403);
  });

  it('cannot create, edit, delete or change status of a script', () => {
    expect(call('POST', '/:id/marketing/scripts', assigned).status).toBe(403);
    expect(call('PATCH', '/:id/marketing/scripts/:scriptId', assigned, { scriptId: '1' }).status).toBe(403);
    expect(call('DELETE', '/:id/marketing/scripts/:scriptId', assigned, { scriptId: '1' }).status).toBe(403);
    expect(call('PUT', '/:id/marketing/scripts/:scriptId/status', assigned, { scriptId: '1' }).status).toBe(403);
    expect(call('POST', '/:id/marketing/scripts/mark-seen', assigned).status).toBe(403);
  });
});
