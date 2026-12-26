/**
 * Which ad or link brought this visitor, so an enquiry can say so. Read from
 * the first address of the visit (utm_* tags, or the mark Meta and Google add
 * to ad links) and kept for this tab only. Sent with the enquiry form as
 * `came_from`; cleaned in src/services/enquiryEmails.js. The static landing
 * pages have their own copy (public/landing-pages/enquiry-form.js, kage.js).
 */
const KEY = 'hm_came_from';

export function readCameFrom(search, page) {
  const q = new URLSearchParams(search);
  const utm = (k) => q.get(`utm_${k}`) || '';
  const click = q.has('fbclid') ? 'meta' : (q.has('gclid') || q.has('gbraid') || q.has('wbraid')) ? 'google' : '';
  const found = { source: utm('source'), medium: utm('medium'), campaign: utm('campaign'), content: utm('content'), click };
  return Object.values(found).some(Boolean) ? { ...found, page } : null;
}

export function rememberCameFrom() {
  try {
    const found = readCameFrom(window.location.search, window.location.pathname);
    if (found) window.sessionStorage.setItem(KEY, JSON.stringify(found));
  } catch { /* storage is blocked: the enquiry just won't say */ }
}

export function cameFrom() {
  try { return JSON.parse(window.sessionStorage.getItem(KEY)) || undefined; } catch { return undefined; }
}
