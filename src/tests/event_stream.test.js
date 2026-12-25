import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';

// Tests don't load .env.
process.env.JWT_ACCESS_SECRET ||= 'event-stream-test-secret';
// The routes import broadcastEvent from server.js, which would start the real server.
vi.mock('../../server.js', async () => ({ broadcastEvent: (await import('../services/eventStream.js')).broadcastEvent }));

const { default: db } = await import('../../database.js');
const { default: portalRouter } = await import('../routes/portal.js');
const { staffEvents, broadcastEvent, recheckConnections } = await import('../services/eventStream.js');

let server;
let base;
const open = [];

// One transaction rolled back at the end, so the local database is left as it was.
beforeAll(async () => {
  db.exec('BEGIN');
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.get('/api/events', ...staffEvents);
  app.use('/api/portal', portalRouter);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
afterEach(() => { for (const s of open.splice(0)) s.abort(); });
afterAll(() => { server?.closeAllConnections(); server?.close(); db.exec('ROLLBACK'); });

const unique = () => Math.random().toString(36).slice(2);

function staff(role) {
  const id = Number(db.prepare("INSERT INTO users (email, password_hash, name, role, is_active) VALUES (?, 'x', ?, ?, 1)")
    .run(`${unique()}@test.localhost`, `Test ${role}`, role).lastInsertRowid);
  return { id, cookie: `access_token=${jwt.sign({ userId: id }, process.env.JWT_ACCESS_SECRET, { expiresIn: '5m' })}` };
}

function client({ pin = null, parentId = null } = {}) {
  const token = `events-test-${unique()}`;
  const id = Number(db.prepare('INSERT INTO crm_clients (name, portal_token, portal_enabled, portal_pin, is_active, parent_id) VALUES (?, ?, 1, ?, 1, ?)')
    .run(token, token, pin && bcrypt.hashSync(pin, 4), parentId).lastInsertRowid);
  return { id, token, path: `/api/portal/${token}/events` };
}

const task = (clientId, assignedTo, type = 'video') => Number(db.prepare('INSERT INTO kanban_tasks (client_id, title, task_type, assigned_to, created_by) VALUES (?, ?, ?, ?, ?)')
  .run(clientId, 'Events test', type, assignedTo, assignedTo).lastInsertRowid);

/** Open a stream and collect what arrives: received() -> [[type, data], ...]. */
async function listen(path, cookie) {
  const abort = new AbortController();
  open.push(abort);
  const res = await fetch(base + path, { headers: cookie ? { Cookie: cookie } : {}, signal: abort.signal });
  const stream = { status: res.status, headers: res.headers, text: '', ended: false };
  if (res.status !== 200) return stream;
  (async () => {
    const decoder = new TextDecoder();
    for await (const chunk of res.body) stream.text += decoder.decode(chunk);
    stream.ended = true;
  })().catch(() => {});
  stream.received = () => [...stream.text.matchAll(/^event: (.+)\ndata: (.+)$/gm)].map(m => [m[1], JSON.parse(m[2])]);
  await vi.waitFor(() => expect(stream.text).toContain('connected'));
  return stream;
}

// A ping follows everything already sent, so once it arrives nothing is still on its way.
async function settle(...streams) {
  const pings = (s) => s.text.split('keep-alive ping').length;
  const before = streams.map(pings);
  recheckConnections();
  await vi.waitFor(() => streams.forEach((s, i) => expect(pings(s)).toBeGreaterThan(before[i])));
}
const types = (s) => s.received().map(([type]) => type);

const ALL = ['task_updated', 'content_approved', 'client_feedback', 'script_updated', 'chat_message', 'agent_webhook', 'seo_agent_log', 'ads_agent_status', 'content_posted'];

describe('staff stream', () => {
  it('refuses anonymous, forged and expired logins', async () => {
    const { id } = staff('admin');
    const expired = jwt.sign({ userId: id }, process.env.JWT_ACCESS_SECRET, { expiresIn: -10 });
    expect((await listen('/api/events')).status).toBe(401);
    expect((await listen('/api/events', 'access_token=forged')).status).toBe(401);
    expect((await listen('/api/events', `access_token=${expired}`)).status).toBe(401);
  });

  it('refuses the read-only login', async () => {
    expect((await listen('/api/events', staff('api_readonly').cookie)).status).toBe(403);
  });

  it('sends admins and social media managers everything, contents included', async () => {
    const streams = await Promise.all(['super_admin', 'admin', 'ops_social_media_manager'].map(r => listen('/api/events', staff(r).cookie)));
    for (const type of ALL) broadcastEvent(type, { client_id: 1, message: 'hello' });
    await settle(...streams);
    for (const s of streams) {
      expect(types(s)).toEqual(ALL);
      expect(s.received()[0][1]).toEqual({ client_id: 1, message: 'hello' });
    }
    expect(streams[0].headers.get('cache-control')).toContain('no-transform');
  });

  it('sends cinematographers script updates only', async () => {
    const s = await listen('/api/events', staff('cinematographer').cookie);
    for (const type of ALL) broadcastEvent(type, { client_id: 1 });
    await settle(s);
    expect(types(s)).toEqual(['script_updated']);
  });

  it('sends video editors their own video tasks and the chats they can open', async () => {
    const editor = staff('ops_video_editor');
    const other = staff('ops_video_editor');
    const parent = client();
    const child = client({ parentId: parent.id });
    const stranger = client();
    task(child.id, editor.id);
    task(stranger.id, editor.id, 'other');
    task(stranger.id, other.id);

    const s = await listen('/api/events', editor.cookie);
    for (const c of [parent, child, stranger]) broadcastEvent('chat_message', { client_id: c.id, message: { message: 'hi' } });
    broadcastEvent('task_updated', { id: 1, assigned_to: editor.id, task_type: 'video' });
    broadcastEvent('task_updated', { id: 2, assigned_to: editor.id, task_type: 'post' });
    broadcastEvent('task_updated', { id: 3, assigned_to: other.id, task_type: 'video' });
    await settle(s);
    expect(s.received().map(([type, d]) => [type, d.client_id ?? d.id]))
      .toEqual([['chat_message', parent.id], ['chat_message', child.id], ['task_updated', 1]]);
  });

  it('closes when the person is deactivated or changes role', async () => {
    const [gone, moved, stays] = [staff('admin'), staff('admin'), staff('admin')];
    const [a, b, c] = await Promise.all([gone, moved, stays].map(u => listen('/api/events', u.cookie)));
    db.prepare('UPDATE users SET is_active = 0 WHERE id = ?').run(gone.id);
    db.prepare("UPDATE users SET role = 'cinematographer' WHERE id = ?").run(moved.id);
    await settle(c);
    await vi.waitFor(() => expect([a.ended, b.ended]).toEqual([true, true]));
    expect(c.ended).toBe(false);
  });
});

describe('portal stream', () => {
  it('sends only that client\'s events, only the four types, with no contents', async () => {
    const [a, b] = [client(), client()];
    const [sa, sb] = await Promise.all([listen(a.path), listen(b.path)]);
    for (const type of ALL) broadcastEvent(type, { client_id: a.id, title: 'SECRET', message: 'SECRET' });
    broadcastEvent('task_updated', { client_id: null, title: 'SECRET' });
    broadcastEvent('task_updated', { title: 'SECRET' });
    broadcastEvent('script_updated', { client_id: String(b.id) });
    await settle(sa, sb);
    expect(sa.received()).toEqual(ALL.slice(0, 4).map(type => [type, {}]));
    expect(sb.received()).toEqual([['script_updated', {}]]);
    expect(sa.text + sb.text).not.toContain('SECRET');
  });

  it('refuses an unknown link, and a missing or wrong PIN cookie', async () => {
    const [a, b] = [client({ pin: '4821' }), client({ pin: '4821' })];
    const verify = async (c) => (await fetch(`${base}/api/portal/${c.token}/verify-pin`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '4821' }),
    })).headers.get('set-cookie').split(';')[0];
    const good = await verify(a);
    const value = good.split('=')[1];

    expect((await listen('/api/portal/no-such-portal/events')).status).toBe(404);
    expect((await listen(a.path)).status).toBe(401);
    expect((await listen(a.path, `portal_pin_${a.token}=verified`)).status).toBe(401);
    expect((await listen(b.path, `portal_pin_${b.token}=${value}`)).status).toBe(401);
    expect((await listen(a.path, good)).status).toBe(200);
  });

  it('closes when the PIN changes, one is added, or the portal is switched off', async () => {
    const [pinAdded, off, stays] = [client(), client(), client()];
    const [a, b, c] = await Promise.all([pinAdded, off, stays].map(x => listen(x.path)));
    db.prepare('UPDATE crm_clients SET portal_pin = ? WHERE id = ?').run(bcrypt.hashSync('1111', 4), pinAdded.id);
    db.prepare('UPDATE crm_clients SET portal_enabled = 0 WHERE id = ?').run(off.id);
    await settle(c);
    await vi.waitFor(() => expect([a.ended, b.ended]).toEqual([true, true]));
    expect(c.ended).toBe(false);
  });

  it('a change request reaches the client\'s portal and the editor whose task it was', async () => {
    const editor = staff('ops_video_editor');
    const [a, b] = [client(), client()];
    const contentId = db.prepare("INSERT INTO marketing_content_tracker (client_id, title, status, kanban_task_id) VALUES (?, 'Reel', 'Pending Client Approval', ?)")
      .run(a.id, task(a.id, editor.id)).lastInsertRowid;
    const [sa, sb, se] = await Promise.all([listen(a.path), listen(b.path), listen('/api/events', editor.cookie)]);

    const res = await fetch(`${base}/api/portal/${a.token}/content-plan/${contentId}/reject`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ comment: 'Shorter please' }),
    });
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(types(sa)).toEqual(['client_feedback', 'task_updated']));
    await settle(sb, se);
    expect(sb.received()).toEqual([]);
    expect(sa.text).not.toContain('Shorter please');
    expect(se.received().find(([type]) => type === 'task_updated')[1]).toMatchObject({ client_id: a.id, title: 'Reel', assigned_to: editor.id });
  });
});
