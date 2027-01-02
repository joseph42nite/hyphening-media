/**
 * Accounts — what a bank payment was for. Sorting a payment decides where it
 * lands: a cost or income (profit and loss), or something we own, owe or that
 * belongs to the partners (balance sheet).
 *
 * A category is confirmed by a person. suggestFor() only fills in the box: the
 * same payee and note as a payment sorted before, a guess loaded from a sorted
 * file, or a word in the bank's note.
 */

import { AccountsError, applyBp, percentToBp, bpToPercent, booksStart } from './util.js';

// [key, name, account it posts to, group on the screen, 'in' | 'out' | null (both)]
const ROWS = [
  ['freelance', 'Video, editing and freelance work', 'cost:freelance', 'Cost of the work', null],
  ['seo_vendor', 'SEO and marketing vendors', 'cost:seo_vendor', 'Cost of the work', null],
  ['production', 'Shoots and production', 'cost:production', 'Cost of the work', null],
  ['camera_rental', 'Camera and equipment rental', 'cost:camera_rental', 'Cost of the work', null],
  ['artists', 'Artist curation', 'cost:artists', 'Cost of the work', null],
  ['rent', 'Rent', 'cost:rent', 'Running costs', null],
  ['utilities', 'Utilities and maintenance', 'cost:utilities', 'Running costs', null],
  ['software', 'Software and domains', 'cost:software', 'Running costs', null],
  ['ads', 'Ads and promotion', 'cost:ads', 'Running costs', null],
  ['sales', 'Sales and client meetings', 'cost:sales', 'Running costs', null],
  ['travel', 'Fuel and travel', 'cost:travel', 'Running costs', null],
  ['food', 'Food', 'cost:food', 'Running costs', null],
  ['office', 'Office supplies', 'cost:office', 'Running costs', null],
  ['professional', 'CA, legal and filing fees', 'cost:professional', 'Running costs', null],
  ['bank_charges', 'Bank charges', 'cost:bank_charges', 'Running costs', null],
  ['other_cost', 'Other business cost', 'cost:other_cost', 'Running costs', null],
  ['people', 'Someone in "People we pay" (already counted there)', 'people_clearing', 'Not a new cost', 'out'],
  ['gst_payment', 'GST paid to the government', 'gst', 'Not a new cost', null],
  ['tds_payment', 'TDS we deducted, paid to the government', 'tds_owed', 'Not a new cost', null],
  ['income_tax', 'Income tax paid or refunded', 'tds_claim', 'Not a new cost', null],
  ['old_bill', 'A bill owed from before the books start', 'payables', 'Not a new cost', 'out'],
  ['equipment', 'Equipment bought to keep', 'equipment', 'Not a new cost', null],
  ['deposit', 'Deposit paid or returned', 'deposits', 'Not a new cost', null],
  ['loan', 'Loan received or repaid', 'loans', 'Not a new cost', null],
  ['artist_money', 'Money held for Muse-ing’s artists, received or paid on', 'artist_money', 'Not a new cost', null],
  ['cash', 'Cash taken out or put in', 'cash', 'Not a new cost', null],
  ['transfer', 'Between our own bank accounts', 'transfers', 'Not a new cost', null],
  ['drawings', 'Partner drawings or personal spending', 'drawings', 'Partners', 'out'],
  ['capital', 'Money a partner put in', 'capital_in', 'Partners', 'in'],
  ['client_receipt', 'Client payment, invoice not in this portal', 'income:client_receipt', 'Income', 'in'],
  ['old_invoice', 'Client paying an invoice from before the books start', 'receivables', 'Income', 'in'],
  ['other_income', 'Other income', 'income:other_income', 'Income', 'in'],
];

export const CATEGORIES = ROWS.map(([key, name, account, group, direction]) => ({
  key, name, account, group, direction,
  // GST and TDS inside the payment only mean something for a cost or for income.
  taxed: /^(cost|income):/.test(account) && key !== 'bank_charges',
}));
export const CATEGORY = Object.fromEntries(CATEGORIES.map(c => [c.key, c]));
const fits = (key, direction) => {
  const c = CATEGORY[key];
  return Boolean(c) && (!c.direction || c.direction === (direction === 'credit' ? 'in' : 'out'));
};

