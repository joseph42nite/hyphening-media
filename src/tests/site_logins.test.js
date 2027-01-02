/**
 * Saved directory logins (src/services/siteLogins.js, loginAccess.js,
 * src/routes/siteLogins.js) and how the extension types them
 * (extensions/form-filler). Real schema, rolled back; no mail leaves. The
 * browser tests need Chrome and are skipped where it isn't installed.
 */

import http from 'http';
import vm from 'vm';
import { readFileSync } from 'fs';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import db from '../../database.js';
import { _setSender } from '../services/outboundAlerts.js';
import * as sl from '../services/siteLogins.js';
import * as la from '../services/loginAccess.js';
import routes from '../routes/siteLogins.js';
import { launch } from '../../scripts/signup_prep_worker.mjs';

const KEY = 'ab'.repeat(32);
const PASSWORD = 'made-Up-pass-77!';
let server; let base; let clientId; let otherId; let admin; let lead; let editor;
let mails = [];
let sendFails = false;

beforeAll(async () => {
  db.exec('BEGIN');
  process.env.SITE_LOGINS_KEY = KEY;
  _setSender(async (m, from) => { if (sendFails) throw new Error('mail is down'); mails.push({ ...m, from }); return {}; });
  const app = express();
  app.use(cookieParser(), express.json());
  app.use('/api/site-logins', routes);
  server = http.createServer(app);
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}/api/site-logins`;
});
afterAll(async () => {
  _setSender(null);
  delete process.env.SITE_LOGINS_KEY;
  await new Promise((r) => { server.close(r); });
  db.exec('ROLLBACK');
});

const person = (role) => {
  const email = `${role}-${Math.random()}@staff.example`;
  const id = Number(db.prepare("INSERT INTO users (email, password_hash, name, role) VALUES (?, 'x', ?, ?)").run(email, `The ${role}`, role).lastInsertRowid);
  return { id, email, role, name: `The ${role}`, token: jwt.sign({ userId: id }, process.env.JWT_ACCESS_SECRET) };
};
beforeEach(() => {
  process.env.SITE_LOGINS_KEY = KEY;
  for (const t of ['site_logins', 'site_login_history', 'login_access', 'login_codes', 'login_devices', 'login_backup_codes']) db.prepare(`DELETE FROM ${t}`).run();
  const client = () => Number(db.prepare("INSERT INTO crm_clients (name, client_type, is_active) VALUES (?, 'marketing', 1)").run(`Login client ${Math.random()}`).lastInsertRowid);
  clientId = client(); otherId = client();
  [admin, lead, editor] = ['admin', 'ops_social_media_manager', 'ops_video_editor'].map(person);
  mails = []; sendFails = false;
});

const call = async (who, path, body, device) => {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', Cookie: [`access_token=${who.token}`, device && `login_device=${device}`].filter(Boolean).join('; '), 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X) Chrome/140' },
  });
  const cookie = res.headers.get('set-cookie') || '';
  return { status: res.status, data: await res.json(), cookie, device: cookie.match(/login_device=([^;]+)/)?.[1] };
};
const codeIn = (mail) => mail.text.match(/Code: (\d{6})/)[1];
const unlock = async (who) => {
  const { data } = await call(who, '/code', {});
  return (await call(who, '/code/verify', { challenge: data.challenge, code: codeIn(mails.at(-1)) })).device;
};
const add = (o = {}) => sl.addLogin({ clientId, domain: 'good.example', username: 'us@client.example', password: PASSWORD, ...o }, 'a@staff.example');

describe('saved logins', () => {
  it('are encrypted, tied to their client and site, and listed without the password', () => {
    const { id } = add();
    const row = db.prepare('SELECT * FROM site_logins WHERE id = ?').get(id);
    expect(JSON.stringify(row)).not.toContain(PASSWORD);
    expect(sl.useLogin(id, 'signin', 'b').password).toBe(PASSWORD);
    expect(JSON.stringify(sl.listLogins())).not.toMatch(/made-Up|secret"/);
    // The same secret on another row, as someone with the database alone could try.
    const other = add({ clientId: otherId }).id;
    db.prepare('UPDATE site_logins SET secret = ? WHERE id = ?').run(row.secret, other);
    expect(() => sl.useLogin(other, 'signin', 'b')).toThrow();
    expect(db.prepare('SELECT COUNT(*) n FROM site_login_history WHERE client_id = ? AND user_email = ?').get(otherId, 'b').n).toBe(0);
  });

  it('do not open with another key', () => {
    const { id } = add();
    process.env.SITE_LOGINS_KEY = 'cd'.repeat(32);
    expect(() => sl.useLogin(id, 'copy', 'b')).toThrow();
  });

  it('a sign-up makes one password and gives the same one again', () => {
    const first = sl.startLogin({ clientId, domain: 'www.Good.example', username: 'us@client.example' }, 'a');
    expect(first).toMatchObject({ status: 200, made: true, domain: 'good.example' });
    const again = sl.startLogin({ clientId, domain: 'good.example', username: 'other' }, 'a');
    expect(again).toMatchObject({ made: false, password: first.password, username: 'us@client.example' });
    expect(sl.startLogin({ clientId: otherId, domain: 'good.example', username: 'x' }, 'a').password).not.toBe(first.password);
  });

  it('makes passwords sites accept', () => {
    for (let i = 0; i < 200; i++) {
      const p = sl.makePassword();
      expect(p).toHaveLength(16);
      for (const re of [/[A-Z]/, /[a-z]/, /\d/, /[!@#$%*\-_]/]) expect(p).toMatch(re);
    }
  });

  it('refuses a site that is not one site, a link elsewhere, a second login and blanks', () => {
    for (const d of ['co.in', 'com', 'localhost', '127.0.0.1', '', 'bad domain.com']) expect(add({ domain: d }).status).toBe(400);
    expect(add({ url: 'https://evil.example/login' }).status).toBe(400);
    expect(add({ url: 'http://good.example/login' }).status).toBe(400);
    expect(add({ url: 'javascript:alert(1)' }).status).toBe(400);
    expect(add({ password: '' }).status).toBe(400);
    expect(add({ username: ' ' }).status).toBe(400);
    expect(add({ clientId: 999999 }).status).toBe(400);
    expect(add({ url: 'https://app.good.example/login' }).status).toBe(200);
    expect(add().status).toBe(409);
  });

  it('keeps the earlier password after a change, and the history after removal', () => {
    const { id } = add();
    sl.changeLogin(id, { username: 'new@client.example', password: '' }, 'b');
    expect(sl.useLogin(id, 'copy', 'b')).toMatchObject({ username: 'new@client.example', password: PASSWORD });
    expect(sl.restoreLogin(id, 'b').status).toBe(400);
    sl.changeLogin(id, { password: 'another-1' }, 'b');
    expect(sl.useLogin(id, 'copy', 'b').password).toBe('another-1');
    sl.restoreLogin(id, 'b');
    expect(sl.useLogin(id, 'copy', 'b').password).toBe(PASSWORD);
    expect(sl.loginHistory(id).history[1].action).toBe('went back to the earlier password');
    sl.removeLogin(id, 'b');
    expect(db.prepare('SELECT action FROM site_login_history WHERE client_id = ? ORDER BY id DESC').get(clientId).action).toBe('removed');
    expect(sl.useLogin(id, 'copy', 'b').status).toBe(404);
  });
});

describe('the emailed code', () => {
  it('goes to one person, says who asks, and lets in only that laptop and person', async () => {
    const { id } = add();
    expect((await call(admin, `/${id}/use`, { how: 'signin' })).data.code).toBe('LAPTOP_NOT_TRUSTED');
    const asked = await call(admin, '/code', {});
    expect(mails[0]).toMatchObject({ to: ['deepanjan@hypheningmedia.com'], from: { clientId: 10 } });
    expect(mails[0].text).toContain(admin.email);
    expect(JSON.stringify(asked.data)).not.toContain(codeIn(mails[0]));
    const ok = await call(admin, '/code/verify', { challenge: asked.data.challenge, code: codeIn(mails[0]) });
    expect(ok.cookie).toMatch(/HttpOnly/i);
    expect(ok.cookie).toMatch(/SameSite=Strict/i);
    expect(JSON.stringify(ok.data)).not.toContain(ok.device);
    expect((await call(admin, `/${id}/use`, { how: 'signin' }, ok.device)).data.password).toBe(PASSWORD);
    const second = person('admin');
    expect((await call(second, `/${id}/use`, { how: 'signin' }, ok.device)).status).toBe(403);
    // Once only.
    expect((await call(admin, '/code/verify', { challenge: asked.data.challenge, code: codeIn(mails[0]) })).status).toBe(400);
  });

  it('stops after five wrong tries, ten minutes, or a newer code', async () => {
    const wrong = (c) => (c === '000000' ? '000001' : '000000');
    const one = (await call(admin, '/code', {})).data;
    const code = codeIn(mails[0]);
    for (let i = 0; i < 5; i++) expect(la.verifyCode(admin, { challenge: one.challenge, code: wrong(code) }).status).toBe(400);
    expect(la.verifyCode(admin, { challenge: one.challenge, code }).status).toBe(400);
    const two = (await call(admin, '/code', {})).data;
    db.prepare("UPDATE login_codes SET expires_at = datetime('now', '-1 second') WHERE id = ?").run(two.challenge);
    expect(la.verifyCode(admin, { challenge: two.challenge, code: codeIn(mails[1]) }).status).toBe(400);
    const three = (await call(admin, '/code', {})).data;
    const four = (await call(admin, '/code', {})).data;
    expect(la.verifyCode(admin, { challenge: three.challenge, code: codeIn(mails[2]) }).status).toBe(400);
    expect(la.verifyCode(lead, { challenge: four.challenge, code: codeIn(mails[3]) }).status).toBe(400); // someone else's
    expect(la.verifyCode(admin, { challenge: four.challenge, code: codeIn(mails[3]) }).status).toBe(200);
  });

  it('is limited to five an hour, and says so when email is down', async () => {
    sendFails = true;
    const down = await call(admin, '/code', {});
    expect(down.status).toBe(502);
    expect(down.data.error).not.toMatch(/\d{6}/);
    sendFails = false;
    for (let i = 0; i < 4; i++) expect((await call(admin, '/code', {})).status).toBe(200);
    expect((await call(admin, '/code', {})).status).toBe(429);
  });

  it('a laptop is forgotten after 30 days or when an admin removes it', async () => {
    const device = await unlock(admin);
    const mine = await unlock(admin);
    const { devices } = (await call(admin, '/access', null, mine)).data;
    expect(devices[0].label).toBe('Chrome on a Mac');
    await call(admin, '/access/device', { id: devices.at(-1).id }, mine);
    expect((await call(admin, '/', null, device)).data.trusted).toBe(false);
    db.prepare("UPDATE login_devices SET expires_at = datetime('now', '-1 second')").run();
    expect((await call(admin, '/', null, mine)).data.trusted).toBe(false);
  });

  it('a backup code works once, and the approver hears of it', async () => {
    const { codes } = la.newBackupCodes('a');
    expect(JSON.stringify(db.prepare('SELECT * FROM login_backup_codes').all())).not.toContain(codes[0].replace(/-/g, ''));
    const r = await call(admin, '/code/backup', { code: codes[0].toLowerCase() });
    expect(r.device).toBeTruthy();
    expect(mails.at(-1).subject).toContain('used a backup code');
    expect((await call(admin, '/code/backup', { code: codes[0] })).status).toBe(400);
    expect((await call(admin, '/code/backup', {})).status).toBe(400);
    la.newBackupCodes('a');
    expect((await call(admin, '/code/backup', { code: codes[1] })).status).toBe(400);
  });
});

describe('who may use them', () => {
  it('staff only once an admin lets them, never the video editor, and shutting out forgets the laptop', async () => {
    const { id } = add();
    expect((await call(editor, '/')).status).toBe(403);
    expect((await call(lead, '/')).data).toMatchObject({ allowed: false, logins: [] });
    expect((await call(lead, '/code', {})).status).toBe(403);
    expect(mails).toHaveLength(0);
    const boss = await unlock(admin);
    expect((await call(admin, '/access/person', { user_id: editor.id, allowed: true }, boss)).status).toBe(404);
    await call(admin, '/access/person', { user_id: lead.id, allowed: true }, boss);
    const device = await unlock(lead);
    expect((await call(lead, `/${id}/use`, { how: 'copy' }, device)).data.password).toBe(PASSWORD);
    for (const path of ['/access/backup-codes', '/access/person', `/${id}/remove`]) expect((await call(lead, path, { user_id: lead.id, allowed: true }, device)).status).toBe(403);
    await call(admin, '/access/person', { user_id: lead.id, allowed: false }, boss);
    await call(admin, '/access/person', { user_id: lead.id, allowed: true }, boss);
    expect((await call(lead, `/${id}/use`, { how: 'copy' }, device)).status).toBe(403);
  });

  it('never puts a password in the audit log, and is off without a key', async () => {
    const device = await unlock(admin);
    const before = db.prepare('SELECT COALESCE(MAX(id), 0) n FROM audit_logs').get().n;
    const made = await call(admin, '/add', { client_id: clientId, domain: 'good.example', username: 'u', password: PASSWORD }, device);
    await call(admin, `/${made.data.id}/change`, { password: 'another-1' }, device);
    await call(admin, `/${made.data.id}/use`, { how: 'copy' }, device);
    const log = db.prepare('SELECT * FROM audit_logs WHERE id > ?').all(before);
    expect(log.map((l) => l.action)).toEqual(['site_login_add', 'site_login_change', 'site_login_use']);
    expect(JSON.stringify(log)).not.toMatch(/made-Up|another-1/);
    delete process.env.SITE_LOGINS_KEY;
    expect((await call(admin, '/', null, device)).data).toMatchObject({ configured: false, logins: [] });
    expect((await call(admin, `/${made.data.id}/use`, { how: 'copy' }, device)).status).toBe(503);
    expect((await call(admin, '/code', {})).status).toBe(503);
  });
});

describe('the extension keeps a password', () => {
  const load = () => {
    const store = {}; const ran = []; let onMessage; let onClick; let onAlarm;
    const chrome = {
      runtime: { id: 'me', onMessage: { addListener: (f) => { onMessage = f; } } },
      action: { onClicked: { addListener: (f) => { onClick = f; } } },
      tabs: { onUpdated: { addListener: () => {} }, onRemoved: { addListener: () => {} } },
      alarms: { create: () => {}, onAlarm: { addListener: (f) => { onAlarm = f; } } },
      storage: { session: { get: async () => structuredClone(store), set: async (v) => { Object.assign(store, structuredClone(v)); } } },
      scripting: { executeScript: async (o) => { if (o.args) ran.push(o.args[0]); } },
    };
    const clock = { now: 1e12 };
    vm.runInNewContext(readFileSync('extensions/form-filler/background.js', 'utf8'), { chrome, URL, Date: { now: () => clock.now }, structuredClone });
    return { store, clock, alarm: () => onAlarm(), send: async (pack) => { onMessage({ type: 'pack', pack }, { id: 'me' }); await new Promise((r) => { setTimeout(r, 10); }); }, press: async (url) => { await onClick({ id: 1, url }); return ran.at(-1); } };
  };
  const pack = { domain: 'good.example', client: 'C', login: { mode: 'signin', username: 'u', password: PASSWORD } };

  it('for its own site, over https, for 30 minutes', async () => {
    const x = load();
    await x.send(pack);
    expect((await x.press('https://www.good.example/login')).login.password).toBe(PASSWORD);
    expect((await x.press('http://good.example/login')).login).toBe(null);
    for (const url of ['https://notgood.example/', 'https://good.example.evil.example/', 'https://evil.example/?good.example']) expect(await x.press(url)).toBe(null);
    x.clock.now += 31 * 60 * 1000;
    await x.alarm();
    expect(JSON.stringify(x.store)).not.toContain(PASSWORD);
    expect((await x.press('https://good.example/')).login).toBe(null);
  });
});

const browser = await launch().catch(() => null);
afterAll(() => browser?.close());
describe.skipIf(!browser)('typing a login on a page', { timeout: 20000 }, () => {
  let page;
  const fill = async (html, mode, { path = '/', password = PASSWORD } = {}) => {
    page ||= await browser.newPage();
    await page.unroute('**/*');
    await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: html }));
    await page.goto(`https://good.example${path}`);
    await page.addScriptTag({ content: readFileSync('extensions/form-filler/fill.js', 'utf8') });
    return page.evaluate((l) => ({ result: hyphenLogin(l), values: [...document.querySelectorAll('input')].map((i) => i.value) }), { mode, username: 'u@x.example', password }); // eslint-disable-line no-undef
  };
  const SIGNUP = '<form><input name=name><input type=email name=email><input type=password name=p1><input type=password name=p2><button>Register</button></form>';
  const SIGNIN = '<form><input type=email name=email><input type=password name=p><button>Log in</button></form>';

  it('signing up: both boxes of the sign-up form, not the sign-in form beside it', async () => {
    expect(await fill(SIGNUP, 'signup')).toEqual({ result: 'filled', values: ['', '', PASSWORD, PASSWORD] });
    expect((await fill(SIGNIN + SIGNUP, 'signup')).values).toEqual(['', '', '', '', PASSWORD, PASSWORD]);
    expect((await fill(SIGNIN, 'signup')).result).toBe(null);
    expect((await fill(SIGNIN.replace('Log in', 'Continue'), 'signup', { path: '/register' })).result).toBe('filled');
  });

  it('signing in: username and password, never on a sign-up or change-password form', async () => {
    expect(await fill(SIGNIN, 'signin')).toEqual({ result: 'filled', values: ['u@x.example', PASSWORD] });
    expect((await fill(SIGNUP, 'signin')).values.join('')).toBe('');
    expect((await fill('<form><input type=email name=email><button>Next</button></form>', 'signin')).values).toEqual(['u@x.example']);
  });

  it('leaves what was typed, hidden boxes, and boxes too short for it', async () => {
    expect((await fill(SIGNIN.replace('name=p>', 'name=p value=mine>'), 'signin')).result).toBe('typed');
    expect(await fill(SIGNUP.replaceAll('type=password', 'type=password maxlength=12'), 'signup')).toMatchObject({ result: 'too_long', values: ['', '', '', ''] });
    expect((await fill(`<div style="display:none">${SIGNIN}</div>`, 'signin')).values.join('')).toBe('');
  });

  const note = async (html, o = {}) => {
    await fill(html, 'none', o); // loads the page and fill.js; types nothing
    await page.addScriptTag({ content: readFileSync('extensions/form-filler/run.js', 'utf8') });
    return page.evaluate(async (login) => {
      await hyphenRun({ client: 'C', clientId: 1, answers: [], details: [], guess: false, login }, false); // eslint-disable-line no-undef
      return document.getElementById('hyphening-fill-note').innerText;
    }, o.login === null ? null : { mode: o.mode || 'signin', username: 'u@x.example', password: PASSWORD });
  };

  it('says on a sign-in page whether the login went in, not a count of fields', async () => {
    const full = await note(SIGNIN);
    expect(full).toContain('Login filled in for C');
    expect(full).toContain('The profile pages fill after you sign in.');
    expect(full).not.toContain('0 fields');
    const other = await note(SIGNIN.replace('name=email>', 'name=email value=old@x.example>'));
    expect(other).toContain('Password filled in for C');
    expect(other).toContain('Check it.');
  });

  it('says so when a login is half filled, expired, or not for this page', async () => {
    expect(await note(SIGNIN.replace('name=p>', 'name=p value=mine>'))).toContain('left alone');
    expect(await note('<form><input type=email name=email><button>Next</button></form>')).toContain('Username filled in for C');
    expect(await note(SIGNIN, { login: null })).toContain('No login to fill in');
    expect(await note(SIGNUP, { mode: 'signup' })).toContain('0 fields filled for C');
    expect(await note('<form><input name=tagline><input type=password><input type=password><button>Save</button></form>')).not.toContain('sign in');
  });
});
