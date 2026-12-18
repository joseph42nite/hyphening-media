/**
 * Accounts — the people we pay: staff on a monthly salary, freelancers paid
 * for each piece of work. What we owe them is the "Staff & freelancers due"
 * figure, and what they cost each month comes off revenue to give profit.
 *
 * A staff member's salary for a month is owed from the start of that month
 * and paid on their pay day in the next month (salary in arrears): December's
 * salary is due on, say, 1 January, and counts against December's revenue. The
 * daily run adds each month's salary once (one per person per month).
 *
 * TDS we deduct comes off what we transfer, never off the cost.
 * Payment details (UPI, bank) are stored encrypted; the route passes the
 * encrypt and decrypt functions so this file needs no key.
 */

import { AccountsError, applyBp, toPaise, percentToBp, bpToPercent, todayIST, parseIsoDate, addMonthsNoOverflow } from './util.js';

const clean = (v, max = 500) => {
  const s = String(v ?? '').trim();
  return s ? s.slice(0, max) : null;
};
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const amountText = (p) => (p === null || p === undefined ? null : (p / 100).toFixed(2));

/** The pay day of the month after `month` ('2026-12', 1 → '2027-01-01'). */
function salaryDueOn(month, payDay) {
  const next = addMonthsNoOverflow(`${month}-01`, 1);
  return `${next.slice(0, 8)}${String(payDay).padStart(2, '0')}`;
}

// ---------------------------------------------------------------- people

function payeeShape(row, decryptFn) {
  let details = null;
  if (row.payment_details_enc && decryptFn) {
    try { details = decryptFn(row.payment_details_enc); } catch { details = null; }
  }
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    role: row.role,
    monthly_pay_paise: row.monthly_pay_paise,
    monthly_pay: amountText(row.monthly_pay_paise),
    pay_day: row.pay_day,
    pay_from: row.pay_from,
    tds_bp: row.tds_bp,
    tds_percent: bpToPercent(row.tds_bp ?? null),
    has_payment_details: Boolean(row.payment_details_enc),
    payment_details: details,
    is_active: Boolean(row.is_active),
    due_paise: row.due_paise ?? 0,
    paid_this_fy_paise: row.paid_fy_paise ?? 0,
  };
}

export function listPayees(db, { decryptFn = null, fyFrom = null } = {}) {
  const rows = db.prepare(`
    SELECT p.*,
      (SELECT COALESCE(SUM(amount_paise - tds_paise), 0) FROM payee_payments x WHERE x.payee_id = p.id AND x.status = 'due') AS due_paise,
      (SELECT COALESCE(SUM(amount_paise), 0) FROM payee_payments x WHERE x.payee_id = p.id AND x.status = 'paid' AND x.paid_on >= ?) AS paid_fy_paise
    FROM payees p ORDER BY p.is_active DESC, p.kind DESC, p.name
  `).all(fyFrom || '0000-00-00');
  return rows.map(r => payeeShape(r, decryptFn));
}

export function getPayee(db, id, { decryptFn = null } = {}) {
  const row = db.prepare('SELECT * FROM payees WHERE id = ?').get(id);
  if (!row) throw new AccountsError('Person not found.', 404);
  return payeeShape(row, decryptFn);
}

/**
 * Add a person (id null) or change one. Only the fields sent change. Payment
 * details: text to store (encrypted), empty to clear, left out to keep.
 */
