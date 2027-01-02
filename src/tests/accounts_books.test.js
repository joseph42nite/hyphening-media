import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';

const { default: db } = await import('../../database.js');
const books = await import('../services/accounts/books.js');
const sorting = await import('../services/accounts/categories.js');
const recon = await import('../services/accounts/reconcile.js');
const files = await import('../services/accounts/booksExport.js');
const { splitLine, unsplitLine } = await import('../services/accounts/splits.js');
const { importLines } = await import('../services/accounts/statements.js');
const { summary } = await import('../services/accounts/summary.js');

const TODAY = '2026-12-23';
let bank;
let client;
let n = 0;

// Everything is rolled back, so the local database is left as it was.
beforeAll(() => db.exec('BEGIN'));
afterAll(() => db.exec('ROLLBACK'));
beforeEach(() => {
  db.exec('SAVEPOINT each_test');
  for (const t of ['invoice_payments', 'bank_lines', 'invoice_lines', 'invoices', 'payee_payments', 'payees', 'book_openings', 'bank_month_balances', 'gst_filings', 'bank_statement_empty_months', 'statement_imports', 'our_bank_accounts']) db.exec(`DELETE FROM ${t}`);
  db.exec("UPDATE billing_settings SET books_start_on = '2026-04-01', gst_filing = NULL WHERE id = 1");
  bank = Number(db.prepare("INSERT INTO our_bank_accounts (bank_name, last_four, created_at) VALUES ('Test Bank', '1111', '2026-04-02')").run().lastInsertRowid);
  client = Number(db.prepare("INSERT INTO crm_clients (name, client_type, is_active) VALUES (?, 'marketing', 1)").run(`Books client ${Math.random()}`).lastInsertRowid);
});
afterEach(() => db.exec('ROLLBACK TO each_test; RELEASE each_test'));

const line = (direction, date, rupees, narration = 'NOTE') => Number(db.prepare(`INSERT INTO bank_lines (bank_account_id, reference, value_date, amount_paise, direction, narration)
  VALUES (?, ?, ?, ?, ?, ?)`).run(bank, `REF-${++n}`, date, Math.round(rupees * 100), direction, narration).lastInsertRowid);
const invoice = (date, net) => Number(db.prepare(`INSERT INTO invoices (client_id, invoice_no, status, description, subtotal_paise, tax_paise, total_paise, issued_on, due_on, period_from)
  VALUES (?, ?, 'sent', 'Work', ?, ?, ?, ?, ?, ?)`).run(client, `B-${++n}`, net * 100, net * 18, net * 118, date, date, `x${n}`).lastInsertRowid);
const sort = (id, category, extra = {}) => sorting.sortLines(db, [{ id, category, ...extra }]);
const sheet = (date = '2026-11-30') => books.balanceSheet(db, date, TODAY);
const find = (list, key) => list.find(r => r.key === key)?.paise;
const openWith = (amounts) => books.saveOpenings(db, { amounts }, { today: TODAY });

