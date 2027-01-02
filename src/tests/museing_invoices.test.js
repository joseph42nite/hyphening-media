import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import express from 'express';

process.env.MUSEING_LEADS_KEY = 'k'.repeat(40);
const { default: db } = await import('../../database.js');
const billing = await import('../services/accounts/billing.js');
const { registerMuseing, invoicePdf, MUSEING_CLIENT } = await import('../services/accounts/museing.js');
const { balanceSheet } = await import('../services/accounts/books.js');
const { sortLines } = await import('../services/accounts/categories.js');
const { splitLine } = await import('../services/accounts/splits.js');
const recon = await import('../services/accounts/reconcile.js');
const { importLines } = await import('../services/accounts/statements.js');
const { mailInvoice } = await import('../services/accounts/send.js');
const { default: router } = await import('../routes/museing.js');

// Everything is rolled back, so the local database is left as it was.
beforeAll(() => db.exec('BEGIN'));
afterAll(() => db.exec('ROLLBACK'));
beforeEach(() => {
  db.exec('SAVEPOINT each_test');
  for (const t of ['invoice_payments', 'bank_lines', 'invoices', 'gst_filings', 'statement_imports', 'our_bank_accounts', 'book_openings', 'payee_payments']) db.exec(`DELETE FROM ${t}`);
  db.exec(`UPDATE billing_settings SET supplier_name = 'Hyphening Marketing LLP', supplier_tax_id = '29AARFH7626Q1Z9', books_start_on = '2026-04-01',
    invoice_prefix = '-ING', invoice_number_sep = '/', invoice_number_year = 'fy_start', invoice_number_digits = 3 WHERE id = 1`);
  db.exec("INSERT OR REPLACE INTO invoice_counters (fy, last_no) VALUES ('Y2026', 39)");
});
afterEach(() => db.exec('ROLLBACK TO each_test; RELEASE each_test'));

const PDF = Buffer.from('%PDF-1.4 made by Muse-ing');
const fee = (over = {}) => ({
  ref: 'jinv_1:platform_fee', kind: 'platform_fee', job_no: 'JOB-0001', issued_on: '2026-12-20',
  supplier: { name: 'Hyphening Marketing LLP', address: 'Bengaluru', tax_id: '29AARFH7626Q1Z9' },
  bill_to: { name: 'Skyline Club', address: null, tax_id: null }, name: 'Platform fee for paying online', description: 'On invoice MI/2026-27/0001',
  subtotal_paise: 150000, cgst_paise: 13500, sgst_paise: 13500, igst_paise: 0, total_paise: 177000, paid_note: 'Cashfree jip_1', pdf: PDF.toString('base64'), ...over,
});
const commission = (over = {}) => fee({
  ref: 'jinv_1:commission', kind: 'commission', name: 'Commission on a booking', bill_to: { name: 'Asha Rao', tax_id: null },
  subtotal_paise: 1000000, cgst_paise: 90000, sgst_paise: 90000, total_paise: 1180000, ...over,
});
const row = (ref) => db.prepare('SELECT i.*, c.name AS client_name FROM invoices i JOIN crm_clients c ON c.id = i.client_id JOIN museing_invoices m ON m.invoice_id = i.id WHERE m.ref = ?').get(ref);

