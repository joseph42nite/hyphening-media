import React, { useState, useEffect, useCallback, useRef } from 'react';
import { RefreshCw, PenLine, Lightbulb, X, RotateCcw } from 'lucide-react';
import OutboundRunRow from './OutboundRunRow.jsx';
import GapReplies from './GapReplies.jsx';
import { api, card, muted } from './blogMonitorShared.js';

/**
 * Gaps: what people ask in public that this client already solves, or could.
 * Filled by the "Find gaps" run (only when someone presses Run). Each one can
 * become a blog topic, be saved as an idea or be dismissed, or be answered
 * where it was asked (GapReplies.jsx).
 * Server side: src/services/audienceGaps.js, /api/clients/:id/gaps.
 */
const GROUPS = [
  { key: 'solved', title: 'We already solve this', color: '#4ade80', note: 'Say it louder: people ask, and the offer already answers it.' },
  { key: 'could_solve', title: 'We could solve this', color: '#facc15', note: 'Not offered today. Ideas for the business, not something to claim.' },
];
const heading = { margin: 0, fontSize: '1rem', fontWeight: 800 };
const line = { borderTop: '1px solid var(--border-color)', padding: '12px 0', display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'space-between' };
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return 'link'; } };
const Out = ({ url, children }) => <a href={url} target="_blank" rel="noopener noreferrer">{children || host(url)}</a>;

function Gap({ gap, busy, blogOn, onDecide, replies, setup, base, act }) {
  const closed = gap.status !== 'open';
  const button = (status, icon, text, kind = 'btn-secondary') => (
    <button className={`btn ${kind}`} style={{ fontSize: '0.8rem', padding: '6px 12px' }} disabled={busy} onClick={() => onDecide(gap, status)}>{icon} {text}</button>
  );
  return (
    <div style={line}>
      <div style={{ flex: '1 1 340px', minWidth: 0, overflowWrap: 'anywhere' }}>
        <strong style={{ fontSize: '0.95rem' }}>{gap.question}</strong>
        <div style={muted}>Asked on {gap.urls.map((u, i) => <React.Fragment key={u}>{i > 0 && ', '}<Out url={u} /></React.Fragment>)}</div>
        {gap.why && <div style={{ fontSize: '0.85rem', marginTop: '6px' }}>{gap.why}</div>}
        {gap.proof && <div style={{ fontSize: '0.85rem', marginTop: '6px' }}><strong>What we offer:</strong> {gap.proof} {gap.proof_url && <>(<Out url={gap.proof_url} />)</>}</div>}
        {gap.angle && <div style={{ fontSize: '0.85rem', marginTop: '6px' }}><strong>{gap.verdict === 'solved' ? 'How to say it:' : 'Idea:'}</strong> {gap.angle}</div>}
      </div>
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
        {gap.status === 'post' ? <span style={muted}>Added to Blog topics</span> : (
          <>
            {blogOn && gap.verdict !== 'not_for_us' && gap.status !== 'dismissed' && button('post', <PenLine size={13} />, 'Write a post', gap.verdict === 'solved' ? 'btn-primary' : 'btn-secondary')}
            {gap.status === 'open' && gap.verdict !== 'not_for_us' && button('saved', <Lightbulb size={13} />, 'Save idea', gap.verdict === 'solved' && blogOn ? 'btn-secondary' : 'btn-primary')}
            {gap.status === 'open' && gap.verdict !== 'not_for_us' && button('dismissed', <X size={13} />, 'Dismiss')}
            {closed && button('open', <RotateCcw size={13} />, 'Put back')}
          </>
        )}
      </div>
      {gap.verdict !== 'not_for_us' && (replies.length > 0 || (gap.status !== 'dismissed' && !setup.unavailable)) && (
        <GapReplies gap={gap} replies={replies} setup={setup} base={base} busy={busy} act={act} />
      )}
    </div>
  );
}