describe('the balance sheet', () => {
  it('follows an invoice from raised, to paid short of TDS, to GST paid', () => {
    openWith({ [`bank:${bank}`]: '1000', capital: '1000' });
    const inv = invoice('2026-05-10', 50000);
    let b = sheet();
    expect([find(b.assets, 'receivables'), find(b.liabilities, 'gst'), find(b.capital, 'profit')]).toEqual([5900000, 900000, 5000000]);

    recon.matchLine(db, line('credit', '2026-05-20', 58000), inv, { resolution: 'tds' });
    sort(line('debit', '2026-06-25', 9000), 'gst_payment');
    b = sheet();
    expect(find(b.assets, `bank:${bank}`)).toBe(100000 + 5800000 - 900000);
    expect(find(b.assets, 'tds_claim')).toBe(100000);
    expect([find(b.assets, 'receivables'), find(b.liabilities, 'gst')]).toEqual([undefined, undefined]);
    expect(b.difference_paise).toBe(0);
  });

  it('keeps an invoice marked paid by hand apart until the bank shows it', () => {
    const inv = invoice('2026-05-10', 1000);
    db.prepare("INSERT INTO invoice_payments (invoice_id, received_paise, paid_on) VALUES (?, 118000, '2026-05-12')").run(inv);
    db.prepare("UPDATE invoices SET status = 'paid', amount_paid_paise = 118000 WHERE id = ?").run(inv);
    expect(sheet().assets).toMatchObject([{ key: 'hand_receipts', paise: 118000, suspense: true }]);
    recon.matchLine(db, line('credit', '2026-05-12', 1180), inv);
    expect(sheet().assets).toMatchObject([{ key: `bank:${bank}`, paise: 118000 }]);
  });

  it('shows what nobody has sorted, and never makes the two sides agree by itself', () => {
    openWith({ [`bank:${bank}`]: '5000', capital: '4000' });
    line('debit', '2026-07-01', 700);
    line('credit', '2026-07-02', 300);
    const b = sheet();
    expect(find(b.assets, 'unsorted_out')).toBe(70000);
    expect(find(b.liabilities, 'unsorted_in')).toBe(30000);
    expect(b.difference_paise).toBe(100000);
    expect(b.complete).toBe(false);
    expect(b.checks.map(c => c.kind)).toEqual(expect.arrayContaining(['opening_gap', 'statement', 'unsorted_out', 'unsorted_in']));
  });

  it('every category keeps both sides equal, with GST and TDS inside', () => {
    openWith({ [`bank:${bank}`]: '1000', capital: '1000' });
    for (const c of sorting.CATEGORIES) {
      for (const direction of ['debit', 'credit']) {
        if (c.direction && c.direction !== (direction === 'credit' ? 'in' : 'out')) continue;
        sort(line(direction, '2026-08-01', 1234.57), c.key, c.taxed ? { gst_percent: '18', tds_percent: '2' } : {});
      }
    }
    const b = sheet();
    expect(b.difference_paise).toBe(0);
    expect(find(b.assets, 'unsorted_out')).toBeUndefined();
  });

  it('partner drawings lower the partners’ share, not profit', () => {
    sort(line('debit', '2026-08-01', 2500), 'drawings');
    const b = sheet();
    expect([find(b.capital, 'drawings'), find(b.capital, 'profit')]).toEqual([-250000, 0]);
  });

  it('counts people once: owed, marked paid, then found in the bank', () => {
    const p = Number(db.prepare("INSERT INTO payees (name, kind) VALUES ('Editor', 'freelancer')").run().lastInsertRowid);
    db.prepare("INSERT INTO payee_payments (payee_id, kind, month, description, amount_paise, tds_paise, due_on) VALUES (?, 'work', '2026-08', 'Edit', 1000000, 100000, '2026-08-31')").run(p);
    let b = sheet();
    expect([find(b.liabilities, 'payables'), find(b.liabilities, 'tds_owed'), find(b.capital, 'profit')]).toEqual([900000, 100000, -1000000]);
    db.exec("UPDATE payee_payments SET status = 'paid', paid_on = '2026-09-02'");
    b = sheet();
    expect([find(b.liabilities, 'payables'), find(b.liabilities, 'people_clearing')]).toEqual([undefined, 900000]);
    sort(line('debit', '2026-09-02', 9000), 'people');
    b = sheet();
    expect([find(b.liabilities, 'people_clearing'), find(b.capital, 'profit')]).toEqual([undefined, -1000000]);
  });

  it('splits profit at the financial year, and refuses dates outside the books', () => {
    books.saveOpenings(db, { books_start_on: '2025-04-01' }, { today: TODAY });
    invoice('2026-03-10', 100);
    invoice('2026-04-10', 200);
    expect([find(sheet().capital, 'past_profit'), find(sheet().capital, 'profit')]).toEqual([10000, 20000]);
    expect(() => sheet('2025-03-30')).toThrow(/books start/);
    expect(() => sheet('2027-01-01')).toThrow(/future/);
    expect(() => books.saveOpenings(db, { books_start_on: '2026-05-01' }, { today: TODAY })).toThrow(/1 April/);
  });

  it('is complete only when everything is in', () => {
    openWith({ [`bank:${bank}`]: '0', capital: '0' });
    db.exec(`INSERT INTO bank_statement_empty_months (bank_account_id, month) SELECT ${bank}, '2026-' || m FROM (SELECT '04' m UNION SELECT '05' UNION SELECT '06' UNION SELECT '07' UNION SELECT '08' UNION SELECT '09' UNION SELECT '10' UNION SELECT '11')`);
    expect(sheet()).toMatchObject({ complete: true });
    expect(sheet(TODAY).complete).toBe(false); // December is still running
  });
});

