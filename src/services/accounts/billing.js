/**
 * Accounts — setup and invoices (adapted from F16s's PlatformBilling).
 *
 * The life of an invoice: a DRAFT is made by staff, or by the daily run for a
 * client set to auto-draft. A draft has no number and is never sent. APPROVING
 * it is the only way an invoice reaches a client: approval gives it the next
 * number of the financial year, freezes both parties' details onto it, and
 * (in the route) mails the PDF. After that: reminders, a new due date, money
 * matched from the bank or "mark paid", or void.
 *
 * Every function takes the database handle first, so the tests can run two
 * approvals from two separate connections at the same moment.
 */

import {
  AccountsError, applyBp, toPaise, percentToBp, bpToPercent, money, todayIST, addDays,
  addMonthsNoOverflow, financialYear, formatDate, parseIsoDate, daysBetween,
} from './util.js';

/** Clients that can be billed: active marketing clients. Artist curation lives on Muse-ing now. */
export const BILLABLE_CLIENT_SQL = "c.is_active = 1 AND c.client_type IN ('marketing', 'both')";
export const OPEN_STATUSES = ['sent', 'partially_paid'];
const CYCLE_MONTHS = { monthly: 1, quarterly: 3, one_off: null };

const clean = (v, max = 500) => {
  const s = String(v ?? '').trim();
  return s ? s.slice(0, max) : null;
};
const json = (v, fallback) => {
  try { return v ? JSON.parse(v) : fallback; } catch { return fallback; }
};

// ---------------------------------------------------------------- settings

export function getSettings(db) {
  db.prepare('INSERT OR IGNORE INTO billing_settings (id) VALUES (1)').run();
  const row = db.prepare('SELECT * FROM billing_settings WHERE id = 1').get();
  return { ...row, tax_percent: bpToPercent(row.tax_percent_bp) };
}

export function saveSettings(db, input) {
  const bp = percentToBp(input.tax_percent);
  if (bp === undefined) throw new AccountsError('Tax % must be a number between 0 and 100, or empty for no tax.');
  const dueDays = Number(input.due_days);
  if (!Number.isInteger(dueDays) || dueDays < 0 || dueDays > 365) throw new AccountsError('Days to pay must be a whole number from 0 to 365.');
  const prefix = clean(input.invoice_prefix, 8) || 'HYP';
  if (!/^[A-Z0-9]{2,8}$/.test(prefix)) throw new AccountsError('The invoice prefix is 2 to 8 capital letters or digits, like HYP.');
  getSettings(db);
  db.prepare(`
    UPDATE billing_settings SET supplier_name = ?, supplier_address = ?, supplier_tax_id = ?, payment_details = ?,
      tax_percent_bp = ?, due_days = ?, invoice_prefix = ?, updated_at = datetime('now') WHERE id = 1
  `).run(clean(input.supplier_name, 150), clean(input.supplier_address, 1000), clean(input.supplier_tax_id, 30)?.toUpperCase() ?? null,
    clean(input.payment_details, 1000), bp, dueDays, prefix);
  return getSettings(db);
}

// ---------------------------------------------------------------- our bank accounts

export function listBankAccounts(db) {
  return db.prepare(`
    SELECT a.*, (SELECT COUNT(*) FROM bank_lines l WHERE l.bank_account_id = a.id) AS line_count
    FROM our_bank_accounts a ORDER BY a.is_active DESC, a.bank_name, a.id
  `).all();
}

function bankAccountFields(input) {
  const bankName = clean(input.bank_name, 100);
  const lastFour = String(input.last_four ?? '').trim();
  const ifsc = clean(input.ifsc, 11)?.toUpperCase() ?? null;
  const currency = (clean(input.currency, 3) || 'INR').toUpperCase();
  if (!bankName) throw new AccountsError('Bank name is required.');
  if (!/^\d{4}$/.test(lastFour)) throw new AccountsError('Last 4 digits must be exactly four digits.');
  if (ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) throw new AccountsError('That IFSC does not look right (like HDFC0001234).');
  if (!/^[A-Z]{3}$/.test(currency)) throw new AccountsError('Currency is a 3-letter code like INR.');
  return { bankName, lastFour, ifsc, currency };
}

