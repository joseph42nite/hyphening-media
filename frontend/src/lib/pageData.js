/**
 * Loads the article for a public page (`kind` is 'blog' or 'case-studies').
 *
 * On a direct visit the server has already put it in the HTML (pageDataScript
 * in src/services/publicContent.js), so no request is needed. In-app links
 * fetch it from the API.
 */
import { useCallback, useEffect, useState } from 'react';

const API_BASE = import.meta.env.VITE_API_URL || '';

function embeddedPayload(key) {
  const el = document.getElementById('page-data');
  if (!el) return null;
  try {
    const data = JSON.parse(el.textContent);
    return data.key === key ? data.payload : null;
  } catch {
    return null;
  }
}

/**
 * status is 'loading', 'ready', 'missing' (no such article) or 'error' (the
 * request failed). The URL never changes on a failure: redirecting to the
 * listing made Google treat the articles as redirects.
 */
export function usePageData(kind, slug) {
  const key = `${kind}/${slug}`;
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState(() => {
    const payload = embeddedPayload(key);
    return { key, status: payload ? 'ready' : 'loading', payload };
  });

  useEffect(() => {
    const embedded = embeddedPayload(key);
    if (embedded) {
      setState({ key, status: 'ready', payload: embedded });
      return undefined;
    }
    let cancelled = false;
    setState({ key, status: 'loading', payload: null });
    fetch(`${API_BASE}/api/${kind}/${encodeURIComponent(slug)}`)
      .then(async (res) => {
        if (res.status === 404) return { key, status: 'missing', payload: null };
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return { key, status: 'ready', payload: await res.json() };
      })
      .catch((err) => {
        console.error(`Failed to load ${key}:`, err);
        return { key, status: 'error', payload: null };
      })
      .then((next) => { if (!cancelled) setState(next); });
    return () => { cancelled = true; };
  }, [kind, slug, key, attempt]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  // After an in-app link the old article is still in state for one render.
  const current = state.key === key ? state : { status: 'loading', payload: null };
  return { status: current.status, payload: current.payload, retry };
}
