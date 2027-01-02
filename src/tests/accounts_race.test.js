import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Worker } from 'worker_threads';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import Database from 'better-sqlite3';
import { saveSettings, saveClientBilling, createDraft, approveInvoice } from '../services/accounts/billing.js';
import { createBankAccount } from '../services/accounts/billing.js';
import { importLines } from '../services/accounts/statements.js';

/**
 * Two (or eight) people at the same moment, each with their own database
 * connection in their own thread, as two pm2 processes would be.
 * Each test uses a fresh database file with only the tables accounts needs.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const WORKER = path.join(here, 'helpers', 'accountsRaceWorker.mjs');
const BILLING = pathToFileURL(path.join(here, '..', 'services', 'accounts', 'billing.js')).href;
const RECONCILE = pathToFileURL(path.join(here, '..', 'services', 'accounts', 'reconcile.js')).href;
const MIGRATION = ['135_accounts.sql', '136_gst_invoice_lines.sql', '137_gst_reminders.sql', '138_bank_details_fedcorp.sql', '139_client_discount.sql', '140_invoice_numbering_import.sql', '148_link_paid_invoices.sql', '177_split_bank_lines.sql']
  .map(f => fs.readFileSync(path.join(here, '..', 'migrations', f), 'utf8')).join('\n');

let dir;
let dbPath;
let db;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'accounts-race-'));
  dbPath = path.join(dir, 'race.db');
  db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE crm_clients (id INTEGER PRIMARY KEY, name TEXT NOT NULL, client_type TEXT NOT NULL DEFAULT 'marketing', is_active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT);
  `);
  db.exec(MIGRATION);
  saveSettings(db, { supplier_name: 'Hyphening Media', supplier_tax_id: '29AAAAA0000A1Z5', tax_percent: '18', due_days: 7, invoice_prefix: 'HYP' });
});

afterEach(() => {
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

/** Start one worker per call, release them all at once, and collect what each got. */
async function race(calls) {
  const barrier = new SharedArrayBuffer(8);
  const flag = new Int32Array(barrier);
  const results = calls.map(({ modulePath, fn, args }) => new Promise((resolve, reject) => {
    const w = new Worker(WORKER, { workerData: { dbPath, modulePath, fn, args, barrier } });
    w.once('message', resolve);
    w.once('error', reject);
  }));
  while (Atomics.load(flag, 1) < calls.length) await new Promise(r => setTimeout(r, 5));
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
  return Promise.all(results);
}

function client(name) {
  const id = db.prepare('INSERT INTO crm_clients (name) VALUES (?)').run(name).lastInsertRowid;
  saveClientBilling(db, id, { price: '50000', cycle: 'monthly', emails: 'billing@example.test', billing_tax_id: '29BBBBB1111B1Z5' });
  return Number(id);
}

describe('invoice numbering under approvals at the same moment', () => {
  it('two approvals at once get two different, consecutive numbers', async () => {
    const a = createDraft(db, client('Client A'), {});
    const b = createDraft(db, client('Client B'), {});
    const out = await race([
      { modulePath: BILLING, fn: 'approveInvoice', args: [a.id, { today: '2026-12-16' }] },
      { modulePath: BILLING, fn: 'approveInvoice', args: [b.id, { today: '2026-12-16' }] },
    ]);
    expect(out.every(o => o.ok)).toBe(true);
    expect(out.map(o => o.result.invoice_no).sort()).toEqual(['HYP-2627-0001', 'HYP-2627-0002']);
    expect(db.prepare("SELECT last_no FROM invoice_counters WHERE fy = '2627'").get().last_no).toBe(2);
  });

  it('eight at once: no number is given twice and none is skipped', async () => {
    const drafts = Array.from({ length: 8 }, (_, i) => createDraft(db, client(`Client ${i}`), {}));
    const out = await race(drafts.map(d => ({ modulePath: BILLING, fn: 'approveInvoice', args: [d.id, { today: '2026-12-16' }] })));
    expect(out.filter(o => !o.ok)).toEqual([]);
    const numbers = out.map(o => o.result.invoice_no).sort();
    expect(numbers).toEqual(Array.from({ length: 8 }, (_, i) => `HYP-2627-${String(i + 1).padStart(4, '0')}`));
  });

  it('the same draft approved twice at once is approved once', async () => {
    const d = createDraft(db, client('Client X'), {});
    const out = await race([
      { modulePath: BILLING, fn: 'approveInvoice', args: [d.id, { today: '2026-12-16' }] },
      { modulePath: BILLING, fn: 'approveInvoice', args: [d.id, { today: '2026-12-16' }] },
    ]);
    expect(out.filter(o => o.ok)).toHaveLength(1);
    expect(out.find(o => !o.ok).error).toMatch(/Only a draft/);
    // The loser took no number: the next approval is 0002.
    const next = approveInvoice(db, createDraft(db, client('Client Y'), {}).id, { today: '2026-12-16' });
    expect(next.invoice_no).toBe('HYP-2627-0002');
  });
});

describe('two people matching the same money at once', () => {
  it('only one match wins; the money is counted once', async () => {
    const invoices = Array.from({ length: 4 }, (_, i) => approveInvoice(db, createDraft(db, client(`Payer ${i}`), {}).id, { today: '2026-12-16' }));
    const bank = createBankAccount(db, { bank_name: 'Federal Bank', last_four: '1234', ifsc: 'FDRL0001234' });
    importLines(db, bank.id, [{ reference: 'UTR-RACE-1', value_date: '17/12/2026', amount: '59000.00' }]);
    const line = db.prepare("SELECT id FROM bank_lines WHERE reference = 'UTR-RACE-1'").get();

    const out = await race(invoices.map(inv => ({ modulePath: RECONCILE, fn: 'matchLine', args: [line.id, inv.id, {}] })));

    expect(out.filter(o => o.ok)).toHaveLength(1);
    expect(out.filter(o => !o.ok).every(o => o.status === 409 && /already matched/.test(o.error))).toBe(true);
    const paid = db.prepare('SELECT SUM(amount_paid_paise) AS s, COUNT(*) FILTER (WHERE status = \'paid\') AS n FROM invoices').get();
    expect(paid.s).toBe(5900000);
    expect(paid.n).toBe(1);
    expect(db.prepare('SELECT COUNT(*) AS n FROM invoice_payments').get().n).toBe(1);
    const winner = out.find(o => o.ok).result.invoice.id;
    expect(db.prepare('SELECT invoice_id FROM bank_lines WHERE id = ?').get(line.id).invoice_id).toBe(winner);
  });
});
