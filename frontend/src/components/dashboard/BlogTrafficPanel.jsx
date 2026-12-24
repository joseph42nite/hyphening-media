import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw, CheckCircle, RotateCcw, Sparkles, Moon, Copy } from 'lucide-react';
import { api, card, muted, label } from './blogMonitorShared.js';
import { copyText } from './taskActions.jsx';

const SEVERITY = {
  critical: { text: 'Big drop', color: '#f87171' },
  high: { text: 'Falling', color: '#fb923c' },
  warning: { text: 'Slipping', color: '#facc15' },
};
const num = (n) => Number(n || 0).toLocaleString('en-IN');
const when = (ts) => new Date(`${ts.replace(' ', 'T')}Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
// A page address can hold a broken escape, which decodeURI refuses.
const readable = (path) => { try { return decodeURI(path); } catch { return path; } };
const pair = (n) => `${num(n[0])} → ${num(n[1])}`;

const REFRESH = { queued: 'Refresh waiting for the Mac', running: 'Being refreshed now', client_review: 'Refresh is with the client', ready: 'Refresh ready to approve in the Blog Monitor', approved: 'Refresh approved' };

/** Rewrite the post; it waits for approval. Shared with the Site changes page. */
export async function startRefresh(page) {
  const d = await api(`/api/blog-runs/decay/${page.id}/refresh`, { method: 'POST' });
  return `${d.connector_online ? 'The Mac is refreshing it now' : 'It starts when the Mac connects'}. ${d.by_hand ? 'This site does not let us change that post, so you paste in the new text.' : 'Nothing goes live until you approve it.'}`;
}

/** Hold the rewrite for the 01:00 blog run, with the night's other work. */
export const refreshTonight = (page) => api(`/api/blog-runs/decay/${page.id}/refresh`, { method: 'POST', body: JSON.stringify({ tonight: true }) });
export const tonightNote = (n, byHand) => `${n === 1 ? 'The post' : `${n} posts`} will be rewritten tonight, ready to approve in the morning.${byHand ? ` ${byHand === n ? 'This site does' : 'Some sites do'} not let us change ${n === 1 ? 'that post' : 'these posts'}, so you paste in the new text.` : ''}`;

/** A post to refresh as plain text, ready to paste into a ticket, a chat or a coding session. */
export function pageText(page, n) {
  return [
    `${n ? `${n}. ` : ''}[${SEVERITY[page.severity].text} ${page.drop_pct}%] ${page.url}`,
    ...Object.entries(page.numbers).map(([days, x]) => `${days} days: clicks ${pair(x.clicks)}, views ${pair(x.views)} (before → now)`),
    page.suggestion && `What to do: ${page.suggestion}`,
    'Keep the same address.',
  ].filter(Boolean).join('\n');
}

export function Page({ page, busy, onHandled, onRefresh, onTonight, showToast }) {
  const sev = SEVERITY[page.severity];
  const done = page.status === 'handled';
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '12px', flexWrap: 'wrap', padding: '10px 0', borderTop: '1px solid var(--border-color)', opacity: done ? 0.6 : 1 }}>
      <div style={{ minWidth: 0, flex: '1 1 320px' }}>
        <span style={{ ...label, color: sev.color }}>{sev.text} {page.drop_pct}%</span>
        <div style={{ margin: '2px 0' }}>
          <a href={page.url} target="_blank" rel="noopener noreferrer" style={{ color: 'var(--text-primary)', overflowWrap: 'anywhere' }}>{readable(page.path)}</a>
        </div>
        {Object.entries(page.numbers).map(([days, n]) => (
          <div key={days} style={muted}>{days} days: clicks {pair(n.clicks)} · views {pair(n.views)}</div>
        ))}
        <div style={{ fontSize: '0.85rem', marginTop: '4px' }}>{page.suggestion}</div>
        {page.refresh && <div style={{ fontSize: '0.8rem', color: '#a5b4fc' }}>{page.refresh.tonight ? 'Will be rewritten tonight' : REFRESH[page.refresh.status]}</div>}
      </div>
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
      {!done && !page.refresh && <button className="btn btn-primary" disabled={busy} onClick={() => onRefresh(page)}><Sparkles size={14} /> Refresh post</button>}
      {!done && !page.refresh && <button className="btn btn-secondary" disabled={busy} onClick={() => onTonight(page)} title="Rewrite it in tonight's run"><Moon size={14} /> Do tonight</button>}
      {!done && <button className="btn btn-secondary" onClick={() => copyText(pageText(page), showToast, 'the post')} title="Copy this as text"><Copy size={14} /> Copy</button>}
      <button className="btn btn-secondary" disabled={busy} onClick={() => onHandled(page, !done)}>
        {done ? <><RotateCcw size={14} /> Put back</> : <><CheckCircle size={14} /> Handled</>}
      </button>
      </div>
    </div>
  );
}

/** Blog pages whose Google Search numbers fell. Checked on the 5th of each month, or with Check now. */
export default function BlogTrafficPanel({ clientId, showToast }) {
  const [clients, setClients] = useState(null);
  const [busy, setBusy] = useState(null);

  const load = useCallback(() => (
    api('/api/blog-runs/decay').then(d => setClients(d.clients || [])).catch(err => { setClients([]); showToast(err.message, 'error'); })
  ), [showToast]);
  useEffect(() => { load(); }, [load]);

  const act = async (key, fn) => {
    setBusy(key);
    try { showToast(await fn(), 'success'); } catch (err) { showToast(err.message, 'error'); } finally { await load(); setBusy(null); }
  };
  const check = () => act('check', async () => {
    const { results } = await api('/api/blog-runs/decay/check', { method: 'POST', body: JSON.stringify(clientId == null ? {} : { client_id: clientId }) });
    const failed = results.filter(r => r.error);
    if (failed.length) throw new Error(`${failed[0].client_name}: ${failed[0].error}`);
    const flagged = results.reduce((t, r) => t + r.flagged, 0);
    return flagged ? `Checked: ${flagged} losing traffic` : 'Checked: nothing is losing traffic';
  });
  const handled = (page, value) => act(page.id, async () => {
    await api(`/api/blog-runs/decay/${page.id}`, { method: 'PATCH', body: JSON.stringify({ handled: value }) });
    return value ? 'Marked handled' : 'Back on the list';
  });

  const refresh = (page) => act(page.id, () => startRefresh(page));

  const tonight = (page) => act(page.id, () => refreshTonight(page).then(d => tonightNote(1, d.by_hand ? 1 : 0)));

  const shown = (clients || []).filter(c => clientId == null || c.client_id === clientId);
  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginBottom: '12px' }}>
        <span style={{ ...muted, flex: '1 1 300px' }}>Blog posts found less in Google than the 28 or 90 days before. Checked on the 5th of each month. "Views" is how often Google showed the post. Refresh post writes a new version now, Do tonight writes it overnight; either way you approve it.</span>
        <button className="btn btn-primary" disabled={busy !== null || !shown.length} onClick={check}><RefreshCw size={14} /> {busy === 'check' ? 'Checking…' : 'Check now'}</button>
      </div>
      {clients === null && <p style={muted}>Loading…</p>}
      {clients !== null && !shown.length && <div style={card}><p style={{ ...muted, margin: 0 }}>{clientId == null ? 'No client has Blog on.' : 'Blog is off for this client.'}</p></div>}
      {shown.map(c => {
        const open = c.pages.filter(p => p.status === 'open');
        const done = c.pages.filter(p => p.status === 'handled');
        const t = c.totals?.['28'];
        return (
          <div key={c.client_id} style={card}>
            <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800 }}>{c.client_name}{open.length > 0 && ` (${open.length})`}</h3>
            <div style={muted}>
              {c.checked_at ? `Checked ${when(c.checked_at)}` : 'Not checked yet'}
              {t && ` · all posts, 28 days: clicks ${pair(t.clicks)} · views ${pair(t.views)}`}
            </div>
            {c.error && <p style={{ color: '#f87171', fontSize: '0.85rem', margin: '8px 0 0' }}>The last check failed: {c.error}</p>}
            {c.checked_at && !c.error && !open.length && <p style={{ margin: '10px 0 0', fontSize: '0.9rem' }}>Nothing is losing traffic.</p>}
            <div style={{ marginTop: open.length ? '10px' : 0 }}>{open.map(p => <Page key={p.id} page={p} busy={busy !== null} onHandled={handled} onRefresh={refresh} onTonight={tonight} showToast={showToast} />)}</div>
            {done.length > 0 && (
              <details style={{ marginTop: '10px' }}>
                <summary style={muted}>Handled ({done.length})</summary>
                {done.map(p => <Page key={p.id} page={p} busy={busy !== null} onHandled={handled} onRefresh={refresh} onTonight={tonight} showToast={showToast} />)}
              </details>
            )}
          </div>
        );
      })}
    </>
  );
}
