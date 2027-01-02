/**
 * Bank statements into bank_lines (adapted from F16s's StatementImporter).
 *
 * THE BANK'S OWN REFERENCE IS THE GUARD. A statement is often imported twice
 * by somebody unsure the first one worked, and consecutive statements overlap.
 * The same reference on the same account is the same line: a repeat refreshes
 * what the bank says about it and never counts the money again.
 *
 * NOTHING HERE MATCHES ANYTHING. Reading the bank and deciding what a payment
 * settles are different jobs; a matcher that ran at import would settle
 * invoices nobody had looked at.
 *
 * A future bank feed (FedCorp API) brings its lines through importLines() too.
 */

import { AccountsError, toPaise, parseDayFirst } from './util.js';

// ---------------------------------------------------------------- reading

/** A statement file's text as lines, whichever of the three formats it is. */
export function readStatement(text) {
  const trimmed = String(text).replace(/^﻿/, '').trimStart();
  if (trimmed.startsWith('<')) {
    return /BkToCstmrStmt/.test(trimmed) ? { format: 'camt053', lines: fromCamt053(trimmed) } : { format: 'unknown', lines: [] };
  }
  if (/^:61:/m.test(trimmed)) return { format: 'mt940', lines: fromMt940(trimmed) };
  return { format: 'csv', lines: fromCsv(text) };
}

/**
 * SWIFT MT940. `:61:` is a movement: value date (YYMMDD), optional entry date
 * (MMDD), C or D (RC / RD reverse them), the amount with a comma for the
 * decimal point, the type, our reference and, after `//`, the bank's. The
 * `:86:` after it is the narration, which may run over several lines. The
 * currency is the opening balance's (`:60F:`).
 */
export function fromMt940(text) {
  const currency = text.match(/^:60[FM]:[CD]\d{6}([A-Z]{3})/m)?.[1] || null;
  const lines = [];
  let current = null;
  let inNarration = false;
  for (const row of text.split(/\r\n|\r|\n/)) {
    const m = row.match(/^:61:(\d{2})(\d{2})(\d{2})(\d{4})?(R?[CD])[A-Z]?([\d,]+)([A-Z][A-Z0-9]{3})([^/]*)(?:\/\/(.*))?$/);
    if (m) {
      if (current) lines.push(current);
      const bankRef = (m[9] || '').trim();
      current = {
        reference: bankRef || m[8].trim(), // the bank's reference never repeats; ours ("NONREF") often does
        value_date: `20${m[1]}-${m[2]}-${m[3]}`,
        amount: m[6].replace(',', '.'),
        direction: ['C', 'RD'].includes(m[5]) ? 'credit' : 'debit',
        narration: null, counterparty: null, currency,
      };
      inNarration = false;
      continue;
    }
    if (!current) continue;
    if (row.startsWith(':86:')) { current.narration = row.slice(4).trim(); inNarration = true; }
    else if (row.startsWith(':')) inNarration = false;
    else if (inNarration && row.trim() && row.trim() !== '-') current.narration = `${current.narration} ${row.trim()}`.trim();
  }
  if (current) lines.push(current);
  return lines;
}

const xmlDecode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

