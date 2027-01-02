/**
 * Accounts — invoices Hyphening raises on Muse-ing, registered here.
 *
 * Muse-ing takes bookings for artists and the money lands in Hyphening's bank
 * account. Two parts of it are Hyphening's income, each with its own invoice:
 * the commission (to the artist) and the platform fee for paying online (to
 * the client). Muse-ing's server posts both here once the client has paid
 * (src/routes/museing.js). The artist's own fee is NOT income: in the bank it
 * is sorted as "Money held for Muse-ing's artists" (categories.js).
 *
 * Each takes the next number of Hyphening's own sequence, so there is one run
 * of invoice numbers whichever site raised them. Muse-ing is told the number,
 * makes the PDF with it and sends that too. Otherwise they go in the way
 * Zoho's invoices did (importInvoices.js): figures checked to the paisa, marked
 * paid by hand until the bank line is matched, never emailed.
 *
 * Sending the same invoice again changes nothing. A corrected one replaces the
 * old figures (it keeps its number), and a cancelled one is voided, unless a bank payment is already
 * matched to it or its month's GST return is filed: then a person decides.
 */

import crypto from 'crypto';
import { AccountsError, gstinState, parseIsoDate } from './util.js';
import { getSettings, nextInvoiceNumber } from './billing.js';
import { importInvoices } from './importInvoices.js';
import { invoiceModel, renderInvoicePdf } from './invoicePdf.js';

/** Who the invoices sit under. Inactive, so no portal, reminder or automatic invoice picks it up. */
export const MUSEING_CLIENT = 'Muse-ing bookings';
const KINDS = ['platform_fee', 'commission'];
const GST_BP = 1800;
const MAX_PDF = 2 * 1024 * 1024;

const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const paise = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : null);

/** What was sent, checked and cleaned. */
function readInvoice(raw) {
  const ref = text(raw?.ref, 100);
  const jobNo = text(raw?.job_no, 30);
  if (!ref || !jobNo) throw new AccountsError('Every invoice needs its ref and job number.');
  const fail = (why) => { throw new AccountsError(`${jobNo}: ${why}`); };
  if (!KINDS.includes(raw.kind)) fail('unknown kind of invoice.');
  const issued = parseIsoDate(raw.issued_on) || fail('the invoice date is not a date.');
  const billTo = { name: text(raw.bill_to?.name, 200) || fail('it has nobody to bill.'), address: text(raw.bill_to?.address, 500), tax_id: text(raw.bill_to?.tax_id, 15) };
  const supplier = { name: text(raw.supplier?.name, 200), address: text(raw.supplier?.address, 500), tax_id: text(raw.supplier?.tax_id, 15), payment_details: null };
  const figures = {};
  for (const k of ['subtotal_paise', 'cgst_paise', 'sgst_paise', 'igst_paise', 'total_paise']) {
    figures[k] = paise(raw[k]);
    if (figures[k] === null) fail(`${k} is not whole paise.`);
  }
  const pdf = raw.pdf == null ? null : Buffer.from(String(raw.pdf), 'base64');
  if (pdf && (pdf.subarray(0, 5).toString() !== '%PDF-' || pdf.length > MAX_PDF)) fail('the PDF is not one, or too big.');
  const inv = {
    ref, kind: raw.kind, job_no: jobNo, issued_on: issued, supplier, bill_to: billTo,
    name: text(raw.name, 120) || fail('it does not say what it is for.'), description: text(raw.description, 500),
    place_of_supply: gstinState(billTo.tax_id) || gstinState(supplier.tax_id), ...figures,
    paid_note: text(raw.paid_note, 255), cancelled: raw.cancelled === true,
  };
  return { inv, pdf, digest: crypto.createHash('sha256').update(JSON.stringify(inv)).digest('hex') };
}

