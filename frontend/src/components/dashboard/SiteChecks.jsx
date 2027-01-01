import React, { useState } from 'react';
import { ExternalLink, Search } from 'lucide-react';
import { api, muted, label } from './blogMonitorShared.js';

/**
 * The night check of directory and placement sites, inside Manual tasks →
 * Backlinks & off-site: a bar with the counts, the filter and the
 * buttons of admins and the directory lead, a line on each checked task, and the skips already closed.
 * Server side: src/services/siteChecks.js.
 */
const VERDICT = {
  keep: { text: 'Worth doing', color: '#4ade80' },
  skip: { text: 'Suggested skip', color: '#f87171' },
  unsure: { text: 'Your call', color: '#facc15' },
};
const COST = { free: 'Free', paid: 'Paid' };
const box = { border: '1px solid var(--border-color)', borderRadius: '8px', padding: '10px 12px', margin: '4px 0 12px', fontSize: '0.8rem' };
const row = { display: 'flex', gap: '8px 14px', flexWrap: 'wrap', alignItems: 'center' };
const linkButton = { background: 'none', border: 0, padding: 0, color: 'inherit', textDecoration: 'underline', cursor: 'pointer', font: 'inherit' };

/** The site a gap task is about, or null for any other task. */
export const siteOf = (task) => (task.group?.startsWith('gap:') ? task.group.slice(4) : null);

/** keep, skip, unsure or waiting: a person's decision wins over the suggestion. */
export function siteState(check) {
  if (!check || check.status !== 'done') return 'waiting';
  return check.decision === 'keep' ? 'keep' : check.verdict;
}

const post = (name, body) => api(`/api/manual-tasks/site-checks/${name}`, { method: 'POST', body: JSON.stringify(body) });

export function SiteLine({ check, canKeep, onKeep }) {
  if (!check) return null;
  if (check.status === 'failed') return <div style={{ ...muted, marginTop: '4px' }}>Site check didn't work: {check.error}</div>;
  if (check.status !== 'done') return <div style={{ ...muted, marginTop: '4px' }}>Waiting for its site check</div>;
  const v = VERDICT[siteState(check)];
  return (
    <div style={{ fontSize: '0.8rem', marginTop: '6px', display: 'flex', gap: '4px 10px', flexWrap: 'wrap', alignItems: 'baseline' }}>
      <span style={{ ...label, color: v.color }}>{check.decision === 'keep' ? 'Kept' : v.text}</span>
      <span style={{ overflowWrap: 'anywhere' }}>{check.reason}</span>
      {COST[check.cost] && <span style={muted}>{COST[check.cost]}{check.price_note ? `: ${check.price_note}` : ''}</span>}
      {check.submit_url && (
        <a href={check.submit_url} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>Open the form <ExternalLink size={11} /></a>
      )}
      {canKeep && siteState(check) === 'skip' && <button type="button" style={linkButton} onClick={onKeep}>Keep it</button>}
    </div>
  );
}

