/**
 * Hyphening Ops — API Configuration
 * Detects Capacitor (mobile) vs browser (web) environment
 * and exports the correct API base URL.
 */

// Detect Capacitor native environment (Android APK)
export const isNative = typeof window !== 'undefined'
  && window.Capacitor?.isNativePlatform?.() === true;

// Mobile: full URL to production server
// Web: empty string (relative URLs — Vite proxy in dev, same-origin in prod)
export const API_BASE = isNative
  ? 'https://hypheningmedia.com'
  : '';

let refreshing = null;

/**
 * Renew the login. EVERY renewal must go through here. Each refresh token works
 * once: a second use looks like a stolen login, and the server then signs the
 * person out on every device. So one page renews once however many callers ask,
 * and tabs take turns (Web Locks); a tab whose turn comes after another already
 * renewed finds the login good and leaves the new token alone.
 * Resolves true when the login is good; rejects only when the network fails.
 */
export const refreshSession = () => {
  if (!refreshing) {
    const renew = async () => {
      const options = { credentials: 'include', cache: 'no-store' };
      if ((await fetch(`${API_BASE}/api/auth/me`, options)).ok) return true;
      return (await fetch(`${API_BASE}/api/auth/refresh`, { ...options, method: 'POST' })).ok;
    };
    const locks = globalThis.navigator?.locks;
    refreshing = (locks ? locks.request('hyphening-auth-refresh', renew) : renew())
      .finally(() => { refreshing = null; });
  }
  return refreshing;
};

/**
 * Authenticated fetch wrapper.
 * Guarantees fresh network responses (cache: 'no-store') and transparently
 * refreshes expired JWT tokens (401) without interrupting the user or requiring
 * a page reload while working on long tasks (e.g. editing scripts).
 */
export const authFetch = async (url, options = {}) => {
  const fullUrl = url.startsWith('http') ? url : `${API_BASE}${url}`;
  const mergedOptions = {
    cache: 'no-store',
    ...options,
    credentials: 'include',
  };

  let res = await fetch(fullUrl, mergedOptions);
  if (res.status === 401) {
    const success = await refreshSession().catch(() => false);
    if (success) {
      res = await fetch(fullUrl, mergedOptions);
    } else {
      localStorage.removeItem('user');
      if (
        typeof window !== 'undefined' &&
        !window.location.pathname.includes('/login') &&
        !window.location.pathname.includes('/portal')
      ) {
        window.location.href = '/login';
      }
      throw new Error('Session expired. Please log in again.');
    }
  }
  return res;
};

