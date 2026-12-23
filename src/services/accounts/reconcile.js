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
 *
 * An invoice marked paid by hand (or imported from Zoho as paid) can be
 * matched too: the bank payment takes the place of the hand-made one, so
 * "paid" rests on the bank, and TDS the client kept back is recorded.
 * Unmatching puts the hand-made payment back exactly.
 */

import { AccountsError, money, formatDate, booksStart } from './util.js';
import { balanceOf, OPEN_STATUSES, getInvoice } from './billing.js';

export const TOLERANCE_BP = 200; // 2%
export const RESOLUTIONS = ['short_paid', 'tds', 'bank_charges', 'discount', 'rest_by_hand'];
/** TDS rates a client commonly deducts, on the value before GST. */
const TDS_RATES_BP = [100, 200, 500, 1000];
const DAY_MS = 86400000;
export const RESOLUTION_LABEL = {
  short_paid: 'Leave it short-paid (still owed)',
  tds: 'TDS deducted by the client',
  bank_charges: 'Bank charges',
  discount: 'Discount',
  rest_by_hand: 'Another payment covers the rest (keep it marked paid)',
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

/**
 * Paid invoices whose payment, or part of it, was only typed in: no bank line
 * behind it. `unproven_paise` is how much.
 */
export function unprovenInvoices(db) {
  return db.prepare(`
    SELECT i.*, c.name AS client_name, b.billing_name, SUM(p.received_paise) AS unproven_paise
    FROM invoices i JOIN crm_clients c ON c.id = i.client_id
    LEFT JOIN client_billing b ON b.client_id = i.client_id
    JOIN invoice_payments p ON p.invoice_id = i.id AND p.bank_line_id IS NULL AND p.received_paise > 0
    WHERE i.status = 'paid' GROUP BY i.id ORDER BY i.issued_on DESC, i.id DESC
  `).all();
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
  // Sorted as something else (a refund, a partner's money): not waiting for an invoice.
  // Nor is one from before the books start: that year is closed.
  if (status === 'unreconciled') { where.push('l.category IS NULL', 'l.value_date >= ?'); args.push(booksStart(db)); }
  if (bankAccountId) { where.push('l.bank_account_id = ?'); args.push(bankAccountId); }
  return db.prepare(`
    SELECT l.*, a.bank_name, a.last_four, i.invoice_no, c.name AS client_name,
      EXISTS (SELECT 1 FROM invoice_payments p WHERE p.bank_line_id = l.id AND p.replaced IS NOT NULL) AS replaced_by_hand
    FROM bank_lines l JOIN our_bank_accounts a ON a.id = l.bank_account_id
    LEFT JOIN invoices i ON i.id = l.invoice_id LEFT JOIN crm_clients c ON c.id = i.client_id
    WHERE ${where.join(' AND ')} ORDER BY l.value_date DESC, l.id DESC LIMIT 500
  `).all(...args).map(l => ({ ...l, amount_text: money(l.amount_paise, l.currency) }));
}

/** Banks cut names short and drop apostrophes: DIVYAS is DIVYA, INFERTILI is INFERTILITY. */
const sameWord = (a, b) => a === b || (Math.min(a.length, b.length) >= 5 && (a.startsWith(b) || b.startsWith(a)));

/** The TDS rate (bp) that explains a shortfall, to within the rupee banks round to; null if none. */
function tdsRateFor(inv, shortfall) {
  if (shortfall <= 0) return null;
  return TDS_RATES_BP.find(bp => Math.abs(Math.round((inv.subtotal_paise * bp) / 10000) - shortfall) <= 100) ?? null;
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
  const textWords = words(text);
  const names = [inv.client_name, inv.billing_name].filter(Boolean);
  const hit = names.some(n => {
    const w = words(n);
    return w.length && w.filter(x => textWords.some(t => sameWord(t, x))).length >= Math.min(2, w.length);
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
  const daysAfterIssue = (inv) => (Date.parse(line.value_date) - Date.parse(inv.issued_on)) / DAY_MS;
  // An invoice marked paid by hand fits only a payment made around or after it was issued.
  const byHand = unprovenInvoices(db).filter(i => !(daysAfterIssue(i) < -31));
  for (const inv of [...openInvoices(db), ...byHand]) {
    if (inv.currency !== line.currency) continue;
    const markedPaid = inv.status === 'paid';
    const balance = markedPaid ? inv.unproven_paise : balanceOf(inv);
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
    const tdsBp = tdsRateFor(inv, -variance);
    if (tdsBp) {
      if (confidence !== 'medium') confidence = h.score > 0 ? 'medium' : 'low';
      reason = `${reason || `Short by ${money(-variance, inv.currency)}.`} That is ${tdsBp / 100}% TDS on the value before GST.`;
    }
    if (!confidence) continue;
    scored.push({ inv, confidence, variance, reason, hints: h, balance, markedPaid, tdsBp });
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
    || Math.abs(a.variance) - Math.abs(b.variance)
    // The same amount every month: the invoice issued nearest the payment first.
    || (a.markedPaid && b.markedPaid ? Math.abs(daysAfterIssue(a.inv)) - Math.abs(daysAfterIssue(b.inv)) : 0) || (a.inv.due_on || '').localeCompare(b.inv.due_on || ''));

  return scored.slice(0, limit).map(c => ({
    confidence: c.confidence,
    reason: c.reason,
    hints: c.hints.reasons,
    variance_paise: c.variance,
    suggested_resolution: c.tdsBp ? 'tds' : null,
    invoice: {
      id: c.inv.id, invoice_no: c.inv.invoice_no, client_id: c.inv.client_id, client_name: c.inv.client_name,
      total_paise: c.inv.total_paise, balance_paise: c.balance, due_on: c.inv.due_on, issued_on: c.inv.issued_on, currency: c.inv.currency,
      total_text: money(c.inv.total_paise, c.inv.currency), balance_text: money(c.balance, c.inv.currency),
      marked_paid: c.markedPaid,
    },
  }));
}

/**
 * Take `paise` off the payments typed in by hand for an invoice, oldest first,
 * and return what was taken, to put back if the match is undone.
 */
function takeByHand(db, invoiceId, paise) {
  const rows = db.prepare('SELECT * FROM invoice_payments WHERE invoice_id = ? AND bank_line_id IS NULL AND received_paise > 0 ORDER BY paid_on, id').all(invoiceId);
  const taken = [];
  let left = paise;
  for (const r of rows) {
    if (left <= 0) break;
    const part = Math.min(left, r.received_paise);
    if (part === r.received_paise && !r.adjustment_paise) db.prepare('DELETE FROM invoice_payments WHERE id = ?').run(r.id);
    else db.prepare('UPDATE invoice_payments SET received_paise = received_paise - ? WHERE id = ?').run(part, r.id);
    taken.push({ paise: part, paid_on: r.paid_on, note: r.note, created_by: r.created_by });
    left -= part;
  }
  return taken;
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
 * paid; recorded as a TDS receivable), bank charges, or a discount. For an
 * invoice marked paid by hand it can also be rest_by_hand: another payment
 * covers the rest, which stays as typed until that one is matched.
 * One IMMEDIATE transaction: the claim, then the invoice, then the payment row.
 */
export function matchLine(db, lineId, invoiceId, { resolution = 'short_paid', userId = null } = {}) {
  if (!RESOLUTIONS.includes(resolution)) throw new AccountsError('Unknown way to treat the shortfall.');
  const run = db.transaction(() => {
    const line = db.prepare('SELECT * FROM bank_lines WHERE id = ?').get(lineId);
    if (!line) throw new AccountsError('Bank line not found.', 404);
    if (line.direction !== 'credit') throw new AccountsError('Only money received can settle an invoice.');
    const inv = getInvoice(db, invoiceId);
    const unproven = inv.status === 'paid'
      ? db.prepare('SELECT COALESCE(SUM(received_paise), 0) AS p FROM invoice_payments WHERE invoice_id = ? AND bank_line_id IS NULL').get(invoiceId).p : 0;
    const byHand = unproven > 0;
    if (!byHand && !OPEN_STATUSES.includes(inv.status)) {
      throw new AccountsError(inv.status === 'paid' ? `Invoice ${inv.invoice_no || inv.id} is already paid by the bank payments matched to it.`
        : `Invoice ${inv.invoice_no || inv.id} is not open (it is ${inv.status}).`, 409);
    }
    if (resolution === 'rest_by_hand' && !byHand) throw new AccountsError('Only an invoice marked paid by hand can keep the rest as marked paid.');
    if (inv.currency !== line.currency) throw new AccountsError(`The invoice is in ${inv.currency} and the money in ${line.currency}.`);
    const balance = byHand ? unproven : balanceOf(inv);
    if (balance <= 0) throw new AccountsError('This invoice has nothing left to pay.', 409);

    // The race is decided here, in the database.
    const claimed = db.prepare(`
      UPDATE bank_lines SET status = 'matched', invoice_id = ?, matched_by = ?, matched_at = datetime('now'), updated_at = datetime('now')
      WHERE id = ? AND status = 'unreconciled' AND invoice_id IS NULL
    `).run(invoiceId, userId, lineId).changes;
    if (claimed !== 1) throw new AccountsError('Someone has already matched this bank line. Refresh to see where it went.', 409);

    const received = line.amount_paise;
    const shortfall = Math.max(0, balance - received);
    const adjustment = shortfall > 0 && !['short_paid', 'rest_by_hand'].includes(resolution) ? shortfall : 0;
    const kind = adjustment > 0 ? resolution : null;
    // The bank payment takes the place of what was typed in: all of it, or only its own amount when the rest stays.
    const replaced = byHand ? takeByHand(db, invoiceId, resolution === 'rest_by_hand' ? Math.min(received, unproven) : unproven) : [];
    const replacedPaise = replaced.reduce((s, r) => s + r.paise, 0);

    db.prepare(`
      INSERT INTO invoice_payments (invoice_id, bank_line_id, received_paise, adjustment_paise, adjustment_kind, paid_on, created_by, replaced)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(invoiceId, lineId, received, adjustment, kind, line.value_date, userId, byHand ? JSON.stringify(replaced) : null);

    const after = { ...inv, amount_paid_paise: inv.amount_paid_paise - replacedPaise + received, adjusted_paise: inv.adjusted_paise + adjustment };
    const status = statusAfter(after);
    db.prepare(`
      UPDATE invoices SET amount_paid_paise = ?, adjusted_paise = ?, status = ?,
        paid_at = CASE WHEN ? = 'paid' THEN ? ELSE ? END, updated_at = datetime('now')
      WHERE id = ?
    `).run(after.amount_paid_paise, after.adjusted_paise, status, status, byHand ? lastPaidOn(db, invoiceId) : line.value_date, byHand ? null : inv.paid_at, invoiceId);

    return { invoice: getInvoice(db, invoiceId), received_paise: received, shortfall_paise: shortfall, adjustment_kind: kind, status };
  });
  return run.immediate();
}

/** The date of the last payment on an invoice. */
const lastPaidOn = (db, invoiceId) => db.prepare('SELECT MAX(paid_on) AS d FROM invoice_payments WHERE invoice_id = ?').get(invoiceId).d;

/**
 * Undo a match: the bank line is unclaimed and the invoice gives the money
 * back. A payment typed in by hand that this one replaced is put back.
 */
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
      // Never more than is left unsettled: another bank payment may have covered part of it since.
      let room = Math.max(0, inv.total_paise - (inv.amount_paid_paise - pay.received_paise) - (inv.adjusted_paise - pay.adjustment_paise));
      const putBack = [];
      for (const r of pay.replaced ? JSON.parse(pay.replaced) : []) {
        const paise = Math.min(room, r.paise);
        if (paise > 0) putBack.push({ ...r, paise });
        room -= paise;
      }
      for (const r of putBack) {
        db.prepare('INSERT INTO invoice_payments (invoice_id, received_paise, paid_on, note, created_by) VALUES (?, ?, ?, ?, ?)')
          .run(inv.id, r.paise, r.paid_on, r.note, r.created_by);
      }
      const backPaise = putBack.reduce((s, r) => s + r.paise, 0);
      const after = { ...inv, amount_paid_paise: inv.amount_paid_paise - pay.received_paise + backPaise, adjusted_paise: inv.adjusted_paise - pay.adjustment_paise };
      const status = inv.status === 'void' ? 'void' : statusAfter(after);
      db.prepare(`
        UPDATE invoices SET amount_paid_paise = ?, adjusted_paise = ?, status = ?,
          paid_at = CASE WHEN ? = 'paid' THEN ? ELSE NULL END, updated_at = datetime('now')
        WHERE id = ?
      `).run(after.amount_paid_paise, after.adjusted_paise, status, status, putBack.length ? lastPaidOn(db, inv.id) : inv.paid_at, inv.id);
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

