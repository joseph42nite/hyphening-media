import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import fs from 'fs';
import os from 'os';
import path from 'path';

// auth.js reads the secret when it loads; tests don't load .env.
process.env.JWT_ACCESS_SECRET ||= 'accounts-test-secret';
const outbox = fs.mkdtempSync(path.join(os.tmpdir(), 'accounts-outbox-'));
process.env.MAIL_OUTBOX_DIR = outbox;
delete process.env.SMTP_HOST;

const { default: db } = await import('../../database.js');
const billing = await import('../services/accounts/billing.js');
const recon = await import('../services/accounts/reconcile.js');
const { importStatement, importLines, readStatement } = await import('../services/accounts/statements.js');
const { invoiceModel, renderInvoicePdf, invoiceFilename } = await import('../services/accounts/invoicePdf.js');
const { signedPdfPath, verifyPdfLink } = await import('../services/accounts/links.js');
const util = await import('../services/accounts/util.js');
const importMod = await import('../services/accounts/importInvoices.js');
const people = await import('../services/accounts/payees.js');
const { summary } = await import('../services/accounts/summary.js');
const { default: accountsRouter } = await import('../routes/accounts.js');
const { default: portalRouter } = await import('../routes/portal.js');
const { default: publicInvoiceRouter } = await import('../routes/publicInvoices.js');

// One transaction rolled back at the end, so the local database is left as it was.
beforeAll(() => db.exec('BEGIN'));
afterAll(() => {
  db.exec('ROLLBACK');
  fs.rmSync(outbox, { recursive: true, force: true });
});

const TODAY = '2026-12-16';
let seq = 0;
function makeClient({ price = '50000', taxId = '29BBBBB1111B1Z5', emails = 'billing@client.test', name } = {}) {
  seq++;
  const id = Number(db.prepare("INSERT INTO crm_clients (name, client_type, is_active) VALUES (?, 'marketing', 1)").run(name || `Accounts test client ${seq} ${Math.random()}`).lastInsertRowid);
  billing.saveClientBilling(db, id, { price, cycle: 'monthly', emails, billing_tax_id: taxId, whatsapp: '9812345678' });
  return id;
}
function setUp(overrides = {}) {
  billing.saveSettings(db, {
    supplier_name: 'Hyphening Media Pvt Ltd', supplier_address: 'Indiranagar, Bengaluru 560038',
    supplier_tax_id: '29AAAAA0000A1Z5', payment_details: 'HDFC Bank, A/c 50200012345678, IFSC HDFC0000001',
    tax_percent: '18', due_days: 7, invoice_prefix: 'HYP', ...overrides,
  });
}
const issued = (clientId, opts = {}) => billing.approveInvoice(db, billing.createDraft(db, clientId, opts).id, { today: TODAY });
let bankId;
const bank = () => (bankId ??= billing.createBankAccount(db, { bank_name: 'Federal Bank', last_four: '4321', ifsc: 'FDRL0001234' }).id);
let refSeq = 0;
function credit(amount, extra = {}) {
  const reference = `TEST-UTR-${++refSeq}-${Math.random().toString(36).slice(2, 8)}`;
  importLines(db, bank(), [{ reference, value_date: '17/12/2026', amount, ...extra }]);
  return db.prepare('SELECT * FROM bank_lines WHERE reference = ?').get(reference);
}
/** Close every invoice a payment could fit (open, or marked paid by hand) so each test's suggestions see only its own. */
function clearOpen() {
  db.prepare("UPDATE invoices SET status = 'void' WHERE status IN ('sent', 'partially_paid', 'paid')").run();
}

// ------------------------------------------------------------------ money and dates

describe('money and dates', () => {
  it('reads amounts as whole paise, never floats', () => {
    expect(util.toPaise('1,23,456.78')).toBe(12345678);
    expect(util.toPaise('₹ 500')).toBe(50000);
    expect(util.toPaise('0.1')).toBe(10);
    expect(util.toPaise(0.1 + 0.2)).toBe(30);
    expect(util.toPaise('10.005')).toBe(1001); // half up
    expect(util.toPaise('abc')).toBeNull();
    expect(util.formatAmount(12345678)).toBe('1,23,456.78');
    expect(util.money(5900000)).toBe('INR 59,000.00');
  });

  it('rounds tax to the paisa, half up', () => {
    expect(util.applyBp(5000000, 1800)).toBe(900000);
    expect(util.applyBp(333, 1800)).toBe(60); // 59.94 → 60
    expect(util.applyBp(325, 1800)).toBe(59); // 58.5 → 59 (half up)
    expect(util.applyBp(999999999999, 1800)).toBe(180000000000); // no overflow
  });

  it('reads bank dates day first', () => {
    expect(util.parseDayFirst('05/04/2026')).toBe('2026-04-05');
    expect(util.parseDayFirst('05-04-26')).toBe('2026-04-05');
    expect(util.parseDayFirst('5 Apr 2026')).toBe('2026-04-05');
    expect(util.parseDayFirst('05-Apr-2026')).toBe('2026-04-05');
    expect(util.parseDayFirst('2026-04-05')).toBe('2026-04-05');
    expect(util.parseDayFirst('13/13/2026')).toBeNull();
    expect(util.parseDayFirst('31/02/2026')).toBeNull();
    expect(util.parseDayFirst('soon')).toBeNull();
  });

  it('knows the financial year', () => {
    expect(util.financialYear('2026-12-16')).toBe('2627');
    expect(util.financialYear('2027-03-31')).toBe('2627');
    expect(util.financialYear('2027-04-01')).toBe('2728');
  });
});

// ------------------------------------------------------------------ invoices

describe('invoices', () => {
  it('a draft has no number; approval numbers it in the financial year and freezes both parties', () => {
    setUp();
    const clientId = makeClient();
    const draft = billing.createDraft(db, clientId, {});
    expect(draft.invoice_no).toBeNull();
    expect(draft.status).toBe('draft');
    expect(draft.subtotal_paise).toBe(5000000);
    expect(draft.tax_paise).toBe(900000);
    expect(draft.total_paise).toBe(5900000);

    const before = db.prepare("SELECT last_no FROM invoice_counters WHERE fy = '2627'").get()?.last_no ?? 0;
    const inv = billing.approveInvoice(db, draft.id, { today: TODAY, message: 'Thanks!' });
    expect(inv.invoice_no).toBe(`HYP-2627-${String(before + 1).padStart(4, '0')}`);
    expect(inv.status).toBe('sent');
    expect(inv.issued_on).toBe(TODAY);
    expect(inv.due_on).toBe('2026-12-23');
    expect(inv.tax_kind).toBe('cgst_sgst'); // both GSTINs start 29

    // Changing our details or theirs later does not rewrite the issued invoice.
    setUp({ supplier_name: 'Renamed Pvt Ltd' });
    billing.saveClientBilling(db, clientId, { price: '50000', cycle: 'monthly', billing_name: 'New Name', billing_tax_id: '27CCCCC2222C1Z5' });
    const frozen = billing.shapeInvoice(billing.getInvoice(db, inv.id));
    expect(frozen.supplier.name).toBe('Hyphening Media Pvt Ltd');
    expect(frozen.bill_to.tax_id).toBe('29BBBBB1111B1Z5');
    setUp();
  });

  it('starts a new run in April', () => {
    setUp();
    const inv = billing.approveInvoice(db, billing.createDraft(db, makeClient(), {}).id, { today: '2027-04-01' });
    expect(inv.invoice_no).toMatch(/^HYP-2728-\d{4}$/);
  });

  it('IGST across states, one unsplit GST line without their GSTIN, none without a rate', () => {
    setUp();
    expect(billing.createDraft(db, makeClient({ taxId: '27CCCCC2222C1Z5' }), {}).tax_kind).toBe('igst');
    expect(billing.createDraft(db, makeClient({ taxId: '' }), {}).tax_kind).toBe('gst');
    setUp({ tax_percent: '' });
    const none = billing.createDraft(db, makeClient(), {});
    expect([none.tax_kind, none.tax_paise, none.total_paise]).toEqual([null, 0, 5000000]);
    setUp();
  });

  it('refuses to approve before our details exist, and refuses anything but a draft', () => {
    setUp({ supplier_name: '' });
    const d = billing.createDraft(db, makeClient(), {});
    expect(() => billing.approveInvoice(db, d.id, { today: TODAY })).toThrow(/Our details/);
    setUp();
    billing.approveInvoice(db, d.id, { today: TODAY });
    expect(() => billing.approveInvoice(db, d.id, { today: TODAY })).toThrow(/Only a draft/);
  });

  it('due date, mark paid, void', () => {
    setUp();
    const a = issued(makeClient());
    expect(billing.changeDueDate(db, a.id, '2027-01-10').due_on).toBe('2027-01-10');
    const paid = billing.markPaid(db, a.id, { paidOn: '2026-12-20', note: 'Cheque 001234' });
    expect([paid.status, paid.amount_paid_paise, paid.paid_note]).toEqual(['paid', 5900000, 'Cheque 001234']);
    expect(() => billing.voidInvoice(db, a.id)).toThrow(/unpaid/);

    const b = issued(makeClient());
    const v = billing.voidInvoice(db, b.id);
    expect([v.status, v.invoice_no]).toEqual(['void', b.invoice_no]); // keeps its number

    const draft = billing.createDraft(db, makeClient(), {});
    expect(billing.voidInvoice(db, draft.id)).toBeNull();
    expect(db.prepare('SELECT 1 FROM invoices WHERE id = ?').get(draft.id)).toBeUndefined();
  });

  it('overdue is worked out from the due date, in India', () => {
    setUp();
    const inv = issued(makeClient());
    const s = billing.shapeInvoice(billing.getInvoice(db, inv.id), '2026-12-30');
    expect([s.overdue, s.days_overdue]).toEqual([true, 7]);
    expect(billing.shapeInvoice(billing.getInvoice(db, inv.id), '2026-12-23').overdue).toBe(false);
  });

  it('auto-drafts each started cycle once, and never sends', () => {
    setUp();
    const clientId = makeClient();
    billing.saveClientBilling(db, clientId, { price: '40000', cycle: 'monthly', auto_draft: true, next_invoice_on: '2026-11-01', emails: 'a@b.test' });
    const made = billing.draftDue(db, '2026-12-16');
    const drafts = db.prepare('SELECT * FROM invoices WHERE client_id = ? ORDER BY period_from').all(clientId);
    expect(made).toBeGreaterThanOrEqual(2);
    expect(drafts.map(d => [d.period_from, d.period_to, d.status, d.invoice_no, d.sent_at])).toEqual([
      ['2026-11-01', '2026-11-30', 'draft', null, null],
      ['2026-12-01', '2026-12-31', 'draft', null, null],
    ]);
    expect(billing.getClientBilling(db, clientId).next_invoice_on).toBe('2027-01-01');
    billing.draftDue(db, '2026-12-16'); // runs again: nothing new
    expect(db.prepare('SELECT COUNT(*) AS n FROM invoices WHERE client_id = ?').get(clientId).n).toBe(2);
  });
});

