/**
 * Accounts — money and dates.
 *
 * Money is whole paise (integers) everywhere: in the database, in the code and
 * in the API. Rupees exist only as text, for the screen and the PDF. Nothing
 * here ever does arithmetic on a fractional rupee value.
 */

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/**
 * Text or a number as paise, or null when it is not an amount.
 * "1,23,456.78", "₹ 500", "INR 1200.5", "1200.505" (rounded half up), 1200.
 * A JS number is read through its decimal text, never multiplied as a float.
 */
export function toPaise(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    value = value.toFixed(6); // exact enough to read the paise from text
  }
  let s = String(value).trim().replace(/^(INR|Rs\.?|₹)\s*/i, '').replace(/[,\s]/g, '');
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  if (s.startsWith('-')) { negative = true; s = s.slice(1); } else if (s.startsWith('+')) s = s.slice(1);
  const m = s.match(/^(\d*)(?:\.(\d*))?$/);
  if (!m || (m[1] === '' && !m[2])) return null;
  const whole = m[1] === '' ? 0 : Number(m[1]);
  const frac = (m[2] || '').padEnd(3, '0');
  let paise = whole * 100 + Number(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) paise += 1; // half up on the third decimal
  if (!Number.isSafeInteger(paise)) return null;
  return negative ? -paise : paise;
}

/** paise × basis points / 10000, rounded half up to the paisa. BigInt, so no float and no overflow. */
export function applyBp(paise, bp) {
  const n = BigInt(paise) * BigInt(bp);
  const q = n / 10000n;
  const r = n % 10000n;
  return Number(r * 2n >= 10000n ? q + 1n : q);
}

/** "18" → 1800, "18.5" → 1850; null when empty or not a percentage. */
export function percentToBp(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const p = toPaise(value); // a percentage has two decimals as well: 18.50 → 1850
  if (p === null || p < 0 || p > 10000) return undefined;
  return p;
}

/** 1800 → "18", 1850 → "18.5", 925 → "9.25" */
export function bpToPercent(bp) {
  if (bp === null || bp === undefined) return null;
  const whole = Math.trunc(bp / 100);
  const frac = String(bp % 100).padStart(2, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : String(whole);
}

/** 12345678 → "1,23,456.78" (Indian grouping). */
export function formatAmount(paise) {
  const negative = paise < 0;
  const abs = Math.abs(paise);
  const rupees = String(Math.trunc(abs / 100));
  const p = String(abs % 100).padStart(2, '0');
  let grouped = rupees;
  if (rupees.length > 3) {
    const last3 = rupees.slice(-3);
    const rest = rupees.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
    grouped = `${rest},${last3}`;
  }
  return `${negative ? '-' : ''}${grouped}.${p}`;
}

/** "INR 1,23,456.78": the currency's code, never a symbol a PDF font may not have. */
export function money(paise, currency = 'INR') {
  return `${currency} ${formatAmount(paise)}`;
}

// ---------------------------------------------------------------- dates

/** Today's date in India (YYYY-MM-DD). Due dates and overdue are Indian days. */
export function todayIST(now = Date.now()) {
  return new Date(now + 330 * 60 * 1000).toISOString().slice(0, 10);
}

function ymd(y, m, d) {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return null;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1) return null; // 31 Feb
  return date.toISOString().slice(0, 10);
}

/**
 * A bank's date, read DAY FIRST, as YYYY-MM-DD; null when it cannot be read.
 * 05/04/2026 is 5 April. Accepts dd/mm/yyyy, dd-mm-yy, dd.mm.yyyy, 05-Apr-2026,
 * "5 Apr 2026", and ISO yyyy-mm-dd (unambiguous). Never guesses month first.
 */
export function parseDayFirst(value) {
  const s = String(value ?? '').trim();
  if (!s) return null;
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s].*)?$/);
  if (m) return ymd(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})(?:\s.*)?$/);
  if (m) {
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return ymd(y, +m[2], +m[1]);
  }
  m = s.match(/^(\d{1,2})[\s\-/]([A-Za-z]{3,9})[\s\-/,]+(\d{2}|\d{4})(?:\s.*)?$/);
  if (m) {
    const mon = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    if (mon < 0) return null;
    const y = m[3].length === 2 ? 2000 + +m[3] : +m[3];
    return ymd(y, mon + 1, +m[1]);
  }
  return null;
}

