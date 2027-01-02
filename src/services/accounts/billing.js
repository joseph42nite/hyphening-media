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
  addMonthsNoOverflow, numberingYear, formatInvoiceNumber, formatDate, parseIsoDate, daysBetween,
  GST_STATES, GSTIN_RE, gstinState, qtyToX100, x100ToQty,
} from './util.js';
import { computeInvoice, taxKindFor, splitTax } from './lines.js';

export { splitTax };

/** Clients that can be billed: active ones; a past client is not. */
export const BILLABLE_CLIENT_SQL = "c.is_active = 1";
/** Where an invoice not raised here came from. */
export const SOURCE_NAME = { zoho: 'Zoho', 'muse-ing': 'Muse-ing' };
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

export function getSettings(db, today = todayIST()) {
  db.prepare('INSERT OR IGNORE INTO billing_settings (id) VALUES (1)').run();
  const row = db.prepare('SELECT * FROM billing_settings WHERE id = 1').get();
  const year = numberingYear(row, today);
  const last = lastInvoiceNumber(db, year.key);
  return {
    ...row,
    tax_percent: bpToPercent(row.tax_percent_bp),
    // Where the numbering stands this year: the last number given, and the next invoice's.
    numbering: { year: year.text, last_no: last, next_invoice_no: formatInvoiceNumber(row, year.text, last + 1) },
  };
}

/** Take the next invoice number of a date's year. Callers hold a write transaction, so no number is given twice. */
export function nextInvoiceNumber(db, settings, date) {
  const year = numberingYear(settings, date);
  const nextNo = db.prepare(`
    INSERT INTO invoice_counters (fy, last_no) VALUES (?, 1)
    ON CONFLICT(fy) DO UPDATE SET last_no = last_no + 1
    RETURNING last_no
  `);
  // A number already on an invoice (one imported, say) is passed over, never given twice.
  for (let tries = 0; tries <= 1000; tries++) {
    const candidate = formatInvoiceNumber(settings, year.text, nextNo.get(year.key).last_no);
    if (!db.prepare('SELECT 1 FROM invoices WHERE invoice_no = ?').get(candidate)) return candidate;
  }
  throw new AccountsError('Could not find a free invoice number: check the numbering in Setup.', 409);
}

/** The last number given in a numbering year, 0 if none yet. */
function lastInvoiceNumber(db, key) {
  return db.prepare('SELECT last_no FROM invoice_counters WHERE fy = ?').get(key)?.last_no ?? 0;
}

/**
 * Carry the numbering on from invoices made elsewhere: the next invoice this
 * year is lastNo + 1. It only goes forward, so a number already given is never
 * given again.
 */
export function setLastInvoiceNumber(db, lastNo, today = todayIST()) {
  const n = Number(lastNo);
  if (!Number.isInteger(n) || n < 0 || n > 999999) throw new AccountsError('The last invoice number is a whole number, like 35.');
  const run = db.transaction(() => {
    const settings = getSettings(db, today);
    const year = numberingYear(settings, today);
    const current = lastInvoiceNumber(db, year.key);
    if (n < current) {
      throw new AccountsError(`Numbering is already at ${formatInvoiceNumber(settings, year.text, current)}. It can only go forward, so no number is given twice.`, 409);
    }
    db.prepare('INSERT INTO invoice_counters (fy, last_no) VALUES (?, ?) ON CONFLICT(fy) DO UPDATE SET last_no = excluded.last_no').run(year.key, n);
    return getSettings(db, today);
  });
  return run.immediate();
}

export function saveSettings(db, input) {
  const bp = percentToBp(input.tax_percent);
  if (bp === undefined) throw new AccountsError('Tax % must be a number between 0 and 100, or empty for no tax.');
  const dueDays = Number(input.due_days);
  if (!Number.isInteger(dueDays) || dueDays < 0 || dueDays > 365) throw new AccountsError('Days to pay must be a whole number from 0 to 365.');
  const prefix = (clean(input.invoice_prefix, 8) || 'HYP').toUpperCase();
  const cur = getSettings(db);
  const sep = input.invoice_number_sep === undefined ? cur.invoice_number_sep : input.invoice_number_sep;
  const yearMode = input.invoice_number_year === undefined ? cur.invoice_number_year : input.invoice_number_year;
  const digits = input.invoice_number_digits === undefined ? cur.invoice_number_digits : Number(input.invoice_number_digits);
  if (!['-', '/'].includes(sep)) throw new AccountsError('The number separator is - or /.');
  if (!['fy', 'fy_start', 'calendar'].includes(yearMode)) throw new AccountsError('The number year is the financial year or the calendar year.');
  if (!Number.isInteger(digits) || digits < 1 || digits > 6) throw new AccountsError('The running number has 1 to 6 digits.');
  const taxId = clean(input.supplier_tax_id, 30)?.toUpperCase() ?? null;
  if (taxId && !GSTIN_RE.test(taxId)) throw new AccountsError('Our GSTIN does not look right: 15 characters, like 29ABCDE1234F1Z5.');
  if (!/^-?[A-Z0-9]{2,8}$/.test(prefix) || prefix.length > 8) throw new AccountsError('The invoice prefix is 2 to 8 capital letters or digits, like HYP, and may start with a dash, like -ING.');
  // GST allows at most 16 characters in an invoice number.
  const longest = formatInvoiceNumber({ invoice_prefix: prefix, invoice_number_sep: sep, invoice_number_digits: digits }, yearMode === 'calendar' ? '2026' : '2627', 1);
  if (longest.length > 16) throw new AccountsError(`Invoice numbers like ${longest} are longer than the 16 characters GST allows: shorten the prefix or use fewer digits.`);
  db.prepare(`
    UPDATE billing_settings SET supplier_name = ?, supplier_address = ?, supplier_tax_id = ?, payment_details = ?,
      tax_percent_bp = ?, due_days = ?, invoice_prefix = ?, invoice_number_sep = ?, invoice_number_year = ?, invoice_number_digits = ?,
      updated_at = datetime('now') WHERE id = 1
  `).run(clean(input.supplier_name, 150), clean(input.supplier_address, 1000), taxId,
    clean(input.payment_details, 1000), bp, dueDays, prefix, sep, yearMode, digits);
  return getSettings(db);
}