// ------------------------------------------------------------------ PDF

/** The text pdfkit wrote, read back from an uncompressed PDF. */
function pdfText(buf) {
  return [...buf.toString('latin1').matchAll(/\[([^\]]*)\] TJ/g)]
    .map(([, arr]) => [...arr.matchAll(/<([0-9a-f]+)>/gi)].map(([, hex]) => Buffer.from(hex, 'hex').toString('latin1')).join(''));
}

describe('the PDF', () => {
  it('shows exactly the figures on the invoice row', async () => {
    setUp();
    const inv = billing.approveInvoice(db, billing.createDraft(db, makeClient({ price: '12345.67' }), {}).id, { today: TODAY });
    const row = billing.getInvoice(db, inv.id);
    expect(row.subtotal_paise).toBe(1234567);
    expect(row.tax_paise).toBe(222222); // 18% of 12,345.67 = 2,222.2206 → 2,222.22
    expect(row.total_paise).toBe(1456789);

    const model = invoiceModel(db, row);
    expect(model.subtotal).toBe(util.money(row.subtotal_paise));
    expect(model.total).toBe(util.money(row.total_paise));
    // CGST and SGST add up to the tax to the paisa.
    expect(model.tax_lines).toEqual([['CGST 9%', 'INR 1,111.11'], ['SGST 9%', 'INR 1,111.11']]);

    const lines = pdfText(await renderInvoicePdf(model, { compress: false }));
    for (const want of [row.invoice_no, 'INR 12,345.67', 'INR 14,567.89', 'CGST 9%', 'SGST 9%', 'Tax Invoice', 'Hyphening Media Pvt Ltd', '29AAAAA0000A1Z5']) {
      expect(lines.some(l => l.includes(want)), `PDF should say "${want}"`).toBe(true);
    }
    expect(lines.some(l => l.includes('DRAFT'))).toBe(false);
  });

  it('a draft says DRAFT and has no number', async () => {
    setUp();
    const d = billing.createDraft(db, makeClient(), {});
    const lines = pdfText(await renderInvoicePdf(invoiceModel(db, billing.getInvoice(db, d.id)), { compress: false }));
    expect(lines.filter(l => l.includes('DRAFT')).length).toBeGreaterThanOrEqual(2);
    expect(invoiceFilename(d, 'Janya Fertility')).toBe(`HYP-draft-${d.id}-Janya-Fertility.pdf`);
    expect(invoiceFilename({ invoice_no: 'HYP-2627-0001' }, 'Dr. Divya Sharma Skin & Hair')).toBe('HYP-2627-0001-Dr-Divya-Sharma-Skin-Hair.pdf');
  });

  it('signed links: right invoice only, and they expire', () => {
    const inv = { id: 42, invoice_no: 'HYP-2627-0042' };
    const { path: p } = signedPdfPath(inv, { now: Date.parse('2026-12-16T00:00:00Z') });
    const q = new URL(`http://x${p}`).searchParams;
    const at = (iso) => Date.parse(iso);
    expect(verifyPdfLink(inv, q.get('e'), q.get('s'), at('2026-12-20T00:00:00Z'))).toBe(true);
    expect(verifyPdfLink(inv, q.get('e'), q.get('s'), at('2026-12-24T00:00:00Z'))).toBe(false); // past 7 days
    expect(verifyPdfLink({ id: 43, invoice_no: 'HYP-2627-0043' }, q.get('e'), q.get('s'), at('2026-12-20T00:00:00Z'))).toBe(false);
    expect(verifyPdfLink(inv, Number(q.get('e')) + 86400, q.get('s'), at('2026-12-20T00:00:00Z'))).toBe(false); // longer expiry, same signature
  });
});

// ------------------------------------------------------------------ statements

const CSV = `Account Statement,Federal Bank
Account No,XXXXXX4321
,
Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance
05/04/2026,NEFT-JANYA FERTILITY-HYP-2627-0001,UTR0001,05/04/2026,,"59,000.00","1,59,000.00"
06/04/2026,IMPS-RENT,UTR0002,06/04/2026,"25,000.00",,"1,34,000.00"
07/04/2026,UPI-DENTALCHEMY,UTR0003,07/04/2026,,"1,18,000.00","2,52,000.00"
08/04/2026,NO REFERENCE,,08/04/2026,,100.00,
09/04/2026,ZERO,UTR0005,09/04/2026,,0.00,
32/04/2026,BAD DATE,UTR0006,32/04/2026,,500.00,
`;

describe('statement import', () => {
  it('reads an Indian bank CSV, skips and counts the lines it cannot trust', () => {
    const r = importStatement(db, bank(), CSV, { filename: 'apr.csv' });
    expect(r).toMatchObject({ format: 'csv', imported: 3, repeated: 0, skipped: 3 });
    const rows = db.prepare("SELECT reference, value_date, amount_paise, direction FROM bank_lines WHERE reference IN ('UTR0001','UTR0002','UTR0003') ORDER BY reference").all();
    expect(rows).toEqual([
      { reference: 'UTR0001', value_date: '2026-04-05', amount_paise: 5900000, direction: 'credit' },
      { reference: 'UTR0002', value_date: '2026-04-06', amount_paise: 2500000, direction: 'debit' },
      { reference: 'UTR0003', value_date: '2026-04-07', amount_paise: 11800000, direction: 'credit' },
    ]);
  });

  it('importing the same statement twice never counts the money twice', () => {
    const sum = () => db.prepare("SELECT COUNT(*) AS n, SUM(amount_paise) AS s FROM bank_lines WHERE reference IN ('UTR0001','UTR0002','UTR0003')").get();
    const before = sum();
    const r = importStatement(db, bank(), CSV, { filename: 'apr-again.csv' });
    expect(r).toMatchObject({ imported: 0, repeated: 3, skipped: 3 });
    expect(sum()).toEqual(before);
  });

  it('all of it or none of it', () => {
    const count = () => db.prepare('SELECT COUNT(*) AS n FROM bank_lines').get().n;
    const before = count();
    const lines = [
      { reference: 'ALLORNONE-1', value_date: '01/05/2026', amount: '100' },
      { reference: 'ALLORNONE-2', value_date: '02/05/2026', amount: '200' },
      { get reference() { throw new Error('disk on fire'); } },
    ];
    expect(() => importLines(db, bank(), lines)).toThrow(/disk on fire/);
    expect(count()).toBe(before);
  });

  it('reads MT940', () => {
    const mt = [
      ':20:STMT', ':25:FDRL/12344321', ':28C:1/1', ':60F:C261201INR100000,00',
      ':61:2612051205C59000,00NTRFNONREF//FDRL123456789',
      ':86:NEFT FROM JANYA FERTILITY',
      'HYP 2627 0001',
      ':61:261206D25000,00NTRFNONREF//FDRL123456790',
      ':86:RENT', ':62F:C261206INR134000,00', '',
    ].join('\n');
    const { format, lines } = readStatement(mt);
    expect(format).toBe('mt940');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({ reference: 'FDRL123456789', value_date: '2026-12-05', amount: '59000.00', direction: 'credit', currency: 'INR', narration: 'NEFT FROM JANYA FERTILITY HYP 2627 0001' });
    expect(lines[1]).toMatchObject({ direction: 'debit', amount: '25000.00' });
  });

  it('reads CAMT.053, with or without namespace prefixes', () => {
    const camt = `<?xml version="1.0"?><Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt><Stmt>
      <Ntry><Amt Ccy="INR">59000.00</Amt><CdtDbtInd>CRDT</CdtDbtInd><BookgDt><Dt>2026-12-05</Dt></BookgDt><ValDt><Dt>2026-12-05</Dt></ValDt>
        <AcctSvcrRef>CAMT-REF-1</AcctSvcrRef><NtryDtls><TxDtls><RltdPties><Dbtr><Nm>Janya Fertility &amp; IVF</Nm></Dbtr></RltdPties>
        <RmtInf><Ustrd>HYP-2627-0001</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>
      <Ntry><Amt Ccy="INR">25000.00</Amt><CdtDbtInd>DBIT</CdtDbtInd><ValDt><Dt>2026-12-06</Dt></ValDt><AcctSvcrRef>CAMT-REF-2</AcctSvcrRef></Ntry>
    </Stmt></BkToCstmrStmt></Document>`;
    const { format, lines } = readStatement(camt);
    expect(format).toBe('camt053');
    expect(lines[0]).toMatchObject({ reference: 'CAMT-REF-1', value_date: '2026-12-05', amount: '59000.00', direction: 'credit', counterparty: 'Janya Fertility & IVF', narration: 'HYP-2627-0001', currency: 'INR' });
    expect(lines[1]).toMatchObject({ reference: 'CAMT-REF-2', direction: 'debit' });
    const prefixed = camt.replace(/<(\/?)(\w)/g, '<$1ns2:$2').replace('<?ns2:xml', '<?xml');
    expect(readStatement(prefixed).lines[0].reference).toBe('CAMT-REF-1');
  });

  it('refuses a file that is not a statement', () => {
    expect(() => importStatement(db, bank(), 'hello,world\n1,2\n')).toThrow(/not a statement/);
  });
});

// ------------------------------------------------------------------ matching

describe('suggestions', () => {
  it('high: one invoice has exactly this balance', () => {
    setUp(); clearOpen();
    const a = issued(makeClient({ price: '50000' }));
    issued(makeClient({ price: '20000' }));
    const c = recon.candidates(db, credit('59000.00'));
    expect(c[0]).toMatchObject({ confidence: 'high', variance_paise: 0 });
    expect(c[0].invoice.id).toBe(a.id);
  });

  it('medium: two invoices with the same balance, and the narration ranks them', () => {
    setUp(); clearOpen();
    const a = issued(makeClient({ price: '50000' }));
    const b = issued(makeClient({ price: '50000' }));
    const c = recon.candidates(db, credit('59000.00', { narration: `NEFT ${b.invoice_no.replace(/-/g, ' ')}` }));
    expect(c.map(x => x.confidence)).toEqual(['medium', 'medium']);
    expect(c[0].invoice.id).toBe(b.id); // named in the narration
    expect(c[1].invoice.id).toBe(a.id);
    expect(c[0].hints.join(' ')).toMatch(/mentions/);
  });

  it('medium: within 2%, with short by / over by', () => {
    setUp(); clearOpen();
    issued(makeClient({ price: '50000' })); // 59,000 with tax
    expect(recon.candidates(db, credit('57820.00'))[0]).toMatchObject({ confidence: 'medium', variance_paise: -118000 }); // 2% short exactly
    expect(recon.candidates(db, credit('57820.00'))[0].reason).toMatch(/Short by INR 1,180.00/);
    expect(recon.candidates(db, credit('59500.00'))[0].reason).toMatch(/Over by INR 500.00/);
    expect(recon.candidates(db, credit('57819.99'))).toEqual([]); // just past 2%, nothing names it
  });

  it('low: a part payment that names the client', () => {
    setUp(); clearOpen();
    const name = `Zephyr Orthodontics ${Math.random().toString(36).slice(2, 6)}`;
    const a = issued(makeClient({ price: '50000', name }));
    const c = recon.candidates(db, credit('20000.00', { counterparty: name.toUpperCase() }));
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ confidence: 'low' });
    expect(c[0].invoice.id).toBe(a.id);
  });
});