const IFSC = /^[a-z]{4}0[a-z0-9]{6}$/;
// Words banks put on every line: they do not say who was paid.
const FILLER = /^(ft|nft|fn|shp|imps|ifo|ifi|neft|rtgs|upi|upiout|in|out|fed|net|iss|hyph.*)$/;

/**
 * The part of a bank note that repeats: who and what, without reference
 * numbers and dates. Empty when nothing in the note says who or what (a branch
 * code alone is not enough: one person is paid for many things).
 */
export function noteKey(line) {
  const words = String(line.narration || line.counterparty || '').toLowerCase().split(/[\s/,]+/).filter(w => {
    if (!w || FILLER.test(w)) return false;
    if (IFSC.test(w)) return true;
    const digits = (w.match(/\d/g) || []).length;
    return digits < 4 && digits < w.length && !(digits && w.length >= 8) && /[a-z]/.test(w);
  });
  return words.some(w => !IFSC.test(w)) ? words.join(' ').slice(0, 200) : '';
}

const WORDS = [
  [/^chrg\/|\bbank charge/, 'bank_charges', null],
  [/\brent\b/, 'rent', 'out'],
  [/petrol|\bfuel\b|\buber\b|\bola\b/, 'travel', 'out'],
  [/utilit|electric|maintenance/, 'utilities', 'out'],
  [/facebook|\bmeta_|goog leads|google ads/, 'ads', 'out'],
  [/google worksp|domain|godaddy|hosting|n8n|adobe|canva/, 'software', 'out'],
  [/sharepal|camera|equip/, 'camera_rental', 'out'],
  [/\bseo\b/, 'seo_vendor', 'out'],
  [/video|reel|editing/, 'freelance', 'out'],
  [/tax refund/, 'income_tax', 'in'],
  [/-\s?gst\b/, 'gst_payment', 'out'],
  [/\bfood\b|swiggy|zomato/, 'food', 'out'],
];

/** A function giving the suggestion for a line, or null: { category, gst_percent, tds_percent, reason }. */
export function suggester(db) {
  const learned = new Map();
  for (const l of db.prepare(`SELECT narration, counterparty, direction, category, category_gst_bp, category_tds_bp FROM bank_lines
    WHERE category IS NOT NULL AND status <> 'matched' ORDER BY categorised_at, id`).all()) {
    const key = noteKey(l);
    if (key) learned.set(`${l.direction}:${key}`, l);
  }
  return (line) => {
    const before = learned.get(`${line.direction}:${noteKey(line)}`);
    if (before) {
      return { category: before.category, gst_percent: bpToPercent(before.category_gst_bp), tds_percent: bpToPercent(before.category_tds_bp), reason: 'Same payee and note as one you sorted' };
    }
    if (line.suggested_category && fits(line.suggested_category, line.direction)) {
      return { category: line.suggested_category, gst_percent: line.suggested_category === 'client_receipt' ? '18' : null, tds_percent: null, reason: line.suggested_reason || 'From your sorted file' };
    }
    const text = `${line.narration || ''} ${line.counterparty || ''}`.toLowerCase();
    const side = line.direction === 'credit' ? 'in' : 'out';
    const hit = WORDS.find(([re, , dir]) => (!dir || dir === side) && re.test(text));
    return hit ? { category: hit[1], gst_percent: null, tds_percent: null, reason: 'From the words in the bank note' } : null;
  };
}

/** Bank lines to sort (not matched, no category) or sorted ones, newest first. From the day the books start, unless `older` or `from` asks for more. */
export function listLines(db, { view = 'out', from = null, to = null, older = false } = {}) {
  const where = {
    out: "l.direction = 'debit' AND l.category IS NULL",
    in: "l.direction = 'credit' AND l.status <> 'matched' AND l.category IS NULL",
    sorted: "l.category IS NOT NULL AND l.status <> 'matched'",
  }[view];
  if (!where) throw new AccountsError('Unknown list.');
  const args = [];
  let range = '';
  if (!from && !older && view !== 'sorted') from = booksStart(db);
  if (from) { range += ' AND l.value_date >= ?'; args.push(from); }
  if (to) { range += ' AND l.value_date <= ?'; args.push(to); }
  const suggest = suggester(db);
  return db.prepare(`SELECT l.*, a.bank_name, a.last_four FROM bank_lines l JOIN our_bank_accounts a ON a.id = l.bank_account_id
    WHERE ${where}${range} ORDER BY l.value_date DESC, l.id DESC`).all(...args).map(l => ({
    id: l.id, value_date: l.value_date, amount_paise: l.amount_paise, direction: l.direction, currency: l.currency,
    narration: l.narration, counterparty: l.counterparty, reference: l.reference, bank: `${l.bank_name} ••${l.last_four}`,
    split_total_paise: l.split_total_paise,
    category: l.category, category_name: CATEGORY[l.category]?.name || null, note: l.category_note,
    gst_percent: bpToPercent(l.category_gst_bp), tds_percent: bpToPercent(l.category_tds_bp),
    gst_paise: l.category_gst_paise, tds_paise: l.category_tds_paise,
    suggestion: view === 'sorted' ? null : suggest(l),
  }));
}

