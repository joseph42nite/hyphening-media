/**
 * Hyphening's invoice as a PDF (pdfkit, no browser needed).
 *
 * Every figure is read from the invoice row, and both parties from what
 * approval froze onto it. A draft has nothing frozen yet, so it prints from
 * today's details and says DRAFT across its face.
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import PDFDocument from 'pdfkit';
import { getSettings, getClientBilling, splitTax, invoiceLines, supplierOf } from './billing.js';
import { money, bpToPercent, formatDate, formatAmount, GST_STATES } from './util.js';

/** Our logo, printed at the top left of every invoice. Read once; a missing file just leaves it off. */
const LOGO_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), 'assets', 'invoice-logo.png');
let logo;
function logoImage() {
  if (logo === undefined) {
    try { logo = fs.readFileSync(LOGO_PATH); } catch { logo = null; }
  }
  return logo;
}

const json = (v) => { try { return v ? JSON.parse(v) : null; } catch { return null; } };

const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve',
  'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen'];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];
function under1000(n) {
  const h = Math.floor(n / 100);
  const r = n % 100;
  const rest = r < 20 ? ONES[r] : `${TENS[Math.floor(r / 10)]}${r % 10 ? ` ${ONES[r % 10]}` : ''}`;
  return [h ? `${ONES[h]} Hundred` : '', rest].filter(Boolean).join(' ');
}
/** 1456789 paise → "Rupees Fourteen Thousand Five Hundred Sixty Seven and Eighty Nine Paise Only" (Indian lakh/crore). */
export function amountInWords(paise, currency = 'INR') {
  let rupees = Math.trunc(Math.abs(paise) / 100);
  const p = Math.abs(paise) % 100;
  const parts = [];
  const crore = Math.floor(rupees / 10000000); rupees %= 10000000;
  const lakh = Math.floor(rupees / 100000); rupees %= 100000;
  const thousand = Math.floor(rupees / 1000); rupees %= 1000;
  if (crore) parts.push(`${under1000(crore)} Crore`);
  if (lakh) parts.push(`${under1000(lakh)} Lakh`);
  if (thousand) parts.push(`${under1000(thousand)} Thousand`);
  if (rupees) parts.push(under1000(rupees));
  const unit = currency === 'INR' ? 'Rupees' : currency;
  const words = parts.join(' ') || 'Zero';
  return `${unit} ${words}${p ? ` and ${under1000(p)} Paise` : ''} Only`;
}

const qtyText = (x100) => { const s = (x100 / 100).toFixed(2); return s.replace(/\.?0+$/, ''); };

