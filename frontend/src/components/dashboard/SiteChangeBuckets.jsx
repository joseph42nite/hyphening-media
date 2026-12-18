import React, { useState, useEffect, useCallback } from 'react';
import { Check, X, ExternalLink, Moon, MessageSquare, ChevronDown, ChevronRight, RefreshCw, Copy } from 'lucide-react';
import { api, card, muted, label } from './blogMonitorShared.js';
import FixNoteBox from './FixNoteBox.jsx';

/**
 * Site changes waiting on a person, for the SEO Monitor's selected client, in
 * three buckets: Needs your OK, Bot can retry (Fix tonight sends it back to
 * the night worker) and You do by hand (the file is off-limits to the bot, or
 * it needs facts the code doesn't have). SEO and ads findings together.
 * Server side: src/services/siteChanges.js, /api/seo-night/site-changes.
 */
const PRIORITY_COLOR = { Critical: '#f87171', High: '#fb923c', Medium: '#facc15', Low: 'var(--text-muted)' };
const BUCKET_COLOR = { needs_ok: '#facc15', retry: '#60a5fa', by_hand: '#fb923c' };
const BUCKET_HINT = {
  needs_ok: "Changes the night worker won't make without your OK. Fix tonight lets it.",
  retry: 'The bot made these but the build broke, a review rule caught a slip (a title too long, a claim word), or the deploy failed. Fix tonight tries again; add a note to steer it.',
  by_hand: "The bot can't do these: the file is off-limits to it, it needs facts that aren't in the code, or the night review wants a person to confirm what it says. Each says why. Make the change, then mark it done.",
};
const doneStyle = { border: '1px solid rgba(34, 197, 94, 0.4)', background: 'rgba(34, 197, 94, 0.2)', color: '#4ade80', fontWeight: 700 };
const notDoingStyle = { border: '1px solid rgba(239, 68, 68, 0.4)', background: 'rgba(239, 68, 68, 0.18)', color: '#f87171', fontWeight: 700 };
const inputStyle = { padding: '4px 8px', border: '1px solid rgba(223, 231, 224, 0.18)', borderRadius: '6px', fontSize: '0.75rem', background: 'rgba(5, 7, 10, 0.85)', color: 'var(--text-primary)', width: '180px' };
const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });

/** A by-hand item as plain text, ready to paste into a ticket, a chat or a coding session. */
function itemText(item, n) {
  return [
    `${n ? `${n}. ` : ''}[${item.priority}${item.fleet === 'ads' ? ' · Ads' : ''}] ${item.issue}`,
    item.page_url && `Page: ${item.page_url}`,
    item.campaign && `Campaign: ${item.campaign}`,
    `What to change: ${item.steps}`,
    item.why && `Why the bot couldn't: ${item.why}`,
    `(Finding ${item.key}, from the ${item.card} audit)`,
  ].filter(Boolean).join('\n');
}

async function copyText(text, showToast, what) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // Clipboard API blocked (e.g. not https): fall back to a hidden textarea.
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (!ok) return showToast('Could not copy: your browser blocked the clipboard', 'error');
  }
  showToast(`Copied ${what}`, 'success');
}

/** "Not doing" with its reason box, for an item or a whole bucket. */
function SkipButton({ label: text, disabled, onSkip }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  if (!open) return <button className="btn" style={notDoingStyle} disabled={disabled} onClick={() => setOpen(true)}><X size={13} /> {text}</button>;
  const save = () => { if (reason.trim()) { onSkip(reason.trim()); setOpen(false); setReason(''); } };
  return (
    <span style={{ display: 'inline-flex', gap: '6px', flexWrap: 'wrap' }}>
      <input autoFocus value={reason} onChange={e => setReason(e.target.value)} placeholder="Why not?" style={inputStyle}
        onKeyDown={e => { if (e.key === 'Enter') save(); if (e.key === 'Escape') setOpen(false); }} />
      <button className="btn btn-secondary" disabled={disabled || !reason.trim()} onClick={save}>Save</button>
      <button className="btn btn-secondary" onClick={() => setOpen(false)}>Cancel</button>
    </span>
  );
}

