/**
 * Signed, expiring links to one invoice's PDF, for the WhatsApp message when
 * the phone cannot attach the file itself.
 *
 * The link carries the invoice id, an expiry time and an HMAC of both (with
 * the invoice number, so a link stops working if the invoice is renumbered).
 * Without the secret it cannot be made or guessed, and it dies on its own.
 * Secret: INVOICE_LINK_SECRET, falling back to JWT_ACCESS_SECRET.
 */

import crypto from 'crypto';

export const LINK_DAYS = 7;

function secret() {
  const s = process.env.INVOICE_LINK_SECRET || process.env.JWT_ACCESS_SECRET;
  if (!s) throw new Error('No secret to sign invoice links (INVOICE_LINK_SECRET or JWT_ACCESS_SECRET).');
  return s;
}

function sign(id, invoiceNo, exp) {
  return crypto.createHmac('sha256', secret()).update(`invoice-pdf:${id}:${invoiceNo}:${exp}`).digest('base64url');
}

/** The path part of the link: /api/public/invoices/12/pdf?e=…&s=… */
export function signedPdfPath(inv, { days = LINK_DAYS, now = Date.now() } = {}) {
  const exp = Math.floor(now / 1000) + days * 86400;
  return { path: `/api/public/invoices/${inv.id}/pdf?e=${exp}&s=${sign(inv.id, inv.invoice_no, exp)}`, expires_at: new Date(exp * 1000).toISOString() };
}

/** true only for an unexpired link signed for this invoice. */
export function verifyPdfLink(inv, e, s, now = Date.now()) {
  const exp = Number(e);
  if (!inv?.invoice_no || !Number.isInteger(exp) || exp * 1000 < now || typeof s !== 'string') return false;
  const want = Buffer.from(sign(inv.id, inv.invoice_no, exp));
  const got = Buffer.from(s);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
