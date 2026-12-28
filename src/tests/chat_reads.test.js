import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import fs from 'fs';

process.env.JWT_ACCESS_SECRET ||= 'chat-reads-test-secret'; // tests don't load .env
// The routes import broadcastEvent from server.js, which would start the real server.
vi.mock('../../server.js', () => ({ broadcastEvent: () => {} }));

const { default: db } = await import('../../database.js');
const { default: clientsRouter } = await import('../routes/clients.js');

let server;
let base;
beforeAll(async () => {
  const app = express();
  app.use(express.json(), cookieParser());
  app.use('/api/clients', clientsRouter);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}/api/clients`;
});
afterAll(() => { server?.closeAllConnections(); server?.close(); });

// Each test rolls back, so the local database is left as it was.
let me, other, parent, brand;
beforeEach(() => {
  db.exec('BEGIN');
  [me, other] = [user('admin'), user('admin')];
  parent = client();
  brand = client(parent);
});
afterEach(() => db.exec('ROLLBACK'));

const user = (role, createdAt = '2026-01-01 00:00:00') => {
  const id = Number(db.prepare("INSERT INTO users (email, password_hash, name, role, is_active, created_at) VALUES (?, 'x', 'Test', ?, 1, ?)")
    .run(`${Math.random()}@test.localhost`, role, createdAt).lastInsertRowid);
  return { id, cookie: `access_token=${jwt.sign({ userId: id }, process.env.JWT_ACCESS_SECRET, { expiresIn: '5m' })}` };
};
const client = (parentId = null) => Number(db.prepare('INSERT INTO crm_clients (name, parent_id) VALUES (?, ?)').run('Chat reads', parentId).lastInsertRowid);
const say = (clientId, who, at = '2026-06-01 00:00:00') => Number(db.prepare("INSERT INTO internal_chat_messages (client_id, sender_id, sender_name, message, created_at) VALUES (?, ?, 'Test', 'hi', ?)")
  .run(clientId, who.id, at).lastInsertRowid);
const unread = async (who = me, chat = parent) => {
  const res = await fetch(`${base}/chats/unread`, { headers: { Cookie: who.cookie } });
  return (await res.json()).unread[chat] || 0;
};
const read = (lastId, chat = parent, who = me) => fetch(`${base}/${chat}/chats/read`, {
  method: 'POST', headers: { Cookie: who.cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ last_id: lastId }),
});

describe('unread chats', () => {
  it("counts other people's messages across the client and its brands", async () => {
    say(parent, other); say(brand, other); say(parent, me);
    expect([await unread(), await unread(other)]).toEqual([2, 1]);
  });

  it('clears for the reader only, then counts what comes next', async () => {
    const third = user('admin');
    const last = say(brand, other);
    const res = await read(last, brand); // a brand marks its parent's chat
    expect((await res.json()).unread[parent]).toBeUndefined();
    expect(await unread(third)).toBe(1);
    say(parent, other);
    expect(await unread()).toBe(1);
  });

  it('never moves a mark back, nor past the messages that exist', async () => {
    const [first, second] = [say(parent, other), say(parent, other)];
    await read(second); await read(first);
    expect(await unread()).toBe(0);
    await read(second + 1000);
    say(parent, other);
    expect(await unread()).toBe(1);
  });

  it('starts a new login from the day it was created', async () => {
    const late = user('admin', '2026-07-01 00:00:00');
    say(parent, other); say(parent, other, '2026-08-01 00:00:00');
    expect(await unread(late)).toBe(1);
  });

  it('shows an editor only chats they have video work in', async () => {
    const editor = user('ops_video_editor');
    say(parent, other);
    expect(await unread(editor)).toBe(0);
    db.prepare("INSERT INTO kanban_tasks (client_id, title, task_type, assigned_to, created_by) VALUES (?, 'T', 'video', ?, ?)").run(brand, editor.id, editor.id);
    expect(await unread(editor)).toBe(1);
  });

  it('refuses a bad message id or client', async () => {
    for (const bad of [0, -1, 1.5, '5', null]) expect((await read(bad)).status).toBe(400);
    expect((await read(1, 99999999)).status).toBe(404);
  });

  it('treats everything sent before the feature existed as read', async () => {
    say(parent, other); say(brand, other);
    db.exec(fs.readFileSync(new URL('../migrations/163_chat_reads.sql', import.meta.url), 'utf8'));
    expect(await unread()).toBe(0);
  });
});
