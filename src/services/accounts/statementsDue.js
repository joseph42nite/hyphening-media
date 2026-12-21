/**
 * Which bank statements are still to be uploaded, for the Today page.
 *
 * A month is asked for once it is over. It is in when a line dated in it came
 * from an import made after the month ended: a statement uploaded on the 15th
 * covers half the month, so that month is asked for again. A month with no
 * transactions has no lines to show for it and is marked by hand.
 *
 * Each active account is asked from its first line, or from the start of the
 * financial year (April) it was added in, whichever is earlier.
 */

import { AccountsError, addDays, addMonthsNoOverflow, todayIST } from './util.js';

const monthOf = (date) => date.slice(0, 7);
const nextMonth = (month) => monthOf(addMonthsNoOverflow(`${month}-01`, 1));
const lastDay = (month) => addDays(`${nextMonth(month)}-01`, -1);
const fyStartMonth = (month) => {
  const [y, m] = month.split('-').map(Number);
  return `${m >= 4 ? y : y - 1}-04`;
};
// Import times are stored in UTC; a month ends at midnight in India.
const IST = "'+330 minutes'";

/** The months still missing, as unbroken runs: [{ bank_account_id, bank_name, last_four, from, to, months }]. */
export function statementsDue(db, { today = todayIST() } = {}) {
  const accounts = db.prepare(`SELECT id, bank_name, last_four, date(created_at, ${IST}) AS added_on
    FROM our_bank_accounts WHERE is_active = 1 ORDER BY id`).all();
  const linesByMonth = db.prepare(`
    SELECT substr(l.value_date, 1, 7) AS month, MAX(date(COALESCE(i.created_at, l.updated_at), ${IST})) AS imported_on
    FROM bank_lines l LEFT JOIN statement_imports i ON i.id = l.last_import_id
    WHERE l.bank_account_id = ? GROUP BY 1 ORDER BY 1`);
  const emptyMonths = db.prepare('SELECT month FROM bank_statement_empty_months WHERE bank_account_id = ?').pluck();
  const thisMonth = monthOf(today);
  const out = [];
  for (const a of accounts) {
    const lines = linesByMonth.all(a.id);
    const done = new Set(emptyMonths.all(a.id));
    for (const l of lines) if (l.imported_on > lastDay(l.month)) done.add(l.month);
    let month = fyStartMonth(monthOf(a.added_on || today));
    if (lines.length && lines[0].month < month) month = lines[0].month;
    let run = null;
    for (; month < thisMonth; month = nextMonth(month)) {
      if (done.has(month)) { run = null; continue; }
      if (!run) {
        run = { bank_account_id: a.id, bank_name: a.bank_name, last_four: a.last_four, from: `${month}-01`, to: null, months: 0 };
        out.push(run);
      }
      run.to = lastDay(month);
      run.months += 1;
    }
  }
  return out;
}

/** The months from..to (whole months, all over), checked. */
function wholeMonths(db, { bank_account_id, from, to }, today) {
  if (!db.prepare('SELECT 1 FROM our_bank_accounts WHERE id = ?').get(Number(bank_account_id) || 0)) throw new AccountsError('No such bank account.', 404);
  const ok = (v) => /^\d{4}-(0[1-9]|1[0-2])$/.test(String(v || ''));
  if (!ok(from) || !ok(to) || from > to) throw new AccountsError('Choose the months, like 2026-07.');
  if (to >= monthOf(today)) throw new AccountsError('That month is not over yet.');
  const months = [];
  for (let m = from; m <= to; m = nextMonth(m)) {
    months.push(m);
    if (months.length > 60) throw new AccountsError('That is too many months at once.');
  }
  return months;
}

/** Mark whole months ('2026-04' to '2026-05') as having no transactions. Returns the months newly marked. */
export function markEmptyMonths(db, input, { userId = null, today = todayIST() } = {}) {
  const months = wholeMonths(db, input, today);
  const ins = db.prepare('INSERT OR IGNORE INTO bank_statement_empty_months (bank_account_id, month, created_by) VALUES (?, ?, ?)');
  return db.transaction(() => months.filter(m => ins.run(Number(input.bank_account_id), m, userId).changes))();
}

/** Undo markEmptyMonths: ask for those months again. */
export function unmarkEmptyMonths(db, input, { today = todayIST() } = {}) {
  const months = wholeMonths(db, input, today);
  const del = db.prepare('DELETE FROM bank_statement_empty_months WHERE bank_account_id = ? AND month = ?');
  return db.transaction(() => months.filter(m => del.run(Number(input.bank_account_id), m).changes))();
}
