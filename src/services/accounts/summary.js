/**
 * Accounts — the figures at the top: revenue, money in, profit (revenue less
 * what staff and freelancers cost), what is owed to us, the GST and the pay we
 * owe and when, TDS, and what is missing for a proper GST invoice.
 *
 * GST is owed on what was INVOICED in a month, paid or not: every approved
 * invoice (not drafts, not void) counts in the month of its invoice date.
 * GSTR-1 (the invoices) is filed by the 11th of the next month; GSTR-3B (and
 * the GST paid) by the 20th. Those are the monthly-filer dates; a quarterly
 * (QRMP) filer's differ, and the screen says so.
 */

import { GST_STATES, gstinState, todayIST, financialYear, addDays, applyBp } from './util.js';
import { BILLABLE_CLIENT_SQL } from './billing.js';
import { gstReturns } from './gst.js';
import { peopleCost, peopleDue } from './payees.js';
import { profitLoss } from './books.js';

const ISSUED = "i.status NOT IN ('draft', 'void')";

/** The first day of the month a date is in, and of the next. */
const monthStart = (date) => `${date.slice(0, 7)}-01`;
function nextMonth(date) {
  const [y, m] = date.split('-').map(Number);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}
function prevMonth(date) {
  const [y, m] = date.split('-').map(Number);
  return m === 1 ? `${y - 1}-12-01` : `${y}-${String(m - 1).padStart(2, '0')}-01`;
}
function fyStart(date) {
  const fy = financialYear(date);
  return `20${fy.slice(0, 2)}-04-01`;
}

