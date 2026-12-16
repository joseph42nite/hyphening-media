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
export const inr = (paise, currency = 'INR') => `${currency === 'INR' ? '₹' : `${currency} `}${amount(paise)}`;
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

export const card = { background: 'var(--bg-card)', border: '2px solid var(--border-color)', borderRadius: '12px', padding: '16px', marginBottom: '16px' };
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