// ---------------------------------------------------------------- our bank accounts

const FEDCORP_SECRET_COLS = ['fedcorp_secret_enc', 'fedcorp_api_key_enc'];

/** A bank account as the browser sees it: never an encrypted secret, only whether one is saved. */
function bankShape(row) {
  if (!row) return row;
  const out = { ...row, is_active: Boolean(row.is_active), on_invoice: Boolean(row.on_invoice) };
  for (const c of FEDCORP_SECRET_COLS) delete out[c];
  out.fedcorp = {
    saved: Boolean(row.fedcorp_saved_at),
    env: row.fedcorp_env, corporate_id: row.fedcorp_corporate_id, client_id: row.fedcorp_client_id,
    secret_last4: row.fedcorp_secret_last4, api_key_last4: row.fedcorp_api_key_last4, saved_at: row.fedcorp_saved_at,
  };
  return out;
}

export function listBankAccounts(db) {
  return db.prepare(`
    SELECT a.*, (SELECT COUNT(*) FROM bank_lines l WHERE l.bank_account_id = a.id) AS line_count
    FROM our_bank_accounts a ORDER BY a.is_active DESC, a.on_invoice DESC, a.bank_name, a.id
  `).all().map(bankShape);
}

/** The account printed on invoices: the one marked, else none. */
export function invoiceBankAccount(db) {
  return db.prepare('SELECT * FROM our_bank_accounts WHERE on_invoice = 1 AND is_active = 1 ORDER BY id LIMIT 1').get() || null;
}

/** The "How to pay" text on an invoice: our bank account, then any other notes. */
export function paymentDetailsText(db, settings) {
  const a = invoiceBankAccount(db);
  const parts = [];
  if (a) {
    const rows = [
      ['Account name', a.account_name], ['Bank', a.bank_name + (a.branch ? `, ${a.branch}` : '')],
      ['Account number', a.account_number], ['IFSC', a.ifsc], ['UPI', a.upi_id],
    ].filter(([, v]) => v);
    parts.push(rows.map(([k, v]) => `${k}: ${v}`).join('\n'));
  }
  if (clean(settings.payment_details)) parts.push(settings.payment_details.trim());
  return parts.join('\n\n') || null;
}

function bankAccountFields(input) {
  const bankName = clean(input.bank_name, 100);
  const number = String(input.account_number ?? '').replace(/[\s-]/g, '').toUpperCase();
  const lastFour = number ? number.slice(-4) : String(input.last_four ?? '').trim();
  const ifsc = clean(input.ifsc, 11)?.toUpperCase() ?? null;
  const currency = (clean(input.currency, 3) || 'INR').toUpperCase();
  const upi = clean(input.upi_id, 100);
  if (!bankName) throw new AccountsError('Bank name is required.');
  if (number && !/^[A-Z0-9]{6,20}$/.test(number)) throw new AccountsError('The account number is 6 to 20 digits.');
  // An account saved before full numbers were kept still has its last four.
  if (!/^[A-Z0-9]{4}$/.test(lastFour)) throw new AccountsError('Type the full account number.');
  if (ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) throw new AccountsError('That IFSC does not look right (like FDRL0001234).');
  if (upi && !/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(upi)) throw new AccountsError('That UPI ID does not look right (like hyphening@okaxis).');
  if (!/^[A-Z]{3}$/.test(currency)) throw new AccountsError('Currency is a 3-letter code like INR.');
  return {
    bankName, lastFour, ifsc, currency, upi, number,
    accountName: clean(input.account_name, 150), branch: clean(input.branch, 100),
    onInvoice: input.on_invoice === true || input.on_invoice === 1 || input.on_invoice === '1',
  };
}

/** At most one account is printed on invoices. */
function markOnInvoice(db, id, on) {
  if (on) db.prepare('UPDATE our_bank_accounts SET on_invoice = CASE WHEN id = ? THEN 1 ELSE 0 END').run(id);
  else db.prepare('UPDATE our_bank_accounts SET on_invoice = 0 WHERE id = ?').run(id);
}

