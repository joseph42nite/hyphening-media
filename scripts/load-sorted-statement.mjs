/**
 * Put the categories from a sorted statement file onto the bank lines as
 * SUGGESTIONS. Nothing counts in any figure until somebody confirms it in
 * Accounts → Sort payments. Lines already sorted are left alone.
 *
 *   node scripts/load-sorted-statement.mjs sorted.csv            what would change
 *   node scripts/load-sorted-statement.mjs sorted.csv --apply    save the suggestions
 *
 * Columns read: Date, Money in, Money out, Category, How sure, Reason, Bank
 * narration, Your correction (used instead of Category when filled in).
 */
import fs from 'fs';
import db from '../database.js';
import { parseCsv } from '../src/services/accounts/statements.js';
import { toPaise } from '../src/services/accounts/util.js';
import { CATEGORIES } from '../src/services/accounts/categories.js';

const MAP = {
  'bank charges': 'bank_charges', fuel: 'travel', rent: 'rent', 'seo vendor': 'seo_vendor', 'video freelancer': 'freelance', 'other people paid': 'freelance',
  'gst payment': 'gst_payment', 'health or medical': 'drawings', 'shopping, home and other': 'drawings', 'transfer to a partner or staff': 'drawings',
  'artist curation people': 'artists', 'sales expenses': 'sales', utilities: 'utilities', 'camera and equipment': 'camera_rental',
  'software and domains': 'software', 'production vendor': 'production', 'income tax refund': 'income_tax', food: 'food',
  'tax filing or fees': 'professional', ads: 'ads', 'bank test credit': 'other_income',
  ...Object.fromEntries(CATEGORIES.map(c => [c.name.toLowerCase(), c.key])),
};
const keyFor = (name) => (/^client\??:/i.test(name) ? 'client_receipt' : MAP[name.toLowerCase()] || null);

const [file, flag] = process.argv.slice(2);
if (!file) { console.error('Give the sorted CSV file.'); process.exit(1); }
const [head, ...rows] = parseCsv(fs.readFileSync(file, 'utf8'));
const at = Object.fromEntries(head.map((h, i) => [h.trim().toLowerCase(), i]));
for (const need of ['date', 'money in', 'money out', 'category', 'bank narration']) if (at[need] === undefined) { console.error(`No "${need}" column.`); process.exit(1); }

const find = db.prepare('SELECT id, category, status FROM bank_lines WHERE value_date = ? AND direction = ? AND amount_paise = ? AND narration = ?');
const save = db.prepare('UPDATE bank_lines SET suggested_category = ?, suggested_reason = ? WHERE id = ?');
const count = { suggested: 0, already_sorted: 0, no_category: 0, not_found: 0 };
const seen = new Set();
db.transaction(() => {
  for (const r of rows) {
    const get = (k) => (r[at[k]] || '').trim();
    const key = keyFor(get('your correction') || get('category'));
    if (!key) { count.no_category++; continue; }
    const credit = toPaise(get('money in'));
    const line = find.all(get('date'), credit ? 'credit' : 'debit', credit || toPaise(get('money out')), get('bank narration')).find(l => !seen.has(l.id));
    if (!line) { count.not_found++; continue; }
    seen.add(line.id);
    if (line.category || line.status === 'matched') { count.already_sorted++; continue; }
    const reason = get('reason');
    if (flag === '--apply') save.run(key, `Your sorted file${reason ? `: ${reason}` : ''}`.slice(0, 255), line.id);
    count.suggested++;
  }
})();
console.log(flag === '--apply' ? 'Saved' : 'Would save', JSON.stringify(count));
