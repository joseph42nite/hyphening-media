/**
 * Accounts — invoices raised in another system (Zoho Invoice) brought in as
 * they were issued, so the books, the GST summary and the client's portal
 * start from the same place.
 *
 * Every invoice keeps its own number, date, lines, discount and parties. Its
 * figures are worked out here the same way as any invoice (lines.js) and must
 * come to exactly what the original says, to the paisa, or nothing at all is
 * written. An imported invoice is marked with its source and is never emailed.
 * Muse-ing's invoices come in the same way (museing.js).
 *
 * The input (JSON, made from the original PDFs):
 * {
 *   source: 'zoho',
 *   supplier: { name, address, tax_id, payment_details },   as printed on the originals
 *   clients: { "<key>": { id } | { create: { name } } },    a new client is added inactive
 *   counter: { key: 'Y2026', last_no: 35 },                 optional: numbering carries on after this
 *   invoices: [{
 *     invoice_no, client, issued_on, due_on, kind?, notes?, place_of_supply,
 *     bill_to: { name, address?, tax_id? },
 *     discount_fixed_paise?, lines: [{ name, description?, sac_code?, qty_x100, rate_paise, gst_bp }],
 *     expected: { subtotal_paise, cgst_paise, sgst_paise, igst_paise, total_paise },
 *     paid: { on, note } | null,
 *   }]
 * }
 */

import { computeInvoice, taxKindFor } from './lines.js';
import { AccountsError, GST_STATES, gstinState, parseIsoDate } from './util.js';

const summaryOf = (lines) => {
  const names = [...new Set(lines.map(l => l.name))];
  return names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
};

/**
 * Check every invoice and, with apply, write them all in one transaction.
 * Returns what was (or would be) done; throws on the first invoice that does
 * not add up, before anything is written.
 */
