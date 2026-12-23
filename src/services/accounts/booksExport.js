/**
 * Accounts — the balance sheet and profit and loss as files for the CA: a PDF
 * to read, and CSV (opens in Excel or Google Sheets) to work from. Both say
 * what is still missing, so an unfinished sheet cannot pass for a final one.
 */

import PDFDocument from 'pdfkit';
import { formatAmount, formatDate } from './util.js';
import { CATEGORY } from './categories.js';

const monthLabel = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
// 'Partners’' and the like: the PDF's built-in font has the curly quote.
const rupees = (paise) => `${paise < 0 ? '-' : ''}${Math.trunc(Math.abs(paise) / 100)}.${String(Math.abs(paise) % 100).padStart(2, '0')}`;

/** Rows as CSV. Text that a spreadsheet would run as a formula is quoted as text. */
export function toCsv(rows) {
  const cell = (v) => {
    if (v === null || v === undefined) return '';
    if (typeof v === 'object') return rupees(v.paise);
    const s = /^[=+\-@\t\r]/.test(String(v)) ? `'${v}` : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return `\ufeff${rows.map(r => r.map(cell).join(',')).join('\r\n')}\r\n`;
}
const amt = (paise) => ({ paise });

export function balanceSheetCsv(b, name) {
  return toCsv([
    [name || ''], [`Balance sheet as on ${formatDate(b.as_of)}`], [b.complete ? 'All checks passed' : 'NOT COMPLETE: see "Still missing" below'], [],
    ['What we own', 'INR'], ...b.assets.map(r => [r.name, amt(r.paise)]), ['Total', amt(b.assets_paise)], [],
    ['What we owe', 'INR'], ...b.liabilities.map(r => [r.name, amt(r.paise)]), ['Total', amt(b.liabilities_paise)], [],
    ['Partners', 'INR'], ...b.capital.map(r => [r.name, amt(r.paise)]), ['Total', amt(b.capital_paise)], [],
    ['Difference in the opening balances', amt(b.difference_paise)], [],
    ...(b.complete ? [] : [['Still missing'], ...b.checks.filter(c => !c.note).map(c => [c.text]), []]),
    ['Notes'], ...b.checks.filter(c => c.note).map(c => [c.text]),
  ]);
}

export function profitLossCsv(p, name) {
  const row = (label, r) => [label, ...p.months.map(m => amt(r.months[m])), amt(r.total_paise)];
  return toCsv([
    [name || ''], [`Profit and loss, ${formatDate(p.from)} to ${formatDate(p.to)}`], [p.checks.length ? 'NOT COMPLETE: see "Still missing" below' : 'All checks passed'], [],
    ['INR', ...p.months.map(monthLabel), 'Total'],
    ['Income'], ...p.income.map(r => row(r.name, r)), row('Total income', p.income_total), [],
    ['Cost of the work'], ...p.direct.map(r => row(r.name, r)), row('Total cost of the work', p.direct_total), row('Gross profit', p.gross), [],
    ['Running costs'], ...p.running.map(r => row(r.name, r)), row('Total running costs', p.running_total), [],
    row('Profit before tax and depreciation', p.profit), [],
    ...(p.checks.length ? [['Still missing'], ...p.checks.map(c => [c.text])] : []),
  ]);
}

/** Every bank line of the period with what it was for. */
export function transactionsCsv(db, from, to) {
  const lines = db.prepare(`SELECT l.*, a.bank_name, a.last_four, i.invoice_no FROM bank_lines l JOIN our_bank_accounts a ON a.id = l.bank_account_id
    LEFT JOIN invoices i ON i.id = l.invoice_id WHERE l.value_date >= ? AND l.value_date <= ? ORDER BY l.value_date, l.id`).all(from, to);
  return toCsv([
    ['Date', 'Bank', 'Money in', 'Money out', 'For', 'Invoice', 'GST inside', 'TDS kept back', 'Note', 'Bank narration', 'Reference'],
    ...lines.map(l => {
      const matched = l.status === 'matched';
      return [l.value_date, `${l.bank_name} ${l.last_four}`, l.direction === 'credit' ? amt(l.amount_paise) : null, l.direction === 'debit' ? amt(l.amount_paise) : null,
        matched ? 'Invoice payment' : CATEGORY[l.category]?.name || 'NOT SORTED', l.invoice_no,
        !matched && l.category_gst_paise ? amt(l.category_gst_paise) : null, !matched && l.category_tds_paise ? amt(l.category_tds_paise) : null,
        l.category_note, l.narration, l.reference];
    }),
  ]);
}

/** A statement as a PDF: { title, subtitle, warning, sections: [{ title, rows: [[name, paise]], total }], checks, notes }. */
export function renderStatementPdf(model, { compress = true } = {}) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 50, compress, info: { Title: `${model.title} ${model.subtitle}`, Author: model.name || '' } });
    const chunks = [];
    doc.on('data', c => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    const W = doc.page.width - 100;
    const room = (h) => { if (doc.y + h > doc.page.height - 60) doc.addPage(); };
    const rule = () => { doc.moveTo(50, doc.y).lineTo(50 + W, doc.y).strokeColor('#cccccc').stroke(); doc.y += 5; };
    const line = (label, paise, bold) => {
      room(20);
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(10).fillColor('#111111');
      const y = doc.y;
      doc.text(label, 50, y, { width: W - 130 });
      const bottom = doc.y;
      doc.text(formatAmount(paise), 50 + W - 125, y, { width: 125, align: 'right' });
      doc.y = Math.max(bottom, doc.y) + 4;
    };
    doc.font('Helvetica-Bold').fontSize(14).fillColor('#111111').text(model.name || '', { width: W });
    doc.fontSize(18).text(model.title, { width: W });
    doc.font('Helvetica').fontSize(10).fillColor('#666666').text(`${model.subtitle}. Amounts in rupees.`, { width: W });
    if (model.warning) doc.moveDown(0.5).font('Helvetica-Bold').fillColor('#b45309').text(model.warning, { width: W });
    for (const s of model.sections) {
      room(60);
      doc.moveDown(1);
      if (s.title) { doc.font('Helvetica-Bold').fontSize(9).fillColor('#666666').text(s.title.toUpperCase(), 50, doc.y, { width: W }); doc.y += 3; rule(); }
      for (const [label, paise] of s.rows) line(label, paise);
      if (s.total) { rule(); line(s.total[0], s.total[1], true); }
    }
    for (const [title, list] of [['Still missing', model.missing], ['Notes', model.notes]]) {
      if (!list?.length) continue;
      room(50);
      doc.moveDown(1).font('Helvetica-Bold').fontSize(9).fillColor('#666666').text(title.toUpperCase(), 50, doc.y, { width: W });
      doc.font('Helvetica').fontSize(9).fillColor('#111111');
      for (const t of list) { room(24); doc.text(`-  ${t}`, 50, doc.y + 3, { width: W }); }
    }
    doc.end();
  });
}