/** The text of the first element at a path (tags separated by /) inside `xml`. */
function xmlText(xml, pathStr) {
  let scope = xml;
  for (const tag of pathStr.split('/')) {
    const m = scope.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`));
    if (!m) return '';
    scope = m[1];
  }
  return xmlDecode(scope.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

/**
 * ISO 20022 CAMT.053. One <Ntry> is one movement: amount and currency, CRDT
 * or DBIT, the value date, the bank's reference, and (when the bank gives
 * them) who paid and what they wrote. Namespace prefixes are dropped first:
 * they differ by bank and version, the element names do not.
 */
export function fromCamt053(xml) {
  const plain = xml.replace(/<(\/?)[A-Za-z0-9_-]+:/g, '<$1');
  const lines = [];
  for (const [, entry] of plain.matchAll(/<Ntry(?:\s[^>]*)?>([\s\S]*?)<\/Ntry>/g)) {
    const credit = xmlText(entry, 'CdtDbtInd').toUpperCase() === 'CRDT';
    const party = credit
      ? xmlText(entry, 'RltdPties/Dbtr/Nm') || xmlText(entry, 'RltdPties/Dbtr/Pty/Nm')
      : xmlText(entry, 'RltdPties/Cdtr/Nm') || xmlText(entry, 'RltdPties/Cdtr/Pty/Nm');
    const amt = entry.match(/<Amt(?:\s+Ccy="([A-Z]{3})")?[^>]*>([^<]+)<\/Amt>/);
    lines.push({
      reference: xmlText(entry, 'AcctSvcrRef') || xmlText(entry, 'NtryRef') || xmlText(entry, 'Refs/EndToEndId'),
      value_date: (xmlText(entry, 'ValDt/Dt') || xmlText(entry, 'ValDt/DtTm') || xmlText(entry, 'BookgDt/Dt') || xmlText(entry, 'BookgDt/DtTm')).slice(0, 10),
      amount: amt ? amt[2].trim() : '',
      direction: credit ? 'credit' : 'debit',
      narration: xmlText(entry, 'RmtInf/Ustrd') || xmlText(entry, 'AddtlNtryInf') || null,
      counterparty: party || null,
      currency: amt?.[1] || null,
    });
  }
  return lines;
}

/** RFC 4180-ish CSV: quoted fields, doubled quotes, commas and line breaks inside quotes. */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const s = String(text).replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(field); rows.push(row); row = []; field = '';
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.map(r => r.map(c => c.trim())).filter(r => r.some(c => c !== ''));
}

// Column names differ by bank, so each field accepts the spellings seen in Indian bank exports.
const COLUMNS = {
  date: ['value date', 'date', 'txn date', 'transaction date', 'tran date', 'posting date', 'value dt'],
  reference: ['utr', 'utr no', 'utr number', 'reference', 'reference no', 'ref no', 'ref no./cheque no.', 'chq/ref number', 'chq./ref.no.', 'ref', 'transaction id', 'tran id', 'cheque no', 'cheque no.'],
  narration: ['narration', 'description', 'particulars', 'remarks', 'transaction remarks', 'details'],
  counterparty: ['counterparty', 'payer', 'payer name', 'remitter', 'remitter name', 'name', 'beneficiary'],
  credit: ['credit', 'deposit', 'deposits', 'cr', 'credit amount', 'deposit amt.', 'deposit amount', 'credit amt'],
  debit: ['debit', 'withdrawal', 'withdrawals', 'dr', 'debit amount', 'withdrawal amt.', 'withdrawal amount', 'debit amt'],
  amount: ['amount', 'transaction amount', 'amt'],
  drcr: ['dr/cr', 'cr/dr', 'type', 'debit/credit'],
};
const norm = (h) => h.toLowerCase().replace(/\s+/g, ' ').replace(/\(.*?\)/g, '').trim();

/**
 * A bank's CSV as lines: date, reference, narration, credit, debit. Banks put
 * an account summary above the table, so the header is the first row that
 * names a date column and an amount column. A missing column leaves its field
 * empty rather than shifting the row.
 */
export function fromCsv(text) {
  const rows = parseCsv(text);
  const headerAt = rows.findIndex(r => {
    const names = r.map(norm);
    return names.some(n => COLUMNS.date.includes(n)) && names.some(n => [...COLUMNS.credit, ...COLUMNS.amount].includes(n));
  });
  if (headerAt < 0) return [];
  const header = rows[headerAt].map(norm);
  const col = (key) => header.findIndex(h => COLUMNS[key].includes(h));
  const idx = Object.fromEntries(Object.keys(COLUMNS).map(k => [k, col(k)]));
  const get = (row, key) => (idx[key] >= 0 ? row[idx[key]] ?? '' : '');
  const amountOf = (v) => {
    const p = toPaise(String(v).replace(/\s*(Cr|Dr)\.?$/i, ''));
    return p === null ? 0 : Math.abs(p);
  };

  return rows.slice(headerAt + 1).map((row) => {
    const credit = amountOf(get(row, 'credit'));
    const debit = amountOf(get(row, 'debit'));
    const plainRaw = get(row, 'amount');
    const plain = amountOf(plainRaw);
    const drcr = `${get(row, 'drcr')} ${plainRaw}`.toLowerCase();
    let direction = 'credit';
    let paise = credit;
    if (!credit && debit) { direction = 'debit'; paise = debit; }
    else if (!credit && !debit && plain) {
      paise = plain;
      direction = /\bdr\b|debit|^-/.test(drcr.trim()) ? 'debit' : 'credit';
    }
    return {
      reference: get(row, 'reference'),
      value_date: get(row, 'date'),
      narration: get(row, 'narration') || null,
      counterparty: get(row, 'counterparty') || null,
      amount_paise: paise,
      direction,
    };
  });
}

// ---------------------------------------------------------------- writing

/**
 * Lines into bank_lines for one of our bank accounts. ALL OF IT OR NONE: one
 * transaction, so a failure part-way never leaves half a statement in.
 * Returns { imported, repeated, skipped, import_id }.
 */
export function importLines(db, bankAccountId, lines, { format = 'manual', filename = null, userId = null } = {}) {
  const account = db.prepare('SELECT * FROM our_bank_accounts WHERE id = ?').get(bankAccountId);
  if (!account) throw new AccountsError('Choose which of our bank accounts this statement is from.', 404);
  if (!account.is_active) throw new AccountsError('That bank account is switched off.', 409);

  const run = db.transaction(() => {
    const importId = db.prepare('INSERT INTO statement_imports (bank_account_id, filename, format, created_by) VALUES (?, ?, ?, ?)')
      .run(bankAccountId, filename, format, userId).lastInsertRowid;
    const result = { imported: 0, repeated: 0, skipped: 0, import_id: Number(importId) };
    const find = db.prepare('SELECT * FROM bank_lines WHERE bank_account_id = ? AND reference = ?');
    const insert = db.prepare(`
      INSERT INTO bank_lines (bank_account_id, reference, value_date, amount_paise, direction, narration, counterparty, currency, last_import_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    // A repeat refreshes what the bank says. A matched line keeps its amount and direction:
    // the match somebody made is never changed underneath them. Nor is a split one's:
    // its amount is one part of what the bank shows.
    const refresh = db.prepare(`
      UPDATE bank_lines SET value_date = ?, narration = ?, counterparty = ?, last_import_id = ?, updated_at = datetime('now'),
        amount_paise = CASE WHEN status = 'matched' OR split_total_paise IS NOT NULL THEN amount_paise ELSE ? END,
        direction = CASE WHEN status = 'matched' OR split_total_paise IS NOT NULL THEN direction ELSE ? END
      WHERE id = ?
    `);
    const refreshParts = db.prepare(`
      UPDATE bank_lines SET value_date = ?, narration = ?, counterparty = ?, last_import_id = ?, updated_at = datetime('now') WHERE split_from = ?
    `);

    for (const line of lines) {
      const reference = String(line.reference ?? '').trim().slice(0, 120);
      const paise = line.amount_paise ?? toPaise(line.amount);
      // No reference cannot be de-duplicated, and a zero is not a transaction.
      if (!reference || !paise || paise <= 0) { result.skipped++; continue; }
      // Read day first, as the bank wrote it. A date that cannot be read is skipped and counted, never guessed.
      const date = parseDayFirst(line.value_date);
      if (!date) { result.skipped++; continue; }
      const direction = line.direction === 'debit' ? 'debit' : 'credit';
      const narration = line.narration ? String(line.narration).slice(0, 1000) : null;
      const counterparty = line.counterparty ? String(line.counterparty).slice(0, 200) : null;
      const currency = String(line.currency || account.currency).toUpperCase().slice(0, 3);

      const existing = find.get(bankAccountId, reference);
      if (existing) {
        refresh.run(date, narration, counterparty, importId, paise, direction, existing.id);
        if (existing.split_total_paise !== null) refreshParts.run(date, narration, counterparty, importId, existing.id);
        result.repeated++;
        continue;
      }
      insert.run(bankAccountId, reference, date, paise, direction, narration, counterparty, currency, importId);
      result.imported++;
    }
    db.prepare('UPDATE statement_imports SET imported = ?, repeated = ?, skipped = ? WHERE id = ?')
      .run(result.imported, result.repeated, result.skipped, importId);
    return result;
  });
  return run.immediate();
}

/** A file's text into bank_lines. */
export function importStatement(db, bankAccountId, text, { filename = null, userId = null } = {}) {
  const { format, lines } = readStatement(text);
  if (format === 'unknown' || !lines.length) {
    throw new AccountsError('This file is not a statement we can read: a CSV with a date and an amount column, MT940, or CAMT.053.');
  }
  return { format, ...importLines(db, bankAccountId, lines, { format, filename, userId }) };
}
