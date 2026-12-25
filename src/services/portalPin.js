/**
 * The cookie that remembers a client portal's PIN was entered.
 *
 * It holds an expiry time and an HMAC over the portal token, the stored PIN
 * hash and that time. Nobody can make one without the server's secret, and it
 * stops working when it expires, when the PIN is changed or when the portal
 * gets a new link.
 * Secret: PORTAL_PIN_SECRET, falling back to JWT_ACCESS_SECRET.
 */

import crypto from 'crypto';

export const PIN_SESSION_MS = 24 * 60 * 60 * 1000;

export const pinCookieName = (token) => `portal_pin_${token}`;

function sign(client, exp) {
  const secret = process.env.PORTAL_PIN_SECRET || process.env.JWT_ACCESS_SECRET;
  if (!secret) throw new Error('No secret to sign portal PIN cookies (PORTAL_PIN_SECRET or JWT_ACCESS_SECRET).');
  return crypto.createHmac('sha256', secret)
    .update(`portal-pin:${client.portal_token}:${client.portal_pin}:${exp}`).digest('base64url');
}

/** client: the row's portal_token and portal_pin (the hash). */
export function pinCookieValue(client, now = Date.now()) {
  const exp = now + PIN_SESSION_MS;
  return `${exp}.${sign(client, exp)}`;
}

/** true only for an unexpired cookie signed for this portal and its current PIN. */
export function verifyPinCookie(client, value, now = Date.now()) {
  const m = /^(\d{1,15})\.([\w-]+)$/.exec(typeof value === 'string' ? value : '');
  if (!m || Number(m[1]) < now) return false;
  const want = Buffer.from(sign(client, Number(m[1])));
  const got = Buffer.from(m[2]);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