describe('profit and loss', () => {
  it('income less costs by month, agreeing with the balance sheet and the top card', () => {
    invoice('2026-05-10', 50000);
    sort(line('debit', '2026-05-15', 11600), 'seo_vendor', { gst_percent: '18', tds_percent: '2' });
    sort(line('debit', '2026-06-02', 5000), 'rent');
    sort(line('credit', '2026-06-05', 1000), 'rent'); // part of the rent came back
    const p = books.profitLoss(db, '2026-04-01', '2026-11-30', TODAY);
    expect(p.direct).toMatchObject([{ key: 'seo_vendor', total_paise: 1000000 }]);
    expect(p.running).toMatchObject([{ key: 'rent', total_paise: 400000 }]);
    expect([p.gross.months['2026-05'], p.profit.months['2026-06'], p.profit.total_paise]).toEqual([4000000, -400000, 3600000]);
    const b = sheet();
    expect(find(b.capital, 'profit')).toBe(p.profit.total_paise);
    expect(find(b.liabilities, 'tds_owed')).toBe(20000);
    expect(find(b.liabilities, 'gst')).toBe(900000 - 180000);
    expect(summary(db, TODAY).profit.fy).toMatchObject({ costs_paise: 1400000, profit_paise: 3600000, unsorted_count: 0 });
  });

  it('a client payment with no invoice here: income net of GST, with the TDS they kept', () => {
    const id = line('credit', '2026-05-15', 115988);
    sort(id, 'client_receipt', { gst_percent: '18', tds_percent: '2' });
    const l = db.prepare('SELECT * FROM bank_lines WHERE id = ?').get(id);
    const net = l.amount_paise + l.category_tds_paise - l.category_gst_paise;
    expect(Math.abs(net - 9999000)).toBeLessThan(100); // the ₹99,990 it was billed at
    expect(books.profitLoss(db, '2026-04-01', '2026-11-30', TODAY).income).toMatchObject([{ key: 'client_receipt', total_paise: net }]);
  });
});