export default function GapsTab({ clients, showToast }) {
  const [clientId, setClientId] = useState(() => { try { return localStorage.getItem('gaps_client') || ''; } catch { return ''; } });
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(null);
  const base = `/api/clients/${clientId}`;

  useEffect(() => {
    if (clients.length && !clients.some(c => String(c.id) === String(clientId))) setClientId(String(clients[0].id));
  }, [clients, clientId]);

  // An answer for a client no longer selected is dropped.
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!clientId) return;
    const mine = ++seq.current;
    try {
      const d = await api(`${base}/gaps`);
      if (mine === seq.current) { setData(d); setError(null); }
    } catch (err) { if (mine === seq.current) setError(err.message); }
  }, [base, clientId]);
  useEffect(() => { setData(null); load(); }, [load]);

  const live = !!data?.card?.live_run || !!data?.replies.some(r => ['queued', 'drafting'].includes(r.status));
  useEffect(() => {
    if (!live) return undefined;
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [live, load]);

  const act = async (key, fn, ok) => {
    setBusy(key);
    try {
      const d = await fn();
      showToast(typeof ok === 'function' ? ok(d) : ok, 'success');
      return true;
    } catch (err) { showToast(err.message, 'error'); return false; } finally { await load(); setBusy(null); }
  };
  const pick = (id) => { setClientId(id); try { localStorage.setItem('gaps_client', id); } catch { /* storage off */ } };
  const run = (c) => act(c.key, () => api(`${base}/growth/run/${c.key}`, { method: 'POST' }), (d) => (d.starts === 'now' ? 'The Mac is looking now, about 10 to 20 minutes' : 'Queued: it starts when the Mac connects'));
  const cancel = (r) => act('cancel', () => api(`${base}/growth/runs/${r.id}/cancel`, { method: 'POST' }), 'Cancelled');
  const DONE = { post: 'Added to Blog topics', saved: 'Idea saved', dismissed: 'Dismissed', open: 'Put back' };
  const decide = (gap, status) => act(`g${gap.id}`, () => api(`${base}/gaps/${gap.id}`, { method: 'PATCH', body: JSON.stringify({ status }) }), DONE[status]);

  const gaps = data?.gaps || [];
  const open = gaps.filter(g => g.status === 'open');
  const setup = data?.reply_setup;
  const list = (items) => items.map(g => (
    <Gap key={g.id} gap={g} busy={busy !== null} blogOn={data.blog_enabled} onDecide={decide}
      replies={data.replies.filter(r => r.gap_id === g.id)} setup={setup} base={base} act={act} />
  ));
  const folded = [
    ['Saved ideas', gaps.filter(g => g.status === 'saved'), true],
    ['Turned into posts', gaps.filter(g => g.status === 'post')],
    ['Dismissed', gaps.filter(g => g.status === 'dismissed')],
    ['Not for us', open.filter(g => g.verdict === 'not_for_us')],
  ].filter(([, items]) => items.length);

  return (
    <div>
      <div style={card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div style={{ flex: '1 1 320px', minWidth: 0 }}>
            <h3 style={{ ...heading, textTransform: 'uppercase' }}>Gaps</h3>
            <span style={muted}>Questions people ask online, checked against what the client offers.</span>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <select className="form-control" aria-label="Client" style={{ width: 'auto', minWidth: '180px', fontSize: '0.85rem', fontWeight: 600 }} value={clientId} onChange={e => pick(e.target.value)}>
              {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <button className="btn btn-secondary" onClick={load} title="Refresh" aria-label="Refresh"><RefreshCw size={14} /></button>
          </div>
        </div>
        {data && <div style={{ marginTop: '12px' }}><OutboundRunRow c={data.card} onRun={run} onCancel={cancel} busy={busy} isAdmin showToast={showToast} /></div>}
        {data && !data.blog_enabled && <p style={{ ...muted, margin: '8px 0 0' }}>Blog is off for this client, so gaps can be saved as ideas but not sent to the blog.</p>}
        {gaps.length > 0 && setup.unavailable && <p style={{ ...muted, margin: '8px 0 0' }}>Replies are off for this client: {setup.unavailable}</p>}
        {gaps.length > 0 && setup.missing.length > 0 && <p style={{ ...muted, margin: '8px 0 0' }}>To draft replies, add: {setup.missing.map(m => `${m.label} (${m.where})`).join('; ')}</p>}
        {setup?.posted_this_week > 0 && (
          <p style={{ ...muted, margin: '8px 0 0' }}>{setup.posted_this_week} {setup.posted_this_week === 1 ? 'reply' : 'replies'} posted in the last 7 days.{setup.posted_this_week >= setup.weekly_limit ? ' That is enough for one week: more can look like spam and get the account blocked.' : ''}</p>
        )}
      </div>

      {error && <div style={card}><p style={{ margin: 0, color: '#f87171' }}>Could not load the gaps: {error}</p></div>}
      {!data && !error && <p style={muted}>Loading…</p>}
      {data && !gaps.length && !live && data.card.ready && <div style={card}><p style={{ ...muted, margin: 0 }}>No gaps yet. Press Run to look for some.</p></div>}
      {data && GROUPS.map(g => {
        const items = open.filter(x => x.verdict === g.key);
        return items.length > 0 && (
          <div key={g.key} style={card}>
            <h3 style={{ ...heading, color: g.color }}>{g.title} ({items.length})</h3>
            <div style={{ ...muted, margin: '2px 0 8px' }}>{g.note}</div>
            {list(items)}
          </div>
        );
      })}
      {data && folded.map(([title, items, startOpen]) => (
        <details key={title} open={startOpen} style={card}>
          <summary style={{ cursor: 'pointer', fontWeight: 700 }}>{title} ({items.length})</summary>
          {list(items)}
        </details>
      ))}
    </div>
  );
}
