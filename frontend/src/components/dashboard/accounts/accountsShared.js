import { API_BASE } from '../../../api.js';

/** Shared bits for the Accounts tab. Server side: src/routes/accounts.js. Money arrives as whole paise. */

export async function api(pathname, options = {}) {
  const res = await fetch(`${API_BASE}/api/accounts${pathname}`, {
    credentials: 'include',
    cache: 'no-store',
    headers: options.body && !(options.body instanceof FormData) ? { 'Content-Type': 'application/json' } : undefined,
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
export const post = (pathname, body) => api(pathname, { method: 'POST', body: JSON.stringify(body || {}) });
export const put = (pathname, body) => api(pathname, { method: 'PUT', body: JSON.stringify(body || {}) });

/** 1234567 paise → "12,345.67" (Indian grouping). */
export function amount(paise) {
  if (paise === null || paise === undefined) return '';
  const neg = paise < 0;
  const abs = Math.abs(paise);
  const rupees = String(Math.trunc(abs / 100));
  const p = String(abs % 100).padStart(2, '0');
  const grouped = rupees.length > 3 ? `${rupees.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',')},${rupees.slice(-3)}` : rupees;
  return `${neg ? '-' : ''}${grouped}.${p}`;
}
export const inr = (paise, currency = 'INR') => `${paise < 0 ? '-' : ''}${currency === 'INR' ? '₹' : `${currency} `}${amount(paise < 0 ? -paise : paise)}`;
/** Paise as the text an amount box starts with: 5000000 → "50000.00". */
export const paiseToInput = (paise) => (paise === null || paise === undefined ? '' : `${Math.trunc(paise / 100)}.${String(Math.abs(paise) % 100).padStart(2, '0')}`);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export function day(date) {
  if (!date) return '';
  const [y, m, d] = String(date).slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
export const todayISO = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);

export const STATUS_LABEL = { draft: 'Draft', sent: 'Sent', partially_paid: 'Part paid', paid: 'Paid', void: 'Void' };
export const STATUS_COLOR = { draft: '#a5b4fc', sent: '#60a5fa', partially_paid: '#facc15', paid: '#4ade80', void: 'var(--text-muted)' };
export const CONFIDENCE_COLOR = { high: '#4ade80', medium: '#facc15', low: 'var(--text-muted)' };

export const card = { background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: '12px', padding: '18px 20px', marginBottom: '16px' };
export const muted = { color: 'var(--text-muted)', fontSize: '0.8rem' };
export const label = { fontSize: '0.7rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.04em' };
export const pill = (color) => ({ ...label, color, border: `1px solid ${color}`, borderRadius: '999px', padding: '2px 8px', whiteSpace: 'nowrap' });
/** A calm overdue marker: amber text, never a red screen. */
export const overdueStyle = { fontSize: '0.75rem', color: '#fbbf24', fontWeight: 600 };
export const input = { padding: '8px 10px', background: 'var(--bg-input)', border: '1px solid var(--border-color)', borderRadius: '8px', color: 'var(--text-primary)', fontSize: '0.85rem', fontFamily: 'inherit', width: '100%', boxSizing: 'border-box' };
export const smallBtn = { padding: '6px 10px', fontSize: '0.8rem' };

/** Download a file from an authenticated URL with the server's filename. */
export async function download(url) {
  const res = await fetch(`${API_BASE}${url}`, { credentials: 'include', cache: 'no-store' });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Download failed');
  const blob = await res.blob();
  const cd = res.headers.get('Content-Disposition') || '';
  const filename = cd.match(/filename="([^"]+)"/)?.[1] || 'invoice.pdf';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  return { blob, filename };
}

/** A phone or tablet, where the share sheet can hand the PDF to WhatsApp. */
export const isPhone = () => typeof navigator !== 'undefined'
  && (navigator.userAgentData?.mobile || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent)));

// ---------------------------------------------------------------- GST

/** GST state codes (as on the server, src/services/accounts/util.js). */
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
export const gstinState = (gstin) => {
  const s = String(gstin || '').trim().slice(0, 2);
  return GST_STATES[s] ? s : null;
};

