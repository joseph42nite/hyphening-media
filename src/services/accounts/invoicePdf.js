/**
 * Hyphening's invoice as a PDF (pdfkit, no browser needed).
 *
 * Every figure is read from the invoice row, and both parties from what
 * approval froze onto it. A draft has nothing frozen yet, so it prints from
 * today's details and says DRAFT across its face.
 */

import PDFDocument from 'pdfkit';
import { getSettings, getClientBilling, splitTax } from './billing.js';
import { money, bpToPercent, formatDate } from './util.js';

const json = (v) => { try { return v ? JSON.parse(v) : null; } catch { return null; } };

/** What the PDF says, as plain data, so a test can check it against the row. */
export function invoiceModel(db, inv) {
  let supplier = json(inv.supplier);
  let billTo = json(inv.bill_to);
  if (inv.status === 'draft' || !supplier || !billTo) {
    const s = getSettings(db);
    const acc = getClientBilling(db, inv.client_id);
    supplier = { name: s.supplier_name, address: s.supplier_address, tax_id: s.supplier_tax_id, payment_details: s.payment_details };
    billTo = { name: acc.billing_name || acc.client_name, address: acc.billing_address, tax_id: acc.billing_tax_id };
  }
  const m = (p) => money(p, inv.currency);
  const rate = bpToPercent(inv.tax_percent_bp);
  const bp = inv.tax_percent_bp;
  // Half of an odd number of basis points (18.25% → 9.125%) is a third decimal, shown as text.
  const half = !bp ? null : bp % 2 === 0 ? bpToPercent(bp / 2) : `${Math.trunc(bp / 200)}.${String((bp % 200) * 5).padStart(3, '0').replace(/0+$/, '')}`;
  const [cgst, sgst] = splitTax(inv.tax_paise);
  const taxLines = {
    cgst_sgst: [[`CGST ${half}%`, m(cgst)], [`SGST ${half}%`, m(sgst)]],
    igst: [[`IGST ${rate}%`, m(inv.tax_paise)]],
    gst: [[`GST ${rate}%`, m(inv.tax_paise)]],
  }[inv.tax_kind] || [];
  const balance = inv.total_paise - inv.amount_paid_paise - inv.adjusted_paise;

  let statusLine;
  if (inv.status === 'draft') statusLine = 'DRAFT. Not a valid invoice until it is approved.';
  else if (inv.status === 'void') statusLine = 'VOID. This invoice was cancelled.';
  else if (inv.status === 'paid') statusLine = `Paid${inv.paid_at ? ` on ${formatDate(inv.paid_at)}` : ''}. Thank you.`;
  else if (inv.status === 'partially_paid') statusLine = `Received ${m(inv.amount_paid_paise + inv.adjusted_paise)}. Balance due: ${m(balance)}${inv.due_on ? `, by ${formatDate(inv.due_on)}` : ''}.`;
  else statusLine = `Amount due: ${m(inv.total_paise)}${inv.due_on ? `, by ${formatDate(inv.due_on)}` : ''}.`;

  return {
    draft: inv.status === 'draft',
    title: inv.tax_kind ? 'Tax Invoice' : 'Invoice',
    invoice_no: inv.invoice_no || 'DRAFT',
    issued_on: inv.issued_on ? formatDate(inv.issued_on) : null,
    due_on: inv.due_on ? formatDate(inv.due_on) : null,
    period: inv.period_from && inv.period_to ? `${formatDate(inv.period_from)} to ${formatDate(inv.period_to)}` : null,
    supplier,
    bill_to: billTo,
    description: inv.description,
    subtotal: m(inv.subtotal_paise),
    tax_lines: taxLines,
    total: m(inv.total_paise),
    status_line: statusLine,
    message: inv.message || null,
  };
}

/** HYP-2627-0001-Janya-Fertility.pdf; a draft is HYP-draft-12-Client.pdf. */
export function invoiceFilename(inv, clientName) {
  const client = String(clientName || '').normalize('NFKD').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  const base = inv.invoice_no || `HYP-draft-${inv.id}`;
  return `${base.replace(/[^A-Za-z0-9-]/g, '')}${client ? `-${client}` : ''}.pdf`;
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

    // Header: who it is from, and what it is.
    doc.fillColor(dark).font('Helvetica-Bold').fontSize(16).text(model.supplier?.name || '(Our name is not set)', 50, 50, { width: W * 0.6 });
    doc.font('Helvetica').fontSize(9).fillColor(grey);
    if (model.supplier?.address) doc.text(model.supplier.address, { width: W * 0.6 });
    if (model.supplier?.tax_id) doc.text(`GSTIN: ${model.supplier.tax_id}`);

    doc.font('Helvetica-Bold').fontSize(18).fillColor(dark).text(model.title, 50, 50, { width: W, align: 'right' });
    doc.font('Helvetica').fontSize(10).fillColor(dark);
    doc.text(model.invoice_no, { width: W, align: 'right' });
    if (model.issued_on) doc.fillColor(grey).text(`Date: ${model.issued_on}`, { width: W, align: 'right' });
    if (model.due_on) doc.text(`Due: ${model.due_on}`, { width: W, align: 'right' });

    // Bill to.
    let y = Math.max(doc.y, 140) + 20;
    doc.font('Helvetica-Bold').fontSize(9).fillColor(grey).text('BILL TO', 50, y);
    doc.font('Helvetica-Bold').fontSize(11).fillColor(dark).text(model.bill_to?.name || '', 50, doc.y + 2, { width: W * 0.6 });
    doc.font('Helvetica').fontSize(9).fillColor(grey);
    if (model.bill_to?.address) doc.text(model.bill_to.address, { width: W * 0.6 });
    if (model.bill_to?.tax_id) doc.text(`GSTIN: ${model.bill_to.tax_id}`);

    // The line.
    y = doc.y + 24;
    doc.moveTo(50, y).lineTo(50 + W, y).strokeColor('#cccccc').stroke();
    doc.font('Helvetica-Bold').fontSize(9).fillColor(grey).text('DESCRIPTION', 50, y + 8).text('AMOUNT', 50, y + 8, { width: W, align: 'right' });
    y += 26;
    doc.font('Helvetica').fontSize(10).fillColor(dark).text(model.description, 50, y, { width: W * 0.7 });
    if (model.period) doc.fontSize(9).fillColor(grey).text(`Period: ${model.period}`, { width: W * 0.7 });
    doc.fontSize(10).fillColor(dark).text(model.subtotal, 50, y, { width: W, align: 'right' });
    y = doc.y + 18;
    doc.moveTo(50, y).lineTo(50 + W, y).strokeColor('#cccccc').stroke();

    // Totals.
    const row = (labelText, value, bold = false) => {
      y += 8;
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(bold ? 11 : 10).fillColor(dark);
      doc.text(labelText, 50 + W * 0.45, y, { width: W * 0.3 });
      doc.text(value, 50, y, { width: W, align: 'right' });
      y = doc.y;
    };
    row('Subtotal', model.subtotal);
    for (const [l, v] of model.tax_lines) row(l, v);
    row('Total', model.total, true);

    y += 22;
    doc.font('Helvetica-Bold').fontSize(10).fillColor(dark).text(model.status_line, 50, y, { width: W });

    if (model.supplier?.payment_details) {
      doc.moveDown(1.2).font('Helvetica-Bold').fontSize(9).fillColor(grey).text('HOW TO PAY');
      doc.font('Helvetica').fontSize(9).fillColor(dark).text(model.supplier.payment_details, { width: W });
    }

    doc.end();
  });
}
