/**
 * Accounts — GST returns: when each is due, what our invoices say is owed,
 * and which have been marked filed. Feeds the Today page and the compliance
 * panel in Accounts.
 *
 * Monthly filers: GSTR-1 by the 11th and GSTR-3B (with the tax) by the 20th
 * of the next month.
 * Quarterly (QRMP): GSTR-1 by the 13th after the quarter; GSTR-3B by the 22nd
 * or the 24th, by our state; the tax for the quarter's first two months is
 * paid by the 25th of the month after each (PMT-06).
 * Any of those days can be typed in Setup instead, for when the government
 * extends a date.
 *
 * The amount shown is the GST on the invoices we issued in the period (output
 * tax). What is actually paid is less any input tax credit; the CA has that.
 * Quarterly: a month's PMT-06 not paid by the time the quarter's GSTR-3B is
 * due is paid with the GSTR-3B instead ("goes with GSTR-3B"), so it is not
 * counted twice; once the GSTR-3B is marked paid, so are the PMT-06s it
 * carried. A GSTR-3B's "to pay" is the quarter's GST less the PMT-06s paid
 * (and, before its date, less those still to be paid on their own).
 * GSTR-1 is a filing only: nothing to pay.
 *
 * Every return due from the start of the financial year reminders were
 * switched on in is tracked: one not marked paid (or filed) after its due date
 * is late. "Paid up to" marks a run of past returns at once.
 */

import { AccountsError, GST_STATES, gstinState, todayIST, addDays, parseIsoDate, formatDate, financialYear } from './util.js';

/** States whose quarterly GSTR-3B is due on the 22nd; everyone else the 24th. */
const QRMP_22 = new Set(['22', '23', '24', '26', '27', '29', '30', '31', '32', '33', '34', '35', '36', '37']);

