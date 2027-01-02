/**
 * Accounts — emailing an invoice, and the monthly run that sends invoices on
 * their own for clients switched to "Send automatically".
 */

import { sendInvoiceMail } from './invoiceMail.js';
import { logAction } from '../auditLogger.js';
import * as billing from './billing.js';
import { invoiceModel, renderInvoicePdf, invoiceFilename } from './invoicePdf.js';
import { AccountsError, money, formatDate, todayIST, addDays } from './util.js';

const mailing = new Set();
/** Being emailed right now, so it can't be unapproved under the email. */
export const isMailing = (id) => mailing.has(id);

export async function mailInvoice(db, inv, opts) {
  mailing.add(inv.id);
  try { return await buildAndMail(db, inv, opts); } finally { mailing.delete(inv.id); }
}

/** The invoice's mail: the staff member's own words first, then the figures. The PDF is attached. */
async function buildAndMail(db, inv, { reminder = false, message = null } = {}) {
  if (inv.source) throw new AccountsError(`This invoice was brought in from ${billing.SOURCE_NAME[inv.source]}, where it was sent. It is not emailed from here.`, 409);
  const to = billing.recipientsFor(db, inv);
  if (!to.length) throw new AccountsError("This client has no billing email address. Add one in Setup, or download the PDF and send it yourself.");
  const pdf = await renderInvoicePdf(invoiceModel(db, inv));
  const s = JSON.parse(inv.supplier || '{}');
  const balance = billing.balanceOf(inv);
  const amount = money(reminder ? balance : inv.total_paise, inv.currency);
  const own = (message ?? (reminder ? null : inv.message) ?? '').trim();
  const overdue = billing.isOverdue(inv);
  const subject = reminder
    ? `Reminder: invoice ${inv.invoice_no} for ${amount}${overdue ? ` was due on ${formatDate(inv.due_on)}` : ` is due on ${formatDate(inv.due_on)}`}`
    : `Invoice ${inv.invoice_no} from ${s.name || 'Hyphening Media'}: ${amount}, due ${formatDate(inv.due_on)}`;
  const text = [
    own || null,
    own && reminder ? '' : null,
    reminder
      ? `This is a reminder that invoice ${inv.invoice_no} for ${amount} ${overdue ? `was due on ${formatDate(inv.due_on)} and is still unpaid` : `is due on ${formatDate(inv.due_on)}`}.`
      // Their own message introduces the invoice; the number, amount and due date are in the subject and the PDF.
      : own ? null : `Please find attached invoice ${inv.invoice_no} for ${amount}, for ${inv.description}. It is due on ${formatDate(inv.due_on)}.`,
    !reminder && inv.tds_paise > 0
      ? `${own ? '\n' : ''}TDS of ${money(inv.tds_paise, inv.currency)} is deducted at your end, so the amount to transfer is ${money(inv.total_paise - inv.tds_paise, inv.currency)}.`
      : null,
    s.payment_details ? `\nHow to pay:\n${s.payment_details}` : null,
    reminder ? '\nIf you have already paid, thank you, and please ignore this reminder.' : null,
    `\n${s.name || 'Hyphening Media'}`,
  ].filter(l => l !== null).join('\n');
  const esc = (t) => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#111">${esc(text).replace(/\n/g, '<br>')}</div>`;
  const result = await sendInvoiceMail({
    to, subject, text, html,
    attachments: [{ filename: invoiceFilename(inv, inv.client_name), content: pdf, contentType: 'application/pdf' }],
  });
  return { to, ...result };
}


/**
 * Approve and email the drafts the daily run made for clients on "Send
 * automatically". Only drafts the run made (no staff author), never one a
 * person unapproved (it has a number), for a period that
 * started in the last 45 days: a backlog after a long outage stays as drafts
 * for staff to look at. A draft that cannot be approved stays a draft; an
 * approved invoice whose mail fails records why, as when staff send it.
 */
export async function autoSendDue(db, today = todayIST()) {
  const drafts = db.prepare(`
    SELECT i.id FROM invoices i JOIN client_billing b ON b.client_id = i.client_id
    WHERE i.status = 'draft' AND i.invoice_no IS NULL AND i.created_by IS NULL AND i.period_from IS NOT NULL
      AND i.period_from <= ? AND i.period_from > ? AND b.auto_send = 1 AND b.auto_draft = 1
    ORDER BY i.period_from, i.id
  `).all(today, addDays(today, -45));
  const out = { sent: [], failed: [] };
  for (const { id } of drafts) {
    let inv;
    try {
      inv = billing.approveInvoice(db, id, { today });
    } catch (err) {
      out.failed.push({ id, error: err.message });
      continue;
    }
    logAction({ actorId: null, actorEmail: 'scheduler', action: 'invoice_auto_approve', entityType: 'invoice', entityId: inv.id, diff: { invoice_no: inv.invoice_no, total_paise: inv.total_paise } });
    try {
      const mail = await mailInvoice(db, billing.getInvoice(db, inv.id));
      billing.recordSent(db, inv.id, { to: mail.to });
      logAction({ actorId: null, actorEmail: 'scheduler', action: 'invoice_send', entityType: 'invoice', entityId: inv.id, diff: { to: mail.to, mode: mail.mode, auto: true } });
      out.sent.push(inv.invoice_no);
    } catch (err) {
      billing.recordSent(db, inv.id, { error: err.message });
      out.failed.push({ id, invoice_no: inv.invoice_no, error: err.message });
    }
  }
  return out;
}