const rows = (list) => list.map(r => [r.name, r.paise ?? r.total_paise]);

export const balanceSheetModel = (b, name) => ({
  name, title: 'Balance sheet', subtitle: `As on ${formatDate(b.as_of)}`,
  warning: b.complete ? null : 'Not complete. Do not file from this: see "Still missing".',
  sections: [
    { title: 'What we own', rows: rows(b.assets), total: ['Total', b.assets_paise] },
    { title: 'What we owe', rows: rows(b.liabilities), total: ['Total', b.liabilities_paise] },
    { title: 'Partners', rows: rows(b.capital), total: ['Total', b.capital_paise] },
    { rows: b.difference_paise ? [['Difference in the opening balances', b.difference_paise]] : [], total: ['Owed plus partners', b.liabilities_paise + b.capital_paise] },
  ],
  missing: b.checks.filter(c => !c.note).map(c => c.text), notes: b.checks.filter(c => c.note).map(c => c.text),
});

export const profitLossModel = (p, name) => ({
  name, title: 'Profit and loss', subtitle: `${formatDate(p.from)} to ${formatDate(p.to)}`,
  warning: p.checks.length ? 'Not complete. Do not file from this: see "Still missing".' : null,
  sections: [
    { title: 'Income', rows: rows(p.income), total: ['Total income', p.income_total.total_paise] },
    { title: 'Cost of the work', rows: rows(p.direct), total: ['Gross profit', p.gross.total_paise] },
    { title: 'Running costs', rows: rows(p.running), total: ['Total running costs', p.running_total.total_paise] },
    { rows: [], total: ['Profit before tax and depreciation', p.profit.total_paise] },
  ],
  missing: p.checks.map(c => c.text), notes: ['Income counts invoices when they are raised, before GST.'],
});