export const RETURN_NAMES = { gstr1: 'GSTR-1', gstr3b: 'GSTR-3B', pmt06: 'GST payment (PMT-06)' };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const pad = (n) => String(n).padStart(2, '0');
/** The month after y-m, as [y, m]. */
const nextYm = (y, m) => (m === 12 ? [y + 1, 1] : [y, m + 1]);
const ymDay = ([y, m], d) => `${y}-${pad(m)}-${pad(d)}`;
const monthEnd = (y, m) => `${y}-${pad(m)}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;

/** 1 April of the financial year a date is in. */
const fyStart = (date) => `20${financialYear(date).slice(0, 2)}-04-01`;

/** Returns due on or after this are tracked: from 1 April of the year reminders were switched on in. */
export const trackFrom = (plan, today) => fyStart(plan.since || today);

/** The filing settings with the usual days filled in. */
export function gstPlan(settings) {
  const state = gstinState(settings.supplier_tax_id);
  const quarterly = settings.gst_filing === 'quarterly';
  const usual = quarterly
    ? { gstr1: 13, gstr3b: state && !QRMP_22.has(state) ? 24 : 22, pmt06: 25 }
    : { gstr1: 11, gstr3b: 20, pmt06: null };
  return {
    filing: settings.gst_filing || null,
    remind_days: settings.gst_remind_days ?? 7,
    since: settings.gst_reminders_since || null,
    state, state_name: GST_STATES[state] || null,
    usual,
    days: {
      gstr1: settings.gstr1_day || usual.gstr1,
      gstr3b: settings.gstr3b_day || usual.gstr3b,
      pmt06: quarterly ? settings.pmt06_day || usual.pmt06 : null,
    },
  };
}

/** Save how we file and when to be reminded. Switching reminders on starts them from today. */
export function saveGstPlan(db, input, today = todayIST()) {
  const filing = input.gst_filing || null;
  if (filing && !['monthly', 'quarterly'].includes(filing)) throw new AccountsError('GST filing is monthly or quarterly.');
  const day = (v, what) => {
    if (v === undefined || v === null || String(v).trim() === '') return null;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1 || n > 28) throw new AccountsError(`${what}: a day of the month from 1 to 28, or empty for the usual.`);
    return n;
  };
  const remind = input.gst_remind_days === undefined || String(input.gst_remind_days).trim() === '' ? 7 : Number(input.gst_remind_days);
  if (!Number.isInteger(remind) || remind < 0 || remind > 60) throw new AccountsError('Remind me: a whole number of days from 0 to 60.');
  const cur = db.prepare('SELECT gst_filing, gst_reminders_since FROM billing_settings WHERE id = 1').get() || {};
  // Returns due before reminders were switched on were filed some other way.
  const since = filing ? cur.gst_reminders_since || today : null;
  db.prepare(`UPDATE billing_settings SET gst_filing = ?, gst_remind_days = ?, gstr1_day = ?, gstr3b_day = ?, pmt06_day = ?,
    gst_reminders_since = ?, updated_at = datetime('now') WHERE id = 1`)
    .run(filing, remind, day(input.gstr1_day, 'GSTR-1 day'), day(input.gstr3b_day, 'GSTR-3B day'), day(input.pmt06_day, 'Payment day'), since);
}

/** GST on invoices issued in [from, to], split by kind. Drafts and void invoices owe nothing. */
function gstIn(db, from, to) {
  return db.prepare(`
    SELECT COUNT(*) AS invoices, COALESCE(SUM(subtotal_paise), 0) AS taxable_paise, COALESCE(SUM(tax_paise), 0) AS gst_paise,
      COALESCE(SUM(cgst_paise), 0) AS cgst_paise, COALESCE(SUM(sgst_paise), 0) AS sgst_paise, COALESCE(SUM(igst_paise), 0) AS igst_paise
    FROM invoices WHERE status NOT IN ('draft', 'void') AND issued_on >= ? AND issued_on <= ?
  `).get(from, to);
}

/** Every return for the periods ending in the 15 months up to today, oldest first. */
function allReturns(plan, today) {
  const out = [];
  let [y, m] = today.split('-').map(Number);
  // Start 15 months back.
  for (let i = 0; i < 15; i++) [y, m] = m === 1 ? [y - 1, 12] : [y, m - 1];
  for (let i = 0; i < 17; i++) {
    const after = nextYm(y, m);
    if (plan.filing === 'quarterly') {
      // Financial-year quarters end in June, September, December and March.
      const fyMonth = ((m + 8) % 12) + 1; // April = 1 ... March = 12
      const qIndex = Math.ceil(fyMonth / 3); // 1..4
      const posInQ = ((fyMonth - 1) % 3) + 1; // 1..3
      if (posInQ < 3) {
        out.push({ return_type: 'pmt06', period_key: `${y}-${pad(m)}`, period_label: `${MONTHS[m - 1]} ${y}`,
          from: `${y}-${pad(m)}-01`, to: monthEnd(y, m), due_on: ymDay(after, plan.days.pmt06) });
      } else {
        let [sy, sm] = [y, m - 2];
        if (sm < 1) { sm += 12; sy -= 1; }
        const key = `${sy}-Q${qIndex}`;
        const label = `${MONTHS[sm - 1]}–${MONTHS[m - 1]} ${y}`;
        const from = `${sy}-${pad(sm)}-01`;
        const to = monthEnd(y, m);
        out.push({ return_type: 'gstr1', period_key: key, period_label: label, from, to, due_on: ymDay(after, plan.days.gstr1) });
        out.push({ return_type: 'gstr3b', period_key: key, period_label: label, from, to, due_on: ymDay(after, plan.days.gstr3b) });
      }
    } else {
      const key = `${y}-${pad(m)}`;
      const label = `${MONTHS[m - 1]} ${y}`;
      const from = `${y}-${pad(m)}-01`;
      const to = monthEnd(y, m);
      out.push({ return_type: 'gstr1', period_key: key, period_label: label, from, to, due_on: ymDay(after, plan.days.gstr1) });
      out.push({ return_type: 'gstr3b', period_key: key, period_label: label, from, to, due_on: ymDay(after, plan.days.gstr3b) });
    }
    [y, m] = after;
  }
  return out.sort((a, b) => a.due_on.localeCompare(b.due_on) || a.return_type.localeCompare(b.return_type));
}

/**
 * The returns worth showing, with their amounts and paid / filed state:
 * window 'today' — not done, tracked, and inside the reminder window (or
 * late); window 'panel' — every tracked return due up to 75 days ahead,
 * done or not. `late` totals what is past its date and not marked.
 */
export function gstReturns(db, settings, { today = todayIST(), window = 'today' } = {}) {
  const plan = gstPlan(settings);
  const late = { paise: 0, count: 0, filings: 0, oldest_due_on: null };
  if (!plan.filing) return { plan, returns: [], late, track_from: null };
  const filed = new Map(db.prepare('SELECT * FROM gst_filings').all().map(r => [`${r.return_type}:${r.period_key}`, r]));
  const from = trackFrom(plan, today);
  const remindFrom = addDays(today, plan.remind_days);
  const all = allReturns(plan, today);
  // GST per month, for the PMT-06 payments that come off a quarter's GSTR-3B.
  const monthGst = new Map();
  const gstOfMonth = (key) => {
    if (!monthGst.has(key)) {
      const [y, m] = key.split('-').map(Number);
      const end = monthEnd(y, m);
      monthGst.set(key, gstIn(db, `${key}-01`, end < today ? end : today).gst_paise);
    }
    return monthGst.get(key);
  };
  const isFiled = (x) => filed.get(`${x.return_type}:${x.period_key}`) || null;
  // The quarter's GSTR-3B a PMT-06 month belongs to.
  const quarter3b = (p) => all.find(q => q.return_type === 'gstr3b' && q.from <= p.from && q.to >= p.to);
  const returns = [];
  for (const r of all) {
    let f = isFiled(r);
    let withReturn = null; // a PMT-06 settled by, or left to, the GSTR-3B
    const q = r.return_type === 'pmt06' ? quarter3b(r) : null;
    if (r.return_type === 'pmt06' && !f) {
      const fq = q && isFiled(q);
      if (fq) { f = { filed_on: fq.filed_on, note: 'Paid with GSTR-3B' }; withReturn = 'paid'; }
      else if (q && q.due_on < today) withReturn = 'due';
    }
    const tracked = r.due_on >= from;
    let show;
    if (window === 'today') show = !f && !withReturn && tracked && r.due_on <= remindFrom;
    else show = tracked && r.due_on <= addDays(today, 75);
    if (!show) continue;
    // Tax for a period is what its invoices carried; a period not over yet counts invoices so far.
    const g = gstIn(db, r.from, r.to < today ? r.to : today);
    let toPay = r.return_type === 'gstr1' ? 0 : g.gst_paise;
    let paidBefore = 0;
    let separate = 0;
    if (r.return_type === 'gstr3b' && plan.filing === 'quarterly') {
      for (const p of all) {
        if (p.return_type !== 'pmt06' || p.from < r.from || p.to > r.to) continue;
        if (isFiled(p)) paidBefore += gstOfMonth(p.period_key);
        else if (r.due_on >= today) separate += gstOfMonth(p.period_key); // still paid on its own
      }
      toPay = Math.max(0, g.gst_paise - paidBefore - separate);
    }
    const overdue = !f && !withReturn && r.due_on < today;
    if (overdue) {
      if (r.return_type === 'gstr1') late.filings += 1;
      else { late.count += 1; late.paise += toPay; }
      if (!late.oldest_due_on) late.oldest_due_on = r.due_on;
    }
    returns.push({
      ...r,
      key: `${r.return_type}:${r.period_key}`,
      name: RETURN_NAMES[r.return_type],
      pays: r.return_type !== 'gstr1',
      in_progress: r.to >= today,
      overdue,
      with_gstr3b: withReturn,
      gstr3b_period_label: q?.period_label || null,
      days_left: Math.round((Date.parse(`${r.due_on}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000),
      filed_on: f?.filed_on || null,
      filed_note: f?.note || null,
      ...g,
      paid_before_paise: paidBefore,
      separate_paise: separate,
      to_pay_paise: toPay,
    });
  }
  return { plan, returns, late, track_from: from };
}

