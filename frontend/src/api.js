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
 * A 401 from the client portal means its PIN is needed, not a staff login, so
 * that one is handed back as it is: some forms are used in both places.
 */
export const authFetch = async (url, options = {}) => {
  const fullUrl = url.startsWith('http') ? url : `${API_BASE}${url}`;
  const mergedOptions = {
    cache: 'no-store',
    ...options,
    credentials: 'include',
  };

  let res = await fetch(fullUrl, mergedOptions);
  if (res.status === 401 && !url.startsWith('/api/portal/')) {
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

/**
 * Open a file download. The browser fetches it itself, so an expired login has
 * to be renewed first or the person lands on an error page.
 */
export const openDownload = async (path) => {
  await refreshSession().catch(() => false);
  window.location.href = `${API_BASE}${path}`;
};

/**
 * Live updates (EventSource) that survive a login running out.
 *
 * After a dropped connection the browser reconnects by itself, but it gives up
 * for good when the server answers with an error: a 401 once the 15-minute
 * login has expired, or a 502 during a deploy. This renews the login and opens
 * a new connection, waiting longer each time (2 seconds up to a minute).
 *
 * events: { event_name: handler }
 * onStatus(connected): optional.
 * renew(): runs before each new attempt; the portal passes its own PIN check.
 * Returns { close }.
 */
export const openEventStream = (path, events, { onStatus, renew = refreshSession } = {}) => {
  let source;
  let timer;
  let closed = false;
  let attempts = 0;
  let mayRenew = true;

  const connect = () => {
    if (closed) return;
    source = new EventSource(`${API_BASE}${path}`, { withCredentials: true });
    source.onopen = () => {
      attempts = 0;
      mayRenew = true;
      onStatus?.(true);
    };
    source.onerror = () => {
      onStatus?.(false);
      if (closed || source.readyState !== EventSource.CLOSED) return; // the browser is retrying
      timer = setTimeout(async () => {
        // A refused renewal is not repeated: a used refresh token sent twice
        // signs the person out everywhere (see refreshSession).
        if (mayRenew) mayRenew = await renew().catch(() => true);
        connect();
      }, Math.min(2000 * 2 ** attempts++, 60_000));
    };
    for (const [name, handler] of Object.entries(events)) source.addEventListener(name, handler);
  };

  connect();
  return {
    close: () => {
      closed = true;
      clearTimeout(timer);
      source.close();
    },
  };
};
