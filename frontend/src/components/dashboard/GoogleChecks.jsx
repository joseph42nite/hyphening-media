import React, { useState } from 'react';
import { ExternalLink, Search } from 'lucide-react';
import { api, muted } from './blogMonitorShared.js';

/**
 * The nightly Google check inside Manual tasks → Search Console & analytics: what it
 * found about the client's Search Console and GA4, its switch and the tasks it
 * closed, plus what it adds to a task (its last answer, the pages to ask about).
 * Server side: src/services/googleChecks.js.
 */
const COLOR = { ok: '#4ade80', error: 'var(--text-muted)', missing: 'var(--text-muted)' };
const box = { border: '1px solid var(--border-color)', borderRadius: '8px', padding: '10px 12px', margin: '4px 0 12px', fontSize: '0.8rem' };
const row = { display: 'flex', gap: '8px 14px', flexWrap: 'wrap', alignItems: 'center' };
const linkButton = { background: 'none', border: 0, padding: 0, color: 'inherit', textDecoration: 'underline', cursor: 'pointer', font: 'inherit' };
const day = (t) => new Date(`${t.replace(' ', 'T')}Z`).toLocaleDateString();
const post = (name, body) => api(`/api/manual-tasks/google-checks/${name}`, { method: 'POST', body: JSON.stringify(body) });

/** On a task: what the last check found, and the changed pages to open in Search Console. */
export function GoogleLine({ task }) {
  return (
    <>
      {task.checked && <div style={{ ...muted, marginTop: '4px', overflowWrap: 'anywhere' }}>Checked {day(task.checked.at)}: {task.checked.note}</div>}
      {task.pages?.map(p => (
        <div key={p.url} style={{ fontSize: '0.8rem', marginTop: '6px', overflowWrap: 'anywhere' }}>
          <a href={p.link || p.url} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>{p.url.replace(/^https?:\/\//, '')} <ExternalLink size={11} /></a>
          <span style={muted}> {p.reason}</span>
        </div>
      ))}
    </>
  );
}

export function GoogleChecksBar({ data, clientId, isAdmin, showToast, reload }) {
  const [busy, setBusy] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const { status, closed, asked, mode } = data;
  const body = { client_id: Number(clientId) };
  const act = async (fn, done) => {
    setBusy(true);
    try { showToast(done(await fn()), 'success'); } catch (err) { showToast(err.message, 'error'); } finally { setBusy(false); reload(); }
  };

  return (
    <div style={box}>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <strong>Google check{status ? ` · ${day(status.checked_at)}` : ''}</strong>
        {isAdmin && (
          <button className="btn btn-secondary" disabled={busy} onClick={() => act(() => post('run', body), r => `Checked: ${r.tasks_closed} task(s) closed, ${r.pages_to_ask} page(s) to ask Google about`)}>
            <Search size={13} /> {busy ? 'Checking…' : 'Check now'}
          </button>
        )}
      </div>
      {status ? (
        <div style={{ marginTop: '6px', overflowWrap: 'anywhere' }}>
          <div style={{ color: COLOR[status.gsc] || '#facc15' }}>{status.gsc_note}</div>
          <div style={{ color: COLOR[status.ga4] || '#facc15' }}>{status.ga4_note}</div>
        </div>
      ) : <div style={{ ...muted, marginTop: '6px' }}>Not checked yet.</div>}
      {asked > 0 && <div style={{ ...muted, marginTop: '6px' }}>Indexing requested for {asked} page{asked === 1 ? '' : 's'}, waiting for Google.</div>}
      {isAdmin && (
        <label style={{ display: 'flex', gap: '6px', alignItems: 'center', marginTop: '10px' }}>
          <input type="checkbox" checked={mode === 'auto'} disabled={busy}
            onChange={e => { const next = e.target.checked ? 'auto' : 'manual'; act(() => api('/api/automation/google_checks', { method: 'PUT', body: JSON.stringify({ mode: next }) }), () => (next === 'auto' ? 'Nightly Google checks are on' : 'Nightly Google checks are off')); }} />
          Check Google every night, across all clients, and close tasks that are clearly fixed
        </label>
      )}
      {closed.length > 0 && (
        <div style={{ marginTop: '8px' }}>
          <button type="button" style={linkButton} aria-expanded={showClosed} onClick={() => setShowClosed(!showClosed)}>{showClosed ? 'Hide' : 'Show'} {closed.length} closed by the Google check</button>
          {showClosed && closed.map(c => (
            <div key={c.id} style={{ ...row, borderTop: '1px solid var(--border-color)', padding: '6px 0', marginTop: '6px' }}>
              <span style={{ flex: '1 1 260px', overflowWrap: 'anywhere' }}><strong>{c.issue}</strong> <span style={muted}>{c.note} ({day(c.closed_at)})</span></span>
              {isAdmin && <button className="btn btn-secondary" disabled={busy} onClick={() => act(() => post('reopen', { ...body, id: c.id }), () => 'Reopened')}>Reopen</button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