export function markFiled(db, { return_type, period_key, filed_on, note = null, userId = null }, today = todayIST()) {
  if (!RETURN_NAMES[return_type]) throw new AccountsError('Unknown return.');
  if (!/^\d{4}-(\d{2}|Q[1-4])$/.test(String(period_key || ''))) throw new AccountsError('Unknown period.');
  const settings = db.prepare('SELECT * FROM billing_settings WHERE id = 1').get();
  const r = allReturns(gstPlan(settings), today).find(x => x.return_type === return_type && x.period_key === period_key);
  if (!r) throw new AccountsError('That return is not one this setup files.', 404);
  const date = filed_on ? parseIsoDate(filed_on) : today;
  if (!date) throw new AccountsError('The filed date is not a date.');
  if (date > today) throw new AccountsError('The filed date is in the future.');
  db.prepare(`INSERT INTO gst_filings (return_type, period_key, due_on, filed_on, note, created_by) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(return_type, period_key) DO UPDATE SET filed_on = excluded.filed_on, note = excluded.note, created_by = excluded.created_by`)
    .run(return_type, period_key, r.due_on, date, note ? String(note).trim().slice(0, 255) || null : null, userId);
  return { ...r, filed_on: date };
}

/**
 * Mark every tracked return for a period ending by the end of `month`
 * ('2026-07') paid or filed, on its due date (or today, if that is sooner),
 * unless already marked. Returns how many were marked.
 */
