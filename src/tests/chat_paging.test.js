import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';

process.env.JWT_ACCESS_SECRET ||= 'chat-paging-test-secret'; // tests don't load .env
// The routes import broadcastEvent from server.js, which would start the real server.
vi.mock('../../server.js', () => ({ broadcastEvent: () => {} }));

const { default: db } = await import('../../database.js');
const { default: clientsRouter } = await import('../routes/clients.js');

let server;
let base;
let parent;
let brand;
let ids;
let admin;

const user = (role) => {
  const id = Number(db.prepare("INSERT INTO users (email, password_hash, name, role, is_active) VALUES (?, 'x', 'Test', ?, 1)")
    .run(`${Math.random()}@test.localhost`, role).lastInsertRowid);
  return { id, cookie: `access_token=${jwt.sign({ userId: id }, process.env.JWT_ACCESS_SECRET, { expiresIn: '5m' })}` };
};
const get = async (query = '', who = admin, client = parent) => {
  const res = await fetch(`${base}/api/clients/${client}/chats${query}`, { headers: { Cookie: who.cookie } });
  const data = await res.json();
  return { status: res.status, ids: data.chats?.map(m => ids.indexOf(m.id)), more: data.has_more };
};

// One transaction rolled back at the end, so the local database is left as it was.
beforeAll(async () => {
  db.exec('BEGIN');
  admin = user('admin');
  const client = (parentId) => Number(db.prepare('INSERT INTO crm_clients (name, parent_id) VALUES (?, ?)').run('Chat paging', parentId).lastInsertRowid);
  parent = client(null);
  brand = client(parent);
  const other = client(null);
  const say = (clientId) => Number(db.prepare("INSERT INTO internal_chat_messages (client_id, sender_id, sender_name, message) VALUES (?, ?, 'Test', 'hi')").run(clientId, admin.id).lastInsertRowid);
  say(other); // older, but another client's
  ids = [parent, brand, parent, brand, parent].map(say);
  const app = express();
  app.use(express.json(), cookieParser());
  app.use('/api/clients', clientsRouter);
  await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => { server?.closeAllConnections(); server?.close(); db.exec('ROLLBACK'); });

describe('GET /api/clients/:id/chats', () => {
  it('sends everything when no limit is given', async () => {
    expect(await get()).toEqual({ status: 200, ids: [0, 1, 2, 3, 4], more: false });
  });

  it('pages back from the newest, across the client and its brands', async () => {
    expect(await get('?limit=2')).toEqual({ status: 200, ids: [3, 4], more: true });
    expect(await get(`?limit=2&before=${ids[3]}`, admin, brand)).toEqual({ status: 200, ids: [1, 2], more: true });
    expect(await get(`?limit=2&before=${ids[1]}`)).toEqual({ status: 200, ids: [0], more: false });
  });

  it('goes back to a quoted message', async () => {
    expect(await get(`?before=${ids[4]}&from=${ids[1]}`)).toEqual({ status: 200, ids: [1, 2, 3], more: true });
  });

  it('refuses a bad number, and an editor with no work for the client', async () => {
    for (const q of ['?limit=0', '?limit=-1', '?before=abc', '?from=1.5', '?limit=1&limit=2']) expect((await get(q)).status).toBe(400);
    expect((await get('?limit=2', user('ops_video_editor'))).status).toBe(403);
  });
});