describe('sorting payments', () => {
  it('suggests what the same payee and note was sorted as, and does not mix people up', () => {
    const a = line('debit', '2026-05-01', 100, 'NFT/FBBT253501964885 ASHA RAO UTIB0001789 HYPHENING');
    line('debit', '2026-06-01', 200, 'NFT/FBBT260154293825 ASHA RAO UTIB0001789 HYPH');
    line('debit', '2026-06-02', 300, 'NFT/FBBT260154293999 VIKRAM SEN HDFC0004082 HYPHENING');
    line('debit', '2026-06-03', 400, 'FT IMPS/IFO/509707628706/HDFC0004082/');
    sort(a, 'freelance', { tds_percent: '10' });
    const got = sorting.listLines(db, { view: 'out' });
    expect(got.map(l => l.suggestion?.category || null)).toEqual([null, null, 'freelance']);
    expect(got[2].suggestion.tds_percent).toBe('10');
  });

  it('a suggestion counts for nothing, a wrong one saves none, and undo puts it back', () => {
    const rent = line('debit', '2026-05-01', 100, 'FT IMPS/IFO/510019699861/HDFC0004082/rent');
    const credit = line('credit', '2026-05-02', 100);
    expect(books.profitLoss(db, '2026-04-01', '2026-11-30', TODAY).costs_paise).toBe(0);
    expect(() => sorting.sortLines(db, [{ id: rent, category: 'rent' }, { id: credit, category: 'drawings' }])).toThrow(/does not fit/);
    expect(sorting.countLines(db)).toMatchObject({ out: 1, in: 1, sorted: 0 });
    sort(rent, 'rent');
    sorting.unsortLine(db, rent);
    expect(sorting.countLines(db)).toMatchObject({ out: 1, sorted: 0 });
  });

  it('a payment from before the books start waits in no list, but is kept', () => {
    line('credit', '2026-03-31', 115988, 'NFT/OLD CLIENT');
    line('debit', '2026-03-31', 500);
    line('credit', '2026-04-01', 100, 'NFT/NEW CLIENT');
    expect(recon.differences(db).map(d => d.value_date)).toEqual(['2026-04-01']);
    expect(sorting.countLines(db)).toEqual({ out: 0, in: 1, older: 2, sorted: 0 });
    expect(sorting.listLines(db, { view: 'out' })).toEqual([]);
    expect(sorting.listLines(db, { view: 'out', older: true })).toHaveLength(1);
    // Starting the books a year earlier brings them back.
    books.saveOpenings(db, { books_start_on: '2025-04-01' }, { today: TODAY });
    expect(recon.differences(db)).toHaveLength(2);
  });

  it('a sorted credit leaves the matching list, and a matched one cannot be sorted', () => {
    const refund = line('credit', '2026-05-02', 277.98, 'NFT/SWIGGY');
    sort(refund, 'food');
    expect(recon.listBankLines(db).some(l => l.id === refund)).toBe(false);
    expect(recon.differences(db)).toEqual([]);
    const paid = line('credit', '2026-05-12', 118);
    recon.matchLine(db, paid, invoice('2026-05-10', 100));
    expect(() => sort(paid, 'other_income')).toThrow(/already sorted/);
  });
});

describe('month end and files', () => {
  it('ticks the bank balance when the statement agrees with the books', () => {
    openWith({ [`bank:${bank}`]: '1000' });
    line('debit', '2026-11-03', 138.15);
    const item = () => books.monthEndChecks(db, '2026-11', TODAY).items.find(i => i.key === 'balance');
    expect(item().text).toMatch(/861\.85/);
    books.saveMonthBalance(db, { bank_account_id: bank, month: '2026-11', balance: '900' }, { today: TODAY });
    expect(item()).toMatchObject({ done: false, text: expect.stringMatching(/38\.15 apart/) });
    books.saveMonthBalance(db, { bank_account_id: bank, month: '2026-11', balance: '861.85' }, { today: TODAY });
    expect(item().done).toBe(true);
    expect(() => books.monthEndChecks(db, '2026-12', TODAY)).toThrow(/over/);
  });

  it('the CSV cannot run a formula, and both files say when they are not complete', async () => {
    line('debit', '2026-05-01', 100, '=HYPERLINK("http://x")');
    expect(files.transactionsCsv(db, '2026-04-01', '2026-11-30')).toContain(`"'=HYPERLINK(""http://x"")"`);
    const b = sheet();
    expect(files.balanceSheetCsv(b, 'Us')).toContain('NOT COMPLETE');
    const pdf = await files.renderStatementPdf(files.balanceSheetModel(b, 'Us'));
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(files.profitLossModel(books.profitLoss(db, '2026-04-01', '2026-11-30', TODAY), 'Us').warning).toMatch(/Not complete/);
  });
});

