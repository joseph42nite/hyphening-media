import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';

// auth.js reads the secret when it loads; tests don't load .env.
process.env.JWT_ACCESS_SECRET ||= 'leads-access-test-secret';

const { default: db } = await import('../../database.js');
const { default: leadsRouter } = await import('../routes/leads.js');

// One transaction rolled back at the end, so the local database is left as it was.
beforeAll(() => db.exec('BEGIN'));
afterAll(() => db.exec('ROLLBACK'));

describe('who reaches /api/leads', () => {
  let server;
  let base;
  const tokens = {};
  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/leads', leadsRouter);
    await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
    base = `http://127.0.0.1:${server.address().port}`;
    for (const role of ['admin', 'ops_social_media_manager', 'ops_video_editor', 'cinematographer']) {
      const id = db.prepare("INSERT INTO users (email, password_hash, name, role, is_active) VALUES (?, 'x', ?, ?, 1)")
        .run(`leads-${role}-${Math.random()}@test.localhost`, `Leads ${role}`, role).lastInsertRowid;
      tokens[role] = jwt.sign({ userId: Number(id) }, process.env.JWT_ACCESS_SECRET, { expiresIn: '5m' });
    }
  });
  afterAll(() => server?.close());

  const as = (role, p, opts = {}) => fetch(`${base}${p}`, {
    ...opts,
    headers: { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), Cookie: `access_token=${tokens[role]}` },
  });

  it('lets admins and the social media manager in', async () => {
    for (const role of ['admin', 'ops_social_media_manager']) {
      expect((await as(role, '/api/leads')).status).toBe(200);
      expect((await as(role, '/api/leads/reminders')).status).toBe(200);
    }
  });

  it('keeps the video editor and cinematographer out, reading and writing', async () => {
    for (const role of ['ops_video_editor', 'cinematographer']) {
      expect((await as(role, '/api/leads')).status).toBe(403);
      expect((await as(role, '/api/leads/reminders')).status).toBe(403);
      expect((await as(role, '/api/leads/industries')).status).toBe(403);
      expect((await as(role, '/api/leads', { method: 'POST', body: JSON.stringify({ client_name: 'Should not save' }) })).status).toBe(403);
    }
    expect(db.prepare("SELECT COUNT(*) AS n FROM leads WHERE client_name = 'Should not save'").get().n).toBe(0);
  });
});
