/**
 * Meta (Facebook) Pixel, loaded only on the pages that ask for it — today
 * just /capabilities/web-development (see META_PIXEL_BY_CAPABILITY). The
 * production CSP in server.js allows connect.facebook.net and
 * www.facebook.com for it.
 */

export const META_PIXEL_BY_CAPABILITY = {
  'web-development': '1840865347187206',
};

const initialised = new Set();

/** Meta's standard loader stub, as a function so it runs only when called. */
function loadFbq() {
  if (window.fbq) return window.fbq;
  const n = function () {
    n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
  };
  window.fbq = n;
  if (!window._fbq) window._fbq = n;
  n.push = n;
  n.loaded = true;
  n.version = '2.0';
  n.queue = [];
  // This is a single-page app: without this the pixel would log a PageView on
  // every later route change, i.e. on pages that never asked for it.
  n.disablePushState = true;
  const t = document.createElement('script');
  t.async = true;
  t.src = 'https://connect.facebook.net/en_US/fbevents.js';
  const s = document.getElementsByTagName('script')[0];
  s.parentNode.insertBefore(t, s);
  return n;
}

function ready(pixelId) {
  const fbq = loadFbq();
  if (!initialised.has(pixelId)) {
    // No automatic button-click / form events: we send exactly PageView and Lead.
    fbq('set', 'autoConfig', false, pixelId);
    fbq('init', pixelId);
    initialised.add(pixelId);
  }
  return fbq;
}

let lastPageView = { key: '', at: 0 };

export function trackPageView(pixelId) {
  if (!pixelId || typeof window === 'undefined') return;
  // One PageView per page visit, even if the effect runs twice (React StrictMode in dev).
  const key = `${pixelId}:${window.location.pathname}`;
  const now = Date.now();
  if (lastPageView.key === key && now - lastPageView.at < 1000) return;
  lastPageView = { key, at: now };
  ready(pixelId)('trackSingle', pixelId, 'PageView');
}

export function trackLead(pixelId, params = {}) {
  if (!pixelId || typeof window === 'undefined') return;
  ready(pixelId)('trackSingle', pixelId, 'Lead', params);
}