export function savePayee(db, id, input = {}, { encryptFn = null, today = todayIST() } = {}) {
  const cur = id ? db.prepare('SELECT * FROM payees WHERE id = ?').get(id) : {};
  if (id && !cur) throw new AccountsError('Person not found.', 404);
  const pick = (k, fallback) => (has(input, k) ? input[k] : fallback);

  const name = clean(pick('name', cur.name), 120);
  if (!name) throw new AccountsError('Give the person a name.');
  const kind = pick('kind', cur.kind || 'staff');
  if (!['staff', 'freelancer'].includes(kind)) throw new AccountsError('A person is staff or a freelancer.');

  let monthly = cur.monthly_pay_paise ?? null;
  if (has(input, 'monthly_pay')) {
    monthly = null;
    if (String(input.monthly_pay ?? '').trim() !== '') {
      monthly = toPaise(input.monthly_pay);
      if (!monthly || monthly <= 0) throw new AccountsError('Monthly salary must be an amount like 30000, or empty for none.');
    }
  }
  if (kind === 'freelancer') monthly = null;

  const payDay = Number(pick('pay_day', cur.pay_day ?? 1));
  if (!Number.isInteger(payDay) || payDay < 1 || payDay > 28) throw new AccountsError('Pay day is a day of the month from 1 to 28.');

  let payFrom = cur.pay_from ?? null;
  if (has(input, 'pay_from')) {
    payFrom = input.pay_from ? parseIsoDate(input.pay_from) : null;
    if (input.pay_from && !payFrom) throw new AccountsError('"Salary from" is not a date.');
  }
  // A salary with no start: from this month.
  if (monthly && !payFrom) payFrom = `${today.slice(0, 7)}-01`;

  let tdsBp = cur.tds_bp ?? null;
  if (has(input, 'tds_percent')) {
    tdsBp = percentToBp(input.tds_percent);
    if (tdsBp === undefined) throw new AccountsError('TDS % is a number from 0 to 100, or empty for none.');
    tdsBp = tdsBp || null;
  }

  let detailsEnc = cur.payment_details_enc ?? null;
  if (has(input, 'payment_details')) {
    const text = clean(input.payment_details, 1000);
    if (text && !encryptFn) throw new AccountsError('CLIENT_CREDENTIALS_KEY is not set on this server, so payment details cannot be stored safely.', 400);
    detailsEnc = text ? encryptFn(text) : null;
  }
  const active = has(input, 'is_active') ? (input.is_active ? 1 : 0) : (cur.is_active ?? 1);
  const role = clean(pick('role', cur.role), 120);

  if (id) {
    db.prepare(`UPDATE payees SET name = ?, kind = ?, role = ?, monthly_pay_paise = ?, pay_day = ?, pay_from = ?, tds_bp = ?,
      payment_details_enc = ?, is_active = ?, updated_at = datetime('now') WHERE id = ?`)
      .run(name, kind, role, monthly, payDay, payFrom, tdsBp, detailsEnc, active, id);
    return id;
  }
  return Number(db.prepare(`INSERT INTO payees (name, kind, role, monthly_pay_paise, pay_day, pay_from, tds_bp, payment_details_enc, is_active)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(name, kind, role, monthly, payDay, payFrom, tdsBp, detailsEnc, active).lastInsertRowid);
}

// ---------------------------------------------------------------- salaries

/**
 * Add each month's salary for every active staff member on a salary, from
 * their "salary from" month to this month (at most the last 12). A month
 * already added is left alone, so running twice adds nothing. Returns how
 * many were added.
 */
export function makeSalaries(db, today = todayIST()) {
  const thisMonth = today.slice(0, 7);
  const oldest = addMonthsNoOverflow(`${thisMonth}-01`, -11).slice(0, 7);
  const staff = db.prepare("SELECT * FROM payees WHERE is_active = 1 AND kind = 'staff' AND monthly_pay_paise > 0 AND pay_from IS NOT NULL").all();
  const ins = db.prepare(`INSERT OR IGNORE INTO payee_payments (payee_id, kind, month, description, amount_paise, tds_paise, due_on)
    VALUES (?, 'salary', ?, ?, ?, ?, ?)`);
  let made = 0;
  db.transaction(() => {
    for (const p of staff) {
      let month = p.pay_from.slice(0, 7) < oldest ? oldest : p.pay_from.slice(0, 7);
      while (month <= thisMonth) {
        const label = new Date(`${month}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
        const tds = p.tds_bp ? applyBp(p.monthly_pay_paise, p.tds_bp) : 0;
        made += ins.run(p.id, month, `Salary, ${label}`, p.monthly_pay_paise, tds, salaryDueOn(month, p.pay_day)).changes;
        month = addMonthsNoOverflow(`${month}-01`, 1).slice(0, 7);
      }
    }
  }).immediate();
  return made;
}