export function importInvoices(db, data, { apply = false } = {}) {
  if (!['zoho', 'muse-ing'].includes(data?.source)) throw new AccountsError('Only invoices from Zoho or Muse-ing can be imported.');
  const supplier = data.supplier || {};
  const supplierState = gstinState(supplier.tax_id);
  if (!supplier.name || !supplierState) throw new AccountsError('The supplier needs a name and a GSTIN.');

  const report = { created_clients: [], imported: [], skipped: [], counter: null };

  const run = db.transaction(() => {
    const clientIds = {};
    for (const [key, c] of Object.entries(data.clients || {})) {
      if (c.id) {
        if (!db.prepare('SELECT 1 FROM crm_clients WHERE id = ?').get(c.id)) throw new AccountsError(`Client ${key}: no client with id ${c.id}.`);
        clientIds[key] = c.id;
      } else if (c.create?.name) {
        const found = db.prepare('SELECT id FROM crm_clients WHERE name = ?').get(c.create.name);
        if (found) clientIds[key] = found.id;
        else {
          // An old client: added only so its invoices belong somewhere. Inactive, so nothing else picks it up.
          clientIds[key] = Number(db.prepare("INSERT INTO crm_clients (name, client_type, is_active) VALUES (?, 'marketing', 0)").run(c.create.name).lastInsertRowid);
          report.created_clients.push({ key, id: clientIds[key], name: c.create.name });
        }
      } else throw new AccountsError(`Client ${key}: give an id or a name to create.`);
    }

    const insInvoice = db.prepare(`
      INSERT INTO invoices (client_id, invoice_no, status, kind, period_from, period_to, description, currency,
        gross_paise, discount_bp, discount_fixed_paise, discount_paise, subtotal_paise, tax_percent_bp, tax_kind, tax_paise,
        cgst_paise, sgst_paise, igst_paise, total_paise, tds_bp, tds_paise, place_of_supply,
        amount_paid_paise, issued_on, due_on, message, supplier, bill_to, sent_to, paid_at, paid_note, source)
      VALUES (?, ?, ?, ?, NULL, NULL, ?, 'INR', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)
    `);
    const insLine = db.prepare(`INSERT INTO invoice_lines (invoice_id, position, service_id, name, description, sac_code, qty_x100, rate_paise, gst_bp,
      gross_paise, discount_paise, taxable_paise, cgst_paise, sgst_paise, igst_paise, total_paise)
      VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const insPayment = db.prepare('INSERT INTO invoice_payments (invoice_id, received_paise, paid_on, note) VALUES (?, ?, ?, ?)');

    for (const inv of data.invoices || []) {
      const where = `Invoice ${inv.invoice_no || '(no number)'}`;
      if (!inv.invoice_no) throw new AccountsError(`${where}: it has no number.`);
      if (db.prepare('SELECT 1 FROM invoices WHERE invoice_no = ?').get(inv.invoice_no)) {
        report.skipped.push({ invoice_no: inv.invoice_no, why: 'already in the portal' });
        continue;
      }
      const clientId = clientIds[inv.client];
      if (!clientId) throw new AccountsError(`${where}: unknown client "${inv.client}".`);
      const issued = parseIsoDate(inv.issued_on);
      const due = parseIsoDate(inv.due_on) || issued;
      if (!issued) throw new AccountsError(`${where}: the invoice date is not a date.`);
      if (!GST_STATES[inv.place_of_supply]) throw new AccountsError(`${where}: place of supply "${inv.place_of_supply}" is not a GST state code.`);
      if (!inv.lines?.length) throw new AccountsError(`${where}: it has no lines.`);

      const taxKind = taxKindFor({ supplierState, clientState: inv.place_of_supply, lines: inv.lines });
      const c = computeInvoice(inv.lines, { taxKind, discountFixedPaise: inv.discount_fixed_paise || null });
      const e = inv.expected || {};
      const got = { subtotal_paise: c.subtotal_paise, cgst_paise: c.cgst_paise, sgst_paise: c.sgst_paise, igst_paise: c.igst_paise, total_paise: c.total_paise };
      for (const k of Object.keys(got)) {
        if ((e[k] ?? 0) !== got[k]) throw new AccountsError(`${where}: ${k} comes to ${got[k]} paise here but ${e[k] ?? 0} on the original. Nothing was imported.`);
      }

      const paidOn = inv.paid ? parseIsoDate(inv.paid.on) || issued : null;
      const billTo = { name: inv.bill_to?.name, address: inv.bill_to?.address || null, tax_id: inv.bill_to?.tax_id || null,
        state_code: inv.place_of_supply, state_name: GST_STATES[inv.place_of_supply] };
      const description = inv.description || summaryOf(inv.lines);
      const row = { invoice_no: inv.invoice_no, client_id: clientId, issued_on: issued, total_paise: c.total_paise, status: paidOn ? 'paid' : 'sent', description };
      if (apply) {
        const id = Number(insInvoice.run(clientId, inv.invoice_no, row.status, inv.kind === 'recurring' ? 'recurring' : 'one_off', description,
          c.gross_paise, c.discount_fixed_paise, c.discount_paise, c.subtotal_paise, c.tax_percent_bp, c.tax_kind, c.tax_paise,
          c.cgst_paise, c.sgst_paise, c.igst_paise, c.total_paise, inv.place_of_supply,
          paidOn ? c.total_paise : 0, issued, due, inv.notes || null, JSON.stringify(supplier), JSON.stringify(billTo),
          paidOn, paidOn ? inv.paid.note || null : null, data.source).lastInsertRowid);
        for (const l of c.lines) {
          insLine.run(id, l.position, l.name, l.description || null, l.sac_code || null, l.qty_x100, l.rate_paise, l.gst_bp,
            l.gross_paise, l.discount_paise, l.taxable_paise, l.cgst_paise, l.sgst_paise, l.igst_paise, l.total_paise);
        }
        if (paidOn) insPayment.run(id, c.total_paise, paidOn, inv.paid.note || null);
        row.id = id;
      }
      report.imported.push(row);
    }

    if (data.counter?.key) {
      const n = Number(data.counter.last_no);
      if (!Number.isInteger(n) || n < 0) throw new AccountsError('The counter needs a whole last_no.');
      const current = db.prepare('SELECT last_no FROM invoice_counters WHERE fy = ?').get(data.counter.key)?.last_no ?? 0;
      // Only forward: a number already given is never given again.
      report.counter = { key: data.counter.key, from: current, to: Math.max(current, n) };
      if (apply && n > current) {
        db.prepare('INSERT INTO invoice_counters (fy, last_no) VALUES (?, ?) ON CONFLICT(fy) DO UPDATE SET last_no = excluded.last_no').run(data.counter.key, n);
      }
    }
  });
  // Inside a caller's transaction this is a savepoint.
  run.immediate();
  return report;
}