function invoiced(db, from, to) {
  const r = db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(SUM(subtotal_paise), 0) AS revenue_paise, COALESCE(SUM(tax_paise), 0) AS gst_paise,
      COALESCE(SUM(cgst_paise), 0) AS cgst_paise, COALESCE(SUM(sgst_paise), 0) AS sgst_paise, COALESCE(SUM(igst_paise), 0) AS igst_paise,
      COALESCE(SUM(total_paise), 0) AS invoiced_paise, COALESCE(SUM(discount_paise), 0) AS discount_paise,
      COALESCE(SUM(tds_paise), 0) AS tds_expected_paise
    FROM invoices i WHERE ${ISSUED} AND i.issued_on >= ? AND i.issued_on < ?
  `).get(from, to);
  // GST on an invoice whose client's state was unknown: owed, but not yet split.
  r.unsplit_gst_paise = r.gst_paise - r.cgst_paise - r.sgst_paise - r.igst_paise;
  return r;
}

function received(db, from, to) {
  return db.prepare(`
    SELECT COALESCE(SUM(received_paise), 0) AS received_paise,
      COALESCE(SUM(CASE WHEN adjustment_kind = 'tds' THEN adjustment_paise ELSE 0 END), 0) AS tds_paise
    FROM invoice_payments WHERE paid_on >= ? AND paid_on < ?
  `).get(from, to);
}

/**
 * TDS clients keep back from what they pay us, on invoices dated from..to (to
 * not included). Confirmed: closed as TDS when a payment was matched or
 * settled. Expected: not confirmed yet, worked out from the TDS % on the
 * invoice. An imported invoice carries no TDS %, so its client's usual % is
 * used. An invoice the bank shows as paid with no TDS expects none.
 */
export function tdsToReceive(db, from, to) {
  const rows = db.prepare(`
    SELECT i.subtotal_paise, i.tds_paise, i.source, i.status, b.tds_bp AS client_tds_bp,
      (SELECT COALESCE(SUM(p.adjustment_paise), 0) FROM invoice_payments p WHERE p.invoice_id = i.id AND p.adjustment_kind = 'tds') AS confirmed_paise,
      EXISTS (SELECT 1 FROM invoice_payments p WHERE p.invoice_id = i.id AND p.bank_line_id IS NOT NULL) AS in_bank
    FROM invoices i LEFT JOIN client_billing b ON b.client_id = i.client_id
    WHERE ${ISSUED} AND i.issued_on >= ? AND i.issued_on < ?
  `).all(from, to);
  const out = { confirmed_paise: 0, expected_paise: 0, expected_count: 0 };
  for (const r of rows) {
    if (r.confirmed_paise > 0) { out.confirmed_paise += r.confirmed_paise; continue; }
    if (r.status === 'paid' && r.in_bank) continue;
    const expected = r.tds_paise || (r.source && r.client_tds_bp ? applyBp(r.subtotal_paise, r.client_tds_bp) : 0);
    if (expected > 0) { out.expected_paise += expected; out.expected_count += 1; }
  }
  out.total_paise = out.confirmed_paise + out.expected_paise;
  return out;
}

const monthName = (date) => new Date(`${date}T00:00:00Z`).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export function summary(db, today = todayIST()) {
  const thisMonth = monthStart(today);
  const lastMonth = prevMonth(thisMonth);
  const fy = fyStart(today);

  const open = db.prepare(`
    SELECT COUNT(*) AS count, COALESCE(SUM(total_paise - amount_paid_paise - adjusted_paise), 0) AS paise,
      COALESCE(SUM(CASE WHEN due_on < ? THEN total_paise - amount_paid_paise - adjusted_paise ELSE 0 END), 0) AS overdue_paise,
      COALESCE(SUM(CASE WHEN due_on < ? THEN 1 ELSE 0 END), 0) AS overdue_count
    FROM invoices WHERE status IN ('sent', 'partially_paid')
  `).get(today, today);
  const drafts = db.prepare("SELECT COUNT(*) AS count, COALESCE(SUM(total_paise), 0) AS paise FROM invoices WHERE status = 'draft'").get();

  // The two returns still ahead: last month's (if not past the 20th) and this month's.
  const returns = [lastMonth, thisMonth].map((m) => {
    const due = nextMonth(m);
    const gstr1 = addDays(due, 10);
    const gstr3b = addDays(due, 19);
    const f = invoiced(db, m, due);
    return {
      month: m.slice(0, 7), month_name: monthName(m), in_progress: m === thisMonth,
      gstr1_due: gstr1, gstr3b_due: gstr3b,
      gstr1_past: today > gstr1, gstr3b_past: today > gstr3b,
      invoices: f.count, taxable_paise: f.revenue_paise,
      gst_paise: f.gst_paise, cgst_paise: f.cgst_paise, sgst_paise: f.sgst_paise, igst_paise: f.igst_paise, unsplit_gst_paise: f.unsplit_gst_paise,
    };
  });

  // What a GST invoice needs and does not have yet.
  const settings = db.prepare('SELECT * FROM billing_settings WHERE id = 1').get() || {};
  const checks = [];
  if (!settings.supplier_name) checks.push({ kind: 'our_name', text: 'Our legal name is not set (Setup → Our details).' });
  if (!gstinState(settings.supplier_tax_id)) checks.push({ kind: 'our_gstin', text: 'Our GSTIN is not set, so invoices cannot split CGST/SGST from IGST (Setup → Our details).' });
  if (!settings.supplier_address) checks.push({ kind: 'our_address', text: 'Our address is not set (Setup → Our details).' });
  const clients = db.prepare(`
    SELECT c.id, c.name, b.billing_tax_id, b.billing_address, b.state_code, b.emails, b.auto_draft, b.price_paise,
      (SELECT COUNT(*) FROM client_billing_lines l WHERE l.client_id = c.id) AS line_count
    FROM crm_clients c LEFT JOIN client_billing b ON b.client_id = c.id WHERE ${BILLABLE_CLIENT_SQL} ORDER BY c.name
  `).all();
  for (const c of clients) {
    const missing = [];
    if (!c.billing_tax_id) missing.push('GSTIN');
    if (!c.billing_address) missing.push('billing address');
    if (!c.state_code && !gstinState(c.billing_tax_id)) missing.push('state');
    if (!c.line_count && !c.price_paise) missing.push('monthly services');
    if (missing.length) checks.push({ kind: 'client', client_id: c.id, text: `${c.name}: no ${missing.join(', ')}.` });
  }
  for (const s of db.prepare('SELECT id, name FROM billing_services WHERE is_active = 1 AND (sac_code IS NULL OR sac_code = \'\')').all()) {
    checks.push({ kind: 'service', service_id: s.id, text: `Service "${s.name}" has no HSN/SAC code.` });
  }

  const tdsAll = db.prepare("SELECT COALESCE(SUM(adjustment_paise), 0) AS paise FROM invoice_payments WHERE adjustment_kind = 'tds' AND paid_on >= ?").get(fy);

  // Profit, from the books: income less every cost recorded (people, and bank payments sorted as costs).
  const monthRevenue = invoiced(db, thisMonth, nextMonth(thisMonth)).revenue_paise;
  const fyRevenue = invoiced(db, fy, addDays(today, 1)).revenue_paise;
  const monthCost = peopleCost(db, thisMonth.slice(0, 7), thisMonth.slice(0, 7));
  const fyCost = peopleCost(db, fy.slice(0, 7), today.slice(0, 7));
  const monthBooks = profitLoss(db, thisMonth, today, today);
  const fyBooks = profitLoss(db, fy, today, today);

  return {
    today,
    profit: {
      month: { revenue_paise: monthRevenue, people_paise: monthCost.paise, staff_paise: monthCost.staff_paise, freelancer_paise: monthCost.freelancer_paise, costs_paise: monthBooks.costs_paise, profit_paise: monthBooks.profit.total_paise },
      fy: { revenue_paise: fyRevenue, people_paise: fyCost.paise, costs_paise: fyBooks.costs_paise, profit_paise: fyBooks.profit.total_paise, unsorted_count: fyBooks.unsorted.count },
    },
    people_due: peopleDue(db, today),
    month: { from: thisMonth, name: monthName(thisMonth), ...invoiced(db, thisMonth, nextMonth(thisMonth)), ...received(db, thisMonth, nextMonth(thisMonth)) },
    fy: { from: fy, label: `FY ${financialYear(today).slice(0, 2)}-${financialYear(today).slice(2)}`, ...invoiced(db, fy, addDays(today, 1)), ...received(db, fy, addDays(today, 1)) },
    outstanding: open,
    drafts,
    tds_receivable_paise: tdsAll.paise,
    tds: tdsToReceive(db, fy, addDays(today, 1)),
    returns,
    // From the filing set in Setup: the returns around now, with filed state. Empty until it is set.
    gst: gstReturns(db, settings, { today, window: 'panel' }),
    checks,
    states: GST_STATES,
  };
}