// ---------------------------------------------------------------- payments

function paymentShape(r, today = todayIST()) {
  return {
    ...r,
    amount: amountText(r.amount_paise),
    tds: amountText(r.tds_paise),
    transfer_paise: r.amount_paise - r.tds_paise,
    overdue: r.status === 'due' && r.due_on < today,
  };
}

export function listPayments(db, { status = null, payeeId = null, month = null, today = todayIST() } = {}) {
  const where = [];
  const args = [];
  if (status === 'overdue') { where.push("x.status = 'due' AND x.due_on < ?"); args.push(today); }
  else if (status) { where.push('x.status = ?'); args.push(status); }
  if (payeeId) { where.push('x.payee_id = ?'); args.push(payeeId); }
  if (month) { where.push('x.month = ?'); args.push(month); }
  return db.prepare(`
    SELECT x.*, p.name AS payee_name, p.kind AS payee_kind, c.name AS client_name
    FROM payee_payments x JOIN payees p ON p.id = x.payee_id LEFT JOIN crm_clients c ON c.id = x.client_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY CASE x.status WHEN 'due' THEN 0 ELSE 1 END, x.due_on DESC, x.id DESC LIMIT 500
  `).all(...args).map(r => paymentShape(r, today));
}

function getPayment(db, id) {
  const r = db.prepare('SELECT * FROM payee_payments WHERE id = ?').get(id);
  if (!r) throw new AccountsError('Payment not found.', 404);
  return r;
}

/** The fields a payment form sends, checked. `cur` is the payment being changed, if any. */
function paymentFields(db, input, payee, cur = {}, today = todayIST()) {
  const description = has(input, 'description') ? clean(input.description, 255) : cur.description;
  if (!description) throw new AccountsError('Say what the payment is for.');
  let amount = cur.amount_paise;
  if (has(input, 'amount')) {
    amount = toPaise(input.amount);
    if (!amount || amount <= 0) throw new AccountsError('The amount must be more than zero.');
  }
  if (!amount) throw new AccountsError('The amount must be more than zero.');
  const dueOn = has(input, 'due_on') ? parseIsoDate(input.due_on) : cur.due_on || today;
  if (!dueOn) throw new AccountsError('The due date is not a date.');
  const month = has(input, 'month') && input.month ? String(input.month) : cur.month || dueOn.slice(0, 7);
  if (!MONTH_RE.test(month)) throw new AccountsError('The month is like 2026-12.');
  let clientId = has(input, 'client_id') ? (input.client_id ? Number(input.client_id) : null) : cur.client_id ?? null;
  if (clientId && !db.prepare('SELECT 1 FROM crm_clients WHERE id = ?').get(clientId)) throw new AccountsError('Client not found.');
  // TDS: as typed, else the person's usual %, else what it was.
  let tds;
  if (has(input, 'tds_percent')) {
    const bp = percentToBp(input.tds_percent);
    if (bp === undefined) throw new AccountsError('TDS % is a number from 0 to 100, or empty for none.');
    tds = bp ? applyBp(amount, bp) : 0;
  } else if (cur.id && !has(input, 'amount')) tds = cur.tds_paise;
  else tds = payee.tds_bp ? applyBp(amount, payee.tds_bp) : 0;
  return { description, amount, dueOn, month, clientId, tds };
}

/** Money owed to someone for a piece of work (or anything that is not their salary). */
export function addPayment(db, input = {}, { userId = null, today = todayIST() } = {}) {
  const payee = db.prepare('SELECT * FROM payees WHERE id = ?').get(Number(input.payee_id));
  if (!payee) throw new AccountsError('Choose who the payment is for.');
  const f = paymentFields(db, input, payee, {}, today);
  const id = Number(db.prepare(`INSERT INTO payee_payments (payee_id, kind, month, client_id, description, amount_paise, tds_paise, due_on, created_by)
    VALUES (?, 'work', ?, ?, ?, ?, ?, ?, ?)`).run(payee.id, f.month, f.clientId, f.description, f.amount, f.tds, f.dueOn, userId).lastInsertRowid);
  return paymentShape(getPayment(db, id), today);
}

