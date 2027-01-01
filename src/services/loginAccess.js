/**
 * Who may use the saved directory logins (siteLogins.js), and from which laptop.
 *
 *   person   admins, and the staff an admin let in (login_access)
 *   laptop   must have entered a code, which is emailed to one person, not to
 *            whoever asks. That person passing it on is the approval. The laptop
 *            is then trusted for 30 days, for that one person.
 *
 * If email is down, a one-time backup code on paper does the same. Codes and
 * laptop cookies are stored only as hashes keyed with SITE_LOGINS_KEY, so a
 * copy of the database can't be used to work out a 6-digit code.
 */

import crypto from 'crypto';
import db from '../../database.js';
import { isAdminRole, canLeadDirectories } from './siteChecks.js';
import { sendTeamMail } from './outboundAlerts.js';

export const TRUST_DAYS = 30;
const CODE_MINUTES = 10;
const MAX_TRIES = 5;
const CODES_PER_HOUR = 5;
const BACKUP_CODES = 8;
const BACKUP_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // nothing that reads as something else on paper

export const codeRecipient = () => process.env.SITE_LOGINS_CODE_TO || 'deepanjan@hypheningmedia.com';
/** Whose mailboxes send the codes: our own record among the clients. */
const mailClient = () => Number(process.env.SITE_LOGINS_MAIL_CLIENT_ID) || 10;

export function loginsKey() {
  const key = process.env.SITE_LOGINS_KEY || '';
  return /^[0-9a-f]{64}$/i.test(key) ? key : null;
}
// The kind keeps a hash of one thing from ever passing as another.
const keyed = (kind, value) => crypto.createHmac('sha256', Buffer.from(loginsKey(), 'hex')).update(`${kind}:${value}`).digest('hex');
const same = (a, b) => crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
const NO_KEY = { status: 503, error: 'Saved logins are not set up on this server yet (SITE_LOGINS_KEY).' };
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 80);

export function mayUseLogins(user) {
  if (isAdminRole(user.role)) return true;
  return canLeadDirectories(user.role) && !!db.prepare('SELECT 1 FROM login_access WHERE user_id = ?').get(user.id);
}