export function createBankAccount(db, input) {
  const f = bankAccountFields(input);
  const id = db.prepare('INSERT INTO our_bank_accounts (bank_name, last_four, ifsc, currency) VALUES (?, ?, ?, ?)')
    .run(f.bankName, f.lastFour, f.ifsc, f.currency).lastInsertRowid;
  return db.prepare('SELECT * FROM our_bank_accounts WHERE id = ?').get(id);
}

export function updateBankAccount(db, id, input) {
  const row = db.prepare('SELECT * FROM our_bank_accounts WHERE id = ?').get(id);
  if (!row) throw new AccountsError('Bank account not found.', 404);
  const f = bankAccountFields(input);
  db.prepare(`UPDATE our_bank_accounts SET bank_name = ?, last_four = ?, ifsc = ?, currency = ?, is_active = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(f.bankName, f.lastFour, f.ifsc, f.currency, input.is_active === false || input.is_active === 0 ? 0 : 1, id);
  return db.prepare('SELECT * FROM our_bank_accounts WHERE id = ?').get(id);
}

// ---------------------------------------------------------------- client billing

function accountShape(row, client) {
  return {
    client_id: client.id,
    client_name: client.name,
    price_paise: row?.price_paise ?? null,
    currency: row?.currency || 'INR',
    cycle: row?.cycle || 'monthly',
    auto_draft: Boolean(row?.auto_draft),
    next_invoice_on: row?.next_invoice_on ?? null,
    billing_name: row?.billing_name ?? null,
    billing_address: row?.billing_address ?? null,
    billing_tax_id: row?.billing_tax_id ?? null,
    emails: json(row?.emails, []),
    whatsapp: row?.whatsapp ?? null,
    due_days: row?.due_days ?? null,
    saved: Boolean(row),
  };
}

export function getClient(db, clientId) {
  const client = db.prepare(`SELECT c.id, c.name FROM crm_clients c WHERE c.id = ? AND ${BILLABLE_CLIENT_SQL}`).get(clientId);
  if (!client) throw new AccountsError('Client not found, or not a billable client.', 404);
  return client;
}

export function getClientBilling(db, clientId) {
  const client = getClient(db, clientId);
  return accountShape(db.prepare('SELECT * FROM client_billing WHERE client_id = ?').get(clientId), client);
}

export function listClientBilling(db) {
  const clients = db.prepare(`SELECT c.id, c.name FROM crm_clients c WHERE ${BILLABLE_CLIENT_SQL} ORDER BY c.name`).all();
  const rows = new Map(db.prepare('SELECT * FROM client_billing').all().map(r => [r.client_id, r]));
  return clients.map(c => accountShape(rows.get(c.id), c));
}

export function saveClientBilling(db, clientId, input) {
  getClient(db, clientId);
  let price = null;
  if (input.price !== undefined && input.price !== null && String(input.price).trim() !== '') {
    price = toPaise(input.price);
    if (price === null || price < 0) throw new AccountsError('Price must be an amount like 50000 or 50,000.00.');
  }
  const cycle = input.cycle || 'monthly';
  if (!(cycle in CYCLE_MONTHS)) throw new AccountsError('Billing cycle is monthly, quarterly or one-off.');
  const autoDraft = Boolean(input.auto_draft) && cycle !== 'one_off';
  let next = null;
  if (input.next_invoice_on) {
    next = parseIsoDate(input.next_invoice_on);
    if (!next) throw new AccountsError('The next invoice date is not a date.');
  }
  if (autoDraft && (!price || !next)) throw new AccountsError('To draft automatically, set a price and the date the next cycle starts.');
  const raw = Array.isArray(input.emails) ? input.emails : String(input.emails ?? '').split(/[\s,;]+/);
  const emails = [...new Set(raw.map(e => String(e).trim().toLowerCase()).filter(Boolean))];
  const bad = emails.find(e => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
  if (bad) throw new AccountsError(`"${bad}" is not an email address.`);
  let whatsapp = String(input.whatsapp ?? '').replace(/[^\d]/g, '');
  if (whatsapp && whatsapp.length === 10) whatsapp = `91${whatsapp}`; // a 10-digit Indian mobile
  if (whatsapp && (whatsapp.length < 11 || whatsapp.length > 15)) throw new AccountsError('WhatsApp number: the full number with country code, like 91 98123 45678.');
  let dueDays = null;
  if (input.due_days !== undefined && input.due_days !== null && String(input.due_days).trim() !== '') {
    dueDays = Number(input.due_days);
    if (!Number.isInteger(dueDays) || dueDays < 0 || dueDays > 365) throw new AccountsError('Days to pay must be a whole number from 0 to 365, or empty for the usual.');
  }
  const currency = (clean(input.currency, 3) || 'INR').toUpperCase();
  db.prepare(`
    INSERT INTO client_billing (client_id, price_paise, currency, cycle, auto_draft, next_invoice_on, billing_name,
      billing_address, billing_tax_id, emails, whatsapp, due_days, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(client_id) DO UPDATE SET price_paise = excluded.price_paise, currency = excluded.currency,
      cycle = excluded.cycle, auto_draft = excluded.auto_draft, next_invoice_on = excluded.next_invoice_on,
      billing_name = excluded.billing_name, billing_address = excluded.billing_address,
      billing_tax_id = excluded.billing_tax_id, emails = excluded.emails, whatsapp = excluded.whatsapp,
      due_days = excluded.due_days, updated_at = datetime('now')
  `).run(clientId, price, currency, cycle, autoDraft ? 1 : 0, next, clean(input.billing_name, 150), clean(input.billing_address, 1000),
    clean(input.billing_tax_id, 30)?.toUpperCase() ?? null, JSON.stringify(emails), whatsapp || null, dueDays);
  return getClientBilling(db, clientId);
}

// ---------------------------------------------------------------- tax

/**
 * The tax on a subtotal. None until staff type a rate. In India: CGST + SGST
 * when both GSTINs start with the same state code, IGST when they differ, and
 * one unsplit GST line while either GSTIN is missing.
 */
export function taxFor(settings, billTaxId, subtotalPaise) {
  const bp = settings.tax_percent_bp;
  if (bp === null || bp === undefined || bp <= 0) {
    return { tax_percent_bp: null, tax_kind: null, tax_paise: 0, total_paise: subtotalPaise };
  }
  const ours = String(settings.supplier_tax_id || '').trim().toUpperCase();
  const theirs = String(billTaxId || '').trim().toUpperCase();
  const kind = !ours || !theirs ? 'gst' : ours.slice(0, 2) === theirs.slice(0, 2) ? 'cgst_sgst' : 'igst';
  const tax = applyBp(subtotalPaise, bp);
  return { tax_percent_bp: bp, tax_kind: kind, tax_paise: tax, total_paise: subtotalPaise + tax };
}

/** CGST and SGST are the two halves of the tax; an odd paisa goes on SGST so they add up to it. */
export function splitTax(taxPaise) {
  const first = Math.floor(taxPaise / 2);
  return [first, taxPaise - first];
}

// ---------------------------------------------------------------- invoices

function supplierOf(settings) {
  return { name: settings.supplier_name, address: settings.supplier_address, tax_id: settings.supplier_tax_id, payment_details: settings.payment_details };
}
function billToOf(db, clientId) {
  const acc = getClientBilling(db, clientId);
  return { name: acc.billing_name || acc.client_name, address: acc.billing_address, tax_id: acc.billing_tax_id };
}

/** Balance still owed: total less what was received and what was written off (TDS, charges, discount). */
export const balanceOf = (inv) => inv.total_paise - inv.amount_paid_paise - inv.adjusted_paise;

export function isOverdue(inv, today = todayIST()) {
  return OPEN_STATUSES.includes(inv.status) && Boolean(inv.due_on) && inv.due_on < today && balanceOf(inv) > 0;
}

/** An invoice row as the API shows it. */
export function shapeInvoice(inv, today = todayIST()) {
  if (!inv) return null;
  const overdue = isOverdue(inv, today);
  return {
    ...inv,
    supplier: json(inv.supplier, null),
    bill_to: json(inv.bill_to, null),
    sent_to: json(inv.sent_to, []),
    tax_percent: bpToPercent(inv.tax_percent_bp),
    balance_paise: balanceOf(inv),
    overdue,
    days_overdue: overdue ? daysBetween(inv.due_on, today) : 0,
    total_text: money(inv.total_paise, inv.currency),
    balance_text: money(balanceOf(inv), inv.currency),
  };
}

export function getInvoice(db, id) {
  const inv = db.prepare(`
    SELECT i.*, c.name AS client_name FROM invoices i JOIN crm_clients c ON c.id = i.client_id WHERE i.id = ?
  `).get(id);
  if (!inv) throw new AccountsError('Invoice not found.', 404);
  return inv;
}

export function listInvoices(db, { clientId = null, status = null } = {}) {
  const where = [];
  const args = [];
  if (clientId) { where.push('i.client_id = ?'); args.push(clientId); }
  if (status === 'open') where.push("i.status IN ('sent', 'partially_paid')");
  else if (status === 'overdue') { where.push("i.status IN ('sent', 'partially_paid') AND i.due_on < ?"); args.push(todayIST()); }
  else if (status) { where.push('i.status = ?'); args.push(status); }
  const rows = db.prepare(`
    SELECT i.*, c.name AS client_name FROM invoices i JOIN crm_clients c ON c.id = i.client_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY CASE i.status WHEN 'draft' THEN 0 ELSE 1 END, COALESCE(i.issued_on, i.created_at) DESC, i.id DESC
    LIMIT 500
  `).all(...args);
  const today = todayIST();
  return rows.map(r => shapeInvoice(r, today));
}

/** A draft. With no amount it is the client's price; with no period, a one-off. */
export function createDraft(db, clientId, { amount = null, description = null, periodFrom = null, periodTo = null, userId = null } = {}) {
  const account = getClientBilling(db, clientId);
  const subtotal = amount === null || amount === undefined || String(amount).trim() === '' ? account.price_paise : toPaise(amount);
  if (!subtotal || subtotal <= 0) throw new AccountsError('Set a price for this client first, or type the amount.');
  const from = periodFrom ? parseIsoDate(periodFrom) : null;
  const to = periodTo ? parseIsoDate(periodTo) : null;
  if ((periodFrom && !from) || (periodTo && !to)) throw new AccountsError('The period dates are not dates.');
  if (from && to && to < from) throw new AccountsError('The period ends before it starts.');
  if (from && db.prepare("SELECT 1 FROM invoices WHERE client_id = ? AND period_from = ? AND status != 'void'").get(clientId, from)) {
    throw new AccountsError(`There is already an invoice for the period starting ${formatDate(from)}.`, 409);
  }
  const desc = clean(description, 255) || `Hyphening Media services${from && to ? `, ${formatDate(from)} to ${formatDate(to)}` : ''}`;
  const settings = getSettings(db);
  const tax = taxFor(settings, account.billing_tax_id, subtotal);
  const id = db.prepare(`
    INSERT INTO invoices (client_id, status, period_from, period_to, description, currency, subtotal_paise,
      tax_percent_bp, tax_kind, tax_paise, total_paise, created_by)
    VALUES (?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(clientId, from, to, desc, account.currency, subtotal, tax.tax_percent_bp, tax.tax_kind, tax.tax_paise, tax.total_paise, userId).lastInsertRowid;
  return getInvoice(db, id);
}

/** Change a draft's amount, description or period. Approved invoices are frozen. */
export function updateDraft(db, id, input) {
  const inv = getInvoice(db, id);
  if (inv.status !== 'draft') throw new AccountsError('Only a draft can be edited.', 409);
  const subtotal = input.amount !== undefined ? toPaise(input.amount) : inv.subtotal_paise;
  if (!subtotal || subtotal <= 0) throw new AccountsError('The amount must be more than zero.');
  const desc = input.description !== undefined ? clean(input.description, 255) : inv.description;
  if (!desc) throw new AccountsError('The description cannot be empty.');
  const account = getClientBilling(db, inv.client_id);
  const tax = taxFor(getSettings(db), account.billing_tax_id, subtotal);
  db.prepare(`UPDATE invoices SET subtotal_paise = ?, description = ?, tax_percent_bp = ?, tax_kind = ?, tax_paise = ?, total_paise = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(subtotal, desc, tax.tax_percent_bp, tax.tax_kind, tax.tax_paise, tax.total_paise, id);
  return getInvoice(db, id);
}

/**
 * Approve a draft: number it and freeze both parties onto it. Sending is the
 * route's next step. Runs as one IMMEDIATE transaction: SQLite's write lock is
 * taken before the counter is read, so two approvals at the same moment, from
 * any two server processes, take their numbers one after the other.
 */
export function approveInvoice(db, id, { userId = null, message = null, dueOn = null, today = todayIST() } = {}) {
  const run = db.transaction(() => {
    const inv = getInvoice(db, id);
    if (inv.status !== 'draft') throw new AccountsError('Only a draft can be approved.', 409);
    const settings = getSettings(db);
    if (!clean(settings.supplier_name)) throw new AccountsError('Fill in "Our details" in Setup first: the invoice has to say who it is from.');
    const account = getClientBilling(db, inv.client_id);
    let due = dueOn ? parseIsoDate(dueOn) : addDays(today, account.due_days ?? settings.due_days);
    if (!due) throw new AccountsError('The due date is not a date.');
    if (due < today) throw new AccountsError('The due date is before today.');
    const tax = taxFor(settings, account.billing_tax_id, inv.subtotal_paise);
    const fy = financialYear(today);
    const { last_no: n } = db.prepare(`
      INSERT INTO invoice_counters (fy, last_no) VALUES (?, 1)
      ON CONFLICT(fy) DO UPDATE SET last_no = last_no + 1
      RETURNING last_no
    `).get(fy);
    const invoiceNo = `${settings.invoice_prefix}-${fy}-${String(n).padStart(4, '0')}`;
    const changed = db.prepare(`
      UPDATE invoices SET invoice_no = ?, status = 'sent', issued_on = ?, due_on = ?, message = ?,
        tax_percent_bp = ?, tax_kind = ?, tax_paise = ?, total_paise = ?,
        supplier = ?, bill_to = ?, approved_by = ?, updated_at = datetime('now')
      WHERE id = ? AND status = 'draft'
    `).run(invoiceNo, today, due, clean(message, 2000), tax.tax_percent_bp, tax.tax_kind, tax.tax_paise, tax.total_paise,
      JSON.stringify(supplierOf(settings)), JSON.stringify(billToOf(db, inv.client_id)), userId, id).changes;
    if (changed !== 1) throw new AccountsError('Only a draft can be approved.', 409);
    return getInvoice(db, id);
  });
  return run.immediate();
}

/** Where an approved invoice's mail goes: the client's billing addresses. */
export function recipientsFor(db, inv) {
  return getClientBilling(db, inv.client_id).emails;
}

export function recordSent(db, id, { to, reminder = false, error = null }) {
  if (error) {
    db.prepare("UPDATE invoices SET send_error = ?, updated_at = datetime('now') WHERE id = ?").run(String(error).slice(0, 500), id);
  } else if (reminder) {
    db.prepare("UPDATE invoices SET reminded_at = datetime('now'), send_error = NULL, updated_at = datetime('now') WHERE id = ?").run(id);
  } else {
    db.prepare("UPDATE invoices SET sent_at = datetime('now'), sent_to = ?, send_error = NULL, updated_at = datetime('now') WHERE id = ?").run(JSON.stringify(to), id);
  }
  return getInvoice(db, id);
}

export function changeDueDate(db, id, dueOn) {
  const inv = getInvoice(db, id);
  if (!OPEN_STATUSES.includes(inv.status)) throw new AccountsError('Only an approved, unpaid invoice has a due date to change.', 409);
  const due = parseIsoDate(dueOn);
  if (!due) throw new AccountsError('The due date is not a date.');
  if (inv.issued_on && due < inv.issued_on) throw new AccountsError('The due date is before the invoice date.');
  db.prepare("UPDATE invoices SET due_on = ?, updated_at = datetime('now') WHERE id = ?").run(due, id);
  return getInvoice(db, id);
}

/**
 * Staff mark an invoice paid by hand (money that came some other way). The
 * balance is recorded as received on that date, with the note.
 */
export function markPaid(db, id, { paidOn, note = null, userId = null } = {}) {
  const run = db.transaction(() => {
    const inv = getInvoice(db, id);
    if (!OPEN_STATUSES.includes(inv.status)) throw new AccountsError('Only an approved, unpaid invoice can be marked paid.', 409);
    const date = paidOn ? parseIsoDate(paidOn) : todayIST();
    if (!date) throw new AccountsError('The paid date is not a date.');
    const balance = balanceOf(inv);
    db.prepare('INSERT INTO invoice_payments (invoice_id, received_paise, paid_on, note, created_by) VALUES (?, ?, ?, ?, ?)')
      .run(id, balance, date, clean(note, 255), userId);
    db.prepare(`UPDATE invoices SET status = 'paid', amount_paid_paise = amount_paid_paise + ?, paid_at = ?, paid_note = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(balance, date, clean(note, 255), id);
    return getInvoice(db, id);
  });
  return run.immediate();
}

/** A draft is thrown away; an approved, unpaid invoice keeps its number and is marked void. */
export function voidInvoice(db, id) {
  const run = db.transaction(() => {
    const inv = getInvoice(db, id);
    if (inv.status === 'draft') {
      db.prepare("DELETE FROM invoices WHERE id = ? AND status = 'draft'").run(id);
      return null;
    }
    if (inv.status !== 'sent' || inv.amount_paid_paise > 0 || inv.adjusted_paise > 0) {
      throw new AccountsError('Only an unpaid invoice can be voided. Unmatch its payments first.', 409);
    }
    // The period is freed so the cycle can be invoiced again.
    db.prepare(`UPDATE invoices SET status = 'void', voided_at = datetime('now'), period_from = NULL, period_to = NULL, updated_at = datetime('now') WHERE id = ? AND status = 'sent'`).run(id);
    return getInvoice(db, id);
  });
  return run.immediate();
}

/**
 * The daily run: a draft for every cycle that has started, for each client on
 * auto-draft with a price. Fires twice, drafts once (one invoice per client
 * per period); missed for a while, catches up (at most a year per run).
 * NEVER sends: a staff click does that.
 */
export function draftDue(db, today = todayIST()) {
  let made = 0;
  const accounts = db.prepare(`
    SELECT b.* FROM client_billing b JOIN crm_clients c ON c.id = b.client_id
    WHERE ${BILLABLE_CLIENT_SQL} AND b.auto_draft = 1 AND b.price_paise > 0 AND b.cycle != 'one_off'
      AND b.next_invoice_on IS NOT NULL AND b.next_invoice_on <= ?
  `).all(today);
  for (const acc of accounts) {
    let from = acc.next_invoice_on;
    for (let i = 0; i < 12 && from <= today; i++) {
      const next = addMonthsNoOverflow(from, CYCLE_MONTHS[acc.cycle]);
      db.transaction(() => {
        const exists = db.prepare("SELECT 1 FROM invoices WHERE client_id = ? AND period_from = ? AND status != 'void'").get(acc.client_id, from);
        if (!exists) {
          createDraft(db, acc.client_id, { periodFrom: from, periodTo: addDays(next, -1) });
          made++;
        }
        db.prepare('UPDATE client_billing SET next_invoice_on = ? WHERE client_id = ?').run(next, acc.client_id);
      }).immediate();
      from = next;
    }
  }
  return made;
}

/** What the client's portal says about money owed: nothing, or the oldest unpaid invoice. */
export function portalNotice(db, clientId, today = todayIST()) {
  const open = db.prepare(`SELECT * FROM invoices WHERE client_id = ? AND status IN ('sent', 'partially_paid') ORDER BY due_on, id`).all(clientId);
  if (!open.length) return null;
  const first = open[0];
  return {
    state: isOverdue(first, today) ? 'overdue' : 'due',
    invoice_no: first.invoice_no,
    balance_text: money(balanceOf(first), first.currency),
    due_on: first.due_on,
    count: open.length,
  };
}