/** Change a payment not yet paid. */
export function updatePayment(db, id, input = {}, { today = todayIST() } = {}) {
  const cur = getPayment(db, id);
  if (cur.status !== 'due') throw new AccountsError('A paid payment cannot be changed. Mark it unpaid first.', 409);
  const payee = db.prepare('SELECT * FROM payees WHERE id = ?').get(cur.payee_id);
  const f = paymentFields(db, input, payee, cur, today);
  if (cur.kind === 'salary' && f.month !== cur.month) throw new AccountsError("A salary stays in its month; change the amount or the due date instead.");
  db.prepare(`UPDATE payee_payments SET month = ?, client_id = ?, description = ?, amount_paise = ?, tds_paise = ?, due_on = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(f.month, f.clientId, f.description, f.amount, f.tds, f.dueOn, id);
  return paymentShape(getPayment(db, id), today);
}

/** Remove a payment not yet paid (made by mistake, or a salary not owed that month). */
export function deletePayment(db, id) {
  const cur = getPayment(db, id);
  if (cur.status !== 'due') throw new AccountsError('A paid payment cannot be removed. Mark it unpaid first.', 409);
  if (cur.kind === 'salary') {
    // Deleted, the daily run would add the month again.
    throw new AccountsError('A salary month cannot be removed (the daily run would add it back). Change its amount, or mark the person inactive.', 409);
  }
  db.prepare('DELETE FROM payee_payments WHERE id = ?').run(id);
}

export function markPaymentPaid(db, id, { paidOn = null, note = null, today = todayIST() } = {}) {
  const cur = getPayment(db, id);
  if (cur.status !== 'due') throw new AccountsError('This payment is already marked paid.', 409);
  const date = paidOn ? parseIsoDate(paidOn) : today;
  if (!date) throw new AccountsError('The paid date is not a date.');
  db.prepare("UPDATE payee_payments SET status = 'paid', paid_on = ?, note = ?, updated_at = datetime('now') WHERE id = ?").run(date, clean(note, 255), id);
  return paymentShape(getPayment(db, id), today);
}

export function markPaymentUnpaid(db, id, { today = todayIST() } = {}) {
  const cur = getPayment(db, id);
  if (cur.status !== 'paid') throw new AccountsError('This payment is not marked paid.', 409);
  db.prepare("UPDATE payee_payments SET status = 'due', paid_on = NULL, note = NULL, updated_at = datetime('now') WHERE id = ?").run(id);
  return paymentShape(getPayment(db, id), today);
}

// ---------------------------------------------------------------- for the summary

/** What people cost in the months fromMonth..toMonth ('YYYY-MM', both included), paid or not. */
export function peopleCost(db, fromMonth, toMonth) {
  return db.prepare(`
    SELECT COALESCE(SUM(x.amount_paise), 0) AS paise,
      COALESCE(SUM(CASE WHEN p.kind = 'staff' THEN x.amount_paise ELSE 0 END), 0) AS staff_paise,
      COALESCE(SUM(CASE WHEN p.kind = 'freelancer' THEN x.amount_paise ELSE 0 END), 0) AS freelancer_paise
    FROM payee_payments x JOIN payees p ON p.id = x.payee_id WHERE x.month >= ? AND x.month <= ?
  `).get(fromMonth, toMonth);
}

/** What we still have to transfer to people, and how much of it is late. */
export function peopleDue(db, today = todayIST()) {
  return db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(SUM(amount_paise - tds_paise), 0) AS paise,
      COALESCE(SUM(CASE WHEN due_on < ? THEN amount_paise - tds_paise ELSE 0 END), 0) AS overdue_paise,
      COALESCE(SUM(CASE WHEN due_on < ? THEN 1 ELSE 0 END), 0) AS overdue_count,
      MIN(due_on) AS next_due_on
    FROM payee_payments WHERE status = 'due'
  `).get(today, today);
}