/** "Chrome on a Mac": enough to tell two laptops apart. */
export function deviceLabel(ua = '') {
  const browser = [[/Edg\//, 'Edge'], [/OPR\//, 'Opera'], [/Chrome\//, 'Chrome'], [/Firefox\//, 'Firefox'], [/Safari\//, 'Safari']].find(([re]) => re.test(ua))?.[1] || 'A browser';
  const system = [[/iPhone|iPad/, 'an iPhone or iPad'], [/Android/, 'Android'], [/Windows/, 'Windows'], [/Mac OS X/, 'a Mac'], [/CrOS/, 'a Chromebook'], [/Linux/, 'Linux']].find(([re]) => re.test(ua))?.[1];
  return system ? `${browser} on ${system}` : browser;
}

export function trustedDevice(user, token) {
  if (!token || !loginsKey()) return null;
  return db.prepare("SELECT * FROM login_devices WHERE token_hash = ? AND user_id = ? AND expires_at > datetime('now')").get(keyed('device', token), user.id) || null;
}

function trust(user, ua) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.prepare("DELETE FROM login_devices WHERE expires_at <= datetime('now')").run();
  db.prepare("INSERT INTO login_devices (user_id, token_hash, label, last_used_at, expires_at) VALUES (?, ?, ?, datetime('now'), datetime('now', ?))")
    .run(user.id, keyed('device', token), deviceLabel(ua), `+${TRUST_DAYS} days`);
  return token;
}

/** Email a new code. An earlier unused one stops working. */
export async function requestCode(user, ua) {
  if (!loginsKey()) return NO_KEY;
  const recent = db.prepare("SELECT COUNT(*) n FROM login_codes WHERE user_id = ? AND created_at > datetime('now', '-1 hour')").get(user.id).n;
  if (recent >= CODES_PER_HOUR) return { status: 429, error: 'Too many codes asked for. Try again in an hour.' };
  const id = crypto.randomUUID();
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  db.transaction(() => {
    db.prepare("DELETE FROM login_codes WHERE created_at < datetime('now', '-1 day')").run();
    db.prepare("UPDATE login_codes SET used_at = datetime('now') WHERE user_id = ? AND used_at IS NULL").run(user.id);
    db.prepare("INSERT INTO login_codes (id, user_id, code_hash, expires_at) VALUES (?, ?, ?, datetime('now', ?))").run(id, user.id, keyed(`code:${id}`, code), `+${CODE_MINUTES} minutes`);
  })();
  const when = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  try {
    await sendTeamMail({
      to: [codeRecipient()],
      subject: `${code} is the code for ${oneLine(user.name) || user.email}`,
      text: [
        `${oneLine(user.name) || 'Someone'} (${user.email}) wants to use the saved directory logins in the Hyphening portal.`,
        '', `Code: ${code}`, '',
        `Asked for: ${when} IST, from ${deviceLabel(ua)}.`,
        `It works once, for ${CODE_MINUTES} minutes. That laptop is then trusted for ${TRUST_DAYS} days.`,
        '', 'Give it only to that person. If you did not expect this, do not share it, and tell an admin.',
      ].join('\n'),
    }, { clientId: mailClient() });
  } catch (err) {
    console.error('[LOGIN ACCESS] code email failed:', err.message);
    db.prepare("UPDATE login_codes SET used_at = datetime('now') WHERE id = ?").run(id);
    return { status: 502, error: 'The code could not be emailed. Use a backup code, or try again later.' };
  }
  return { status: 200, challenge: id, sent_to: codeRecipient(), minutes: CODE_MINUTES };
}

/** The emailed code. Returns { status, token } for the laptop's cookie. */
export function verifyCode(user, { challenge, code } = {}, ua) {
  if (!loginsKey()) return NO_KEY;
  const typed = String(code ?? '').replace(/\s/g, '');
  const row = db.prepare("SELECT * FROM login_codes WHERE id = ? AND user_id = ? AND used_at IS NULL AND expires_at > datetime('now')").get(String(challenge || ''), user.id);
  if (!row || row.attempts >= MAX_TRIES) return { status: 400, error: 'That code is no longer valid. Ask for a new one.' };
  db.prepare('UPDATE login_codes SET attempts = attempts + 1 WHERE id = ?').run(row.id);
  if (!/^\d{6}$/.test(typed) || !same(keyed(`code:${row.id}`, typed), row.code_hash)) return { status: 400, error: 'That code is not right.' };
  db.prepare("UPDATE login_codes SET used_at = datetime('now') WHERE id = ?").run(row.id);
  return { status: 200, token: trust(user, ua) };
}

export function useBackupCode(user, code, ua) {
  if (!loginsKey()) return NO_KEY;
  const typed = String(code ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const used = typed && db.prepare("UPDATE login_backup_codes SET used_by = ?, used_at = datetime('now') WHERE code_hash = ? AND used_at IS NULL").run(user.email, keyed('backup', typed)).changes;
  if (!used) return { status: 400, error: 'That backup code is not right, or was used before.' };
  // The person who approves laptops should hear of one they didn't.
  sendTeamMail({
    to: [codeRecipient()], subject: `${oneLine(user.name) || user.email} used a backup code`,
    text: `${user.email} opened the saved directory logins with a backup code, from ${deviceLabel(ua)}. If that was not expected, an admin can remove the laptop under Saved logins in Manual tasks.`,
  }, { clientId: mailClient() }).catch((err) => console.warn('[LOGIN ACCESS] backup code notice not sent:', err.message));
  return { status: 200, token: trust(user, ua) };
}

/** A new set, shown once. The old set stops working. */
export function newBackupCodes(by) {
  if (!loginsKey()) return NO_KEY;
  const codes = Array.from({ length: BACKUP_CODES }, () => Array.from({ length: 12 }, () => BACKUP_ALPHABET[crypto.randomInt(BACKUP_ALPHABET.length)]).join(''));
  db.transaction(() => {
    db.prepare('DELETE FROM login_backup_codes').run();
    for (const c of codes) db.prepare('INSERT INTO login_backup_codes (code_hash, created_by) VALUES (?, ?)').run(keyed('backup', c), by);
  })();
  return { status: 200, codes: codes.map((c) => c.match(/.{4}/g).join('-')) };
}

/** For an admin: who may use the logins, their trusted laptops, and backup codes left. */
export function accessOverview() {
  const granted = new Set(db.prepare('SELECT user_id FROM login_access').all().map((r) => r.user_id));
  return {
    people: db.prepare('SELECT id, name, email, role FROM users WHERE is_active = 1 ORDER BY name').all().filter((u) => canLeadDirectories(u.role))
      .map((u) => ({ id: u.id, name: u.name, email: u.email, admin: isAdminRole(u.role), allowed: isAdminRole(u.role) || granted.has(u.id) })),
    devices: db.prepare(`
      SELECT d.id, d.label, d.created_at, d.last_used_at, d.expires_at, u.name, u.email FROM login_devices d JOIN users u ON u.id = d.user_id
      WHERE d.expires_at > datetime('now') ORDER BY d.id DESC
    `).all(),
    backup_codes_left: db.prepare('SELECT COUNT(*) n FROM login_backup_codes WHERE used_at IS NULL').get().n,
  };
}

/** Let a person in, or shut them out, which also forgets their laptops. */
export function setAccess(userId, allowed, by) {
  const user = db.prepare('SELECT id, email, role FROM users WHERE id = ? AND is_active = 1').get(Number(userId) || 0);
  if (!user || !canLeadDirectories(user.role)) return { status: 404, error: 'That person cannot do directory tasks' };
  if (isAdminRole(user.role)) return { status: 400, error: 'Admins can always use the logins' };
  db.transaction(() => {
    if (allowed) db.prepare('INSERT OR IGNORE INTO login_access (user_id, granted_by) VALUES (?, ?)').run(user.id, by);
    else {
      db.prepare('DELETE FROM login_access WHERE user_id = ?').run(user.id);
      db.prepare('DELETE FROM login_devices WHERE user_id = ?').run(user.id);
      db.prepare('DELETE FROM login_codes WHERE user_id = ?').run(user.id);
    }
  })();
  return { status: 200, email: user.email };
}

export function removeDevice(id) {
  return db.prepare('DELETE FROM login_devices WHERE id = ?').run(Number(id) || 0).changes ? { status: 200 } : { status: 404, error: 'That laptop is already removed' };
}