export function SiteChecksBar({ data, clientId, isAdmin, canLead, filter, onFilter, showToast, reload }) {
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const checks = Object.values(data.sites);
  if (!checks.length && !data.closed.length) return null;

  const count = { keep: 0, skip: 0, unsure: 0, waiting: 0 };
  for (const c of checks) count[siteState(c)]++;
  const queued = checks.filter(c => c && ['queued', 'running'].includes(c.status)).length;
  // A directory lead closes directories; paid placements are an admin's.
  const mine = (c) => isAdmin || (canLead && c.kind === 'directory');
  const skips = checks.filter(c => siteState(c) === 'skip' && mine(c)).map(c => c.id);
  const left = count.waiting - queued;
  const canAuto = data.auto_close || data.reviewed >= data.reviews_needed;

  const act = async (fn, done) => {
    setBusy(true);
    try { showToast(done(await fn()), 'success'); } catch (err) { showToast(err.message, 'error'); } finally { setBusy(false); setConfirming(false); reload(); }
  };
  const body = { client_id: Number(clientId) };
  const chip = (key, text) => (
    <button key={key} type="button" aria-pressed={filter === key} onClick={() => onFilter(filter === key ? 'all' : key)}
      style={{ ...linkButton, textDecoration: 'none', padding: '3px 10px', borderRadius: '999px', border: `1px solid ${filter === key ? 'currentColor' : 'var(--border-color)'}`, color: VERDICT[key]?.color || 'var(--text-muted)', fontWeight: 700 }}>
      {text} {count[key]}
    </button>
  );

  return (
    <div style={box}>
      <div style={{ ...row, justifyContent: 'space-between' }}>
        <div style={row}>
          <strong>Site checks</strong>
          {chip('keep', 'Worth doing')}{chip('skip', 'Suggested skip')}{chip('unsure', 'Your call')}{chip('waiting', 'Not checked')}
        </div>
        {canLead && (
          <div style={row}>
            {isAdmin && left > 0 && (
              <button className="btn btn-secondary" disabled={busy} title="Runs on the Mac, next time it is connected"
                onClick={() => act(() => post('queue', body), r => (r.queued ? `${r.queued} site(s) waiting for the Mac` : 'Nothing new to check'))}>
                <Search size={13} /> Check {Math.min(left, data.per_run)} now
              </button>
            )}
            {skips.length > 0 && !confirming && <button className="btn btn-secondary" disabled={busy} onClick={() => setConfirming(true)}>Close {skips.length} suggested skip{skips.length > 1 ? 's' : ''}</button>}
            {confirming && (
              <>
                <span>Close {skips.length}? You can reopen them.</span>
                <button className="btn btn-secondary" disabled={busy} onClick={() => act(() => post('decide', { ...body, ids: skips, decision: 'skip' }), r => `${r.changed} closed as not doing`)}>Yes, close</button>
                <button className="btn btn-secondary" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
              </>
            )}
          </div>
        )}
      </div>
      {queued > 0 && <div style={{ ...muted, marginTop: '6px' }}>{queued} waiting for the Mac to check them.</div>}
      {isAdmin && (
        <div style={{ ...row, marginTop: '10px' }}>
          <label style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
            <input type="checkbox" checked={data.mode === 'auto'} disabled={busy}
              onChange={e => { const mode = e.target.checked ? 'auto' : 'manual'; act(() => api('/api/automation/site_checks', { method: 'PUT', body: JSON.stringify({ mode }) }), () => (mode === 'auto' ? 'Nightly checks are on' : 'Nightly checks are off')); }} />
            Check up to {data.per_run} sites and prepare sign-up forms every night, across all clients
          </label>
          <label style={{ display: 'flex', gap: '6px', alignItems: 'center', opacity: canAuto ? 1 : 0.6 }}>
            <input type="checkbox" checked={data.auto_close} disabled={busy || !canAuto}
              onChange={e => { const on = e.target.checked; act(() => post('auto-close', { ...body, on }), () => (on ? 'Clear skips now close by themselves' : 'Skips wait for you')); }} />
            Close clear skips automatically for this client{canAuto ? '' : ` (after you review ${data.reviews_needed}; ${data.reviewed} so far)`}
          </label>
        </div>
      )}
      {data.closed.length > 0 && (
        <div style={{ marginTop: '8px' }}>
          <button type="button" style={linkButton} aria-expanded={showClosed} onClick={() => setShowClosed(!showClosed)}>{showClosed ? 'Hide' : 'Show'} {data.closed.length} closed by the site check</button>
          {showClosed && data.closed.map(c => (
            <div key={c.id} style={{ ...row, borderTop: '1px solid var(--border-color)', padding: '6px 0', marginTop: '6px' }}>
              <strong>{c.domain}</strong>
              <span style={{ ...muted, flex: '1 1 260px' }}>{c.reason} ({c.decided_by})</span>
              {mine(c) && <button className="btn btn-secondary" disabled={busy} onClick={() => act(() => post('reopen', { ...body, id: c.id }), () => `${c.domain} reopened`)}>Reopen</button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export const keepSite = (clientId, id) => post('decide', { client_id: Number(clientId), ids: [id], decision: 'keep' });
