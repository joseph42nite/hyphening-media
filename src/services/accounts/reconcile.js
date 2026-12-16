/**
 * Matching bank credits to invoices (adapted from F16s's BankReconciliationService).
 *
 * Suggestions, best first:
 *   high   — the credit equals ONE invoice's balance to the paisa, and no other
 *            open invoice has that balance. Two invoices for the same amount are
 *            both medium: a coin flip shown as a confident match is worse than no
 *            suggestion, because people stop checking.
 *   medium — two or more exact matches, or within 2% of a balance ("short by X",
 *            "over by X").
 *   low    — the amount is further off, but the narration or payer names the
 *            invoice or its client (a part payment, say).
 * The narration (an invoice number or client name in it) and the payer's name
 * rank suggestions within a level. They never promote one.
 *
 * Match claims the bank line with one UPDATE … WHERE status = 'unreconciled':
 * the race is decided in the database, so two people can never settle the
 * same money twice.
 */

import { AccountsError, money, formatDate } from './util.js';
import { balanceOf, OPEN_STATUSES, getInvoice } from './billing.js';

export const TOLERANCE_BP = 200; // 2%
export const RESOLUTIONS = ['short_paid', 'tds', 'bank_charges', 'discount'];
export const RESOLUTION_LABEL = {
  short_paid: 'Leave it short-paid (still owed)',
  tds: 'TDS deducted by the client',
  bank_charges: 'Bank charges',
  discount: 'Discount',
};

const squash = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const words = (s) => String(s || '').toUpperCase().split(/[^A-Z0-9]+/).filter(w => w.length >= 3 && !STOP.has(w));
const STOP = new Set(['THE', 'AND', 'PVT', 'LTD', 'PRIVATE', 'LIMITED', 'LLP', 'INC', 'CLINIC', 'NEFT', 'IMPS', 'RTGS', 'UPI', 'TRF', 'TRANSFER', 'PAYMENT', 'FROM', 'SOLUTIONS', 'SERVICES']);

function openInvoices(db) {
  return db.prepare(`
    SELECT i.*, c.name AS client_name, b.billing_name
    FROM invoices i JOIN crm_clients c ON c.id = i.client_id
    LEFT JOIN client_billing b ON b.client_id = i.client_id
    WHERE i.status IN ('sent', 'partially_paid')
  `).all().filter(i => balanceOf(i) > 0);
}

export function getBankLine(db, id) {
  const line = db.prepare(`
    SELECT l.*, a.bank_name, a.last_four, i.invoice_no, c.name AS client_name
    FROM bank_lines l JOIN our_bank_accounts a ON a.id = l.bank_account_id
    LEFT JOIN invoices i ON i.id = l.invoice_id LEFT JOIN crm_clients c ON c.id = i.client_id
    WHERE l.id = ?
  `).get(id);
  if (!line) throw new AccountsError('Bank line not found.', 404);
  return line;
}

export function listBankLines(db, { status = 'unreconciled', bankAccountId = null } = {}) {
  const where = ["l.direction = 'credit'"];
  const args = [];
  if (status) { where.push('l.status = ?'); args.push(status); }
  if (bankAccountId) { where.push('l.bank_account_id = ?'); args.push(bankAccountId); }
  return db.prepare(`
    SELECT l.*, a.bank_name, a.last_four, i.invoice_no, c.name AS client_name
    FROM bank_lines l JOIN our_bank_accounts a ON a.id = l.bank_account_id
    LEFT JOIN invoices i ON i.id = l.invoice_id LEFT JOIN crm_clients c ON c.id = i.client_id
    WHERE ${where.join(' AND ')} ORDER BY l.value_date DESC, l.id DESC LIMIT 500
  `).all(...args).map(l => ({ ...l, amount_text: money(l.amount_paise, l.currency) }));
}

/** What the narration and payer say about one invoice: a score and the reasons. */
function hints(line, inv) {
  const text = `${line.narration || ''} ${line.counterparty || ''}`;
  const flat = squash(text);
  const out = { score: 0, reasons: [] };
  if (inv.invoice_no) {
    const no = squash(inv.invoice_no);
    const tail = no.slice(-8); // "26270003" survives a narration that drops the prefix
    if (flat.includes(no) || (tail.length >= 6 && flat.includes(tail))) {
      out.score += 3; out.reasons.push(`The narration mentions ${inv.invoice_no}.`);
    }
  }
  const textWords = new Set(words(text));
  const names = [inv.client_name, inv.billing_name].filter(Boolean);
  const hit = names.some(n => {
    const w = words(n);
    return w.length && w.filter(x => textWords.has(x)).length >= Math.min(2, w.length);
  });
  if (hit) { out.score += 2; out.reasons.push(`The payer or narration names ${inv.billing_name || inv.client_name}.`); }
  return out;
}