/** What the PDF says, as plain data, so a test can check it against the row. */
export function invoiceModel(db, inv) {
  let supplier = json(inv.supplier);
  let billTo = json(inv.bill_to);
  if (inv.status === 'draft' || !supplier || !billTo) {
    const s = getSettings(db);
    const acc = getClientBilling(db, inv.client_id);
    supplier = supplierOf(db, s);
    billTo = { name: acc.billing_name || acc.client_name, address: acc.billing_address, tax_id: acc.billing_tax_id, state_code: acc.state_code, state_name: acc.state_name };
  }
  const m = (p) => money(p, inv.currency);
  const rate = bpToPercent(inv.tax_percent_bp);
  const bp = inv.tax_percent_bp;
  // Half of an odd number of basis points (18.25% → 9.125%) is a third decimal, shown as text.
  const half = !bp ? null : bp % 2 === 0 ? bpToPercent(bp / 2) : `${Math.trunc(bp / 200)}.${String((bp % 200) * 5).padStart(3, '0').replace(/0+$/, '')}`;
  // Invoices from before the split columns existed are split here, as they always were.
  let cgst = inv.cgst_paise || 0, sgst = inv.sgst_paise || 0, igst = inv.igst_paise || 0;
  if (inv.tax_kind === 'cgst_sgst' && cgst + sgst !== inv.tax_paise) [cgst, sgst] = splitTax(inv.tax_paise);
  if (inv.tax_kind === 'igst' && igst !== inv.tax_paise) igst = inv.tax_paise;
  const pct = (p) => (p ? ` ${p}%` : '');
  const taxLines = {
    cgst_sgst: [[`CGST${pct(half)}`, m(cgst)], [`SGST${pct(half)}`, m(sgst)]],
    igst: [[`IGST${pct(rate)}`, m(igst)]],
    gst: [[`GST${pct(rate)}`, m(inv.tax_paise)]],
  }[inv.tax_kind] || [];
  const balance = inv.total_paise - inv.amount_paid_paise - inv.adjusted_paise;

  const rows = invoiceLines(db, inv.id);
  const lines = (rows.length ? rows : [{
    name: inv.description, description: null, sac_code: null, qty_x100: 100, rate_paise: inv.subtotal_paise,
    gst_bp: inv.tax_percent_bp || 0, taxable_paise: inv.subtotal_paise, cgst_paise: cgst, sgst_paise: sgst, igst_paise: igst,
    total_paise: inv.total_paise, legacy: true,
  }]).map((l, i) => ({
    no: i + 1,
    name: l.name,
    description: l.legacy ? null : l.description,
    sac: l.sac_code || '',
    qty: qtyText(l.qty_x100),
    rate: formatAmount(l.rate_paise),
    taxable: formatAmount(l.taxable_paise),
    gst: inv.tax_kind ? `${bpToPercent(l.gst_bp)}%` : '-',
    tax: formatAmount((l.cgst_paise || 0) + (l.sgst_paise || 0) + (l.igst_paise || 0) + (inv.tax_kind === 'gst' ? (l.total_paise - l.taxable_paise) : 0)),
    total: formatAmount(l.total_paise),
  }));
  const tds = inv.tds_paise > 0 ? {
    label: `TDS${pct(bpToPercent(inv.tds_bp))} (deducted by you)`,
    amount: m(inv.tds_paise),
    net: m(inv.total_paise - inv.tds_paise),
  } : null;

  let statusLine;
  if (inv.status === 'draft') statusLine = 'DRAFT. Not a valid invoice until it is approved.';
  else if (inv.status === 'void') statusLine = 'VOID. This invoice was cancelled.';
  else if (inv.status === 'paid') statusLine = `Paid${inv.paid_at ? ` on ${formatDate(inv.paid_at)}` : ''}. Thank you.`;
  else if (inv.status === 'partially_paid') statusLine = `Received ${m(inv.amount_paid_paise + inv.adjusted_paise)}. Balance due: ${m(balance)}${inv.due_on ? `, by ${formatDate(inv.due_on)}` : ''}.`;
  else statusLine = `Amount due: ${tds ? tds.net : m(inv.total_paise)}${inv.due_on ? `, by ${formatDate(inv.due_on)}` : ''}.`;

  const pos = inv.place_of_supply || billTo?.state_code || null;
  return {
    draft: inv.status === 'draft',
    title: inv.tax_kind ? 'Tax Invoice' : 'Invoice',
    invoice_no: inv.invoice_no || 'DRAFT',
    // An unapproved draft still holds its old dates; approving sets them again.
    issued_on: inv.issued_on && inv.status !== 'draft' ? formatDate(inv.issued_on) : null,
    due_on: inv.due_on && inv.status !== 'draft' ? formatDate(inv.due_on) : null,
    period: inv.period_from && inv.period_to ? `${formatDate(inv.period_from)} to ${formatDate(inv.period_to)}` : null,
    place_of_supply: pos ? `${GST_STATES[pos] || ''} (${pos})`.trim() : null,
    supplier,
    bill_to: billTo,
    description: inv.description,
    lines,
    gross: inv.discount_paise > 0 ? m(inv.gross_paise) : null,
    discount: inv.discount_paise > 0 ? [`Discount${pct(bpToPercent(inv.discount_bp))}`, `-${m(inv.discount_paise)}`] : null,
    subtotal: m(inv.subtotal_paise),
    tax_lines: taxLines,
    total: m(inv.total_paise),
    total_words: amountInWords(inv.total_paise, inv.currency),
    tds,
    status_line: statusLine,
    message: inv.message || null,
  };
}