/** How many lines wait in each list; `older`: those from before the books start, which are not waiting. */
export function countLines(db) {
  const start = booksStart(db);
  return db.prepare(`SELECT
    COALESCE(SUM(direction = 'debit' AND category IS NULL AND value_date >= @start), 0) AS "out",
    COALESCE(SUM(direction = 'credit' AND status <> 'matched' AND category IS NULL AND value_date >= @start), 0) AS "in",
    COALESCE(SUM(status <> 'matched' AND category IS NULL AND value_date < @start), 0) AS older,
    COALESCE(SUM(category IS NOT NULL AND status <> 'matched'), 0) AS sorted FROM bank_lines`).get({ start });
}

/**
 * The GST and TDS inside a payment: amount = net + GST − TDS. The net is
 * rounded and the GST takes the rounding, so the parts always add up.
 */
export function splitPayment(amount, gstBp, tdsBp) {
  if (!gstBp && !tdsBp) return { gst: 0, tds: 0 };
  const net = Math.round((amount * 10000) / (10000 + (gstBp || 0) - (tdsBp || 0)));
  if (!gstBp) return { gst: 0, tds: net - amount };
  const tds = tdsBp ? applyBp(net, tdsBp) : 0;
  return { gst: amount + tds - net, tds };
}

/** Sort payments: [{ id, category, gst_percent?, tds_percent?, note? }]. All of them or none. */
export function sortLines(db, items, { userId = null } = {}) {
  if (!Array.isArray(items) || !items.length) throw new AccountsError('Choose at least one payment.');
  if (items.length > 1000) throw new AccountsError('That is too many payments at once.');
  const get = db.prepare('SELECT * FROM bank_lines WHERE id = ?');
  const set = db.prepare(`UPDATE bank_lines SET category = ?, category_gst_bp = ?, category_tds_bp = ?, category_gst_paise = ?, category_tds_paise = ?,
    category_note = ?, categorised_by = ?, categorised_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`);
  return db.transaction(() => {
    for (const it of items) {
      const line = get.get(Number(it?.id) || 0);
      if (!line) throw new AccountsError('Payment not found.', 404);
      if (line.status === 'matched') throw new AccountsError('A payment matched to an invoice is already sorted. Unmatch it first.', 409);
      const c = CATEGORY[it.category];
      if (!c) throw new AccountsError('Choose what each payment was for.');
      if (!fits(c.key, line.direction)) throw new AccountsError(`"${c.name}" does not fit money going ${line.direction === 'credit' ? 'in' : 'out'}.`);
      const gst = c.taxed ? percentToBp(it.gst_percent) : null;
      const tds = c.taxed ? percentToBp(it.tds_percent) : null;
      if (gst === undefined || tds === undefined || gst > 2800 || tds > 3000) throw new AccountsError('GST % is 0 to 28 and TDS % is 0 to 30, or empty for none.');
      const s = splitPayment(line.amount_paise, gst, tds);
      set.run(c.key, gst || null, tds || null, s.gst, s.tds, String(it.note ?? '').trim().slice(0, 255) || null, userId, line.id);
    }
    return items.length;
  }).immediate();
}

export function unsortLine(db, id) {
  const n = db.prepare(`UPDATE bank_lines SET category = NULL, category_gst_bp = NULL, category_tds_bp = NULL, category_gst_paise = 0, category_tds_paise = 0,
    category_note = NULL, categorised_by = NULL, categorised_at = NULL, updated_at = datetime('now') WHERE id = ? AND category IS NOT NULL`).run(id).changes;
  if (!n) throw new AccountsError('That payment is not sorted.', 409);
}