/** Refuse to touch an invoice someone has already relied on. */
function mustBeFree(db, row) {
  if (db.prepare('SELECT 1 FROM invoice_payments WHERE invoice_id = ? AND bank_line_id IS NOT NULL').get(row.id)) {
    throw new AccountsError(`${row.invoice_no} changed on Muse-ing, but a bank payment is matched to it here. Unmatch it first.`, 409);
  }
  // A filing is kept by month, or by quarter of the financial year (gst.js).
  const [y, m] = row.issued_on.split('-').map(Number);
  const keys = [row.issued_on.slice(0, 7), `${y}-Q${Math.ceil((((m + 8) % 12) + 1) / 3)}`];
  if (db.prepare("SELECT 1 FROM gst_filings WHERE return_type IN ('gstr1', 'gstr3b') AND period_key IN (?, ?)").get(...keys)) {
    throw new AccountsError(`${row.invoice_no} changed on Muse-ing, but the GST return for its month is filed. It needs a credit note: ask your CA.`, 409);
  }
}

function write(db, no, { inv, pdf, digest }) {
  const gst = inv.cgst_paise + inv.sgst_paise + inv.igst_paise;
  const report = importInvoices(db, {
    source: 'muse-ing',
    supplier: inv.supplier,
    clients: { museing: { create: { name: MUSEING_CLIENT } } },
    invoices: [{
      invoice_no: no, client: 'museing', issued_on: inv.issued_on, due_on: inv.issued_on, place_of_supply: inv.place_of_supply,
      description: `${inv.name}: ${inv.bill_to.name}, ${inv.job_no}`, bill_to: inv.bill_to,
      lines: [{ name: inv.name, description: inv.description, qty_x100: 100, rate_paise: inv.subtotal_paise, gst_bp: gst ? GST_BP : 0 }],
      expected: inv, paid: { on: inv.issued_on, note: inv.paid_note },
    }],
  }, { apply: true });
  const id = report.imported[0]?.id;
  db.prepare('INSERT INTO museing_invoices (invoice_id, ref, kind, job_no, digest, pdf) VALUES (?, ?, ?, ?, ?, ?)').run(id, inv.ref, inv.kind, inv.job_no, digest, pdf);
  return id;
}

/** Register the invoices Muse-ing sent, all or none. Returns each one's number and what happened to it. */
export function registerMuseing(db, list) {
  if (!Array.isArray(list) || !list.length || list.length > 10) throw new AccountsError('Send 1 to 10 invoices.');
  const all = list.map(readInvoice);
  return db.transaction(() => all.map((sent) => {
    const settings = getSettings(db);
    const ours = settings.supplier_tax_id;
    const { inv, pdf, digest } = sent;
    if (ours && inv.supplier.tax_id !== ours) throw new AccountsError(`${inv.job_no}: the invoice carries a different GSTIN from the one in Accounts, Setup.`);
    const had = db.prepare(`SELECT i.id, i.invoice_no, i.issued_on, i.status, m.digest FROM invoices i JOIN museing_invoices m ON m.invoice_id = i.id
      WHERE m.ref = ?`).get(inv.ref);
    if (had?.digest === digest) {
      if (pdf) db.prepare('UPDATE museing_invoices SET pdf = ? WHERE invoice_id = ?').run(pdf, had.id);
      return { ref: inv.ref, invoice_no: had.invoice_no, result: 'unchanged' };
    }
    if (had) {
      mustBeFree(db, had);
      db.prepare('DELETE FROM invoice_payments WHERE invoice_id = ?').run(had.id);
      db.prepare('DELETE FROM invoices WHERE id = ?').run(had.id); // its lines and PDF go with it
    }
    const no = had?.invoice_no || nextInvoiceNumber(db, settings, inv.issued_on);
    const id = write(db, no, sent);
    if (inv.cancelled) {
      db.prepare('DELETE FROM invoice_payments WHERE invoice_id = ?').run(id);
      db.prepare("UPDATE invoices SET status = 'void', amount_paid_paise = 0, paid_at = NULL, paid_note = NULL, voided_at = datetime('now') WHERE id = ?").run(id);
    }
    return { ref: inv.ref, invoice_no: no, result: inv.cancelled ? 'cancelled' : had ? 'updated' : 'added' };
  })).immediate();
}

/** An invoice's PDF: the one Muse-ing made for its own, ours for the rest. */
export async function invoicePdf(db, inv) {
  if (inv.source === 'muse-ing') {
    const kept = db.prepare('SELECT pdf FROM museing_invoices WHERE invoice_id = ?').get(inv.id)?.pdf;
    if (kept) return kept;
  }
  return renderInvoicePdf(invoiceModel(db, inv));
}