export function createBankAccount(db, input) {
  const f = bankAccountFields(input);
  const first = !db.prepare('SELECT 1 FROM our_bank_accounts WHERE on_invoice = 1').get();
  const id = db.transaction(() => {
    const newId = db.prepare(`INSERT INTO our_bank_accounts (bank_name, last_four, ifsc, currency, account_name, account_number, branch, upi_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(f.bankName, f.lastFour, f.ifsc, f.currency, f.accountName, f.number || null, f.branch, f.upi).lastInsertRowid;
    // The first account goes on invoices unless told otherwise.
    if (f.onInvoice || (first && input.on_invoice === undefined)) markOnInvoice(db, newId, true);
    return newId;
  })();
  return bankShape(db.prepare('SELECT * FROM our_bank_accounts WHERE id = ?').get(id));
}

export function updateBankAccount(db, id, input) {
  const row = db.prepare('SELECT * FROM our_bank_accounts WHERE id = ?').get(id);
  if (!row) throw new AccountsError('Bank account not found.', 404);
  const f = bankAccountFields({ ...input, account_number: input.account_number ?? row.account_number, last_four: row.last_four });
  const active = input.is_active === false || input.is_active === 0 ? 0 : 1;
  db.transaction(() => {
    db.prepare(`UPDATE our_bank_accounts SET bank_name = ?, last_four = ?, ifsc = ?, currency = ?, account_name = ?, account_number = ?,
      branch = ?, upi_id = ?, is_active = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(f.bankName, f.lastFour, f.ifsc, f.currency, f.accountName, f.number || null, f.branch, f.upi, active, id);
    if (input.on_invoice !== undefined) markOnInvoice(db, id, f.onInvoice && active === 1);
    else if (!active) markOnInvoice(db, id, false);
    // The full number added to an older account, and none printed yet: print this one.
    if (active && f.number && !row.account_number && !db.prepare('SELECT 1 FROM our_bank_accounts WHERE on_invoice = 1').get()) markOnInvoice(db, id, true);
  })();
  return bankShape(db.prepare('SELECT * FROM our_bank_accounts WHERE id = ?').get(id));
}

/**
 * Save the FedCorp API keys for one account. A secret left empty keeps the one
 * saved. Secrets are encrypted with the key the caller passes (CLIENT_CREDENTIALS_KEY).
 */
export function saveFedcorp(db, id, input, encryptFn) {
  const row = db.prepare('SELECT * FROM our_bank_accounts WHERE id = ?').get(id);
  if (!row) throw new AccountsError('Bank account not found.', 404);
  if (input.clear) {
    db.prepare(`UPDATE our_bank_accounts SET fedcorp_env = NULL, fedcorp_corporate_id = NULL, fedcorp_client_id = NULL,
      fedcorp_secret_enc = NULL, fedcorp_secret_last4 = NULL, fedcorp_api_key_enc = NULL, fedcorp_api_key_last4 = NULL,
      fedcorp_saved_at = NULL WHERE id = ?`).run(id);
    return bankShape(db.prepare('SELECT * FROM our_bank_accounts WHERE id = ?').get(id));
  }
  const env = input.env === 'production' ? 'production' : 'uat';
  const clientId = clean(input.client_id, 200);
  if (!clientId) throw new AccountsError('Type the FedCorp client ID.');
  const secret = String(input.client_secret ?? '').trim();
  const apiKey = String(input.api_key ?? '').trim();
  if (!secret && !row.fedcorp_secret_enc) throw new AccountsError('Type the FedCorp client secret.');
  const enc = (v) => encryptFn(v);
  db.prepare(`UPDATE our_bank_accounts SET fedcorp_env = ?, fedcorp_corporate_id = ?, fedcorp_client_id = ?,
      fedcorp_secret_enc = ?, fedcorp_secret_last4 = ?, fedcorp_api_key_enc = ?, fedcorp_api_key_last4 = ?,
      fedcorp_saved_at = datetime('now') WHERE id = ?`)
    .run(env, clean(input.corporate_id, 100), clientId,
      secret ? enc(secret) : row.fedcorp_secret_enc, secret ? secret.slice(-4) : row.fedcorp_secret_last4,
      apiKey ? enc(apiKey) : row.fedcorp_api_key_enc, apiKey ? apiKey.slice(-4) : row.fedcorp_api_key_last4, id);
  return bankShape(db.prepare('SELECT * FROM our_bank_accounts WHERE id = ?').get(id));
}

// ---------------------------------------------------------------- services we sell

function serviceShape(row) {
  return { ...row, is_active: Boolean(row.is_active), gst_percent: bpToPercent(row.gst_bp) };
}

export function listServices(db, { activeOnly = false } = {}) {
  return db.prepare(`SELECT * FROM billing_services ${activeOnly ? 'WHERE is_active = 1' : ''} ORDER BY is_active DESC, name, id`)
    .all().map(serviceShape);
}

export function getService(db, id) {
  const row = db.prepare('SELECT * FROM billing_services WHERE id = ?').get(id);
  if (!row) throw new AccountsError('Service not found.', 404);
  return serviceShape(row);
}

const SAC_RE = /^\d{4,8}$/;

function serviceFields(input) {
  const name = clean(input.name, 120);
  if (!name) throw new AccountsError('The service needs a name.');
  const sac = clean(input.sac_code, 8);
  if (sac && !SAC_RE.test(sac)) throw new AccountsError('HSN/SAC is 4 to 8 digits, like 998361.');
  let rate = null;
  if (input.rate !== undefined && input.rate !== null && String(input.rate).trim() !== '') {
    rate = toPaise(input.rate);
    if (rate === null || rate < 0) throw new AccountsError('Price must be an amount like 25000 or 25,000.00.');
  }
  const gst = percentToBp(input.gst_percent);
  if (gst === null || gst === undefined) throw new AccountsError('GST % is a number from 0 to 100, like 18.');
  return { name, description: clean(input.description, 500), sac, rate, gst };
}

export function createService(db, input) {
  const f = serviceFields(input);
  const id = db.prepare('INSERT INTO billing_services (name, description, sac_code, rate_paise, gst_bp) VALUES (?, ?, ?, ?, ?)')
    .run(f.name, f.description, f.sac, f.rate, f.gst).lastInsertRowid;
  return getService(db, id);
}

export function updateService(db, id, input) {
  getService(db, id);
  const f = serviceFields(input);
  db.prepare(`UPDATE billing_services SET name = ?, description = ?, sac_code = ?, rate_paise = ?, gst_bp = ?, is_active = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(f.name, f.description, f.sac, f.rate, f.gst, input.is_active === false || input.is_active === 0 ? 0 : 1, id);
  return getService(db, id);
}

// ---------------------------------------------------------------- lines as typed

/**
 * One line as staff typed it: a service picked from the list fills in what is
 * left empty. The GST rate is the service's, else the usual rate in Setup,
 * else none.
 */
function lineInput(db, raw, settings) {
  let svc = null;
  if (raw.service_id) {
    svc = db.prepare('SELECT * FROM billing_services WHERE id = ?').get(Number(raw.service_id));
    if (!svc) throw new AccountsError('A line names a service that no longer exists.');
  }
  const has = (k) => raw[k] !== undefined && raw[k] !== null && String(raw[k]).trim() !== '';
  const name = clean(raw.name, 120) || svc?.name;
  if (!name) throw new AccountsError('Every line needs a service or a name.');
  const sac = has('sac_code') ? clean(raw.sac_code, 8) : svc?.sac_code ?? null;
  if (sac && !SAC_RE.test(sac)) throw new AccountsError(`${name}: HSN/SAC is 4 to 8 digits, like 998361.`);
  const qty = has('qty') ? qtyToX100(raw.qty) : 100;
  if (!qty) throw new AccountsError(`${name}: quantity is a number above zero, with at most 2 decimals.`);
  let rate;
  if (has('rate')) rate = toPaise(raw.rate);
  else if (raw.rate_paise !== undefined && raw.rate_paise !== null) rate = Number(raw.rate_paise);
  else rate = svc?.rate_paise ?? null;
  if (rate === null || !Number.isInteger(rate) || rate < 0) throw new AccountsError(`${name}: type the rate, like 25000.`);
  let gst;
  if (has('gst_percent')) gst = percentToBp(raw.gst_percent);
  else if (raw.gst_bp !== undefined && raw.gst_bp !== null) gst = Number(raw.gst_bp);
  else gst = svc?.gst_bp ?? settings.tax_percent_bp ?? 0;
  if (gst === null || gst === undefined || !Number.isInteger(gst) || gst < 0 || gst > 10000) throw new AccountsError(`${name}: GST % is a number from 0 to 100.`);
  return {
    service_id: svc?.id ?? null, name,
    description: has('description') ? clean(raw.description, 500) : raw.description === '' ? null : svc?.description ?? null,
    sac_code: sac, qty_x100: qty, rate_paise: rate, gst_bp: gst,
  };
}

function linesInput(db, raw, settings) {
  if (!Array.isArray(raw)) throw new AccountsError('Lines must be a list.');
  if (raw.length > 50) throw new AccountsError('At most 50 lines on one invoice.');
  return raw.map(l => lineInput(db, l || {}, settings));
}

const lineShape = (l) => ({ ...l, qty: x100ToQty(l.qty_x100), gst_percent: bpToPercent(l.gst_bp) });

// ---------------------------------------------------------------- client billing

function clientLines(db, clientId) {
  return db.prepare('SELECT * FROM client_billing_lines WHERE client_id = ? ORDER BY position, id').all(clientId).map(lineShape);
}

/** The client's state for GST: what was typed, else their GSTIN's. */
const stateOf = (acc) => acc?.state_code || gstinState(acc?.billing_tax_id);

function accountShape(row, client, lines = []) {
  const monthly = lines.reduce((s, l) => s + Math.round(l.rate_paise * l.qty_x100 / 100), 0);
  return {
    client_id: client.id,
    client_name: client.name,
    price_paise: row?.price_paise ?? null,
    currency: row?.currency || 'INR',
    cycle: row?.cycle || 'monthly',
    auto_draft: Boolean(row?.auto_draft),
    auto_send: Boolean(row?.auto_send),
    next_invoice_on: row?.next_invoice_on ?? null,
    billing_name: row?.billing_name ?? null,
    billing_address: row?.billing_address ?? null,
    billing_tax_id: row?.billing_tax_id ?? null,
    state_code: stateOf(row) ?? null,
    state_name: GST_STATES[stateOf(row)] ?? null,
    tds_percent: bpToPercent(row?.tds_bp ?? null),
    tds_bp: row?.tds_bp ?? null,
    discount_percent: bpToPercent(row?.discount_bp ?? null),
    discount_bp: row?.discount_bp ?? null,
    // A fixed discount in rupees, instead of the %. Only one of the two is set.
    discount_fixed: row?.discount_fixed_paise ? paiseToAmount(row.discount_fixed_paise) : null,
    discount_fixed_paise: row?.discount_fixed_paise ?? null,
    emails: json(row?.emails, []),
    whatsapp: row?.whatsapp ?? null,
    due_days: row?.due_days ?? null,
    lines,
    // Before tax, per cycle: the monthly services, else the single price.
    cycle_paise: lines.length ? monthly : row?.price_paise ?? null,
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
  return accountShape(db.prepare('SELECT * FROM client_billing WHERE client_id = ?').get(clientId), client, clientLines(db, clientId));
}

export function listClientBilling(db) {
  const clients = db.prepare(`SELECT c.id, c.name FROM crm_clients c WHERE ${BILLABLE_CLIENT_SQL} ORDER BY c.name`).all();
  const rows = new Map(db.prepare('SELECT * FROM client_billing').all().map(r => [r.client_id, r]));
  const lines = new Map();
  for (const l of db.prepare('SELECT * FROM client_billing_lines ORDER BY position, id').all()) {
    if (!lines.has(l.client_id)) lines.set(l.client_id, []);
    lines.get(l.client_id).push(lineShape(l));
  }
  return clients.map(c => accountShape(rows.get(c.id), c, lines.get(c.id) || []));
}

/**
 * Save a client's billing. Only the fields sent change, so onboarding can save
 * the name, GSTIN and address without touching the price or the cycle.
 */
export function saveClientBilling(db, clientId, input) {
  getClient(db, clientId);
  const cur = db.prepare('SELECT * FROM client_billing WHERE client_id = ?').get(clientId) || {};
  const has = (k) => Object.prototype.hasOwnProperty.call(input, k) && input[k] !== undefined;

  let price = cur.price_paise ?? null;
  if (has('price')) {
    price = null;
    if (input.price !== null && String(input.price).trim() !== '') {
      price = toPaise(input.price);
      if (price === null || price < 0) throw new AccountsError('Price must be an amount like 50000 or 50,000.00.');
    }
  }
  const cycle = has('cycle') ? input.cycle || 'monthly' : cur.cycle || 'monthly';
  if (!(cycle in CYCLE_MONTHS)) throw new AccountsError('Billing cycle is monthly, quarterly or one-off.');
  const autoDraft = (has('auto_draft') ? Boolean(input.auto_draft) : Boolean(cur.auto_draft)) && cycle !== 'one_off';
  const autoSend = autoDraft && (has('auto_send') ? Boolean(input.auto_send) : Boolean(cur.auto_send));
  let next = cur.next_invoice_on ?? null;
  if (has('next_invoice_on')) {
    next = null;
    if (input.next_invoice_on) {
      next = parseIsoDate(input.next_invoice_on);
      if (!next) throw new AccountsError('The next invoice date is not a date.');
    }
  }
  const hasLines = Boolean(db.prepare('SELECT 1 FROM client_billing_lines WHERE client_id = ?').get(clientId));
  if (autoDraft && (!(price || hasLines) || !next)) throw new AccountsError('To draft automatically, add monthly services (or a price) and the date the next cycle starts.');

  let emails = json(cur.emails, []);
  if (has('emails')) {
    const raw = Array.isArray(input.emails) ? input.emails : String(input.emails ?? '').split(/[\s,;]+/);
    emails = [...new Set(raw.map(e => String(e).trim().toLowerCase()).filter(Boolean))];
    const bad = emails.find(e => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
    if (bad) throw new AccountsError(`"${bad}" is not an email address.`);
  }
  if (autoSend && !emails.length) throw new AccountsError('To send automatically, add at least one invoice email.');
  let whatsapp = cur.whatsapp ?? null;
  if (has('whatsapp')) {
    whatsapp = String(input.whatsapp ?? '').replace(/[^\d]/g, '');
    if (whatsapp && whatsapp.length === 10) whatsapp = `91${whatsapp}`; // a 10-digit Indian mobile
    if (whatsapp && (whatsapp.length < 11 || whatsapp.length > 15)) throw new AccountsError('WhatsApp number: the full number with country code, like 91 98123 45678.');
    whatsapp = whatsapp || null;
  }
  let dueDays = cur.due_days ?? null;
  if (has('due_days')) {
    dueDays = null;
    if (input.due_days !== null && String(input.due_days).trim() !== '') {
      dueDays = Number(input.due_days);
      if (!Number.isInteger(dueDays) || dueDays < 0 || dueDays > 365) throw new AccountsError('Days to pay must be a whole number from 0 to 365, or empty for the usual.');
    }
  }
  const currency = has('currency') ? (clean(input.currency, 3) || 'INR').toUpperCase() : cur.currency || 'INR';
  const taxId = has('billing_tax_id') ? clean(input.billing_tax_id, 30)?.toUpperCase() ?? null : cur.billing_tax_id ?? null;
  if (has('billing_tax_id') && taxId && currency === 'INR' && !GSTIN_RE.test(taxId)) {
    throw new AccountsError(`The client's GSTIN "${taxId}" does not look right: 15 characters, like 29ABCDE1234F1Z5.`);
  }
  // A registered client's place of supply is the state in their GSTIN.
  let state = gstinState(taxId);
  if (!state) {
    if (has('state_code')) {
      state = clean(input.state_code, 2);
      if (state && !GST_STATES[state]) throw new AccountsError('Choose the state from the list.');
    } else state = cur.state_code ?? null;
  }
  let tdsBp = cur.tds_bp ?? null;
  if (has('tds_percent')) {
    tdsBp = percentToBp(input.tds_percent);
    if (tdsBp === undefined) throw new AccountsError('TDS % is a number from 0 to 100, or empty for none.');
    tdsBp = tdsBp || null;
  }
  let discountBp = cur.discount_bp ?? null;
  if (has('discount_percent')) {
    discountBp = percentToBp(input.discount_percent);
    if (discountBp === undefined) throw new AccountsError('Discount % is a number from 0 to 100, or empty for none.');
    discountBp = discountBp || null;
  }
  let discountFixed = cur.discount_fixed_paise ?? null;
  if (has('discount_fixed')) discountFixed = optionalAmount(input.discount_fixed, 'The fixed discount');
  if (discountBp && discountFixed) {
    // The one just typed wins; with both typed, ask.
    if (has('discount_percent') && has('discount_fixed')) throw new AccountsError('Give a discount % or a fixed discount, not both.');
    if (has('discount_fixed')) discountBp = null; else discountFixed = null;
  }
  const text = (k, max) => (has(k) ? clean(input[k], max) : cur[k] ?? null);

  db.prepare(`
    INSERT INTO client_billing (client_id, price_paise, currency, cycle, auto_draft, auto_send, next_invoice_on, billing_name,
      billing_address, billing_tax_id, state_code, tds_bp, discount_bp, discount_fixed_paise, emails, whatsapp, due_days, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(client_id) DO UPDATE SET price_paise = excluded.price_paise, currency = excluded.currency,
      cycle = excluded.cycle, auto_draft = excluded.auto_draft, auto_send = excluded.auto_send, next_invoice_on = excluded.next_invoice_on,
      billing_name = excluded.billing_name, billing_address = excluded.billing_address,
      billing_tax_id = excluded.billing_tax_id, state_code = excluded.state_code, tds_bp = excluded.tds_bp, discount_bp = excluded.discount_bp,
      discount_fixed_paise = excluded.discount_fixed_paise, emails = excluded.emails, whatsapp = excluded.whatsapp, due_days = excluded.due_days, updated_at = datetime('now')
  `).run(clientId, price, currency, cycle, autoDraft ? 1 : 0, autoSend ? 1 : 0, next, text('billing_name', 150), text('billing_address', 1000),
    taxId, state, tdsBp, discountBp, discountFixed, JSON.stringify(emails), whatsapp, dueDays);
  return getClientBilling(db, clientId);
}

/** Replace a client's monthly services. Every cycle's invoice copies these. */
export function saveClientLines(db, clientId, rawLines) {
  getClient(db, clientId);
  const lines = linesInput(db, rawLines, getSettings(db));
  db.transaction(() => {
    db.prepare('INSERT OR IGNORE INTO client_billing (client_id) VALUES (?)').run(clientId);
    db.prepare('DELETE FROM client_billing_lines WHERE client_id = ?').run(clientId);
    const ins = db.prepare(`INSERT INTO client_billing_lines (client_id, position, service_id, name, description, sac_code, qty_x100, rate_paise, gst_bp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    lines.forEach((l, i) => ins.run(clientId, i, l.service_id, l.name, l.description, l.sac_code, l.qty_x100, l.rate_paise, l.gst_bp));
    if (!lines.length) {
      // Nothing left to bill each month and no price: stop drafting.
      db.prepare('UPDATE client_billing SET auto_draft = 0, auto_send = 0 WHERE client_id = ? AND (price_paise IS NULL OR price_paise = 0)').run(clientId);
    }
  })();
  return getClientBilling(db, clientId);
}

// ---------------------------------------------------------------- tax

/**
 * The tax on a single amount, as before lines existed. In India: CGST + SGST
 * when both sides are in the same state, IGST when they differ, and one
 * unsplit GST line while either state is unknown.
 */
export function taxFor(settings, billTaxId, subtotalPaise) {
  const bp = settings.tax_percent_bp;
  const c = computeInvoice([{ qty_x100: 100, rate_paise: subtotalPaise, gst_bp: bp || 0 }], {
    taxKind: taxKindFor({ supplierState: gstinState(settings.supplier_tax_id), clientState: gstinState(billTaxId), lines: [{ gst_bp: bp || 0 }] }),
  });
  return { tax_percent_bp: c.tax_percent_bp, tax_kind: c.tax_kind, tax_paise: c.tax_paise, total_paise: c.total_paise };
}

// ---------------------------------------------------------------- invoices

/** Who the invoice is from, with the "How to pay" text. Frozen onto an invoice when it is approved. */
function supplierOf(db, settings) {
  return { name: settings.supplier_name, address: settings.supplier_address, tax_id: settings.supplier_tax_id, payment_details: paymentDetailsText(db, settings) };
}
export { supplierOf };
function billToOf(db, clientId) {
  const acc = getClientBilling(db, clientId);
  return { name: acc.billing_name || acc.client_name, address: acc.billing_address, tax_id: acc.billing_tax_id, state_code: acc.state_code, state_name: acc.state_name };
}

/** Balance still owed: total less what was received and what was written off (TDS, charges, discount). */
export const balanceOf = (inv) => inv.total_paise - inv.amount_paid_paise - inv.adjusted_paise;

export function isOverdue(inv, today = todayIST()) {
  return OPEN_STATUSES.includes(inv.status) && Boolean(inv.due_on) && inv.due_on < today && balanceOf(inv) > 0;
}

export function invoiceLines(db, invoiceId) {
  return db.prepare('SELECT * FROM invoice_lines WHERE invoice_id = ? ORDER BY position, id').all(invoiceId).map(lineShape);
}

/** An invoice row as the API shows it. */
export function shapeInvoice(inv, today = todayIST(), lines = undefined) {
  if (!inv) return null;
  const overdue = isOverdue(inv, today);
  return {
    ...inv,
    supplier: json(inv.supplier, null),
    bill_to: json(inv.bill_to, null),
    sent_to: json(inv.sent_to, []),
    tax_percent: bpToPercent(inv.tax_percent_bp),
    discount_percent: bpToPercent(inv.discount_bp ?? null),
    discount_fixed: inv.discount_fixed_paise ? paiseToAmount(inv.discount_fixed_paise) : null,
    tds_percent: bpToPercent(inv.tds_bp ?? null),
    // What the client actually transfers: the total less the TDS they deduct.
    net_payable_paise: inv.total_paise - (inv.tds_paise || 0),
    place_of_supply_name: GST_STATES[inv.place_of_supply] ?? null,
    balance_paise: balanceOf(inv),
    overdue,
    days_overdue: overdue ? daysBetween(inv.due_on, today) : 0,
    total_text: money(inv.total_paise, inv.currency),
    balance_text: money(balanceOf(inv), inv.currency),
    ...(lines ? { lines } : {}),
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

/**
 * Work out every figure from the lines and write them, lines and invoice, in
 * one go. The tax kind follows today's states: ours from our GSTIN, theirs
 * from theirs (or the state typed for a client without one).
 */
function writeFigures(db, invoiceId, lines, { discountBp, discountFixedPaise = null, tdsBp, settings, account }) {
  const clientState = account.state_code;
  const taxKind = taxKindFor({ supplierState: gstinState(settings.supplier_tax_id), clientState, lines });
  const c = computeInvoice(lines, { taxKind, discountBp, discountFixedPaise, tdsBp });
  if (c.subtotal_paise <= 0) throw new AccountsError('The invoice comes to nothing: add a line with an amount.');
  db.prepare('DELETE FROM invoice_lines WHERE invoice_id = ?').run(invoiceId);
  const ins = db.prepare(`INSERT INTO invoice_lines (invoice_id, position, service_id, name, description, sac_code, qty_x100, rate_paise, gst_bp,
    gross_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (const l of c.lines) {
    ins.run(invoiceId, l.position, l.service_id ?? null, l.name, l.description ?? null, l.sac_code ?? null, l.qty_x100, l.rate_paise, l.gst_bp,
      l.gross_paise, l.discount_paise, l.taxable_paise, l.cgst_paise, l.sgst_paise, l.igst_paise, l.total_paise);
  }
  db.prepare(`UPDATE invoices SET gross_paise = ?, discount_bp = ?, discount_fixed_paise = ?, discount_paise = ?, subtotal_paise = ?, tax_percent_bp = ?, tax_kind = ?,
    tax_paise = ?, cgst_paise = ?, sgst_paise = ?, igst_paise = ?, total_paise = ?, tds_bp = ?, tds_paise = ?, place_of_supply = ?,
    updated_at = datetime('now') WHERE id = ?`)
    .run(c.gross_paise, c.discount_bp, c.discount_fixed_paise, c.discount_paise, c.subtotal_paise, c.tax_percent_bp, c.tax_kind, c.tax_paise,
      c.cgst_paise, c.sgst_paise, c.igst_paise, c.total_paise, c.tds_bp, c.tds_paise, clientState ?? null, invoiceId);
  return c;
}

/** An amount box: empty or 0 is none; anything else must be an amount. */
function optionalAmount(value, what) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const p = toPaise(value);
  if (p === null || p < 0) throw new AccountsError(`${what} must be an amount like 7000 or 7,000.00, or empty for none.`);
  return p || null;
}
const paiseToAmount = (p) => (p / 100).toFixed(2);

/** A percentage box: empty is none; anything else must be 0 to 100. */
function optionalBp(value, what) {
  const bp = percentToBp(value);
  if (bp === undefined) throw new AccountsError(`${what} is a number from 0 to 100, or empty for none.`);
  return bp || null;
}

const summaryOf = (lines) => {
  const names = [...new Set(lines.map(l => l.name))];
  return names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
};

/**
 * A draft. Its lines are, in order of preference: the lines typed; one line
 * for a typed amount; the client's monthly services (not for a one-off); one
 * line for the client's price. With no period it is a one-off.
 */
export function createDraft(db, clientId, {
  lines = null, amount = null, description = null, periodFrom = null, periodTo = null, kind = null,
  discountPercent = undefined, discountFixed = undefined, tdsPercent = undefined, userId = null,
} = {}) {
  const account = getClientBilling(db, clientId);
  const settings = getSettings(db);
  const from = periodFrom ? parseIsoDate(periodFrom) : null;
  const to = periodTo ? parseIsoDate(periodTo) : null;
  if ((periodFrom && !from) || (periodTo && !to)) throw new AccountsError('The period dates are not dates.');
  if (from && to && to < from) throw new AccountsError('The period ends before it starts.');
  const invKind = kind === 'one_off' || kind === 'recurring' ? kind : from ? 'recurring' : 'one_off';
  if (from && db.prepare("SELECT 1 FROM invoices WHERE client_id = ? AND period_from = ? AND status != 'void'").get(clientId, from)) {
    throw new AccountsError(`There is already an invoice for the period starting ${formatDate(from)}.`, 409);
  }

  let rows;
  let fromServices = false;
  const typedAmount = amount !== null && amount !== undefined && String(amount).trim() !== '';
  if (Array.isArray(lines) && lines.length) rows = linesInput(db, lines, settings);
  else if (typedAmount) {
    const p = toPaise(amount);
    if (!p || p <= 0) throw new AccountsError('The amount must be more than zero.');
    rows = linesInput(db, [{ name: clean(description, 120) || 'Hyphening Media services', rate_paise: p }], settings);
  } else if (invKind === 'recurring' && account.lines.length) {
    rows = account.lines.map(({ service_id, name, description: d, sac_code, qty_x100, rate_paise, gst_bp }) => ({ service_id, name, description: d, sac_code, qty_x100, rate_paise, gst_bp }));
    fromServices = true;
  } else if (account.price_paise > 0) {
    rows = linesInput(db, [{ name: 'Hyphening Media services', rate_paise: account.price_paise }], settings);
  } else {
    throw new AccountsError('Add monthly services or a price for this client first, or add a line.');
  }

  const periodText = from && to ? `, ${formatDate(from)} to ${formatDate(to)}` : '';
  const desc = clean(description, 255)
    || (fromServices || (Array.isArray(lines) && lines.length) ? `${summaryOf(rows)}${periodText}` : `Hyphening Media services${periodText}`);
  // Not given: the client's standing discount and TDS. Given empty: none on this invoice.
  let discountBp, discountFixedPaise;
  if (discountPercent === undefined && discountFixed === undefined) {
    discountBp = account.discount_bp ?? null;
    discountFixedPaise = account.discount_fixed_paise ?? null;
  } else {
    discountBp = discountPercent === undefined ? null : optionalBp(discountPercent, 'Discount %');
    discountFixedPaise = discountFixed === undefined ? null : optionalAmount(discountFixed, 'The fixed discount');
    if (discountBp && discountFixedPaise) throw new AccountsError('Give a discount % or a fixed discount, not both.');
  }
  const tdsBp = tdsPercent === undefined ? account.tds_bp ?? null : optionalBp(tdsPercent, 'TDS %');

  const run = db.transaction(() => {
    const id = db.prepare(`
      INSERT INTO invoices (client_id, status, kind, period_from, period_to, description, currency, subtotal_paise, total_paise, created_by)
      VALUES (?, 'draft', ?, ?, ?, ?, ?, 1, 1, ?)
    `).run(clientId, invKind, from, to, desc, account.currency, userId).lastInsertRowid;
    writeFigures(db, id, rows, { discountBp, discountFixedPaise, tdsBp, settings, account });
    return getInvoice(db, id);
  });
  return run();
}

/**
 * Change a draft: its lines, discount, TDS, description; or, from the old
 * single-amount form, its amount. With save_as_monthly the lines become the
 * client's monthly services, so the next cycle repeats them.
 */
export function updateDraft(db, id, input) {
  const inv = getInvoice(db, id);
  if (inv.status !== 'draft') throw new AccountsError('Only a draft can be edited.', 409);
  const settings = getSettings(db);
  const account = getClientBilling(db, inv.client_id);
  const current = invoiceLines(db, id);
  let rows;
  if (Array.isArray(input.lines)) {
    if (!input.lines.length) throw new AccountsError('An invoice needs at least one line.');
    rows = linesInput(db, input.lines, settings);
  } else if (input.amount !== undefined) {
    const p = toPaise(input.amount);
    if (!p || p <= 0) throw new AccountsError('The amount must be more than zero.');
    if (current.length > 1) throw new AccountsError('This draft has several lines: change them one by one.');
    const base = current[0] || { name: 'Hyphening Media services', qty_x100: 100, gst_bp: settings.tax_percent_bp ?? 0 };
    rows = [{ ...base, qty_x100: 100, rate_paise: p }];
  } else {
    rows = current.length ? current : [{ name: inv.description.slice(0, 120), qty_x100: 100, rate_paise: inv.subtotal_paise, gst_bp: inv.tax_percent_bp ?? 0 }];
  }
  const desc = input.description !== undefined ? clean(input.description, 255) : inv.description;
  if (!desc) throw new AccountsError('The description cannot be empty.');
  let discountBp = inv.discount_bp ?? null;
  let discountFixedPaise = inv.discount_fixed_paise ?? null;
  if (input.discount_percent !== undefined || input.discount_fixed !== undefined) {
    discountBp = input.discount_percent !== undefined ? optionalBp(input.discount_percent, 'Discount %') : null;
    discountFixedPaise = input.discount_fixed !== undefined ? optionalAmount(input.discount_fixed, 'The fixed discount') : null;
    if (discountBp && discountFixedPaise) throw new AccountsError('Give a discount % or a fixed discount, not both.');
  }
  const tdsBp = input.tds_percent !== undefined ? optionalBp(input.tds_percent, 'TDS %') : inv.tds_bp ?? null;
  db.transaction(() => {
    db.prepare("UPDATE invoices SET description = ?, updated_at = datetime('now') WHERE id = ?").run(desc, id);
    writeFigures(db, id, rows, { discountBp, discountFixedPaise, tdsBp, settings, account });
    if (input.save_as_monthly) saveClientLines(db, inv.client_id, rows);
  })();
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
    // The figures again, with today's states, so a GSTIN added since the draft splits the tax right.
    const lines = invoiceLines(db, id);
    const rows = lines.length ? lines : [{ name: inv.description.slice(0, 120), qty_x100: 100, rate_paise: inv.subtotal_paise, gst_bp: settings.tax_percent_bp ?? 0 }];
    const c = writeFigures(db, id, rows, { discountBp: inv.discount_bp, discountFixedPaise: inv.discount_fixed_paise, tdsBp: inv.tds_bp, settings, account });
    const year = numberingYear(settings, today);
    // Unapproved earlier: it keeps the number it was given, unless that belongs to another year.
    if (inv.invoice_no && inv.issued_on && numberingYear(settings, inv.issued_on).key !== year.key) {
      throw new AccountsError(`${inv.invoice_no} belongs to last year's numbering. Void this draft and make a new invoice.`, 409);
    }
    const invoiceNo = inv.invoice_no || nextInvoiceNumber(db, settings, today);
    const changed = db.prepare(`
      UPDATE invoices SET invoice_no = ?, status = 'sent', issued_on = ?, due_on = ?, message = ?,
        supplier = ?, bill_to = ?, approved_by = ?, updated_at = datetime('now')
      WHERE id = ? AND status = 'draft'
    `).run(invoiceNo, today, due, clean(message, 2000),
      JSON.stringify(supplierOf(db, settings)), JSON.stringify(billToOf(db, inv.client_id)), userId, id).changes;
    if (changed !== 1 || !c) throw new AccountsError('Only a draft can be approved.', 409);
    return getInvoice(db, id);
  });
  return run.immediate();
}

/**
 * Back to a draft, to be changed and approved again. Only while the client has
 * not been emailed it and nothing is paid on it. It keeps its number, so there
 * is no gap and no number is given twice, and its first invoice date, which
 * says whose year the number is from; approving sets the dates again. A draft
 * with a number is never approved by the daily run (send.js).
 */
export function unapproveInvoice(db, id) {
  const run = db.transaction(() => {
    const inv = getInvoice(db, id);
    if (inv.source) throw new AccountsError(`This invoice was brought in from ${SOURCE_NAME[inv.source]}, where it was sent. It cannot be unapproved.`, 409);
    if (inv.status === 'draft') throw new AccountsError('This invoice is already a draft.', 409);
    if (inv.status !== 'sent' || inv.amount_paid_paise > 0 || inv.adjusted_paise > 0) {
      throw new AccountsError('Only an unpaid invoice can be unapproved. Unmatch its payments first.', 409);
    }
    if (inv.sent_at || inv.reminded_at) throw new AccountsError('The client has been emailed this invoice. Void it and make a new one instead.', 409);
    db.prepare(`
      UPDATE invoices SET status = 'draft', approved_by = NULL, send_error = NULL, overdue_alert_on = NULL, updated_at = datetime('now')
      WHERE id = ? AND status = 'sent'
    `).run(id);
    return getInvoice(db, id);
  });
  return run.immediate();
}

/** Where an approved invoice's mail goes: the client's billing addresses. */
export function recipientsFor(db, inv) {
  // A client no longer billed (an old client whose invoices were imported) has no one to send to.
  if (!db.prepare(`SELECT 1 FROM crm_clients c WHERE c.id = ? AND ${BILLABLE_CLIENT_SQL}`).get(inv.client_id)) return [];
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
    if (inv.status === 'draft' && !inv.invoice_no) {
      db.prepare("DELETE FROM invoices WHERE id = ? AND status = 'draft'").run(id);
      return null;
    }
    // An unapproved draft has a number, so it is voided, not deleted.
    if (!['draft', 'sent'].includes(inv.status) || inv.amount_paid_paise > 0 || inv.adjusted_paise > 0) {
      throw new AccountsError('Only an unpaid invoice can be voided. Unmatch its payments first.', 409);
    }
    // The period is freed so the cycle can be invoiced again.
    db.prepare(`UPDATE invoices SET status = 'void', voided_at = datetime('now'), period_from = NULL, period_to = NULL, updated_at = datetime('now') WHERE id = ? AND status IN ('draft', 'sent')`).run(id);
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
    WHERE ${BILLABLE_CLIENT_SQL} AND b.auto_draft = 1 AND b.cycle != 'one_off'
      AND (b.price_paise > 0 OR EXISTS (SELECT 1 FROM client_billing_lines l WHERE l.client_id = b.client_id))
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
