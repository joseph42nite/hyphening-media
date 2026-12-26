/**
 * Accounts — telling the team that an invoice is overdue: the day after its
 * due date, then weekly until it is paid, written off or voided. The client is
 * never emailed from here; staff send reminders from Accounts.
 *
 * Goes to the people who get Hyphening's reply alerts (Outbound → Mailboxes),
 * from the enquiry mailbox when there is one, as the enquiry alerts do.
 */

import { alertEmails, sendTeamMail } from '../outboundAlerts.js';
import { enquiryClientId } from '../enquiryEmails.js';
import { balanceOf, isOverdue } from './billing.js';
import { addDays, daysBetween, formatDate, money, todayIST } from './util.js';

const EVERY_DAYS = 7;
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** Overdue and not mentioned in the last week. A due date moved to after the last alert starts afresh. */
export function overdueToAlert(db, today = todayIST()) {
  return db.prepare(`
    SELECT i.*, c.name AS client_name FROM invoices i JOIN crm_clients c ON c.id = i.client_id
    WHERE i.status IN ('sent', 'partially_paid') AND i.due_on < ?
      AND (i.overdue_alert_on IS NULL OR i.overdue_alert_on <= ? OR i.overdue_alert_on <= i.due_on)
    ORDER BY i.due_on, i.id
  `).all(today, addDays(today, -EVERY_DAYS)).filter((inv) => isOverdue(inv, today));
}

export function buildOverdueAlert(invoices, to, today = todayIST()) {
  const late = (inv) => { const n = daysBetween(inv.due_on, today); return `${n} day${n === 1 ? '' : 's'} late`; };
  const [first] = invoices;
  const subject = invoices.length === 1
    ? `Overdue: ${oneLine(first.client_name)} owes ${money(balanceOf(first), first.currency)}, ${late(first)}`
    : `${invoices.length} invoices are overdue`;
  const text = [
    ...invoices.flatMap((inv) => [
      oneLine(inv.client_name),
      `Invoice ${inv.invoice_no || `#${inv.id}`}: ${money(balanceOf(inv), inv.currency)} unpaid${inv.amount_paid_paise > 0 ? ` of ${money(inv.total_paise, inv.currency)}` : ''}`,
      `Due ${formatDate(inv.due_on)}, ${late(inv)}`,
      '',
    ]),
    '----',
    'The client has not been emailed. To remind them, or to mark an invoice as paid, open Accounts in the Ops Center.',
    'This comes once a week for each invoice until it is paid.',
  ].join('\n');
  return { to, subject: oneLine(subject).slice(0, 200), text };
}

let running = false;
/** Scheduler: hourly in the day, so a failed email is tried again. Returns how many invoices were reported. */
export async function sendOverdueAlerts(db, today = todayIST()) {
  if (running) return 0;
  running = true;
  try {
    const clientId = enquiryClientId();
    const to = clientId ? alertEmails(clientId) : [];
    const invoices = to.length ? overdueToAlert(db, today) : [];
    if (!invoices.length) return 0;
    const box = db.prepare("SELECT id FROM outbound_mailboxes WHERE client_id = ? AND purpose = 'enquiry' ORDER BY id LIMIT 1").get(clientId);
    await sendTeamMail(buildOverdueAlert(invoices, to, today), { clientId, mailboxId: box?.id ?? null });
    const stamp = db.prepare('UPDATE invoices SET overdue_alert_on = ? WHERE id = ?');
    for (const inv of invoices) stamp.run(today, inv.id);
    return invoices.length;
  } finally { running = false; }
}
