/**
 * Dividing one bank payment into parts, each then matched to its own invoice or
 * sorted on its own. The bank's line keeps the first part; the others are new
 * lines beside it. The parts always add up to what the bank shows, so no total
 * moves. Importing the statement again leaves a split as it is (statements.js).
 */

import { AccountsError, money, toPaise } from './util.js';

const MAX_PARTS = 20;

/** Split a payment into `amounts` (rupees, as typed). Returns the ids of the parts, the bank's own line first. */
export function splitLine(db, lineId, amounts) {
  return db.transaction(() => {
    const line = db.prepare('SELECT * FROM bank_lines WHERE id = ?').get(lineId);
    if (!line) throw new AccountsError('Payment not found.', 404);
    if (line.split_total_paise !== null) throw new AccountsError('This payment is already split. Undo the split first.', 409);
    if (line.status === 'matched') throw new AccountsError('This payment is matched to an invoice. Unmatch it first.', 409);
    if (line.category) throw new AccountsError('This payment is already sorted. Undo that first.', 409);
    if (!Array.isArray(amounts) || amounts.length < 2) throw new AccountsError('Give at least two parts.');
    if (amounts.length > MAX_PARTS) throw new AccountsError(`A payment can have at most ${MAX_PARTS} parts.`);
    const parts = amounts.map(a => toPaise(a));
    if (parts.some(p => !Number.isSafeInteger(p) || p <= 0)) throw new AccountsError('Each part is an amount above zero, like 5000 or 861.85.');
    const sum = parts.reduce((a, b) => a + b, 0);
    if (sum !== line.amount_paise) {
      throw new AccountsError(`The parts add up to ${money(sum, line.currency)}, not ${money(line.amount_paise, line.currency)}.`);
    }

    db.prepare("UPDATE bank_lines SET amount_paise = ?, split_total_paise = ?, updated_at = datetime('now') WHERE id = ?").run(parts[0], line.amount_paise, line.id);
    const add = db.prepare(`INSERT INTO bank_lines (bank_account_id, reference, value_date, amount_paise, direction, narration, counterparty, currency,
      last_import_id, suggested_category, suggested_reason, split_total_paise, split_from) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    return [line.id, ...parts.slice(1).map((paise, i) => Number(add.run(line.bank_account_id, `${line.reference} (part ${i + 2})`, line.value_date, paise,
      line.direction, line.narration, line.counterparty, line.currency, line.last_import_id, line.suggested_category, line.suggested_reason,
      line.amount_paise, line.id).lastInsertRowid))];
  }).immediate();
}

/** Put a split payment back together, from any of its parts. Every part must be unmatched and unsorted. */
export function unsplitLine(db, lineId) {
  return db.transaction(() => {
    const line = db.prepare('SELECT * FROM bank_lines WHERE id = ?').get(lineId);
    if (!line) throw new AccountsError('Payment not found.', 404);
    if (line.split_total_paise === null) throw new AccountsError('This payment is not split.', 409);
    const whole = line.split_from ?? line.id;
    const parts = db.prepare('SELECT * FROM bank_lines WHERE id = ? OR split_from = ?').all(whole, whole);
    const matched = parts.find(p => p.status === 'matched');
    if (matched) throw new AccountsError(`The ${money(matched.amount_paise, matched.currency)} part is matched to an invoice. Unmatch it first.`, 409);
    const sorted = parts.find(p => p.category);
    if (sorted) throw new AccountsError(`The ${money(sorted.amount_paise, sorted.currency)} part is already sorted. Undo that first.`, 409);
    db.prepare('DELETE FROM bank_lines WHERE split_from = ?').run(whole);
    db.prepare("UPDATE bank_lines SET amount_paise = split_total_paise, split_total_paise = NULL, updated_at = datetime('now') WHERE id = ?").run(whole);
    return { id: whole, amount_paise: line.split_total_paise, parts: parts.length };
  }).immediate();
}
