import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw, Check, Copy, Moon } from 'lucide-react';
import { api, card, muted } from './blogMonitorShared.js';
import Bucket from './SiteChangeBuckets.jsx';
import { Page, startRefresh, refreshTonight, tonightNote, pageText } from './BlogTrafficPanel.jsx';
import { copyText, doneStyle } from './taskActions.jsx';

/**
 * Do by hand → Site changes: every website and blog change waiting on a
 * person, from the SEO, Ads, Outbound and Blog monitors, client by client:
 * what to do by hand first, then what needs an OK and what the bot can retry.
 * `focus` ({ client_id, bucket }) opens it on one client and bucket (Today).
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
        <div style={muted}>
          {p.refresh_url ? <>Approved. Download the new text in the Blog Monitor and paste it over <a href={p.refresh_url} target="_blank" rel="noopener noreferrer">the live post</a>.</> : 'Approved. Download it in the Blog Monitor and send it to the client.'}
        </div>
      </div>
      <button className="btn" style={doneStyle} disabled={busy} onClick={() => onSent(p)}><Check size={13} /> {p.refresh_url ? 'Done' : 'Sent'}</button>
    </div>
  );
}

export default function SiteChangesTab({ showToast, focus }) {
  const [clients, setClients] = useState(null);
  const [failed, setFailed] = useState(false);
  const [only, setOnly] = useState(() => String(focus?.client_id || ''));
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
      const d = await fn();
      showToast(d?.note || success, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      await load();
      setBusy(null);
    }
  };
  const handled = (page, value) => act(`post-${page.id}`, () => post(`/api/blog-runs/decay/${page.id}`, { handled: value }, 'PATCH'), 'Marked handled');
  const refresh = (page) => act(`post-${page.id}`, () => startRefresh(page).then(note => ({ note })));
  const tonight = (key, pages) => act(key, async () => {
    let byHand = 0;
    for (const p of pages) if ((await refreshTonight(p)).by_hand) byHand++;
    return { note: tonightNote(pages.length, byHand) };
  });
  const copyPosts = (c) => copyText(
    [`Blog posts to refresh — ${c.client_name} (${c.posts_losing_traffic.length})`, ...c.posts_losing_traffic.map((p, i) => pageText(p, i + 1))].join('\n\n'),
    showToast, `all ${c.posts_losing_traffic.length} posts`,
  );
  const sent = (p) => act(`send-${p.id}`, () => post(`/api/blog-runs/${p.id}/mark-sent`), 'Marked sent');

  const waiting = (clients || []).reduce((n, c) => n + c.waiting, 0);
  const total = (clients || []).reduce((n, c) => n + c.total, 0);
  const shown = (clients || []).filter(c => (only ? String(c.client_id) === only : c.total + c.waiting > 0));

  // The hand work starts open; the bot's lists open when Today points at one.
  const bucket = (c, key) => {
    const b = c.buckets.find(x => x.key === key);
    if (!b?.items.length) return null;
    const focused = focus?.bucket === key && String(focus.client_id || c.client_id) === String(c.client_id);
    return (
      <Bucket bucket={b} clientId={c.client_id} clientName={c.client_name} startOpen={key === 'by_hand' || focused}
        busy={busy} act={act} showToast={showToast} />
    );
  };

  return (
    <div>
      <div style={card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div style={{ flex: '1 1 320px', minWidth: 0 }}>
            <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, textTransform: 'uppercase' }}>Site changes</h3>
            <span style={muted}>Website and blog changes waiting on you, from the SEO, Ads, Outbound and Blog monitors. Work outside the website is in Manual tasks.</span>
            {clients && <div style={{ ...muted, marginTop: '4px', color: 'var(--text-primary)' }}>{total} to do by hand · {waiting} for your OK or a retry</div>}
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <select className="form-control" aria-label="Client" style={{ width: 'auto', minWidth: '180px', fontSize: '0.85rem', fontWeight: 600 }} value={only} onChange={e => setOnly(e.target.value)}>
              <option value="">All clients</option>
              {(clients || []).map(c => <option key={c.client_id} value={c.client_id}>{c.client_name} ({c.total + c.waiting})</option>)}
            </select>
            <button className="btn btn-secondary" onClick={load} title="Refresh"><RefreshCw size={14} /></button>
          </div>
        </div>
      </div>

      {!clients && <p style={muted}>{failed ? 'Could not load the list. Press Refresh to try again.' : 'Loading…'}</p>}
      {clients && total + waiting === 0 && !only && <div style={card}><p style={{ ...muted, margin: 0 }}>Nothing is waiting on you right now.</p></div>}
      {shown.map(c => (
        <div key={c.client_id} style={card}>
          <h3 style={{ margin: '0 0 8px', fontSize: '1rem', fontWeight: 800 }}>{c.client_name} ({c.total + c.waiting})</h3>
          {c.total + c.waiting === 0 && <p style={{ ...muted, margin: 0 }}>Nothing is waiting for this client.</p>}
          {bucket(c, 'by_hand')}
          {c.posts_losing_traffic.length > 0 && (
            <div style={section}>
              <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '8px' }}>
                <div style={{ flex: '1 1 320px', minWidth: 0 }}>
                  <h4 style={heading}>Blog posts to refresh ({c.posts_losing_traffic.length})</h4>
                  <div style={{ ...muted, marginTop: '4px' }}>Google shows or sends people to these less than before. Do tonight rewrites a post overnight for you to approve.</div>
                </div>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  {c.posts_losing_traffic.some(p => !p.refresh) && <button className="btn btn-secondary" disabled={busy !== null} onClick={() => tonight(`posts-${c.client_id}`, c.posts_losing_traffic.filter(p => !p.refresh))}><Moon size={13} /> Do all tonight</button>}
                  <button className="btn btn-secondary" onClick={() => copyPosts(c)} title="Copy every post in this list as text"><Copy size={13} /> Copy all</button>
                </div>
              </div>
              {c.posts_losing_traffic.map(p => <Page key={p.id} page={p} busy={busy !== null} onHandled={handled} onRefresh={refresh} onTonight={(x) => tonight(`post-${x.id}`, [x])} showToast={showToast} />)}
            </div>
          )}
          {c.posts_to_send.length > 0 && (
            <div style={section}>
              <h4 style={{ ...heading, marginBottom: '8px' }}>Blog posts to send or paste in ({c.posts_to_send.length})</h4>
              {c.posts_to_send.map(p => <PostToSend key={p.id} post={p} busy={busy !== null} onSent={sent} />)}
            </div>
          )}
          {bucket(c, 'needs_ok')}
          {bucket(c, 'retry')}
        </div>
      ))}
    </div>
  );
}
