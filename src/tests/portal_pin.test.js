import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import bcrypt from 'bcryptjs';

// Tests don't load .env.
process.env.JWT_ACCESS_SECRET ||= 'portal-pin-test-secret';

const { default: db } = await import('../../database.js');
const { default: portalRouter } = await import('../routes/portal.js');
const { pinCookieValue, verifyPinCookie, PIN_SESSION_MS } = await import('../services/portalPin.js');

// One transaction rolled back at the end, so the local database is left as it was.
beforeAll(() => db.exec('BEGIN'));
afterAll(() => db.exec('ROLLBACK'));

describe('client portal PIN', () => {
  let server;
  let base;
  const portal = (pin) => {
    const token = `pin-test-${Math.random().toString(36).slice(2)}`;
    const id = db.prepare('INSERT INTO crm_clients (name, portal_token, portal_enabled, portal_pin, is_active) VALUES (?, ?, 1, ?, 1)')
      .run(`PIN test ${token}`, token, pin ? bcrypt.hashSync(pin, 4) : null).lastInsertRowid;
    return { id, token };
  };
  const enter = (token, pin) => fetch(`${base}/${token}/verify-pin`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin }),
  });
  const leads = (token, value) => fetch(`${base}/${token}/leads`, {
    headers: value ? { Cookie: `portal_pin_${token}=${value}` } : {},
  });
  const cookieFrom = (res) => /portal_pin_[^=]+=([^;]+)/.exec(res.headers.get('set-cookie'))[1];

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/portal', portalRouter);
    await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
    base = `http://127.0.0.1:${server.address().port}/api/portal`;
  });
  afterAll(() => server?.close());

  it('opens with the right PIN and stays closed without it', async () => {
    const { token } = portal('4821');
    const closed = await leads(token);
    expect(closed.status).toBe(401);
    expect((await closed.json()).requires_pin).toBe(true);
    expect((await enter(token, '0000')).status).toBe(401);
    const ok = await enter(token, '4821');
    expect(ok.status).toBe(200);
    expect(ok.headers.get('set-cookie')).toMatch(/HttpOnly/);
    expect((await leads(token, cookieFrom(ok))).status).toBe(200);
  });

  it('refuses the old fixed cookie, a tampered one and one from another portal', async () => {
    const a = portal('4821');
    const b = portal('4821');
    const good = cookieFrom(await enter(a.token, '4821'));
    expect((await leads(a.token, 'verified')).status).toBe(401);
    expect((await leads(a.token, good.replace(/^\d/, '9'))).status).toBe(401);
    expect((await leads(b.token, good)).status).toBe(401);
  });

  it('asks again when the PIN changes', async () => {
    const { id, token } = portal('4821');
    const cookie = cookieFrom(await enter(token, '4821'));
    db.prepare('UPDATE crm_clients SET portal_pin = ? WHERE id = ?').run(bcrypt.hashSync('9999', 4), id);
    expect((await leads(token, cookie)).status).toBe(401);
  });

  it('expires after a day', () => {
    const client = { portal_token: 't', portal_pin: 'hash' };
    const value = pinCookieValue(client, 1000);
    expect(verifyPinCookie(client, value, 1000 + PIN_SESSION_MS)).toBe(true);
    expect(verifyPinCookie(client, value, 1001 + PIN_SESSION_MS)).toBe(false);
  });

  it('only takes a PIN through verify-pin', async () => {
    const { token } = portal('4821');
    const res = await fetch(`${base}/${token}/feedback`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '4821', message: 'hi' }),
    });
    expect(res.status).toBe(401);
  });

  it('blocks guessing after 10 wrong PINs, for that portal only', async () => {
    const a = portal('4821');
    const b = portal('4821');
    for (let i = 0; i < 10; i++) expect((await enter(a.token, '0000')).status).toBe(401);
    expect((await enter(a.token, '4821')).status).toBe(429);
    expect((await enter(b.token, '4821')).status).toBe(200);
  });

  it('a portal without a PIN opens as before', async () => {
    expect((await leads(portal(null).token)).status).toBe(200);
  });
});