describe('invoices from Muse-ing', () => {
  it('are registered once, paid, with the next numbers of our sequence and the PDF from Muse-ing', async () => {
    expect(registerMuseing(db, [fee(), commission()]).map(r => r.result)).toEqual(['added', 'added']);
    const inv = row('jinv_1:platform_fee');
    expect([inv.invoice_no, row('jinv_1:commission').invoice_no]).toEqual(['-ING/2026/040', '-ING/2026/041']);
    expect(inv).toMatchObject({ source: 'muse-ing', status: 'paid', total_paise: 177000, tax_kind: 'cgst_sgst', client_name: MUSEING_CLIENT });
    expect(JSON.parse(inv.bill_to).name).toBe('Skyline Club');
    expect(db.prepare('SELECT is_active FROM crm_clients WHERE id = ?').get(inv.client_id).is_active).toBe(0);
    expect(Buffer.compare(await invoicePdf(db, inv), PDF)).toBe(0);
    expect(registerMuseing(db, [fee(), commission()]).map(r => r.result)).toEqual(['unchanged', 'unchanged']);
    expect(row('jinv_1:platform_fee').id).toBe(inv.id);
    await expect(mailInvoice(db, billing.getInvoice(db, inv.id))).rejects.toThrow(/Muse-ing/);
  });

  it('share the sequence with the invoices made here, and get their PDF once numbered', async () => {
    const [{ invoice_no: first }] = registerMuseing(db, [fee({ pdf: undefined })]);
    const client = Number(db.prepare("INSERT INTO crm_clients (name, client_type, is_active) VALUES ('Sequence client', 'marketing', 1)").run().lastInsertRowid);
    billing.saveClientBilling(db, client, { price: '50000', emails: 'a@b.test' });
    const made = billing.approveInvoice(db, billing.createDraft(db, client, {}).id, { today: '2026-12-21' });
    const [{ invoice_no: last }] = registerMuseing(db, [commission()]);
    expect([first, made.invoice_no, last]).toEqual(['-ING/2026/040', '-ING/2026/041', '-ING/2026/042']);
    // Before Muse-ing's PDF arrives there is still one to download.
    expect((await invoicePdf(db, row('jinv_1:platform_fee'))).subarray(0, 5).toString()).toBe('%PDF-');
    expect(registerMuseing(db, [fee()])[0]).toEqual({ ref: 'jinv_1:platform_fee', invoice_no: first, result: 'unchanged' });
    expect(Buffer.compare(await invoicePdf(db, row('jinv_1:platform_fee')), PDF)).toBe(0);
  });

  it('charge IGST to a client registered in another state', () => {
    registerMuseing(db, [fee({ bill_to: { name: 'Mumbai Club', tax_id: '27BBBBB1111B1Z5' }, cgst_paise: 0, sgst_paise: 0, igst_paise: 27000 })]);
    expect(row('jinv_1:platform_fee')).toMatchObject({ tax_kind: 'igst', igst_paise: 27000, place_of_supply: '27' });
  });

  it('are all refused when one does not add up, carries another GSTIN or is not ours', () => {
    expect(() => registerMuseing(db, [fee(), commission({ total_paise: 1180001 })])).toThrow(/total_paise/);
    expect(() => registerMuseing(db, [fee({ supplier: { name: 'X', tax_id: '29AAAAA0000A1Z5' } })])).toThrow(/different GSTIN/);
    expect(() => registerMuseing(db, [fee({ ref: '' })])).toThrow(/ref/);
    expect(() => registerMuseing(db, [fee({ pdf: 'aGVsbG8=' })])).toThrow(/PDF/);
    expect(row('jinv_1:platform_fee')).toBeUndefined();
  });

  it('can be corrected or cancelled until the GST return is filed', () => {
    registerMuseing(db, [commission()]);
    const less = { subtotal_paise: 500000, cgst_paise: 45000, sgst_paise: 45000, total_paise: 590000 };
    expect(registerMuseing(db, [commission(less)])[0]).toMatchObject({ result: 'updated', invoice_no: '-ING/2026/040' });
    expect(row('jinv_1:commission')).toMatchObject({ total_paise: 590000, amount_paid_paise: 590000, status: 'paid' });
    expect(registerMuseing(db, [commission({ ...less, cancelled: true })])[0].result).toBe('cancelled');
    expect(row('jinv_1:commission')).toMatchObject({ status: 'void', amount_paid_paise: 0 });
    registerMuseing(db, [commission(less)]);
    for (const key of ['2026-12', '2026-Q3']) {
      db.prepare('DELETE FROM gst_filings').run();
      db.prepare("INSERT INTO gst_filings (return_type, period_key, due_on, filed_on) VALUES ('gstr1', ?, '2027-01-13', '2027-01-10')").run(key);
      expect(() => registerMuseing(db, [commission()])).toThrow(/credit note/);
    }
  });

  it('match their part of the bank payment, and the rest is owed to the artist, not income', () => {
    registerMuseing(db, [commission()]);
    const bank = billing.createBankAccount(db, { bank_name: 'Federal Bank', account_number: '12345678901', ifsc: 'FDRL0001234' }).id;
    importLines(db, bank, [{ reference: 'UTR-1', value_date: '20/12/2026', amount: '50000' }]);
    const line = db.prepare("SELECT id FROM bank_lines WHERE reference = 'UTR-1'").get().id;
    splitLine(db, line, ['11800', '38200']);
    const part = (p) => db.prepare("SELECT id FROM bank_lines WHERE amount_paise = ?").get(p).id;
    expect(recon.candidates(db, part(1180000))[0]).toMatchObject({ confidence: 'high', invoice: { invoice_no: '-ING/2026/040' } });
    recon.matchLine(db, part(1180000), row('jinv_1:commission').id);
    sortLines(db, [{ id: part(3820000), category: 'artist_money' }]);
    const sheet = balanceSheet(db, '2026-12-31', '2026-12-31');
    const owed = Object.fromEntries(sheet.liabilities.map(l => [l.key, l.paise]));
    expect(owed).toMatchObject({ artist_money: 3820000, gst: 180000 });
    expect(sheet.capital.find(c => c.key === 'profit').paise).toBe(1000000);
    expect(sheet.difference_paise).toBe(0);
    // Once matched, a change waits for a person.
    expect(() => registerMuseing(db, [commission({ cancelled: true })])).toThrow(/Unmatch it first/);
  });

  it('only come in with the shared key', async () => {
    const app = express().use(express.json({ limit: '5mb' })).use('/m', router);
    const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    const post = (key, body) => fetch(`http://127.0.0.1:${server.address().port}/m/invoices`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` }, body: JSON.stringify(body),
    });
    try {
      expect((await post('wrong', { invoices: [fee()] })).status).toBe(401);
      expect((await post('k'.repeat(40), {})).status).toBe(422);
      const ok = await post('k'.repeat(40), { invoices: [fee()] });
      expect(await ok.json()).toEqual({ ok: true, invoices: [{ ref: 'jinv_1:platform_fee', invoice_no: '-ING/2026/040', result: 'added' }] });
    } finally { server.close(); }
  });
});