/** Text typed in an amount or percent box as hundredths (paise, basis points, qty × 100); null if not a number. */
export function toHundredths(value) {
  const s = String(value ?? '').trim().replace(/[,\s₹]/g, '');
  if (!/^\d*(\.\d*)?$/.test(s) || s === '' || s === '.') return null;
  const [w, f = ''] = s.split('.');
  const frac = f.padEnd(3, '0');
  let n = Number(w || 0) * 100 + Number(frac.slice(0, 2));
  if (Number(frac[2]) >= 5) n += 1;
  return n;
}
/** paise × bp / 10000, half up (the server's applyBp; amounts here are small enough for doubles). */
const applyBp = (paise, bp) => Math.floor((paise * bp * 2 + 10000) / 20000);

/**
 * The invoice's figures as the server will work them out, for the live preview
 * while typing. The server's figures are the ones that count.
 */
export function previewInvoice(lines, { supplierState, clientState, discountPercent, discountFixed, tdsPercent }) {
  const disc = toHundredths(discountPercent) || 0;
  const fixed = toHundredths(discountFixed) || 0;
  const tds = toHundredths(tdsPercent) || 0;
  const rows = lines.map(l => ({ qty: toHundredths(l.qty || '1') || 0, rate: toHundredths(l.rate) || 0, gst: toHundredths(l.gst_percent) || 0 }));
  const anyGst = rows.some(r => r.gst > 0);
  const kind = !anyGst ? null : !supplierState || !clientState ? 'gst' : supplierState === clientState ? 'cgst_sgst' : 'igst';
  let gross = 0, discount = 0, taxable = 0, cgst = 0, sgst = 0, igst = 0, tax = 0, odd = 0;
  const grosses = rows.map(r => applyBp(r.rate, r.qty * 100));
  const shares = fixed ? shareFixedDiscount(grosses, fixed) : null;
  const out = rows.map((r, i) => {
    const g = grosses[i];
    const d = shares ? shares[i] : disc ? applyBp(g, disc) : 0;
    const t = g - d;
    const x = kind ? applyBp(t, r.gst) : 0;
    gross += g; discount += d; taxable += t; tax += x;
    if (kind === 'cgst_sgst') {
      const [a, b] = x % 2 && odd++ % 2 ? [x - Math.floor(x / 2), Math.floor(x / 2)] : [Math.floor(x / 2), x - Math.floor(x / 2)];
      cgst += a; sgst += b;
    }
    if (kind === 'igst') igst += x;
    return { taxable: t, tax: x, total: t + x };
  });
  return { lines: out, kind, gross, discount, taxable, cgst, sgst, igst, tax, total: taxable + tax, tds: tds ? applyBp(taxable, tds) : 0 };
}

/** A fixed discount shared across lines by their gross, as the server does it (lines.js). */
function shareFixedDiscount(grosses, fixedPaise) {
  const total = grosses.reduce((a, g) => a + g, 0);
  const amount = Math.min(fixedPaise, total);
  if (!amount) return grosses.map(() => 0);
  const exact = grosses.map(g => (g * amount) / total);
  const shares = exact.map(Math.floor);
  let left = amount - shares.reduce((a, x) => a + x, 0);
  const order = exact.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) { if (!left) break; shares[i]++; left--; }
  return shares;
}

/** A line from the server (paise, hundredths) as the editor's text boxes. */
export const lineToForm = (l) => ({
  service_id: l.service_id ? String(l.service_id) : '', name: l.name || '', description: l.description || '', sac_code: l.sac_code || '',
  qty: l.qty ?? '1', rate: paiseToInput(l.rate_paise), gst_percent: l.gst_percent ?? '',
});
export const emptyLine = (gst = '18') => ({ service_id: '', name: '', description: '', sac_code: '', qty: '1', rate: '', gst_percent: gst });
export const KIND_LABEL = { cgst_sgst: 'CGST + SGST', igst: 'IGST', gst: 'GST (state not known, not split)' };
