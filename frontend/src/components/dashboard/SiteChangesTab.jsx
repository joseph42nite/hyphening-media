import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw, Check } from 'lucide-react';
import { api, card, muted } from './blogMonitorShared.js';
import { Bucket } from './SiteChangeBuckets.jsx';
import { Page } from './BlogTrafficPanel.jsx';
import { doneStyle } from './taskActions.jsx';

/**
 * Do by hand → Site changes: every website and blog change a person has to
 * make, from the SEO, Ads, Outbound and Blog monitors, client by client.
 * The same rows as those monitors show, so closing one here closes it there.
 * Work outside the website is on the Manual tasks page.
 * Server side: listByHand in src/services/siteChanges.js.
 */
const post = (path, body, method = 'POST') => api(path, { method, body: JSON.stringify(body || {}) });
const heading = { margin: 0, color: '#fb923c', fontWeight: 800, fontSize: '0.95rem' };
const section = { borderTop: '1px solid var(--border-color)', padding: '12px 0' };

function PostToSend({ post: p, busy, onSent }) {
  return (
    <div style={{ borderTop: '1px solid var(--border-color)', padding: '10px 0', display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'space-between' }}>
      <div style={{ flex: '1 1 320px', minWidth: 0 }}>
        <strong style={{ fontSize: '0.9rem', overflowWrap: 'anywhere' }}>{p.title}</strong>
        <div style={muted}>Approved. Download it in the Blog Monitor and send it to the client.</div>
      </div>
      <button className="btn" style={doneStyle} disabled={busy} onClick={() => onSent(p)}><Check size={13} /> Sent</button>
    </div>
  );
}

export default function SiteChangesTab({ showToast }) {
  const [clients, setClients] = useState(null);
  const [failed, setFailed] = useState(false);
  const [only, setOnly] = useState('');
  const [busy, setBusy] = useState(null);

  const load = useCallback(() => (
    api('/api/seo-night/site-changes/by-hand')
      .then(d => { setClients(d.clients); setFailed(false); })
      .catch(err => { setFailed(true); showToast(err.message, 'error'); })
  ), [showToast]);
  useEffect(() => { load(); }, [load]);

  const act = async (key, fn, success) => {
    setBusy(key);
    try {
      await fn();
      showToast(success, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      await load();
      setBusy(null);
    }
  };
  const handled = (page, value) => act(`post-${page.id}`, () => post(`/api/blog-runs/decay/${page.id}`, { handled: value }, 'PATCH'), 'Marked handled');
  const sent = (p) => act(`send-${p.id}`, () => post(`/api/blog-runs/${p.id}/mark-sent`), 'Marked sent');

  const total = (clients || []).reduce((n, c) => n + c.total, 0);
  const shown = (clients || []).filter(c => (only ? String(c.client_id) === only : c.total > 0));

  return (
    <div>
      <div style={card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div style={{ flex: '1 1 320px', minWidth: 0 }}>
            <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, textTransform: 'uppercase' }}>Site changes to do by hand{clients ? ` (${total})` : ''}</h3>
            <span style={muted}>Website and blog changes the night worker can't make, from the SEO, Ads, Outbound and Blog monitors. Mark one done here and it is done there too. Work outside the website is in Manual tasks.</span>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <select className="form-control" aria-label="Client" style={{ width: 'auto', minWidth: '180px', fontSize: '0.85rem', fontWeight: 600 }} value={only} onChange={e => setOnly(e.target.value)}>
              <option value="">All clients</option>
              {(clients || []).map(c => <option key={c.client_id} value={c.client_id}>{c.client_name} ({c.total})</option>)}
            </select>
            <button className="btn btn-secondary" onClick={load} title="Refresh"><RefreshCw size={14} /></button>
          </div>
        </div>
      </div>

      {!clients && <p style={muted}>{failed ? 'Could not load the list. Press Refresh to try again.' : 'Loading…'}</p>}
      {clients && total === 0 && !only && <div style={card}><p style={{ ...muted, margin: 0 }}>Nothing to do by hand right now.</p></div>}
      {shown.map(c => (
        <div key={c.client_id} style={card}>
          <h3 style={{ margin: '0 0 8px', fontSize: '1rem', fontWeight: 800 }}>{c.client_name} ({c.total})</h3>
          {c.total === 0 && <p style={{ ...muted, margin: '0 0 8px' }}>Nothing to do by hand for this client.</p>}
          {c.site.length > 0 && (
            <Bucket
              bucket={{ key: 'by_hand', label: 'Website changes', items: c.site }}
              clientId={c.client_id} clientName={c.client_name} startOpen
              busy={busy} act={act} showToast={showToast}
            />
          )}
          {c.posts_losing_traffic.length > 0 && (
            <div style={section}>
              <h4 style={heading}>Blog posts to refresh ({c.posts_losing_traffic.length})</h4>
              <div style={{ ...muted, margin: '4px 0 8px' }}>Google shows or sends people to these less than before.</div>
              {c.posts_losing_traffic.map(p => <Page key={p.id} page={p} busy={busy !== null} onHandled={handled} />)}
            </div>
          )}
          {c.posts_to_send.length > 0 && (
            <div style={section}>
              <h4 style={{ ...heading, marginBottom: '8px' }}>Blog posts to send to the client ({c.posts_to_send.length})</h4>
              {c.posts_to_send.map(p => <PostToSend key={p.id} post={p} busy={busy !== null} onSent={sent} />)}
            </div>
          )}
          {c.needs_ok + c.retry > 0 && (
            <div style={{ ...section, ...muted, paddingBottom: 0 }}>
              Also in the SEO Monitor: {[c.needs_ok && `${c.needs_ok} waiting for your OK`, c.retry && `${c.retry} the bot can retry`].filter(Boolean).join(', ')}.
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