/** Candidate invoices for one bank credit, best first. */
export function candidates(db, lineOrId, { limit = 10 } = {}) {
  const line = typeof lineOrId === 'object' ? lineOrId : getBankLine(db, lineOrId);
  if (line.direction !== 'credit') return [];
  const amount = line.amount_paise;
  const scored = [];
  for (const inv of openInvoices(db)) {
    if (inv.currency !== line.currency) continue;
    const balance = balanceOf(inv);
    const variance = amount - balance; // < 0 short, > 0 over
    const tolerance = Math.floor((balance * TOLERANCE_BP) / 10000);
    const h = hints(line, inv);
    let confidence = null;
    let reason;
    if (variance === 0) { confidence = 'exact'; reason = 'The amount matches the balance exactly.'; }
    else if (Math.abs(variance) <= tolerance) {
      confidence = 'medium';
      reason = variance < 0 ? `Short by ${money(-variance, inv.currency)} (within 2%).` : `Over by ${money(variance, inv.currency)} (within 2%).`;
    } else if (h.score > 0) {
      confidence = 'low';
      reason = variance < 0 ? `Short by ${money(-variance, inv.currency)}: a part payment?` : `Over by ${money(variance, inv.currency)}.`;
    }
    if (!confidence) continue;
    scored.push({ inv, confidence, variance, reason, hints: h });
  }

  // An exact match is HIGH only if it is the only one.
  const exact = scored.filter(c => c.confidence === 'exact').length;
  for (const c of scored) {
    if (c.confidence !== 'exact') continue;
    c.confidence = exact === 1 ? 'high' : 'medium';
    if (exact > 1) c.reason = `The amount matches exactly, but ${exact - 1 === 1 ? 'so does another invoice' : `so do ${exact - 1} other invoices`}. Check the narration.`;
  }

  const rank = { high: 0, medium: 1, low: 2 };
  scored.sort((a, b) => rank[a.confidence] - rank[b.confidence] || b.hints.score - a.hints.score
    || Math.abs(a.variance) - Math.abs(b.variance) || (a.inv.due_on || '').localeCompare(b.inv.due_on || ''));

  return scored.slice(0, limit).map(c => ({
    confidence: c.confidence,
    reason: c.reason,
    hints: c.hints.reasons,
    variance_paise: c.variance,
    invoice: {
      id: c.inv.id, invoice_no: c.inv.invoice_no, client_id: c.inv.client_id, client_name: c.inv.client_name,
      total_paise: c.inv.total_paise, balance_paise: balanceOf(c.inv), due_on: c.inv.due_on, currency: c.inv.currency,
      total_text: money(c.inv.total_paise, c.inv.currency), balance_text: money(balanceOf(c.inv), c.inv.currency),
    },
  }));
}

function statusAfter(inv) {
  const settled = inv.amount_paid_paise + inv.adjusted_paise;
  if (settled >= inv.total_paise) return 'paid';
  if (settled > 0) return 'partially_paid';
  return 'sent';
}

/**
 * Settle one invoice with one bank credit. `resolution` says what a shortfall
 * is: still owed (short_paid, the default), TDS the client deducted (counts as
 * paid; recorded as a TDS receivable), bank charges, or a discount.
 * One IMMEDIATE transaction: the claim, then the invoice, then the payment row.
 */