describe('matching, partial and short payments', () => {
  it('a part payment leaves it part paid; the rest pays it', () => {
    setUp(); clearOpen();
    const inv = issued(makeClient({ price: '50000' })); // 59,000
    const r1 = recon.matchLine(db, credit('20000.00').id, inv.id);
    expect([r1.status, r1.invoice.amount_paid_paise, billing.balanceOf(r1.invoice)]).toEqual(['partially_paid', 2000000, 3900000]);
    const r2 = recon.matchLine(db, credit('39000.00').id, inv.id);
    expect([r2.status, billing.balanceOf(r2.invoice)]).toEqual(['paid', 0]);
  });

  it('short and left short-paid: still owed, and in Differences', () => {
    setUp(); clearOpen();
    const inv = issued(makeClient({ price: '50000' }));
    const line = credit('58000.00');
    const r = recon.matchLine(db, line.id, inv.id, { resolution: 'short_paid' });
    expect([r.status, r.shortfall_paise, r.adjustment_kind]).toEqual(['partially_paid', 100000, null]);
    const d = recon.differences(db).find(x => x.kind === 'short' && x.invoice_id === inv.id);
    expect(d).toMatchObject({ difference_paise: 100000, received_paise: 5800000, billed_paise: 5900000 });
    const q = recon.draftQuery(db, { kind: 'short', invoiceId: inv.id, settings: billing.getSettings(db) });
    expect(q.to).toEqual(['billing@client.test']);
    expect(q.body).toContain('Balance outstanding: INR 1,000.00');
    expect(q.body).toContain(line.reference);
  });

  it('short by TDS: counts as paid and is recorded as a TDS receivable', () => {
    setUp(); clearOpen();
    const inv = issued(makeClient({ price: '50000' })); // 59,000; 2% TDS on 50,000 = 1,000
    const before = recon.tdsReceivable(db).total_paise;
    const r = recon.matchLine(db, credit('58000.00').id, inv.id, { resolution: 'tds' });
    expect([r.status, r.invoice.amount_paid_paise, r.invoice.adjusted_paise]).toEqual(['paid', 5800000, 100000]);
    expect(recon.tdsReceivable(db).total_paise - before).toBe(100000);
    expect(recon.differences(db).some(x => x.invoice_id === inv.id)).toBe(false);
  });

  it('bank charges and discount close it too', () => {
    setUp(); clearOpen();
    for (const resolution of ['bank_charges', 'discount']) {
      const inv = issued(makeClient({ price: '50000' }));
      const r = recon.matchLine(db, credit('58990.00').id, inv.id, { resolution });
      expect([r.status, r.adjustment_kind]).toEqual(['paid', resolution]);
    }
  });

  it('paid over shows in Differences', () => {
    setUp(); clearOpen();
    const inv = issued(makeClient({ price: '50000' }));
    recon.matchLine(db, credit('59500.00').id, inv.id);
    expect(recon.differences(db).find(x => x.kind === 'over' && x.invoice_id === inv.id)).toMatchObject({ difference_paise: 50000 });
  });

  it('money that fits no invoice is unidentified, with a draft query', () => {
    setUp(); clearOpen();
    const line = credit('777.00', { narration: 'MYSTERY', counterparty: 'Somebody' });
    const d = recon.differences(db).find(x => x.kind === 'unidentified' && x.bank_line_id === line.id);
    expect(d).toBeTruthy();
    expect(recon.draftQuery(db, { kind: 'unidentified', bankLineId: line.id }).body).toContain('INR 777.00');
  });

  it('the same line cannot be matched twice; unmatch undoes both sides', () => {
    setUp(); clearOpen();
    const a = issued(makeClient({ price: '50000' }));
    const b = issued(makeClient({ price: '50000' }));
    const line = credit('59000.00');
    recon.matchLine(db, line.id, a.id);
    expect(() => recon.matchLine(db, line.id, b.id)).toThrow(/already matched/);
    const u = recon.unmatchLine(db, line.id);
    expect([u.invoice.status, u.invoice.amount_paid_paise, u.line.status, u.line.invoice_id]).toEqual(['sent', 0, 'unreconciled', null]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM invoice_payments WHERE bank_line_id = ?').get(line.id).n).toBe(0);
    expect(recon.matchLine(db, line.id, b.id).status).toBe('paid');
  });

  it('a debit or a closed invoice cannot be matched', () => {
    setUp(); clearOpen();
    const inv = issued(makeClient());
    expect(() => recon.matchLine(db, credit('100', { direction: 'debit' }).id, inv.id)).toThrow(/Only money received/);
    recon.matchLine(db, credit('59000').id, inv.id);
    expect(() => recon.matchLine(db, credit('100').id, inv.id)).toThrow(/already paid by the bank payments/);
    const gone = issued(makeClient());
    billing.voidInvoice(db, gone.id);
    expect(() => recon.matchLine(db, credit('100').id, gone.id)).toThrow(/not open/);
  });
});

describe('a bank payment for an invoice marked paid by hand', () => {
  const byHand = (opts = {}, on = '2026-12-16') => {
    const inv = issued(makeClient({ price: '50000', ...opts })); // 59,000; 50,000 before GST
    return billing.markPaid(db, inv.id, { paidOn: on, note: 'Paid before the portal' });
  };
  const payments = (id) => db.prepare('SELECT * FROM invoice_payments WHERE invoice_id = ? ORDER BY id').all(id);
  const settled = (inv) => [inv.status, inv.amount_paid_paise, inv.adjusted_paise, inv.paid_at];

  it('is suggested, and takes the place of the hand-made payment without counting twice', () => {
    setUp(); clearOpen();
    const inv = byHand();
    const line = credit('59000.00');
    const [c] = recon.candidates(db, line);
    expect(c).toMatchObject({ confidence: 'high', suggested_resolution: null, invoice: { id: inv.id, marked_paid: true, balance_paise: 5900000 } });
    const r = recon.matchLine(db, line.id, inv.id);
    expect(settled(r.invoice)).toEqual(['paid', 5900000, 0, '2026-12-17']);
    expect(payments(inv.id)).toHaveLength(1);
    expect(payments(inv.id)[0]).toMatchObject({ bank_line_id: line.id, received_paise: 5900000 });
    expect(recon.unprovenInvoices(db)).toEqual([]);
    expect(recon.listBankLines(db, { status: 'matched' }).find(l => l.id === line.id).replaced_by_hand).toBe(1);
  });

  it('spots TDS, even at 10%, records it, and unmatching restores everything', () => {
    setUp(); clearOpen();
    const inv = byHand({ name: 'Zenith Kiran Infertility Clinic' });
    const tds = recon.tdsReceivable(db).total_paise;
    expect(recon.candidates(db, credit('57999.60'))[0]).toMatchObject({ confidence: 'medium', suggested_resolution: 'tds' }); // banks round
    const line = credit('54000.00', { counterparty: 'KIRAN INFERTILI' }); // the bank cuts the name short
    const [c] = recon.candidates(db, line);
    expect(c).toMatchObject({ confidence: 'medium', suggested_resolution: 'tds' });
    expect(c.reason).toMatch(/10% TDS on the value before GST/);
    const r = recon.matchLine(db, line.id, inv.id, { resolution: 'tds' });
    expect(settled(r.invoice)).toEqual(['paid', 5400000, 500000, '2026-12-17']);
    expect(recon.tdsReceivable(db).total_paise - tds).toBe(500000);
    const u = recon.unmatchLine(db, line.id);
    expect(settled(u.invoice)).toEqual(['paid', 5900000, 0, '2026-12-16']);
    expect(payments(inv.id)).toHaveLength(1);
    expect(payments(inv.id)[0]).toMatchObject({ bank_line_id: null, received_paise: 5900000, paid_on: '2026-12-16', note: 'Paid before the portal' });
    expect(recon.tdsReceivable(db).total_paise).toBe(tds);
  });

  it('two payments can prove it one at a time, undone in any order', () => {
    setUp(); clearOpen();
    const inv = byHand();
    const a = credit('20000.00');
    const b = credit('39000.00');
    expect(settled(recon.matchLine(db, a.id, inv.id, { resolution: 'rest_by_hand' }).invoice).slice(0, 3)).toEqual(['paid', 5900000, 0]);
    expect(recon.unprovenInvoices(db)[0].unproven_paise).toBe(3900000);
    recon.matchLine(db, b.id, inv.id, { resolution: 'rest_by_hand' });
    expect(recon.unprovenInvoices(db)).toEqual([]);
    recon.unmatchLine(db, a.id);
    const u = recon.unmatchLine(db, b.id);
    expect(settled(u.invoice)).toEqual(['paid', 5900000, 0, '2026-12-16']);
    expect(recon.unprovenInvoices(db)[0].unproven_paise).toBe(5900000);
  });

  it('left short, it is owed again; undoing never puts back more than is unsettled', () => {
    setUp(); clearOpen();
    const inv = byHand();
    const a = credit('40000.00');
    const r = recon.matchLine(db, a.id, inv.id, { resolution: 'short_paid' });
    expect(settled(r.invoice)).toEqual(['partially_paid', 4000000, 0, null]);
    recon.matchLine(db, credit('19000.00').id, inv.id);
    const u = recon.unmatchLine(db, a.id);
    expect(settled(u.invoice).slice(0, 3)).toEqual(['paid', 5900000, 0]);
    expect(recon.unprovenInvoices(db)[0].unproven_paise).toBe(4000000);
  });

  it('paid over shows the extra; an open invoice cannot keep a rest by hand', () => {
    setUp(); clearOpen();
    const inv = byHand();
    recon.matchLine(db, credit('59500.00').id, inv.id);
    expect(recon.differences(db).find(x => x.kind === 'over' && x.invoice_id === inv.id)).toMatchObject({ difference_paise: 50000 });
    const open = issued(makeClient({ price: '50000' }));
    expect(() => recon.matchLine(db, credit('100').id, open.id, { resolution: 'rest_by_hand' })).toThrow(/marked paid by hand/);
  });

  it('the same amount every month: nearest invoice first, never one issued long after the payment', () => {
    setUp(); clearOpen();
    const [oct, nov, dec] = ['2026-10-10', '2026-11-10', '2026-12-10'].map((d) => {
      const inv = byHand();
      db.prepare('UPDATE invoices SET issued_on = ? WHERE id = ?').run(d, inv.id);
      return inv.id;
    });
    const nove = recon.candidates(db, credit('59000.00', { value_date: '14/11/2026' }));
    expect(nove[0].invoice.id).toBe(nov);
    expect(nove.every(c => c.confidence === 'medium')).toBe(true);
    const sept = recon.candidates(db, credit('59000.00', { value_date: '30/09/2026' })).map(c => c.invoice.id);
    expect(sept).toEqual([oct]);
    expect(sept).not.toContain(dec);
  });
});

// ------------------------------------------------------------------ routes: who can see what

describe('routes', () => {
  let server;
  let base;
  const users = {};
  let portalA;
  let invoiceA;
  let invoiceB;
  let draftA;

  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use('/api/accounts', accountsRouter);
    app.use('/api/portal', portalRouter);
    app.use('/api/public/invoices', publicInvoiceRouter);
    await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
    base = `http://127.0.0.1:${server.address().port}`;

    for (const role of ['admin', 'super_admin', 'ops_social_media_manager', 'ops_video_editor', 'cinematographer']) {
      const id = db.prepare("INSERT INTO users (email, password_hash, name, role, is_active) VALUES (?, 'x', ?, ?, 1)")
        .run(`accounts-test-${role}-${Math.random()}@test.localhost`, `Test ${role}`, role).lastInsertRowid;
      users[role] = jwt.sign({ userId: Number(id) }, process.env.JWT_ACCESS_SECRET, { expiresIn: '5m' });
    }
    setUp();
    const a = makeClient();
    const b = makeClient();
    portalA = `portal-test-${Math.random().toString(36).slice(2)}`;
    db.prepare('UPDATE crm_clients SET portal_token = ?, portal_enabled = 1, portal_pin = NULL WHERE id = ?').run(portalA, a);
    // Issued on the real date: the routes check "overdue" against the clock, not TODAY.
    const issuedNow = (clientId) => billing.approveInvoice(db, billing.createDraft(db, clientId).id, { today: util.todayIST() });
    invoiceA = issuedNow(a);
    invoiceB = issuedNow(b);
    draftA = billing.createDraft(db, a, { amount: '1000', description: 'Unapproved draft' });
  });
  afterAll(() => server?.close());

  const as = (role, p, opts = {}) => fetch(`${base}${p}`, {
    ...opts,
    headers: { ...(opts.body ? { 'Content-Type': 'application/json' } : {}), Cookie: `access_token=${users[role]}` },
  });

  it('only admins reach Accounts', async () => {
    expect((await as('admin', '/api/accounts/overview')).status).toBe(200);
    expect((await as('super_admin', '/api/accounts/overview')).status).toBe(200);
    expect((await as('ops_social_media_manager', '/api/accounts/overview')).status).toBe(403);
    expect((await as('ops_video_editor', '/api/accounts/overview')).status).toBe(403);
    expect((await as('cinematographer', '/api/accounts/overview')).status).toBe(403);
    expect((await as('ops_social_media_manager', `/api/accounts/invoices/${draftA.id}/approve`, { method: 'POST', body: '{}' })).status).toBe(403);
    expect((await fetch(`${base}/api/accounts/overview`)).status).toBe(401);
  });

  it('an admin approves and sends; the PDF is attached to the mail', async () => {
    const d = billing.createDraft(db, invoiceA.client_id, { amount: '2500', description: 'Route approve test' });
    const res = await as('admin', `/api/accounts/invoices/${d.id}/approve`, { method: 'POST', body: JSON.stringify({ message: 'Hello from the test' }) });
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body).toMatchObject({ sent: true, sent_to: ['billing@client.test'], mail_mode: 'outbox' });
    const row = billing.getInvoice(db, d.id);
    expect(row.sent_at).toBeTruthy();
    const eml = fs.readdirSync(outbox).map(f => fs.readFileSync(path.join(outbox, f), 'utf8')).find(t => t.includes(row.invoice_no));
    expect(eml).toContain('Hello from the test');
    // Their own message introduces the invoice, so ours is left out.
    expect(eml).not.toContain('Please find attached invoice');
    expect(eml).toMatch(/Content-Type: application\/pdf/);
    expect(eml).toContain(`filename=${row.invoice_no}-`);

    const remind = await as('admin', `/api/accounts/invoices/${d.id}/remind`, { method: 'POST', body: '{}' });
    expect(remind.status).toBe(200);
    expect(billing.getInvoice(db, d.id).reminded_at).toBeTruthy();
  });

  it('without a message, the email introduces the invoice itself', async () => {
    const d = billing.createDraft(db, invoiceA.client_id, { amount: '2700', description: 'No message test' });
    expect((await as('admin', `/api/accounts/invoices/${d.id}/approve`, { method: 'POST', body: '{}' })).status).toBe(200);
    const no = billing.getInvoice(db, d.id).invoice_no;
    const eml = fs.readdirSync(outbox).map(f => fs.readFileSync(path.join(outbox, f), 'utf8')).find(t => t.includes(no));
    expect(eml).toContain('Please find attached invoice');
  });

  it('approves without emailing, and unapproves, for admins only', async () => {
    const d = billing.createDraft(db, invoiceA.client_id, { amount: '2600', description: 'Approve only test' });
    const mails = () => fs.readdirSync(outbox).length;
    const before = mails();
    const res = await as('admin', `/api/accounts/invoices/${d.id}/approve`, { method: 'POST', body: JSON.stringify({ send: false, message: 'Kept for later' }) });
    const body = await res.json();
    expect(body.invoice).toMatchObject({ status: 'sent', sent_at: null, message: 'Kept for later' });
    expect(body).not.toHaveProperty('sent');
    expect(mails()).toBe(before);
    expect((await as('ops_social_media_manager', `/api/accounts/invoices/${d.id}/unapprove`, { method: 'POST', body: '{}' })).status).toBe(403);
    const un = await as('admin', `/api/accounts/invoices/${d.id}/unapprove`, { method: 'POST', body: '{}' });
    expect((await un.json()).invoice).toMatchObject({ status: 'draft', invoice_no: body.invoice.invoice_no });
    // Approved again and sent later: the message written at approval goes with it.
    await as('admin', `/api/accounts/invoices/${d.id}/approve`, { method: 'POST', body: JSON.stringify({ send: false, message: 'Kept for later' }) });
    expect((await as('admin', `/api/accounts/invoices/${d.id}/send`, { method: 'POST', body: '{}' })).status).toBe(200);
    expect(mails()).toBe(before + 1);
    expect((await as('admin', `/api/accounts/invoices/${d.id}/unapprove`, { method: 'POST', body: '{}' })).status).toBe(409);
  });

  it('downloads a PDF with the invoice number and client in the filename', async () => {
    const res = await as('admin', `/api/accounts/invoices/${invoiceA.id}/pdf`);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect(res.headers.get('content-disposition')).toMatch(new RegExp(`attachment; filename="${invoiceA.invoice_no}-Accounts-test-client`));
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(1000);
  });

  it('the WhatsApp link is signed, expires, and opens only its own invoice', async () => {
    const s = await (await as('admin', `/api/accounts/invoices/${invoiceA.id}/share-link`, { method: 'POST', body: '{}' })).json();
    expect(s.wa_url).toMatch(/^https:\/\/wa\.me\/919812345678\?text=/);
    expect(decodeURIComponent(s.wa_url)).toContain(invoiceA.invoice_no);
    const u = new URL(s.url);
    expect(u.searchParams.get('s')).toMatch(/^[A-Za-z0-9_-]{40,}$/);
    expect((await fetch(`${base}${u.pathname}${u.search}`)).headers.get('content-type')).toBe('application/pdf');
    // Same signature on another invoice id, or no signature: nothing.
    expect((await fetch(`${base}/api/public/invoices/${invoiceB.id}/pdf${u.search}`)).status).toBe(404);
    expect((await fetch(`${base}/api/public/invoices/${invoiceA.id}/pdf`)).status).toBe(404);
    // A draft has no share link.
    expect((await as('admin', `/api/accounts/invoices/${draftA.id}/share-link`, { method: 'POST', body: '{}' })).status).toBe(409);
  });

  it("a client's portal shows only its own invoices, and never a draft", async () => {
    const res = await fetch(`${base}/api/portal/${portalA}/invoices`);
    const body = await res.json();
    const ids = body.invoices.map(i => i.id);
    expect(ids).toContain(invoiceA.id);
    expect(ids).not.toContain(invoiceB.id);
    expect(ids).not.toContain(draftA.id);
    expect(body.notice).toMatchObject({ state: 'due' });
    expect((await fetch(`${base}/api/portal/${portalA}/invoices/${invoiceA.id}/pdf`)).status).toBe(200);
    expect((await fetch(`${base}/api/portal/${portalA}/invoices/${invoiceB.id}/pdf`)).status).toBe(404);
    expect((await fetch(`${base}/api/portal/${portalA}/invoices/${draftA.id}/pdf`)).status).toBe(404);
  });
});