export function markPaidUpTo(db, { month, note = null, userId = null }, today = todayIST()) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(String(month || ''))) throw new AccountsError('Choose a month, like 2026-07.');
  const [y, m] = month.split('-').map(Number);
  const end = monthEnd(y, m);
  if (end >= today) throw new AccountsError('Choose a month that is over.');
  const settings = db.prepare('SELECT * FROM billing_settings WHERE id = 1').get();
  const plan = gstPlan(settings);
  if (!plan.filing) throw new AccountsError('Set how you file GST in Setup first.');
  const from = trackFrom(plan, today);
  const text = (note ? String(note).trim().slice(0, 255) : '') || `Marked paid up to ${MONTHS[m - 1]} ${y}`;
  const ins = db.prepare(`INSERT OR IGNORE INTO gst_filings (return_type, period_key, due_on, filed_on, note, created_by) VALUES (?, ?, ?, ?, ?, ?)`);
  let marked = 0;
  db.transaction(() => {
    for (const r of allReturns(plan, today)) {
      if (r.to > end || r.due_on < from) continue;
      marked += ins.run(r.return_type, r.period_key, r.due_on, r.due_on < today ? r.due_on : today, text, userId).changes;
    }
  }).immediate();
  return marked;
}

export function unmarkFiled(db, { return_type, period_key }) {
  db.prepare('DELETE FROM gst_filings WHERE return_type = ? AND period_key = ?').run(return_type, period_key);
}

/** "GSTR-3B · Oct–Dec 2026" and "due 22 Jan 2027 (in 3 days)", for Today. */
export function describeReturn(r) {
  const when = r.overdue ? `was due ${formatDate(r.due_on)}` : r.days_left === 0 ? 'due today' : `due ${formatDate(r.due_on)}, in ${r.days_left} day${r.days_left === 1 ? '' : 's'}`;
  return { label: `${r.name} · ${r.period_label}`, when };
}