function Item({ item, busy, act, showToast }) {
  const [noting, setNoting] = useState(false);
  const disabled = busy === item.key;
  const canFixTonight = item.bucket !== 'by_hand';
  const fixTonight = (note) => act(item.key, () => post(`/api/seo-night/recommendations/${item.key}/fix-tonight`, { note: note || null }),
    note ? 'The night worker will make this change tonight, with your note' : 'The night worker will make this change tonight');

  return (
    <div style={{ borderTop: '1px solid var(--border-color)', padding: '10px 0', display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'space-between' }}>
      <div style={{ flex: '1 1 380px', minWidth: 0 }}>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'baseline', flexWrap: 'wrap' }}>
          <span style={{ ...label, color: PRIORITY_COLOR[item.priority] }}>{item.priority}</span>
          {item.fleet === 'ads' && <span style={{ ...label, color: '#60a5fa' }}>Ads</span>}
          <strong style={{ fontSize: '0.9rem', overflowWrap: 'anywhere' }}>{item.issue}</strong>
        </div>
        <div style={{ fontSize: '0.85rem', marginTop: '4px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.steps}</div>
        {item.why && <div style={{ fontSize: '0.8rem', marginTop: '4px', color: BUCKET_COLOR[item.bucket], overflowWrap: 'anywhere' }}>{item.why}</div>}
        <div style={{ ...muted, marginTop: '4px', display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <span>From {item.card} · {new Date(item.created_at.replace(' ', 'T') + 'Z').toLocaleDateString()}</span>
          {item.page_url && (
            <a href={item.page_url} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>
              {item.page_url.replace(/^https?:\/\//, '')} <ExternalLink size={11} />
            </a>
          )}
          {item.campaign && <span>Campaign: {item.campaign}</span>}
        </div>
      </div>
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'flex-start', flex: '0 0 auto' }}>
        {canFixTonight && (
          <>
            <button className="btn btn-secondary" disabled={disabled || noting} onClick={() => fixTonight(null)} title="Let the night worker make this change tonight"><Moon size={13} /> Fix tonight</button>
            <button className="btn btn-secondary" disabled={disabled || noting} onClick={() => setNoting(true)} title="Fix tonight, with a note on how to do it"><MessageSquare size={13} /> Add note</button>
          </>
        )}
        {item.bucket === 'by_hand' && (
          <button className="btn btn-secondary" onClick={() => copyText(itemText(item), showToast, 'the task')} title="Copy this task as text"><Copy size={13} /> Copy</button>
        )}
        <button className="btn" style={doneStyle} disabled={disabled} onClick={() => act(item.key, () => post(`/api/seo-night/site-changes/${item.key}/done`), 'Marked done')}><Check size={13} /> Done</button>
        <SkipButton label="Not doing" disabled={disabled} onSkip={(reason) => act(item.key, () => post(`/api/seo-night/site-changes/${item.key}/skip`, { reason }), 'Marked not doing')} />
      </div>
      {noting && (
        <FixNoteBox disabled={disabled} onConfirm={(note) => { setNoting(false); fixTonight(note); }} onCancel={() => setNoting(false)} />
      )}
    </div>
  );
}

function Bucket({ bucket, clientId, clientName, busy, act, showToast }) {
  const [open, setOpen] = useState(false);
  const n = bucket.items.length;
  const key = `${bucket.key}-${clientId}`;
  const disabled = busy === key;
  const counts = ['Critical', 'High', 'Medium', 'Low'].map(p => [p, bucket.items.filter(i => i.priority === p).length]).filter(([, c]) => c);
  const doneAll = () => {
    if (window.confirm(`Mark all ${n} as done? Only do this once every change is live on the site.`)) {
      act(key, () => post(`/api/seo-night/site-changes/${key}/done`), `Marked ${n} done`);
    }
  };
  const copyAll = () => copyText(
    [`Site changes to do by hand${clientName ? ` — ${clientName}` : ''} (${n})`, ...bucket.items.map((i, x) => itemText(i, x + 1))].join('\n\n'),
    showToast, `all ${n} tasks`,
  );
  const retryAll = () => act(key, () => post('/api/seo-night/site-changes/retry-all', { client_id: Number(clientId) }), `The night worker will retry ${n} tonight`);

  return (
    <div style={{ borderTop: '1px solid var(--border-color)', padding: '12px 0' }}>
      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div style={{ flex: '1 1 380px', minWidth: 0 }}>
          <button onClick={() => setOpen(o => !o)} disabled={!n}
            style={{ background: 'none', border: 'none', padding: 0, cursor: n ? 'pointer' : 'default', color: BUCKET_COLOR[bucket.key], fontWeight: 800, fontSize: '0.95rem', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            {n ? (open ? <ChevronDown size={15} /> : <ChevronRight size={15} />) : null}
            {bucket.label} ({n})
          </button>
          <div style={{ ...muted, marginTop: '4px' }}>{BUCKET_HINT[bucket.key]}</div>
          {n > 0 && <div style={{ ...muted, marginTop: '2px' }}>{counts.map(([p, c]) => `${c} ${p}`).join(' · ')}</div>}
        </div>
        {n > 0 && (
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {bucket.key === 'retry' && <button className="btn btn-secondary" disabled={disabled} onClick={retryAll}><Moon size={13} /> Retry all tonight</button>}
            {bucket.key === 'by_hand' && <button className="btn btn-secondary" onClick={copyAll} title="Copy every task in this bucket as text"><Copy size={13} /> Copy all</button>}
            {bucket.key === 'by_hand' && <button className="btn" style={doneStyle} disabled={disabled} onClick={doneAll}><Check size={13} /> Done – all</button>}
            <SkipButton label="Not doing any" disabled={disabled} onSkip={(reason) => act(key, () => post(`/api/seo-night/site-changes/${key}/skip`, { reason }), `Marked ${n} not doing`)} />
          </div>
        )}
      </div>
      {open && n > 0 && (
        <div style={{ marginTop: '8px', paddingLeft: '14px', borderLeft: `2px solid ${BUCKET_COLOR[bucket.key]}55` }}>
          {bucket.items.map(i => <Item key={i.key} item={i} busy={busy} act={act} showToast={showToast} />)}
        </div>
      )}
    </div>
  );
}

export default function SiteChangeBuckets({ showToast, clientId, clientName, onChange }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(null);

  const load = useCallback(() => {
    if (!clientId) return;
    api(`/api/seo-night/site-changes?client_id=${clientId}`).then(setData).catch(err => showToast(err.message, 'error'));
  }, [clientId, showToast]);
  useEffect(() => { setData(null); load(); }, [load]);

  const act = async (key, fn, success) => {
    setBusy(key);
    try {
      await fn();
      showToast(success, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusy(null);
      load();
      onChange?.();
    }
  };

  if (!clientId) return null;
  return (
    <div style={card}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', alignItems: 'flex-start' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, textTransform: 'uppercase' }}>Site changes{clientName ? ` — ${clientName}` : ''}</h3>
          <span style={muted}>Night fixes that need you, from the SEO and ads audits.</span>
        </div>
        <button className="btn btn-secondary" onClick={load} title="Refresh"><RefreshCw size={14} /></button>
      </div>
      {!data && <p style={muted}>Loading…</p>}
      {data && data.total === 0 && <p style={{ ...muted, marginBottom: 0 }}>Nothing waiting. Night fixes that need you show up here.</p>}
      {data && data.total > 0 && data.buckets.map(b => <Bucket key={b.key} bucket={b} clientId={clientId} clientName={clientName} busy={busy} act={act} showToast={showToast} />)}
    </div>
  );
}