export function matchLine(db, lineId, invoiceId, { resolution = 'short_paid', userId = null } = {}) {
  if (!RESOLUTIONS.includes(resolution)) throw new AccountsError('Unknown way to treat the shortfall.');
  const run = db.transaction(() => {
    const line = db.prepare('SELECT * FROM bank_lines WHERE id = ?').get(lineId);
    if (!line) throw new AccountsError('Bank line not found.', 404);
    if (line.direction !== 'credit') throw new AccountsError('Only money received can settle an invoice.');
    const inv = getInvoice(db, invoiceId);
    if (!OPEN_STATUSES.includes(inv.status)) throw new AccountsError(`Invoice ${inv.invoice_no || inv.id} is not open (it is ${inv.status}).`, 409);
    if (inv.currency !== line.currency) throw new AccountsError(`The invoice is in ${inv.currency} and the money in ${line.currency}.`);
    const balance = balanceOf(inv);
    if (balance <= 0) throw new AccountsError('This invoice has nothing left to pay.', 409);

    // The race is decided here, in the database.
    const claimed = db.prepare(`
      UPDATE bank_lines SET status = 'matched', invoice_id = ?, matched_by = ?, matched_at = datetime('now'), updated_at = datetime('now')
      WHERE id = ? AND status = 'unreconciled' AND invoice_id IS NULL
    `).run(invoiceId, userId, lineId).changes;
    if (claimed !== 1) throw new AccountsError('Someone has already matched this bank line. Refresh to see where it went.', 409);

    const received = line.amount_paise;
    const shortfall = Math.max(0, balance - received);
    const adjustment = shortfall > 0 && resolution !== 'short_paid' ? shortfall : 0;
    const kind = adjustment > 0 ? resolution : null;

    db.prepare(`
      INSERT INTO invoice_payments (invoice_id, bank_line_id, received_paise, adjustment_paise, adjustment_kind, paid_on, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(invoiceId, lineId, received, adjustment, kind, line.value_date, userId);

    const after = { ...inv, amount_paid_paise: inv.amount_paid_paise + received, adjusted_paise: inv.adjusted_paise + adjustment };
    const status = statusAfter(after);
    db.prepare(`
      UPDATE invoices SET amount_paid_paise = ?, adjusted_paise = ?, status = ?,
        paid_at = CASE WHEN ? = 'paid' THEN ? ELSE paid_at END, updated_at = datetime('now')
      WHERE id = ?
    `).run(after.amount_paid_paise, after.adjusted_paise, status, status, line.value_date, invoiceId);

    return { invoice: getInvoice(db, invoiceId), received_paise: received, shortfall_paise: shortfall, adjustment_kind: kind, status };
  });
  return run.immediate();
}

/** Undo a match: the bank line is unclaimed and the invoice gives the money back. */
export function unmatchLine(db, lineId) {
  const run = db.transaction(() => {
    const line = db.prepare('SELECT * FROM bank_lines WHERE id = ?').get(lineId);
    if (!line) throw new AccountsError('Bank line not found.', 404);
    if (line.status !== 'matched' || !line.invoice_id) throw new AccountsError('This bank line is not matched.', 409);
    const pay = db.prepare('SELECT * FROM invoice_payments WHERE bank_line_id = ?').get(lineId);
    const inv = getInvoice(db, line.invoice_id);
    const released = db.prepare(`
      UPDATE bank_lines SET status = 'unreconciled', invoice_id = NULL, matched_by = NULL, matched_at = NULL, updated_at = datetime('now')
      WHERE id = ? AND status = 'matched'
    `).run(lineId).changes;
    if (released !== 1) throw new AccountsError('Someone has already unmatched this bank line.', 409);
    if (pay) {
      db.prepare('DELETE FROM invoice_payments WHERE id = ?').run(pay.id);
      const after = { ...inv, amount_paid_paise: inv.amount_paid_paise - pay.received_paise, adjusted_paise: inv.adjusted_paise - pay.adjustment_paise };
      const status = inv.status === 'void' ? 'void' : statusAfter(after);
      db.prepare(`
        UPDATE invoices SET amount_paid_paise = ?, adjusted_paise = ?, status = ?,
          paid_at = CASE WHEN ? = 'paid' THEN paid_at ELSE NULL END, updated_at = datetime('now')
        WHERE id = ?
      `).run(after.amount_paid_paise, after.adjusted_paise, status, status, inv.id);
    }
    return { invoice: getInvoice(db, inv.id), line: getBankLine(db, lineId) };
  });
  return run.immediate();
}

/** The TDS receivable: shortfalls closed as tax the client deducted. */
export function tdsReceivable(db) {
  const rows = db.prepare(`
    SELECT p.*, i.invoice_no, i.currency, c.name AS client_name FROM invoice_payments p
    JOIN invoices i ON i.id = p.invoice_id JOIN crm_clients c ON c.id = i.client_id
    WHERE p.adjustment_kind = 'tds' ORDER BY p.paid_on DESC
  `).all();
  return { total_paise: rows.reduce((s, r) => s + r.adjustment_paise, 0), rows };
}

/**
 * What doesn't add up: invoices paid short (still owed after a bank payment),
 * invoices paid over, and money that fits no invoice.
 */
export function differences(db) {
  const out = [];
  const settledInvoices = db.prepare(`
    SELECT i.*, c.name AS client_name,
      (SELECT MAX(l.id) FROM bank_lines l WHERE l.invoice_id = i.id) AS last_line_id,
      (SELECT COUNT(*) FROM bank_lines l WHERE l.invoice_id = i.id) AS line_count
    FROM invoices i JOIN crm_clients c ON c.id = i.client_id
    WHERE i.status IN ('partially_paid', 'paid') AND EXISTS (SELECT 1 FROM bank_lines l WHERE l.invoice_id = i.id)
  `).all();
  for (const inv of settledInvoices) {
    const settled = inv.amount_paid_paise + inv.adjusted_paise;
    if (settled < inv.total_paise) {
      out.push({ kind: 'short', invoice_id: inv.id, invoice_no: inv.invoice_no, client_id: inv.client_id, client_name: inv.client_name,
        bank_line_id: inv.last_line_id, billed_paise: inv.total_paise, received_paise: inv.amount_paid_paise,
        difference_paise: inv.total_paise - settled, currency: inv.currency, due_on: inv.due_on });
    } else if (settled > inv.total_paise) {
      out.push({ kind: 'over', invoice_id: inv.id, invoice_no: inv.invoice_no, client_id: inv.client_id, client_name: inv.client_name,
        bank_line_id: inv.last_line_id, billed_paise: inv.total_paise, received_paise: inv.amount_paid_paise,
        difference_paise: settled - inv.total_paise, currency: inv.currency, due_on: inv.due_on });
    }
  }
  for (const line of listBankLines(db, { status: 'unreconciled' })) {
    if (candidates(db, line, { limit: 1 }).length) continue; // it fits an invoice: that's the matching screen's question
    out.push({ kind: 'unidentified', bank_line_id: line.id, value_date: line.value_date, reference: line.reference,
      narration: line.narration, counterparty: line.counterparty, received_paise: line.amount_paise,
      difference_paise: line.amount_paise, currency: line.currency, bank: `${line.bank_name} ••${line.last_four}` });
  }
  return out.map(d => ({
    ...d,
    difference_text: money(d.difference_paise, d.currency),
    received_text: money(d.received_paise, d.currency),
    billed_text: d.billed_paise !== undefined ? money(d.billed_paise, d.currency) : null,
  }));
}

/**
 * The email to a client about a difference, for staff to edit and send
 * themselves. Plain template: every figure comes from the invoice or the bank
 * line. NOTHING IS SENT FROM HERE.
 */
export function draftQuery(db, { kind, invoiceId = null, bankLineId = null, settings }) {
  const sign = settings?.supplier_name || 'Hyphening Media';
  if (kind === 'unidentified') {
    const line = getBankLine(db, bankLineId);
    const amount = money(line.amount_paise, line.currency);
    const body = [
      'Hello,',
      '',
      `We have received ${amount} on ${formatDate(line.value_date)} (bank reference ${line.reference})${line.counterparty ? ` from ${line.counterparty}` : ''}, and we could not tell which invoice it is for.`,
      line.narration ? `The bank's description reads: "${line.narration}".` : null,
      '',
      'Could you let us know which invoice or invoices this payment should settle?',
      '',
      'Thank you,',
      sign,
    ].filter(l => l !== null).join('\n');
    return { to: [], subject: `Payment of ${amount} received on ${formatDate(line.value_date)}`, body };
  }

  const inv = getInvoice(db, invoiceId);
  const billing = db.prepare('SELECT emails FROM client_billing WHERE client_id = ?').get(inv.client_id);
  const to = (() => { try { return JSON.parse(billing?.emails || '[]'); } catch { return []; } })();
  const payments = db.prepare(`
    SELECT l.reference, l.value_date, p.received_paise FROM invoice_payments p
    JOIN bank_lines l ON l.id = p.bank_line_id WHERE p.invoice_id = ? ORDER BY l.value_date
  `).all(inv.id);
  const m = (p) => money(p, inv.currency);
  const received = payments.map(p => `- ${m(p.received_paise)} on ${formatDate(p.value_date)} (reference ${p.reference})`);
  const settled = inv.amount_paid_paise + inv.adjusted_paise;

  if (kind === 'short') {
    const body = [
      'Hello,',
      '',
      `Thank you for your payment against invoice ${inv.invoice_no} dated ${formatDate(inv.issued_on)}, for ${inv.description}.`,
      '',
      `Invoice total: ${m(inv.total_paise)}`,
      'Received:',
      ...received,
      `Balance outstanding: ${m(inv.total_paise - settled)}`,
      '',
      'Could you let us know whether the balance is on its way, or whether something on the invoice needs a second look? If tax was deducted at source, please send us the TDS certificate and we will close the balance against it.',
      '',
      'Thank you,',
      sign,
    ].join('\n');
    return { to, subject: `Invoice ${inv.invoice_no}: balance of ${m(inv.total_paise - settled)}`, body };
  }

  if (kind === 'over') {
    const body = [
      'Hello,',
      '',
      `Thank you for your payment against invoice ${inv.invoice_no} dated ${formatDate(inv.issued_on)}.`,
      '',
      `Invoice total: ${m(inv.total_paise)}`,
      'Received:',
      ...received,
      `Paid over the invoice by: ${m(settled - inv.total_paise)}`,
      '',
      'Was the extra meant for another invoice? If not, we can hold it against your next invoice or refund it, whichever you prefer.',
      '',
      'Thank you,',
      sign,
    ].join('\n');
    return { to, subject: `Invoice ${inv.invoice_no}: ${m(settled - inv.total_paise)} received over the invoice`, body };
  }
  throw new AccountsError('Unknown kind of difference.');
}