// ------------------------------------------------------------------ GST invoices with lines

describe('GST invoices with lines', () => {
  let seo;
  let web;
  beforeAll(() => {
    setUp();
    seo = billing.createService(db, { name: 'SEO retainer', description: 'On-page and content', sac_code: '998361', rate: '30000', gst_percent: '18' });
    web = billing.createService(db, { name: 'Website development', sac_code: '998314', gst_percent: '18' });
  });

  it('services need a name, a GST rate, and a real HSN/SAC', () => {
    expect(seo).toMatchObject({ name: 'SEO retainer', sac_code: '998361', rate_paise: 3000000, gst_bp: 1800, gst_percent: '18' });
    expect(web.rate_paise).toBeNull();
    expect(() => billing.createService(db, { name: 'X', sac_code: '99A', gst_percent: '18' })).toThrow(/HSN\/SAC/);
    expect(() => billing.createService(db, { name: 'X', gst_percent: '' })).toThrow(/GST %/);
    expect(() => billing.createService(db, { gst_percent: '18' })).toThrow(/name/);
  });

  it('same state: CGST + SGST 9% each on every line, adding up to the paisa', () => {
    const c = makeClient(); // 29, as we are
    const d = billing.createDraft(db, c, { lines: [
      { service_id: seo.id }, // the service's price
      { service_id: web.id, rate: '12345.67', qty: '1.5', description: 'Landing pages' },
    ] });
    const lines = billing.invoiceLines(db, d.id);
    expect(lines.map(l => [l.name, l.sac_code, l.qty, l.taxable_paise, l.cgst_paise, l.sgst_paise, l.igst_paise])).toEqual([
      ['SEO retainer', '998361', '1', 3000000, 270000, 270000, 0],
      ['Website development', '998314', '1.5', 1851851, 166666, 166667, 0], // 1.5 × 12,345.67 = 18,518.505 → 18,518.51
    ]);
    expect(lines[1].description).toBe('Landing pages');
    expect(d).toMatchObject({ tax_kind: 'cgst_sgst', subtotal_paise: 4851851, tax_paise: 873333, cgst_paise: 436666, sgst_paise: 436667, total_paise: 5725184, kind: 'one_off', place_of_supply: '29' });
    expect(d.description).toBe('SEO retainer, Website development');
  });

  it('other state: IGST 18%; a client with no GSTIN is split by the state typed for them', () => {
    const other = makeClient({ taxId: '27CCCCC2222C1Z5' });
    expect(billing.getClientBilling(db, other).state_code).toBe('27');
    const d = billing.createDraft(db, other, { lines: [{ service_id: seo.id }] });
    expect([d.tax_kind, d.igst_paise, d.cgst_paise]).toEqual(['igst', 540000, 0]);

    const unregistered = makeClient({ taxId: '' });
    expect(billing.createDraft(db, unregistered, { lines: [{ service_id: seo.id }] }).tax_kind).toBe('gst');
    billing.saveClientBilling(db, unregistered, { state_code: '29' });
    expect(billing.createDraft(db, unregistered, { lines: [{ service_id: seo.id }] }).tax_kind).toBe('cgst_sgst');
    expect(() => billing.saveClientBilling(db, unregistered, { state_code: '99' })).toThrow(/state/);
  });

  it('discount comes off before tax; TDS is on the taxable value and leaves the total alone', () => {
    const d = billing.createDraft(db, makeClient(), { lines: [{ service_id: seo.id, qty: '2' }], discountPercent: '10', tdsPercent: '10' });
    // 60,000 − 10% = 54,000 taxable; GST 9,720; total 63,720; TDS 5,400; they transfer 58,320.
    expect(d).toMatchObject({ gross_paise: 6000000, discount_paise: 600000, subtotal_paise: 5400000, tax_paise: 972000, total_paise: 6372000, tds_paise: 540000 });
    expect(billing.shapeInvoice(d).net_payable_paise).toBe(5832000);
    const changed = billing.updateDraft(db, d.id, { discount_percent: '', tds_percent: '2' });
    expect([changed.discount_paise, changed.subtotal_paise, changed.tds_paise]).toEqual([0, 6000000, 120000]);
    expect(() => billing.updateDraft(db, d.id, { tds_percent: '120' })).toThrow(/TDS %/);
  });

  it("a client's standing discount goes on each new invoice unless one is typed", () => {
    const c = makeClient({ price: '' });
    billing.saveClientLines(db, c, [{ service_id: seo.id }]);
    const acc = billing.saveClientBilling(db, c, { discount_percent: '10', auto_draft: true, next_invoice_on: '2026-11-01' });
    expect([acc.discount_percent, acc.discount_bp]).toEqual(['10', 1000]);
    expect(() => billing.saveClientBilling(db, c, { discount_percent: '120' })).toThrow(/Discount %/);

    // Drafted each cycle: 30,000 − 10% = 27,000 taxable, GST on that.
    billing.draftDue(db, '2026-11-05');
    const nov = db.prepare('SELECT * FROM invoices WHERE client_id = ? AND period_from = ?').get(c, '2026-11-01');
    expect(nov).toMatchObject({ discount_bp: 1000, discount_paise: 300000, subtotal_paise: 2700000, tax_paise: 486000 });

    // Typed on the invoice: that wins; typed empty: none.
    expect(billing.createDraft(db, c, { lines: [{ service_id: seo.id }], discountPercent: '5' }).discount_paise).toBe(150000);
    expect(billing.createDraft(db, c, { lines: [{ service_id: seo.id }], discountPercent: '' }).discount_paise).toBe(0);
    // Other fields saved later leave it alone; empty clears it.
    expect(billing.saveClientBilling(db, c, { whatsapp: '9812345678' }).discount_bp).toBe(1000);
    expect(billing.saveClientBilling(db, c, { discount_percent: '' }).discount_bp).toBe(null);
  });

  it("monthly services repeat each cycle; editing a draft can carry the change to next month", () => {
    const c = makeClient({ price: '' });
    billing.saveClientLines(db, c, [{ service_id: seo.id }, { name: 'Social media management', sac_code: '998365', rate: '20000' }]);
    billing.saveClientBilling(db, c, { auto_draft: true, next_invoice_on: '2026-11-01' });
    billing.draftDue(db, '2026-11-05');
    const nov = db.prepare('SELECT * FROM invoices WHERE client_id = ? AND period_from = ?').get(c, '2026-11-01');
    expect(billing.invoiceLines(db, nov.id).map(l => [l.name, l.rate_paise])).toEqual([['SEO retainer', 3000000], ['Social media management', 2000000]]);
    expect(nov.subtotal_paise).toBe(5000000);
    expect(nov.kind).toBe('recurring');

    // November gets a website add-on, saved as monthly: December repeats it.
    const lines = billing.invoiceLines(db, nov.id);
    billing.updateDraft(db, nov.id, { lines: [...lines, { service_id: web.id, rate: '5000', description: 'Hosting and care' }], save_as_monthly: true });
    billing.draftDue(db, '2026-12-05');
    const dec = db.prepare('SELECT * FROM invoices WHERE client_id = ? AND period_from = ?').get(c, '2026-12-01');
    expect(billing.invoiceLines(db, dec.id).map(l => l.name)).toEqual(['SEO retainer', 'Social media management', 'Website development']);
    expect(dec.subtotal_paise).toBe(5500000);

    // A one-off for web development leaves the monthly services alone.
    const one = billing.createDraft(db, c, { kind: 'one_off', lines: [{ service_id: web.id, rate: '150000' }] });
    expect([one.kind, one.period_from, one.subtotal_paise]).toEqual(['one_off', null, 15000000]);
    expect(billing.getClientBilling(db, c).lines).toHaveLength(3);
  });

  it('onboarding saves name, GSTIN and address without touching the price; GSTINs are checked', () => {
    const c = makeClient({ price: '45000' });
    const after = billing.saveClientBilling(db, c, { billing_name: 'Janya Fertility LLP', billing_tax_id: '32abcde1234f1z5', billing_address: 'MG Road, Kochi' });
    expect(after).toMatchObject({ price_paise: 4500000, billing_name: 'Janya Fertility LLP', billing_tax_id: '32ABCDE1234F1Z5', state_code: '32', state_name: 'Kerala', emails: ['billing@client.test'] });
    expect(() => billing.saveClientBilling(db, c, { billing_tax_id: 'NOT-A-GSTIN' })).toThrow(/GSTIN/);
    expect(() => billing.saveSettings(db, { supplier_tax_id: '12345', due_days: 7 })).toThrow(/GSTIN/);
  });

  it('unapproving gives back an editable draft with the same number', () => {
    const inv = issued(makeClient());
    const back = billing.unapproveInvoice(db, inv.id);
    expect(back).toMatchObject({ status: 'draft', invoice_no: inv.invoice_no, approved_by: null });
    expect(invoiceModel(db, back)).toMatchObject({ draft: true, issued_on: null, due_on: null });
    expect(invoiceFilename(back, 'X')).toContain('-draft');
    expect(() => billing.unapproveInvoice(db, inv.id)).toThrow(/already a draft/);
    billing.updateDraft(db, inv.id, { amount: '1000' });
    const again = billing.approveInvoice(db, inv.id, { today: '2026-12-20' });
    expect(again).toMatchObject({ status: 'sent', invoice_no: inv.invoice_no, issued_on: '2026-12-20', due_on: '2026-12-27', subtotal_paise: 100000 });
    // The number was not taken twice from the counter: the next one follows on.
    const serial = (no) => Number(/(\d+)$/.exec(no)[1]);
    expect(serial(issued(makeClient()).invoice_no)).toBe(serial(inv.invoice_no) + 1);
  });

  it('an unapproved draft is voided, not deleted, and its number stays in its own year', () => {
    const client = makeClient();
    const inv = issued(client, { periodFrom: '2026-12-01', periodTo: '2026-12-31' });
    billing.unapproveInvoice(db, inv.id);
    expect(() => billing.approveInvoice(db, inv.id, { today: '2028-06-01' })).toThrow(/last year's numbering/);
    expect(billing.voidInvoice(db, inv.id)).toMatchObject({ status: 'void', invoice_no: inv.invoice_no });
    expect(billing.createDraft(db, client, { periodFrom: '2026-12-01', periodTo: '2026-12-31' }).id).not.toBe(inv.id);
  });

  it('cannot be unapproved once emailed, reminded or paid', () => {
    const emailed = issued(makeClient()); billing.recordSent(db, emailed.id, { to: ['a@b.test'] });
    expect(() => billing.unapproveInvoice(db, emailed.id)).toThrow(/has been emailed/);
    const reminded = issued(makeClient()); billing.recordSent(db, reminded.id, { to: ['a@b.test'], reminder: true });
    expect(() => billing.unapproveInvoice(db, reminded.id)).toThrow(/has been emailed/);
    const paid = issued(makeClient()); billing.markPaid(db, paid.id, { paidOn: TODAY });
    expect(() => billing.unapproveInvoice(db, paid.id)).toThrow(/Only an unpaid/);
    // An email that failed never reached them.
    const failed = issued(makeClient()); billing.recordSent(db, failed.id, { error: 'mail is off' });
    expect(billing.unapproveInvoice(db, failed.id)).toMatchObject({ status: 'draft', send_error: null });
  });

  it('the daily run leaves an unapproved invoice to a person', async () => {
    const { autoSendDue } = await import('../services/accounts/send.js');
    const c = makeClient({ emails: 'auto2@client.test' });
    billing.saveClientBilling(db, c, { auto_draft: true, auto_send: true, next_invoice_on: '2026-12-01' });
    billing.draftDue(db, TODAY);
    const { id } = db.prepare('SELECT id FROM invoices WHERE client_id = ?').get(c);
    billing.approveInvoice(db, id, { today: TODAY });
    billing.unapproveInvoice(db, id);
    await autoSendDue(db, TODAY);
    expect(billing.getInvoice(db, id)).toMatchObject({ status: 'draft', sent_at: null });
  });

  it('sends automatically only for clients switched on, and only this cycle', async () => {
    const { autoSendDue } = await import('../services/accounts/send.js');
    const on = makeClient({ emails: 'auto@client.test' });
    const off = makeClient();
    billing.saveClientBilling(db, on, { auto_draft: true, auto_send: true, next_invoice_on: '2026-06-01' });
    billing.saveClientBilling(db, off, { auto_draft: true, next_invoice_on: '2026-12-01' });
    billing.draftDue(db, '2026-12-16'); // on: June to December; off: December
    const out = await autoSendDue(db, '2026-12-16');
    const onRows = db.prepare('SELECT period_from, status, sent_at FROM invoices WHERE client_id = ? ORDER BY period_from').all(on);
    // Only a cycle that started in the last 45 days goes out; the June to November backlog stays as drafts.
    expect(onRows.filter(r => r.status === 'sent').map(r => r.period_from)).toEqual(['2026-12-01']);
    expect(onRows.filter(r => r.status === 'draft')).toHaveLength(6);
    expect(onRows.filter(r => r.status === 'sent').every(r => r.sent_at)).toBe(true);
    expect(out.sent).toHaveLength(1);
    expect(db.prepare("SELECT status FROM invoices WHERE client_id = ?").all(off).map(r => r.status)).toEqual(['draft']);
    // Auto-send needs auto-draft and an email.
    expect(billing.saveClientBilling(db, off, { auto_draft: false, auto_send: true }).auto_send).toBe(false);
    expect(() => billing.saveClientBilling(db, makeClient({ emails: '' }), { auto_draft: true, auto_send: true, next_invoice_on: '2027-01-01' })).toThrow(/email/);
  });

  it('TDS to be received: confirmed by a payment, or expected from the TDS %', () => {
    const tds = () => summary(db, '2038-05-15').tds;
    const make = (opts = {}, client = makeClient()) => {
      const d = billing.createDraft(db, client, { lines: [{ service_id: seo.id, rate: '50000' }], ...opts });
      return billing.approveInvoice(db, d.id, { today: '2038-05-10' });
    };
    expect(tds()).toEqual({ confirmed_paise: 0, expected_paise: 0, expected_count: 0, total_paise: 0 });
    make(); // no TDS on it: none expected
    const inv = make({ tdsPercent: '2' });
    expect(tds()).toMatchObject({ confirmed_paise: 0, expected_paise: 100000, expected_count: 1 });

    // Short by exactly the TDS, closed as TDS: confirmed, and not counted twice.
    recon.matchLine(db, credit('58000.00').id, inv.id, { resolution: 'tds' });
    expect(tds()).toMatchObject({ confirmed_paise: 100000, expected_paise: 0, total_paise: 100000 });

    // The bank shows the whole amount arrived: nothing was deducted.
    const whole = make({ tdsPercent: '2' });
    recon.matchLine(db, credit('59000.00').id, whole.id);
    expect(tds()).toMatchObject({ expected_paise: 0, total_paise: 100000 });

    // Imported and marked paid by hand: the client's usual % is used.
    const client = makeClient();
    const zoho = make({}, client);
    db.prepare('UPDATE client_billing SET tds_bp = 200 WHERE client_id = ?').run(client);
    expect(tds().expected_paise).toBe(0); // made here with no TDS on it
    db.prepare("UPDATE invoices SET source = 'zoho', status = 'paid', amount_paid_paise = total_paise WHERE id = ?").run(zoho.id);
    expect(tds()).toMatchObject({ expected_paise: 100000, expected_count: 1, total_paise: 200000 });
  });

  it('the summary: revenue, GST owed by month with return dates, and what is missing', async () => {
    const { summary } = await import('../services/accounts/summary.js');
    const before = summary(db, '2031-05-15');
    const a = billing.createDraft(db, makeClient(), { lines: [{ service_id: seo.id }] });
    billing.approveInvoice(db, a.id, { today: '2031-05-10' });
    const b = billing.createDraft(db, makeClient({ taxId: '27CCCCC2222C1Z5' }), { lines: [{ service_id: seo.id }], tdsPercent: '10' });
    billing.approveInvoice(db, b.id, { today: '2031-05-12' });
    billing.createDraft(db, makeClient(), { lines: [{ service_id: seo.id }] }); // a draft owes no GST
    const s = summary(db, '2031-05-15');
    expect(s.month.revenue_paise - before.month.revenue_paise).toBe(6000000);
    expect(s.month.gst_paise - before.month.gst_paise).toBe(1080000);
    expect([s.month.cgst_paise, s.month.sgst_paise, s.month.igst_paise].map((v, i) => v - [before.month.cgst_paise, before.month.sgst_paise, before.month.igst_paise][i])).toEqual([270000, 270000, 540000]);
    expect(s.month.tds_expected_paise - before.month.tds_expected_paise).toBe(300000);
    const may = s.returns.find(r => r.month === '2031-05');
    expect(may).toMatchObject({ in_progress: true, gstr1_due: '2031-06-11', gstr3b_due: '2031-06-20' });
    expect(s.returns[0]).toMatchObject({ month: '2031-04', gstr3b_due: '2031-05-20', gstr3b_past: false });
    expect(s.fy.label).toBe('FY 31-32');
    const bare = makeClient({ taxId: '' });
    expect(summary(db, '2031-05-15').checks.some(c => c.client_id === bare && /GSTIN/.test(c.text))).toBe(true);
  });

  it('the PDF is a GST tax invoice: HSN/SAC, place of supply, tax per line, words, TDS', async () => {
    const d = billing.createDraft(db, makeClient(), { lines: [{ service_id: seo.id }, { service_id: web.id, rate: '20000' }], discountPercent: '5', tdsPercent: '10' });
    const inv = billing.approveInvoice(db, d.id, { today: TODAY });
    const model = invoiceModel(db, billing.getInvoice(db, inv.id));
    expect(model.lines.map(l => [l.sac, l.taxable, l.gst])).toEqual([['998361', '28,500.00', '18%'], ['998314', '19,000.00', '18%']]);
    expect(model.place_of_supply).toBe('Karnataka (29)');
    expect(model.discount).toEqual(['Discount 5%', '-INR 2,500.00']);
    expect(model.tds.net).toBe(util.money(inv.total_paise - inv.tds_paise));
    const text = pdfText(await renderInvoicePdf(model, { compress: false })).join(' ');
    for (const want of ['998361', '998314', 'Place of supply: Karnataka (29)', 'CGST 9%', 'Net payable', 'Rupees Fifty Six Thousand Fifty Only', 'Authorised signatory']) {
      expect(text, `PDF should say "${want}"`).toContain(want);
    }
    // Our logo is drawn as an image at the top.
    const raw = (await renderInvoicePdf(model, { compress: false })).toString('latin1');
    expect(raw).toMatch(/\/Subtype \/Image/);
  });
});

// ------------------------------------------------------------------ GST return reminders

describe('GST return reminders', () => {
  it('nothing until the filing is set', async () => {
    const gst = await import('../services/accounts/gst.js');
    setUp();
    gst.saveGstPlan(db, { gst_filing: '' });
    expect(gst.gstReturns(db, billing.getSettings(db), { today: '2026-12-15' }).returns).toEqual([]);
  });

  it('monthly: GSTR-1 by the 11th, GSTR-3B by the 20th; on Today from 7 days before until marked filed', async () => {
    const gst = await import('../services/accounts/gst.js');
    const { todayFor } = await import('../services/today.js');
    setUp();
    gst.saveGstPlan(db, { gst_filing: 'monthly', gst_remind_days: 7 }, '2026-12-01');
    // Everything from April (the year reminders started in) is tracked; mark April–October done.
    gst.markPaidUpTo(db, { month: '2026-10' }, '2026-12-01');
    const s = () => billing.getSettings(db);
    // 13 Dec is 7 days before the 20th: GSTR-3B shows from then. GSTR-1 (due the 11th) is overdue.
    expect(gst.gstReturns(db, s(), { today: '2026-12-13' }).returns.map(x => [x.key, x.due_on, x.overdue, x.days_left])).toEqual([
      ['gstr1:2026-11', '2026-12-11', true, -2],
      ['gstr3b:2026-11', '2026-12-20', false, 7],
    ]);
    expect(gst.gstReturns(db, s(), { today: '2026-12-12' }).returns.map(x => x.key)).toEqual(['gstr1:2026-11']);
    expect(gst.gstReturns(db, s(), { today: '2026-12-04' }).returns.map(x => x.key)).toEqual(['gstr1:2026-11']);

    const admin = { role: 'admin' };
    const section = () => todayFor(admin, { today: '2026-12-15' }).sections.find(x => x.key === 'gst_due');
    expect(section()).toMatchObject({ count: 2, tone: 'danger' });
    expect(section().items[0]).toMatchObject({ label: 'GSTR-1 · Nov 2026', when: 'was due 11 Dec 2026' });

    gst.markFiled(db, { return_type: 'gstr1', period_key: '2026-11', filed_on: '2026-12-11', note: 'ARN AA291126000001' }, '2026-12-15');
    expect(section()).toMatchObject({ count: 1, tone: 'warning' });
    expect(section().items[0].label).toBe('GSTR-3B · Nov 2026');
    expect(todayFor({ role: 'ops_social_media_manager' }, { today: '2026-12-15' }).sections.find(x => x.key === 'gst_due')).toBeUndefined();

    // The panel keeps the filed one, with its date.
    const panel = gst.gstReturns(db, s(), { today: '2026-12-15', window: 'panel' }).returns;
    expect(panel.find(x => x.key === 'gstr1:2026-11')).toMatchObject({ filed_on: '2026-12-11', filed_note: 'ARN AA291126000001' });
    gst.unmarkFiled(db, { return_type: 'gstr1', period_key: '2026-11' });
    expect(section().count).toBe(2);

    expect(() => gst.markFiled(db, { return_type: 'gstr1', period_key: '2026-11', filed_on: '2026-12-30' }, '2026-12-15')).toThrow(/future/);
    expect(() => gst.markFiled(db, { return_type: 'pmt06', period_key: '2026-11' }, '2026-12-15')).toThrow(/not one this setup files/);
  });

  it('quarterly (QRMP): payments on the 25th for months 1 and 2, GSTR-1 on the 13th, GSTR-3B on the 22nd in Karnataka', async () => {
    const gst = await import('../services/accounts/gst.js');
    setUp(); // our GSTIN starts 29: Karnataka
    gst.saveGstPlan(db, { gst_filing: 'quarterly' }, '2026-12-01'); // reminders start 1 Dec (kept from before if already on)
    gst.markPaidUpTo(db, { month: '2026-10' }, '2026-12-01');
    const r = gst.gstReturns(db, billing.getSettings(db), { today: '2027-01-18' }).returns;
    expect(r.map(x => [x.key, x.period_label, x.due_on])).toEqual([
      ['pmt06:2026-11', 'Nov 2026', '2026-12-25'],
      ['gstr1:2026-Q3', 'Oct–Dec 2026', '2027-01-13'],
      ['gstr3b:2026-Q3', 'Oct–Dec 2026', '2027-01-22'],
    ]);
    // October's payment was marked paid up to October: not listed.
    expect(r.find(x => x.key === 'pmt06:2026-10')).toBeUndefined();
    // January to March: keyed by the quarter's starting year.
    const later = gst.gstReturns(db, billing.getSettings(db), { today: '2027-04-20', window: 'panel' }).returns;
    expect(later.find(x => x.key === 'gstr3b:2027-Q4')).toMatchObject({ period_label: 'Jan–Mar 2027', due_on: '2027-04-22' });
  });

  it('the 24th outside the 22nd states, and a typed day wins', async () => {
    const gst = await import('../services/accounts/gst.js');
    setUp({ supplier_tax_id: '07AAAAA0000A1Z5' }); // Delhi
    gst.saveGstPlan(db, { gst_filing: 'quarterly' });
    expect(gst.gstPlan(billing.getSettings(db)).days).toEqual({ gstr1: 13, gstr3b: 24, pmt06: 25 });
    gst.saveGstPlan(db, { gst_filing: 'quarterly', gstr3b_day: '26' });
    expect(gst.gstPlan(billing.getSettings(db)).days.gstr3b).toBe(26);
    expect(() => gst.saveGstPlan(db, { gst_filing: 'quarterly', gstr1_day: '31' })).toThrow(/1 to 28/);
    expect(() => gst.saveGstPlan(db, { gst_filing: 'yearly' })).toThrow(/monthly or quarterly/);
    gst.saveGstPlan(db, { gst_filing: '' });
    setUp();
  });
});

// ------------------------------------------------------------------ bank details on the invoice

describe('our bank account on the invoice', () => {
  it('keeps the full number, prints the marked account, and keeps other notes under it', () => {
    setUp({ payment_details: 'Please quote the invoice number.' });
    db.prepare('UPDATE our_bank_accounts SET on_invoice = 0').run();
    const a = billing.createBankAccount(db, {
      bank_name: 'Federal Bank', account_name: 'Hyphening Media Pvt Ltd', account_number: '1234 5678 9012 34',
      ifsc: 'fdrl0001234', branch: 'Kochi', upi_id: 'hyphening@fbl', on_invoice: true,
    });
    expect(a).toMatchObject({ account_number: '12345678901234', last_four: '1234', ifsc: 'FDRL0001234', on_invoice: true });
    const text = billing.paymentDetailsText(db, billing.getSettings(db));
    expect(text).toContain('Account number: 12345678901234');
    expect(text).toContain('Bank: Federal Bank, Kochi');
    expect(text).toContain('UPI: hyphening@fbl');
    expect(text.endsWith('Please quote the invoice number.')).toBe(true);
    // Approval freezes it onto the invoice.
    const inv = issued(makeClient());
    expect(JSON.parse(inv.supplier).payment_details).toContain('IFSC: FDRL0001234');
    // Marking another account moves it; only one is printed.
    const b = billing.createBankAccount(db, { bank_name: 'HDFC Bank', account_number: '50200012345678', on_invoice: true });
    expect(billing.listBankAccounts(db).filter(x => x.on_invoice).map(x => x.id)).toEqual([b.id]);
    expect(() => billing.createBankAccount(db, { bank_name: 'X Bank', account_number: '12' })).toThrow(/6 to 20/);
    expect(() => billing.createBankAccount(db, { bank_name: 'X Bank' })).toThrow(/full account number/);
    billing.updateBankAccount(db, b.id, { ...b, is_active: false });
    billing.updateBankAccount(db, a.id, { ...a, on_invoice: true });
    setUp();
  });

  it('stores FedCorp keys encrypted and never hands a secret back', () => {
    const a = billing.listBankAccounts(db)[0];
    const enc = (v) => `enc(${v})`;
    expect(() => billing.saveFedcorp(db, a.id, { env: 'uat' }, enc)).toThrow(/client ID/);
    expect(() => billing.saveFedcorp(db, a.id, { client_id: 'abc' }, enc)).toThrow(/client secret/);
    const saved = billing.saveFedcorp(db, a.id, { env: 'production', client_id: 'abc', client_secret: 'topsecret9876', corporate_id: 'HYPH01' }, enc);
    expect(saved.fedcorp).toMatchObject({ saved: true, env: 'production', client_id: 'abc', secret_last4: '9876', corporate_id: 'HYPH01' });
    expect(JSON.stringify(billing.listBankAccounts(db))).not.toContain('topsecret');
    expect(db.prepare('SELECT fedcorp_secret_enc FROM our_bank_accounts WHERE id = ?').get(a.id).fedcorp_secret_enc).toBe('enc(topsecret9876)');
    // An empty secret keeps the saved one.
    billing.saveFedcorp(db, a.id, { env: 'uat', client_id: 'abc2' }, enc);
    expect(db.prepare('SELECT fedcorp_secret_enc FROM our_bank_accounts WHERE id = ?').get(a.id).fedcorp_secret_enc).toBe('enc(topsecret9876)');
    expect(billing.saveFedcorp(db, a.id, { clear: true }, enc).fedcorp.saved).toBe(false);
  });
});

// ------------------------------------------------------------------ numbering, fixed discount, imported invoices

describe('invoice numbers in our own format', () => {
  it('prints prefix, separator, calendar year and padded number, and carries on from a number set by hand', () => {
    setUp({ invoice_prefix: '-ING', invoice_number_sep: '/', invoice_number_year: 'calendar', invoice_number_digits: 3 });
    const s = billing.setLastInvoiceNumber(db, 35, TODAY);
    expect(s.numbering).toMatchObject({ year: '2026', last_no: 35, next_invoice_no: '-ING/2026/036' });
    expect(issued(makeClient()).invoice_no).toBe('-ING/2026/036');
    // Only forward.
    expect(() => billing.setLastInvoiceNumber(db, 10, TODAY)).toThrow(/only go forward/);
    // A new calendar year starts again at 1.
    const jan = billing.approveInvoice(db, billing.createDraft(db, makeClient(), {}).id, { today: '2027-01-01' });
    expect(jan.invoice_no).toBe('-ING/2027/001');
    setUp();
  });

  it('keeps the financial year\'s first year until 31 March, carrying on the same count, then starts at 1 in April', () => {
    setUp({ invoice_prefix: '-ING', invoice_number_sep: '/', invoice_number_year: 'calendar', invoice_number_digits: 3 });
    const last = billing.getSettings(db, TODAY).numbering.last_no;
    const no = (n) => `-ING/2026/${String(n).padStart(3, '0')}`;
    setUp({ invoice_prefix: '-ING', invoice_number_sep: '/', invoice_number_year: 'fy_start', invoice_number_digits: 3 });
    expect(billing.getSettings(db, '2027-01-02').numbering).toMatchObject({ year: '2026', last_no: last, next_invoice_no: no(last + 1) });
    const on = (today) => billing.approveInvoice(db, billing.createDraft(db, makeClient(), {}).id, { today }).invoice_no;
    expect(on('2027-01-02')).toBe(no(last + 1));
    expect(on('2027-03-31')).toBe(no(last + 2));
    const { numbering } = billing.getSettings(db, '2027-04-01');
    expect(numbering.year).toBe('2027');
    expect(on('2027-04-01')).toBe(numbering.next_invoice_no);
    expect(util.numberingYear({ invoice_number_year: 'fy_start' }, '2028-03-31')).toEqual({ key: 'Y2027', text: '2027' });
    setUp();
  });

  it('passes over a number already on an invoice, and refuses a format longer than GST allows', () => {
    setUp({ invoice_prefix: '-ING', invoice_number_sep: '/', invoice_number_year: 'calendar', invoice_number_digits: 3 });
    const last = billing.getSettings(db, TODAY).numbering.last_no;
    db.prepare("INSERT INTO invoices (client_id, invoice_no, status, description, subtotal_paise, total_paise, source) VALUES (?, ?, 'paid', 'old', 100, 100, 'zoho')")
      .run(makeClient(), `-ING/2026/${String(last + 1).padStart(3, '0')}`);
    expect(issued(makeClient()).invoice_no).toBe(`-ING/2026/${String(last + 2).padStart(3, '0')}`);
    expect(() => setUp({ invoice_prefix: 'HYPHENIN', invoice_number_digits: 6 })).toThrow(/16 characters/);
    setUp();
  });
});

describe('a fixed discount', () => {
  it('is shared across the lines, comes off before GST, and keeps CGST and SGST level', () => {
    setUp();
    const c = makeClient({ price: '' });
    billing.saveClientLines(db, c, [35000, 29990, 10000, 10000, 5600, 8000].map((r, i) => ({ name: `Line ${i}`, rate: String(r), gst_percent: '18' })));
    const acc = billing.saveClientBilling(db, c, { discount_fixed: '7000' });
    expect([acc.discount_fixed_paise, acc.discount_bp]).toEqual([700000, null]);
    const d = billing.createDraft(db, c, { kind: 'recurring', periodFrom: '2027-01-01', periodTo: '2027-01-31' });
    // As DentAlchemy's Zoho invoices: 98,590 − 7,000 = 91,590; CGST and SGST 8,243.10 each; total 1,08,076.20.
    expect(d).toMatchObject({ gross_paise: 9859000, discount_paise: 700000, subtotal_paise: 9159000, cgst_paise: 824310, sgst_paise: 824310, total_paise: 10807620, discount_fixed_paise: 700000 });
    expect(billing.invoiceLines(db, d.id).reduce((a, l) => a + l.discount_paise, 0)).toBe(700000);
    // A % typed later replaces it; both at once is refused.
    expect(billing.saveClientBilling(db, c, { discount_percent: '10' })).toMatchObject({ discount_bp: 1000, discount_fixed_paise: null });
    expect(() => billing.saveClientBilling(db, c, { discount_percent: '10', discount_fixed: '500' })).toThrow(/not both/);
    expect(billing.updateDraft(db, d.id, { discount_fixed: '', discount_percent: '' }).discount_paise).toBe(0);
  });
});

describe('invoices imported from Zoho', () => {
  const zoho = (over = {}) => ({
    source: 'zoho',
    supplier: { name: 'Hyphening Marketing LLP', address: 'Bengaluru', tax_id: '29AARFH7626Q1Z9', payment_details: 'Federal Bank' },
    clients: { old: { create: { name: `Old client ${Math.random()}` } } },
    counter: { key: 'Y2026', last_no: 0 },
    invoices: [{
      invoice_no: `-ING/2026/T${Math.floor(Math.random() * 1e6)}`, client: 'old', issued_on: '2026-09-03', due_on: '2026-09-07', kind: 'recurring', place_of_supply: '29',
      bill_to: { name: 'OLD CLIENT LLP', tax_id: null }, discount_fixed_paise: 700000,
      lines: [35000, 29990, 10000, 10000, 5600, 8000].map((r, i) => ({ name: `Line ${i}`, sac_code: '998319', qty_x100: 100, rate_paise: r * 100, gst_bp: 1800 })),
      expected: { subtotal_paise: 9159000, cgst_paise: 824310, sgst_paise: 824310, igst_paise: 0, total_paise: 10807620 },
      paid: { on: '2026-09-03', note: 'Paid before the portal (Zoho Invoice)' },
      ...over,
    }],
  });

  it('checks first, then writes each as paid, keeping its number, under a new inactive client', () => {
    const data = zoho();
    const dry = importMod.importInvoices(db, data);
    expect(dry.imported).toHaveLength(1);
    expect(db.prepare('SELECT 1 FROM invoices WHERE invoice_no = ?').get(data.invoices[0].invoice_no)).toBeUndefined();

    const r = importMod.importInvoices(db, data, { apply: true });
    const inv = billing.getInvoice(db, r.imported[0].id);
    expect(inv).toMatchObject({ status: 'paid', source: 'zoho', total_paise: 10807620, amount_paid_paise: 10807620, paid_at: '2026-09-03', issued_on: '2026-09-03' });
    expect(db.prepare('SELECT is_active FROM crm_clients WHERE id = ?').get(inv.client_id).is_active).toBe(0);
    expect(billing.recipientsFor(db, inv)).toEqual([]);
    // A second run writes nothing new.
    expect(importMod.importInvoices(db, data, { apply: true }).skipped).toHaveLength(1);
  });

  it('writes nothing when an invoice does not add up to the original', () => {
    const data = zoho({ expected: { subtotal_paise: 9159000, cgst_paise: 824310, sgst_paise: 824310, igst_paise: 0, total_paise: 10807621 } });
    expect(() => importMod.importInvoices(db, data, { apply: true })).toThrow(/total_paise/);
    expect(db.prepare('SELECT 1 FROM invoices WHERE invoice_no = ?').get(data.invoices[0].invoice_no)).toBeUndefined();
  });

  it('is never emailed', async () => {
    const { mailInvoice } = await import('../services/accounts/send.js');
    const r = importMod.importInvoices(db, zoho({ paid: null }), { apply: true });
    await expect(mailInvoice(db, billing.getInvoice(db, r.imported[0].id))).rejects.toThrow(/Zoho/);
  });
});

describe('people we pay', () => {
  const enc = (t) => `enc(${t})`;
  const dec = (t) => t.slice(4, -1);

  it("adds each month's salary once, due on the pay day of the next month", () => {
    const id = people.savePayee(db, null, { name: `Editor ${Math.random()}`, kind: 'staff', monthly_pay: '30000', pay_day: 5, pay_from: '2026-11-01', tds_percent: '' }, { encryptFn: enc, today: TODAY });
    expect(people.makeSalaries(db, TODAY)).toBeGreaterThanOrEqual(2);
    const mine = people.listPayments(db, { payeeId: id, today: TODAY });
    expect(mine.map(x => [x.month, x.due_on, x.amount_paise])).toEqual([['2026-12', '2027-01-05', 3000000], ['2026-11', '2026-12-05', 3000000]]);
    expect(mine.find(x => x.month === '2026-11').overdue).toBe(true);
    // Running again adds nothing for this person.
    people.makeSalaries(db, TODAY);
    expect(people.listPayments(db, { payeeId: id, today: TODAY })).toHaveLength(2);
    // A salary month cannot be deleted (it would come back); inactive stops new months.
    expect(() => people.deletePayment(db, mine[0].id)).toThrow(/cannot be removed/);
    people.savePayee(db, id, { is_active: false });
    people.makeSalaries(db, '2027-01-10');
    expect(people.listPayments(db, { payeeId: id, today: TODAY })).toHaveLength(2);
  });

  it('a freelancer payment takes their TDS off the transfer, not the cost; mark paid and undo', () => {
    const id = people.savePayee(db, null, { name: `Freelancer ${Math.random()}`, kind: 'freelancer', tds_percent: '10', payment_details: 'name@upi' }, { encryptFn: enc, today: TODAY });
    expect(people.getPayee(db, id, { decryptFn: dec })).toMatchObject({ payment_details: 'name@upi', monthly_pay_paise: null, tds_percent: '10' });
    const x = people.addPayment(db, { payee_id: id, description: '10 reels', amount: '20000', due_on: '2026-12-20' }, { today: TODAY });
    expect([x.amount_paise, x.tds_paise, x.transfer_paise, x.month, x.kind]).toEqual([2000000, 200000, 1800000, '2026-12', 'work']);
    expect(people.updatePayment(db, x.id, { amount: '25000' }, { today: TODAY }).tds_paise).toBe(250000);
    const paid = people.markPaymentPaid(db, x.id, { paidOn: '2026-12-18', note: 'UTR 123' }, { today: TODAY });
    expect(paid).toMatchObject({ status: 'paid', paid_on: '2026-12-18' });
    expect(() => people.updatePayment(db, x.id, { amount: '1' })).toThrow(/paid payment/);
    expect(people.markPaymentUnpaid(db, x.id).status).toBe('due');
    people.deletePayment(db, x.id);
    expect(people.listPayments(db, { payeeId: id })).toHaveLength(0);
    expect(() => people.addPayment(db, { payee_id: id, description: 'x', amount: '0' })).toThrow(/more than zero/);
    expect(() => people.savePayee(db, null, { name: 'No key', kind: 'freelancer', payment_details: 'a@upi' })).toThrow(/CLIENT_CREDENTIALS_KEY/);
  });

  it("profit is the month's revenue less every cost of that month; dues count what is left to transfer", () => {
    const before = summary(db, TODAY);
    const id = people.savePayee(db, null, { name: `Designer ${Math.random()}`, kind: 'freelancer', tds_percent: '10' }, { today: TODAY });
    people.addPayment(db, { payee_id: id, description: 'Posters', amount: '10000', due_on: '2026-12-10', month: '2026-12' }, { today: TODAY });
    people.addPayment(db, { payee_id: id, description: 'Next month', amount: '5000', due_on: '2027-01-10', month: '2027-01' }, { today: TODAY });
    const after = summary(db, TODAY);
    expect(after.profit.month.people_paise - before.profit.month.people_paise).toBe(1000000);
    // Every recorded cost comes off, not only people: bank charges and discounts too.
    expect(after.profit.month.costs_paise - before.profit.month.costs_paise).toBe(1000000);
    expect(after.profit.month.profit_paise - before.profit.month.profit_paise).toBe(-1000000);
    expect(after.people_due.paise - before.people_due.paise).toBe(900000 + 450000);
    expect(after.people_due.overdue_paise - before.people_due.overdue_paise).toBe(900000);
  });
});

describe('GST paid tracking', () => {
  it('tracks every return from April, counts what is late, and takes PMT-06 off the quarter', async () => {
    const gst = await import('../services/accounts/gst.js');
    setUp();
    gst.saveGstPlan(db, { gst_filing: '' });
    gst.saveGstPlan(db, { gst_filing: 'quarterly' }, '2033-05-01'); // tracked from 1 Apr 2033
    const client = makeClient(); // ₹50,000 + 18% GST in Karnataka: ₹9,000 a month
    for (const d of ['2033-04-10', '2033-05-10', '2033-06-10']) billing.approveInvoice(db, billing.createDraft(db, client, {}).id, { today: d });
    const at = (today) => gst.gstReturns(db, billing.getSettings(db), { today, window: 'panel' });

    // Jan–Mar 2033 returns are due in April: tracked and late. Its PMT-06s (due Feb, Mar) are not.
    // April and May's PMT-06s were missed and the quarter's GSTR-3B (22 Jul) has passed: they go with it.
    let g = at('2033-08-01');
    expect(g.track_from).toBe('2033-04-01');
    expect(g.returns.find(r => r.key === 'pmt06:2033-02')).toBeUndefined();
    expect(g.returns.find(r => r.key === 'pmt06:2033-04')).toMatchObject({ with_gstr3b: 'due', overdue: false });
    expect(g.returns.find(r => r.key === 'gstr3b:2033-Q1')).toMatchObject({ gst_paise: 27000_00, to_pay_paise: 27000_00 });
    expect(g.late).toMatchObject({ count: 2, filings: 2, paise: 27000_00, oldest_due_on: '2033-04-13' });

    // Before the GSTR-3B's date, the months with their own PMT-06 are not in it.
    const early = at('2033-07-01');
    expect(early.returns.find(r => r.key === 'gstr3b:2033-Q1')).toMatchObject({ separate_paise: 18000_00, to_pay_paise: 9000_00 });
    expect(early.late).toMatchObject({ count: 3, paise: 9000_00 + 9000_00 }); // Q4 3B (nothing) + April and May

    // "Up to March" marks only the tracked Jan–Mar returns.
    expect(gst.markPaidUpTo(db, { month: '2033-03' }, '2033-08-01')).toBe(2);
    expect(at('2033-08-01').returns.find(r => r.key === 'gstr3b:2033-Q4')).toMatchObject({ filed_on: '2033-04-22', filed_note: 'Marked paid up to Mar 2033' });

    // Paying April's PMT-06 comes off the quarter's GSTR-3B.
    gst.markFiled(db, { return_type: 'pmt06', period_key: '2033-04', filed_on: '2033-05-20', note: 'CPIN 123' }, '2033-08-01');
    g = at('2033-08-01');
    expect(g.returns.find(r => r.key === 'gstr3b:2033-Q1')).toMatchObject({ paid_before_paise: 9000_00, to_pay_paise: 18000_00 });
    expect(g.returns.find(r => r.key === 'gstr1:2033-Q1')).toMatchObject({ pays: false, to_pay_paise: 0 });
    expect(g.late).toMatchObject({ count: 1, filings: 1, paise: 18000_00 });

    // Marking the GSTR-3B paid settles May's PMT-06 with it.
    gst.markFiled(db, { return_type: 'gstr3b', period_key: '2033-Q1', filed_on: '2033-07-30' }, '2033-08-01');
    expect(at('2033-08-01').returns.find(r => r.key === 'pmt06:2033-05')).toMatchObject({ filed_on: '2033-07-30', filed_note: 'Paid with GSTR-3B' });
    gst.unmarkFiled(db, { return_type: 'gstr3b', period_key: '2033-Q1' });

    // Up to May: just May's PMT-06 (the quarter ends in June). Then up to June: the quarter's two returns.
    expect(gst.markPaidUpTo(db, { month: '2033-05' }, '2033-08-01')).toBe(1);
    expect(at('2033-08-01').returns.find(r => r.key === 'gstr3b:2033-Q1').to_pay_paise).toBe(9000_00);
    expect(gst.markPaidUpTo(db, { month: '2033-06' }, '2033-08-01')).toBe(2);
    expect(at('2033-08-01').late).toMatchObject({ count: 0, filings: 0, paise: 0 });
    // Running again marks nothing; a month not over is refused.
    expect(gst.markPaidUpTo(db, { month: '2033-06' }, '2033-08-01')).toBe(0);
    expect(() => gst.markPaidUpTo(db, { month: '2033-08' }, '2033-08-01')).toThrow(/is over/);
    expect(() => gst.markPaidUpTo(db, { month: 'July' }, '2033-08-01')).toThrow(/like 2026-07/);
  });
});