describe('splitting one payment', () => {
  const row = (id) => db.prepare('SELECT * FROM bank_lines WHERE id = ?').get(id);
  const markedPaid = (date, net) => {
    const id = invoice(date, net);
    db.prepare('INSERT INTO invoice_payments (invoice_id, received_paise, paid_on) VALUES (?, ?, ?)').run(id, net * 118, date);
    db.prepare("UPDATE invoices SET status = 'paid', amount_paid_paise = total_paise WHERE id = ?").run(id);
    return id;
  };

  it('matches each part to its own invoice, and the books count the money once', () => {
    const [a, b] = [markedPaid('2026-09-08', 1000), markedPaid('2026-10-03', 2000)];
    const whole = line('credit', '2026-10-05', 3540);
    const before = sheet();
    const [first, second] = splitLine(db, whole, ['1180', '2360']);
    expect(first).toBe(whole);
    expect(sheet().assets).toEqual(before.assets);
    for (const [l, i] of [[first, a], [second, b]]) expect(recon.matchLine(db, l, i)).toMatchObject({ status: 'paid', shortfall_paise: 0 });
    expect(recon.unprovenInvoices(db)).toEqual([]);
    expect(sheet().assets).toMatchObject([{ key: `bank:${bank}`, paise: 354000 }]);
    expect(recon.differences(db)).toEqual([]);
  });

  it('sorts a deposit and rent paid together apart', () => {
    const [deposit, rent] = splitLine(db, line('debit', '2026-09-17', 85000), ['80,000', '5000']);
    sort(deposit, 'deposit'); sort(rent, 'rent');
    const b = sheet();
    expect(find(b.assets, 'deposits')).toBe(8000000);
    expect(find(b.capital, 'profit')).toBe(-500000);
    expect(sorting.listLines(db, { view: 'sorted' }).map(l => [l.amount_paise, l.split_total_paise])).toEqual([[500000, 8500000], [8000000, 8500000]]);
  });

  it('is left alone when the same statement is imported again, and can be undone', () => {
    const bankRow = { reference: 'SPLIT-1', value_date: '05/10/2026', amount: '3540', direction: 'credit', counterparty: 'PAYER' };
    importLines(db, bank, [bankRow]);
    const id = db.prepare("SELECT id FROM bank_lines WHERE reference = 'SPLIT-1'").get().id;
    const [, second] = splitLine(db, id, ['1180', '1000', '1360']);
    expect(importLines(db, bank, [{ ...bankRow, counterparty: 'PAYER LLP' }])).toMatchObject({ imported: 0, repeated: 1 });
    expect(db.prepare('SELECT amount_paise, counterparty FROM bank_lines ORDER BY id').all())
      .toEqual([118000, 100000, 136000].map(amount_paise => ({ amount_paise, counterparty: 'PAYER LLP' })));
    expect(unsplitLine(db, second)).toMatchObject({ id, parts: 3 });
    expect(db.prepare('SELECT id, amount_paise, split_total_paise FROM bank_lines').all()).toEqual([{ id, amount_paise: 354000, split_total_paise: null }]);
    expect(importLines(db, bank, [bankRow])).toMatchObject({ imported: 0, repeated: 1 });
    expect(row(id).amount_paise).toBe(354000);
  });

  it('refuses parts that do not add up, and a payment already used', () => {
    const id = line('credit', '2026-10-05', 3540);
    for (const bad of [['3540'], ['1000', '2000'], ['3540', '0'], ['4000', '-460'], ['x', '3540'], null]) expect(() => splitLine(db, id, bad)).toThrow();
    expect(row(id)).toMatchObject({ amount_paise: 354000, split_total_paise: null });
    const [first, second] = splitLine(db, id, ['1180', '2360']);
    expect(() => splitLine(db, second, ['1000', '1360'])).toThrow(/already split/);
    recon.matchLine(db, first, invoice('2026-10-01', 1000));
    expect(() => unsplitLine(db, second)).toThrow(/Unmatch it first/);
    recon.unmatchLine(db, first);
    sort(second, 'other_income');
    expect(() => unsplitLine(db, first)).toThrow(/already sorted/);
    sorting.unsortLine(db, second);
    unsplitLine(db, first);
    sort(id, 'other_income');
    expect(() => splitLine(db, id, ['1180', '2360'])).toThrow(/already sorted/);
  });
});
