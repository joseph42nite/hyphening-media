#!/usr/bin/env node
/**
 * Bring invoices raised in Zoho Invoice into Accounts.
 *
 *   DB_PATH=data/ops_dashboard.db node scripts/import-zoho-invoices.mjs invoices.json           check only
 *   DB_PATH=data/ops_dashboard.db node scripts/import-zoho-invoices.mjs invoices.json --apply   write
 *
 * The JSON is described in src/services/accounts/importInvoices.js. Every
 * invoice must add up to the paisa against the original, or nothing is
 * written. Invoices already in the portal (same number) are skipped, so a
 * second run writes nothing new. Back up the database before --apply.
 */

import fs from 'fs';

const [file, flag] = process.argv.slice(2);
if (!file || (flag && flag !== '--apply')) {
  console.error('Usage: node scripts/import-zoho-invoices.mjs <invoices.json> [--apply]');
  process.exit(2);
}
const apply = flag === '--apply';
const data = JSON.parse(fs.readFileSync(file, 'utf8'));

// database.js opens DB_PATH and brings its tables up to date first.
const { default: db } = await import('../database.js');
const { importInvoices } = await import('../src/services/accounts/importInvoices.js');

const rupees = (p) => `₹${(p / 100).toLocaleString('en-IN', { minimumFractionDigits: 2 })}`;
try {
  const r = importInvoices(db, data, { apply });
  console.log(apply ? '\nImported:' : '\nChecked (nothing written; add --apply to import):');
  for (const c of r.created_clients) console.log(`  new inactive client #${c.id}: ${c.name}`);
  for (const i of r.imported) console.log(`  ${i.invoice_no.padEnd(16)} ${i.issued_on}  ${rupees(i.total_paise).padStart(14)}  ${i.status}  ${i.description}`);
  for (const s of r.skipped) console.log(`  skipped ${s.invoice_no}: ${s.why}`);
  if (r.counter) console.log(`  numbering ${r.counter.key}: last number ${r.counter.from} → ${r.counter.to}`);
  const total = r.imported.reduce((a, i) => a + i.total_paise, 0);
  console.log(`\n${r.imported.length} invoices, ${rupees(total)} in all; ${r.skipped.length} skipped.`);
} catch (err) {
  console.error(`\nNothing imported: ${err.message}`);
  process.exitCode = 1;
}
