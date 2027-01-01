/**
 * Directory logins, one per client and site, encrypted in the database.
 *
 * For directory listings only: anything whose loss would matter more (email,
 * Google, hosting, banks, social accounts) stays in a password manager. The
 * server holds the key, because it has to hand the password over to be typed
 * in, so this protects a stolen database or backup, not a taken-over server.
 *
 * Who may call this is loginAccess.js's job. Every hand-over of a password is
 * recorded here, in the same transaction.
 */

import crypto from 'crypto';
import db from '../../database.js';
import { encrypt, decrypt } from './encryption.js';
import { loginsKey } from './loginAccess.js';

const PASSWORD_LENGTH = 16; // some directories refuse more
const SETS = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#$%*-_'];
const pick = (s) => s[crypto.randomInt(s.length)];

/** One of each kind of character, then anything, shuffled. */
export function makePassword() {
  const chars = [...SETS.map(pick), ...Array.from({ length: PASSWORD_LENGTH - SETS.length }, () => pick(SETS.join('')))];
  for (let i = chars.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

/** "https://www.Example.com/login" → "example.com"; null unless it is one site's own name. */
export function siteOf(input) {
  const raw = String(input || '').trim().toLowerCase();
  let host;
  try { host = new URL(/^[a-z]+:\/\//.test(raw) ? raw : `https://${raw}`).hostname; } catch { return null; }
  host = host.replace(/^www\./, '');
  if (host.length > 120 || !/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z][a-z0-9-]+$/.test(host)) return null;
  // "co.in" is not a site: its login would be offered on every .co.in page.
  return /^(co|com|net|org|gov|ac|edu|gen|firm|ind)\.[a-z]{2}$/.test(host) ? null : host;
}

// The client and site go inside, so a secret moved to another row won't open there.
const seal = (row, password) => encrypt(JSON.stringify([row.client_id, row.domain, password]), loginsKey());
function open(row, sealed) {
  const [clientId, domain, password] = JSON.parse(decrypt(sealed, loginsKey()));
  if (clientId !== row.client_id || domain !== row.domain) throw new Error('a saved login does not belong to its row');
  return password;
}

const bad = (error, status = 400) => ({ status, error });
const rowOf = (id) => db.prepare('SELECT * FROM site_logins WHERE id = ?').get(Number(id) || 0);
const GONE = bad('That login is not there any more', 404);
const record = (row, by, action) => db.prepare('INSERT INTO site_login_history (client_id, domain, user_email, action) VALUES (?, ?, ?, ?)').run(row.client_id, row.domain, by, action);
const markUsed = (row, by) => db.prepare("UPDATE site_logins SET last_used_by = ?, last_used_at = datetime('now') WHERE id = ?").run(by, row.id);
const handOver = (row) => ({ status: 200, id: row.id, domain: row.domain, username: row.username, password: open(row, row.secret), login_url: row.login_url });

const nameOf = (v) => String(v ?? '').trim();
const nameProblem = (v) => (!v || v.length > 200 ? 'Add the email or username for this site' : null);
const passwordProblem = (v) => (typeof v !== 'string' || !v || v.length > 200 ? 'Add the password' : null);
/** A sign-in page on the site itself, over https, or null. undefined when it is neither empty nor that. */
function loginUrl(url, domain) {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !u.username && siteOf(u.hostname) && (u.hostname === domain || u.hostname.endsWith(`.${domain}`)) ? u.href.slice(0, 500) : undefined;
  } catch { return undefined; }
}
const URL_PROBLEM = 'The sign-in page must be an https link on that site';

/** Every login, without its password. */
export function listLogins() {
  return db.prepare(`
    SELECT l.id, l.client_id, c.name AS client, l.domain, l.username, l.login_url, l.created_at, l.changed_at, l.last_used_by, l.last_used_at,
      l.previous_secret IS NOT NULL AS has_previous
    FROM site_logins l JOIN crm_clients c ON c.id = l.client_id ORDER BY c.name, l.domain
  `).all().map((l) => ({ ...l, has_previous: !!l.has_previous }));
}

function insert({ clientId, domain: site, username, password, url }, by, action) {
  const domain = siteOf(site);
  const name = nameOf(username);
  if (!domain) return bad('Add the site, such as example.com');
  if (!db.prepare('SELECT 1 FROM crm_clients WHERE id = ?').get(Number(clientId) || 0)) return bad('Pick the client');
  const problem = nameProblem(name) || passwordProblem(password);
  if (problem) return bad(problem);
  const page = loginUrl(url, domain);
  if (page === undefined) return bad(URL_PROBLEM);
  return db.transaction(() => {
    if (db.prepare('SELECT 1 FROM site_logins WHERE client_id = ? AND domain = ?').get(Number(clientId), domain)) return bad('A login for that site is already saved. Change that one instead.', 409);
    const row = { client_id: Number(clientId), domain };
    const id = db.prepare('INSERT INTO site_logins (client_id, domain, username, secret, login_url, created_by) VALUES (?, ?, ?, ?, ?, ?)').run(row.client_id, domain, name, seal(row, password), page, by).lastInsertRowid;
    record(row, by, action);
    return { status: 200, id: Number(id), domain };
  })();
}

/** An account that already exists. */
export const addLogin = (body, by) => insert(body, by, 'saved');

/**
 * For a sign-up: this site's login, made now if there is none. It is saved
 * before it is handed over, so a password can't be in use and lost.
 */
export function startLogin({ clientId, domain, username }, by) {
  return db.transaction(() => {
    const site = siteOf(domain);
    let row = site && db.prepare('SELECT * FROM site_logins WHERE client_id = ? AND domain = ?').get(Number(clientId) || 0, site);
    const made = !row;
    if (made) {
      const added = insert({ clientId, domain, username, password: makePassword() }, by, 'made for a sign-up');
      if (added.status !== 200) return added;
      row = rowOf(added.id);
    } else record(row, by, 'used for a sign-up');
    markUsed(row, by);
    return { ...handOver(row), made };
  })();
}

const USES = { signin: 'signed in', copy: 'copied the password' };
export function useLogin(id, how, by) {
  if (!Object.hasOwn(USES, how)) return bad('Say what it is for');
  return db.transaction(() => {
    const row = rowOf(id);
    if (!row) return GONE;
    record(row, by, USES[how]);
    markUsed(row, by);
    return handOver(row);
  })();
}

/** New username, sign-in page or password; an empty password keeps the one there. */
export function changeLogin(id, { username, password, login_url: url } = {}, by) {
  return db.transaction(() => {
    const row = rowOf(id);
    if (!row) return GONE;
    const name = username === undefined ? row.username : nameOf(username);
    const problem = nameProblem(name) || (password ? passwordProblem(password) : null);
    if (problem) return bad(problem);
    const page = url === undefined ? row.login_url : loginUrl(url, row.domain);
    if (page === undefined) return bad(URL_PROBLEM);
    const fresh = password && password !== open(row, row.secret);
    db.prepare("UPDATE site_logins SET username = ?, login_url = ?, secret = ?, previous_secret = ?, changed_at = CASE WHEN ? THEN datetime('now') ELSE changed_at END WHERE id = ?")
      .run(name, page, fresh ? seal(row, password) : row.secret, fresh ? row.secret : row.previous_secret, fresh ? 1 : 0, row.id);
    record(row, by, fresh ? 'changed the password' : 'changed the details');
    return { status: 200 };
  })();
}

/** Swap back to the password before the last change, for when the site refused the new one. */
export function restoreLogin(id, by) {
  return db.transaction(() => {
    const row = rowOf(id);
    if (!row) return GONE;
    if (!row.previous_secret) return bad('There is no earlier password');
    db.prepare("UPDATE site_logins SET secret = previous_secret, previous_secret = secret, changed_at = datetime('now') WHERE id = ?").run(row.id);
    record(row, by, 'went back to the earlier password');
    return { status: 200 };
  })();
}

export function removeLogin(id, by) {
  return db.transaction(() => {
    const row = rowOf(id);
    if (!row) return GONE;
    db.prepare('DELETE FROM site_logins WHERE id = ?').run(row.id);
    record(row, by, 'removed');
    return { status: 200 };
  })();
}

export function loginHistory(id) {
  const row = rowOf(id);
  return row ? { status: 200, history: db.prepare('SELECT user_email, action, at FROM site_login_history WHERE client_id = ? AND domain = ? ORDER BY id DESC LIMIT 50').all(row.client_id, row.domain) } : GONE;
}
