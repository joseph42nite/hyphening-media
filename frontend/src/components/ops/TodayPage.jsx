import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { authFetch } from '../../api.js';

/**
 * GET /api/today, reloaded every two minutes. The shell holds it so the
 * sidebar's Today badge and the page read the same numbers.
 */
export function useToday() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const reload = useCallback(async () => {
    try {
      const res = await authFetch('/api/today');
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Could not load today');
      setData(body);
      setError('');
    } catch (err) {
      setError(err.message);
    }
  }, []);
  useEffect(() => {
    reload();
    const t = setInterval(reload, 120000);
    return () => clearInterval(t);
  }, [reload]);
  return { data, error, reload };
}

const longDate = (iso) => {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
};

/**
 * What is waiting for the signed-in person today, one card per kind of work.
 * A card opens the page where that work is done; a row opens it on that
 * row's client and item.
 *
 *   today     the useToday() result
 *   onOpen    (pageId, go) => void   go: where on the page (src/services/today.js)
 *   pageName  (pageId) => label shown on the button
 */
export default function TodayPage({ auth, today, onOpen, pageName }) {
  const { data, error, reload } = today;
  const [busy, setBusy] = useState(false);
  const refresh = async () => { setBusy(true); await reload(); setBusy(false); };

  // "No transactions" on a bank statement row: those months are no longer asked for.
  const [marked, setMarked] = useState(null); // the last row marked, for Undo
  const [saving, setSaving] = useState(false);
  const [markError, setMarkError] = useState('');
  const setEmpty = async (row, undo) => {
    if (!undo && !window.confirm(`${row.label} had no transactions from ${row.detail}?\n\nToday will stop asking for this statement.`)) return;
    setSaving(true);
    setMarkError('');
    try {
      const res = await authFetch(`/api/accounts/statements/empty-months${undo ? '/undo' : ''}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(row.empty_months),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || 'Could not save that');
      setMarked(undo ? null : row);
      await reload();
    } catch (err) {
      setMarkError(err.message);
    }
    setSaving(false);
  };

  // The whole card: its one client when every row is the same one, else all of them.
  const cardGo = (s) => {
    const ids = new Set(s.items.map(it => it.go?.client_id));
    const only = s.more === 0 && ids.size === 1 && !ids.has(undefined) ? { client_id: [...ids][0] } : {};
    // Rows on different pages: the card opens its first row.
    const first = s.items[0]?.page ? s.items[0].go : {};
    return { ...s.go, ...only, ...first };
  };

  const firstName = (auth?.name || '').split(' ')[0];
  const head = (
    <div className="today-head">
      <div>
        <h1 className="today-title">Today</h1>
        <div className="today-sub">
          {longDate(data?.date)}
          {data && data.sections.length > 0 && (
            <> · {data.total ? `${data.total} thing${data.total === 1 ? '' : 's'} waiting` : 'nothing waiting'}</>
          )}
        </div>
      </div>
      <button type="button" className="btn btn-secondary today-refresh" onClick={refresh} disabled={busy}>
        <RefreshCw size={14} className={busy ? 'spin' : undefined} /> Refresh
      </button>
    </div>
  );

  if (!data) {
    return (
      <div>
        {head}
        <div className="today-empty">{error ? `Could not load today: ${error}` : 'Loading…'}</div>
      </div>
    );
  }

  if (data.sections.length === 0) {
    return (
      <div>
        {head}
        <div className="today-empty">
          <h2>Nothing to do here</h2>
          There is no daily work for this login.
        </div>
      </div>
    );
  }

  const open = data.sections.filter(s => s.count > 0);
  const clear = data.sections.filter(s => s.count === 0);

  return (
    <div>
      {head}
      {error && <div className="today-clear" style={{ color: 'var(--warning)', marginTop: 0, marginBottom: 12 }}>Showing the last load: {error}</div>}

      {markError && <div role="alert" className="today-clear" style={{ color: 'var(--danger)', marginTop: 0, marginBottom: 12 }}>{markError}</div>}
      {marked && (
        <div role="status" className="today-clear" style={{ marginTop: 0, marginBottom: 12 }}>
          {marked.label}: no transactions from {marked.detail}.{' '}
          <button type="button" className="today-row-action" onClick={() => setEmpty(marked, true)} disabled={saving}>Undo</button>
        </div>
      )}

      {open.length === 0 ? (
        <div className="today-empty">
          <h2>All clear{firstName ? `, ${firstName}` : ''}</h2>
          Nothing is waiting for you today.
        </div>
      ) : (
        <div className="today-grid">
          {open.map(s => (
            <section key={s.key} className="today-card" data-tone={s.tone} aria-label={s.title}
              onClick={(e) => { if (!e.target.closest('button')) onOpen(s.page, cardGo(s)); }}>
              <div className="today-card-head">
                <h2 className="today-card-title">{s.title}</h2>
                <span className="today-count">{s.count}</span>
              </div>
              {s.items.length > 0 && (
                <ul className="today-rows">
                  {s.items.map(it => (
                    <li key={it.id} className="today-row">
                      <div className="today-row-main">
                        <button type="button" className="today-row-open" onClick={() => onOpen(it.page || s.page, { ...s.go, ...it.go })}>
                          <span className="today-row-label" title={it.label}>{it.label}</span>
                          {it.detail && <span className="today-row-detail" title={it.detail}>{it.detail}</span>}
                        </button>
                        {it.empty_months && (
                          <button type="button" className="today-row-action" onClick={() => setEmpty(it, false)} disabled={saving}
                            aria-label={`No transactions: ${it.label}, ${it.detail}`}>
                            No transactions
                          </button>
                        )}
                      </div>
                      {it.when && <span className="today-row-when">{it.when}</span>}
                    </li>
                  ))}
                </ul>
              )}
              {s.more > 0 && s.items.length > 0 && (
                <div className="today-more">and {s.more} more</div>
              )}
              <button type="button" className="today-open" onClick={() => onOpen(s.page, cardGo(s))}>
                Open {pageName(s.page)} →
              </button>
            </section>
          ))}
        </div>
      )}

      {clear.length > 0 && (
        <div className="today-clear">
          <strong>Clear:</strong> {clear.map(s => s.title).join(' · ')}
        </div>
      )}
    </div>
  );
}