/** A date typed on a form (YYYY-MM-DD from <input type=date>), or null. */
export function parseIsoDate(value) {
  const m = String(value ?? '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? ymd(+m[1], +m[2], +m[3]) : null;
}

export function addDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** 31 Jan + 1 month = 28/29 Feb, never 3 March. */
export function addMonthsNoOverflow(date, months) {
  const [y, m, d] = date.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + months, 1));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d, last));
  return target.toISOString().slice(0, 10);
}

/** The financial year (April–March) a date falls in, as "2627". */
export function financialYear(date) {
  const [y, m] = date.split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${String(start % 100).padStart(2, '0')}${String((start + 1) % 100).padStart(2, '0')}`;
}

/**
 * The year an invoice number runs in, as the settings say: the financial year
 * ('2627', restarting in April), the same year printed as the one it starts in
 * ('2026' until 31 March 2027), or the calendar year ('2026', restarting in
 * January). `key` is the invoice_counters row; `text` is what is printed.
 */
export function numberingYear(settings, date) {
  if (settings.invoice_number_year === 'calendar') {
    const y = date.slice(0, 4);
    return { key: `Y${y}`, text: y };
  }
  const fy = financialYear(date);
  if (settings.invoice_number_year === 'fy_start') {
    const y = `20${fy.slice(0, 2)}`;
    return { key: `Y${y}`, text: y };
  }
  return { key: fy, text: fy };
}

/** HYP-2627-0001, or -ING/2026/036: prefix, separator, year, the number padded. */
export function formatInvoiceNumber(settings, yearText, n) {
  const sep = settings.invoice_number_sep === '/' ? '/' : '-';
  const digits = Number(settings.invoice_number_digits) || 4;
  return `${settings.invoice_prefix}${sep}${yearText}${sep}${String(n).padStart(digits, '0')}`;
}

/** "2026-12-16" → "16 Dec 2026" */
export function formatDate(date) {
  if (!date) return '';
  const [y, m, d] = String(date).slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1][0].toUpperCase()}${MONTHS[m - 1].slice(1)} ${y}`;
}

export function daysBetween(from, to) {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
}

// ---------------------------------------------------------------- GST

/** GST state codes: the first two digits of a GSTIN, and the place of supply on an invoice. */
export const GST_STATES = {
  '01': 'Jammu and Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand',
  '06': 'Haryana', '07': 'Delhi', '08': 'Rajasthan', '09': 'Uttar Pradesh', '10': 'Bihar', '11': 'Sikkim',
  '12': 'Arunachal Pradesh', '13': 'Nagaland', '14': 'Manipur', '15': 'Mizoram', '16': 'Tripura', '17': 'Meghalaya',
  '18': 'Assam', '19': 'West Bengal', '20': 'Jharkhand', '21': 'Odisha', '22': 'Chhattisgarh', '23': 'Madhya Pradesh',
  '24': 'Gujarat', '26': 'Dadra and Nagar Haveli and Daman and Diu', '27': 'Maharashtra', '29': 'Karnataka',
  '30': 'Goa', '31': 'Lakshadweep', '32': 'Kerala', '33': 'Tamil Nadu', '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands', '36': 'Telangana', '37': 'Andhra Pradesh', '38': 'Ladakh',
  '96': 'Outside India', '97': 'Other Territory',
};

/** The shape of a GSTIN: 2-digit state, PAN, entity number, Z, check character. */
export const GSTIN_RE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

/** A GSTIN's state code when it is a real state, else null. */
export function gstinState(gstin) {
  const s = String(gstin || '').trim().toUpperCase().slice(0, 2);
  return GST_STATES[s] ? s : null;
}

/** "1.5" → 150 hundredths, "2" → 200; null when not a positive quantity with at most 2 decimals. */
export function qtyToX100(value) {
  if (value === null || value === undefined || String(value).trim() === '') return null;
  const s = String(value).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const n = toPaise(s);
  return n && n > 0 ? n : null;
}

/** 150 → "1.5" */
export const x100ToQty = (n) => bpToPercent(n);

/** The day the books start. Bank payments before it belong to a closed year: kept, but not waiting for anybody. */
export const booksStart = (db) => db.prepare('SELECT books_start_on FROM billing_settings WHERE id = 1').get()?.books_start_on || '2026-04-01';

export class AccountsError extends Error {
  constructor(message, status = 422) {
    super(message);
    this.status = status;
  }
}