/** HYP-2627-0001-Janya-Fertility.pdf; a draft is HYP-draft-12-Client.pdf. */
export function invoiceFilename(inv, clientName) {
  const client = String(clientName || '').normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  const base = !inv.invoice_no ? `HYP-draft-${inv.id}` : inv.status === 'draft' ? `${inv.invoice_no}-draft` : inv.invoice_no;
  // -ING/2026/036 → ING-2026-036
  const safe = base.replace(/\//g, '-').replace(/[^A-Za-z0-9-]/g, '').replace(/^-+/, '');
  return `${safe}${client ? `-${client}` : ''}.pdf`;
}

/** The PDF as a Buffer. `compress: false` is only for tests, so the text can be read back. */
export function renderInvoicePdf(model, { compress = true } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50, compress, info: { Title: `${model.title} ${model.invoice_no}`, Author: model.supplier?.name || '' } });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width - 100;
    const dark = '#111111';
    const grey = '#666666';

    if (model.draft) {
      doc.save().rotate(-35, { origin: [300, 420] }).fontSize(110).fillColor('#e5e5e5').font('Helvetica-Bold')
        .text('DRAFT', 60, 360, { width: 500, align: 'center' }).restore();
    }

    // Header: our logo, then who it is from; what it is on the right.
    const img = logoImage();
    if (img) doc.image(img, 50, 46, { height: 34 });
    doc.fillColor(dark).font('Helvetica-Bold').fontSize(img ? 14 : 16).text(model.supplier?.name || '(Our name is not set)', 50, img ? 92 : 50, { width: W * 0.6 });
    doc.font('Helvetica').fontSize(9).fillColor(grey);
    if (model.supplier?.address) doc.text(model.supplier.address, { width: W * 0.6 });
    if (model.supplier?.tax_id) doc.text(`GSTIN: ${model.supplier.tax_id}`);
    const supplierBottom = doc.y;

    doc.font('Helvetica-Bold').fontSize(18).fillColor(dark).text(model.title, 50, 50, { width: W, align: 'right' });
    doc.font('Helvetica').fontSize(10).fillColor(dark);
    doc.text(model.invoice_no, { width: W, align: 'right' });
    if (model.issued_on) doc.fillColor(grey).text(`Date: ${model.issued_on}`, { width: W, align: 'right' });
    if (model.due_on) doc.text(`Due: ${model.due_on}`, { width: W, align: 'right' });

    // Bill to: below whichever column is longer, our details or the number and dates.
    let y = Math.max(doc.y, supplierBottom, 140) + 20;
    doc.font('Helvetica-Bold').fontSize(9).fillColor(grey).text('BILL TO', 50, y);
    doc.font('Helvetica-Bold').fontSize(11).fillColor(dark).text(model.bill_to?.name || '', 50, doc.y + 2, { width: W * 0.6 });
    doc.font('Helvetica').fontSize(9).fillColor(grey);
    if (model.bill_to?.address) doc.text(model.bill_to.address, { width: W * 0.6 });
    if (model.bill_to?.tax_id) doc.text(`GSTIN: ${model.bill_to.tax_id}`);

    if (model.place_of_supply) doc.text(`Place of supply: ${model.place_of_supply}`, { width: W * 0.6 });
    if (model.period) doc.text(`Period: ${model.period}`, { width: W * 0.6 });

    // The lines: one row each, with HSN/SAC and the GST on it.
    const cols = [
      // TOTAL takes what is left (about 67pt on A4): room for "99,99,999.99".
      ['#', 18, 'left'], ['SERVICE', 130, 'left'], ['HSN/SAC', 46, 'left'], ['QTY', 26, 'right'], ['RATE', 60, 'right'],
      ['TAXABLE', 62, 'right'], ['GST', 30, 'right'], ['TAX', 56, 'right'], ['TOTAL', 0, 'right'],
    ];
    const fixed = cols.reduce((s, c) => s + c[1], 0);
    cols[cols.length - 1][1] = W - fixed;
    const xs = [];
    cols.reduce((x, c) => { xs.push(x); return x + c[1]; }, 50);
    y = doc.y + 18;
    const rule = (yy) => doc.moveTo(50, yy).lineTo(50 + W, yy).strokeColor('#cccccc').stroke();
    const header = () => {
      rule(y);
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor(grey);
      cols.forEach(([t, w, align], i) => doc.text(t, xs[i] + (align === 'left' ? 0 : -2), y + 6, { width: w - 2, align, lineBreak: false }));
      y += 20;
      rule(y);
    };
    header();
    for (const l of model.lines) {
      const values = [String(l.no), null, l.sac, l.qty, l.rate, l.taxable, l.gst, l.tax, l.total];
      doc.font('Helvetica').fontSize(8.5);
      const nameH = doc.heightOfString(l.name, { width: cols[1][1] - 6 });
      const descH = l.description ? doc.fontSize(7.5).heightOfString(l.description, { width: cols[1][1] - 6 }) : 0;
      const h = Math.max(nameH + descH + 10, 22);
      if (y + h > doc.page.height - 200) { doc.addPage(); y = 50; header(); }
      doc.font('Helvetica').fontSize(8.5).fillColor(dark);
      values.forEach((v, i) => { if (v !== null) doc.text(v, xs[i] + (cols[i][2] === 'left' ? 0 : -2), y + 6, { width: cols[i][1] - 2, align: cols[i][2], lineBreak: false }); });
      doc.font('Helvetica-Bold').text(l.name, xs[1], y + 6, { width: cols[1][1] - 6 });
      if (l.description) doc.font('Helvetica').fontSize(7.5).fillColor(grey).text(l.description, xs[1], doc.y + 1, { width: cols[1][1] - 6 });
      y += h;
      rule(y);
    }

    // Totals.
    if (y > doc.page.height - 260) { doc.addPage(); y = 50; }
    const row = (labelText, value, bold = false) => {
      y += 7;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 11 : 9.5).fillColor(dark);
      doc.text(labelText, 50 + W * 0.45, y, { width: W * 0.32 });
      doc.text(value, 50, y, { width: W, align: 'right' });
      y = doc.y;
    };
    if (model.gross) row('Total before discount', model.gross);
    if (model.discount) row(model.discount[0], model.discount[1]);
    row('Taxable value', model.subtotal);
    for (const [l, v] of model.tax_lines) row(l, v);
    row('Total after tax', model.total, true);
    y += 4;
    doc.font('Helvetica-Oblique').fontSize(8.5).fillColor(grey).text(model.total_words, 50, y + 4, { width: W, align: 'right' });
    y = doc.y;
    if (model.tds) {
      row(model.tds.label, `-${model.tds.amount}`);
      row('Net payable', model.tds.net, true);
    }
    y += 22;
    doc.font('Helvetica-Bold').fontSize(10).fillColor(dark).text(model.status_line, 50, y, { width: W });

    if (model.supplier?.payment_details) {
      doc.moveDown(1.2).font('Helvetica-Bold').fontSize(9).fillColor(grey).text('HOW TO PAY');
      doc.font('Helvetica').fontSize(9).fillColor(dark).text(model.supplier.payment_details, { width: W });
    }

    if (model.supplier?.name) {
      doc.moveDown(2).font('Helvetica').fontSize(9).fillColor(grey).text(`For ${model.supplier.name}`, { width: W, align: 'right' });
      doc.moveDown(2.2).text('Authorised signatory', { width: W, align: 'right' });
    }
    doc.moveDown(1).fontSize(7.5).text('This is a computer-generated invoice.', 50, doc.y, { width: W, align: 'center' });

    doc.end();
  });
}
