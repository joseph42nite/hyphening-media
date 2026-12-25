import React, { useState } from 'react';
import ProposalReview from './ProposalReview.jsx';
import { muted } from './blogMonitorShared.js';
import { TONE, btn, row, line, pill, when, More } from './outboundUi.jsx';

/**
 * One run card as a single line: what it is, how it last went, one button.
 * What blocks it, errors and problems found always show; the rest is in Details.
 */
const CAN_APPLY = ['brain_build', 'competitor_research', 'outbound_retro'];
const HEALTH = { ok: 'ok', warn: 'warn', stop: 'bad' };
const STATUS = { queued: 'Waiting for the Mac', running: 'Running…', failed: 'Failed', cancelled: 'Cancelled', done: 'Done' };

export default function OutboundRunRow({ c, title, first, onRun, onCancel, onApply, busy, isAdmin, showToast }) {
  const [review, setReview] = useState(false);
  const run = c.live_run || c.last_run;
  const done = c.last_done;
  const result = done?.result;
  const proposed = result ? [...Object.keys(result.sections || {}), ...(result.competitors_section ? ['competitors'] : [])] : [];
  const canApply = done && !done.applied_at && CAN_APPLY.includes(c.key);
  const domains = c.key === 'outbound_deliverability' ? result?.domains || [] : [];
  const bad = domains.filter(d => d.problems.length);
  const state = run ? `${STATUS[run.status] || run.status}${run.finished_at ? ` ${when(run.finished_at)}` : ''}` : 'Not run yet';
  return (
    <div style={first ? { ...line, borderTop: 'none' } : line}>
      <div style={row}>
        <div style={{ flex: '1 1 240px', minWidth: 0 }}>
          <strong>{title || c.label}</strong>
          {c.key === 'outbound_retro' && result?.health && <span style={{ ...pill(TONE[HEALTH[result.health]]), marginLeft: '8px' }}>{result.health}</span>}
          <div style={{ ...muted, color: run?.status === 'failed' ? TONE.bad : muted.color }}>{state}{c.due && c.ready && run && !c.live_run ? ' · due again' : ''}</div>
        </div>
        {isAdmin && (
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {c.live_run?.status === 'queued' && <button className="btn btn-secondary" style={btn} onClick={() => onCancel(c.live_run)}>Cancel</button>}
            {canApply && <button className="btn btn-secondary" style={btn} onClick={() => setReview(!review)}>{review ? 'Close proposal' : 'Review proposal'}</button>}
            {!c.live_run && c.ready && <button className="btn btn-secondary" style={btn} disabled={busy === c.key} onClick={() => onRun(c)}>{run ? 'Run again' : 'Run'}</button>}
          </div>
        )}
      </div>
      {c.unavailable && <p style={{ margin: '6px 0 0', fontSize: '0.82rem', color: TONE.bad }}>{c.unavailable}</p>}
      {c.missing.length > 0 && <p style={{ margin: '6px 0 0', fontSize: '0.82rem', color: TONE.warn }}>Needs: {c.missing.map(m => `${m.label}${m.where ? ` (${m.where})` : ''}`).join('; ')}</p>}
      {run?.status === 'failed' && run.error && <p style={{ margin: '6px 0 0', fontSize: '0.82rem', color: TONE.bad, overflowWrap: 'anywhere' }}>{run.error}</p>}
      {domains.length > 0 && (bad.length
        ? bad.map(d => <p key={d.domain} style={{ margin: '6px 0 0', fontSize: '0.82rem', color: TONE.bad }}>{d.domain}: {d.problems.join('; ')}</p>)
        : <p style={{ margin: '6px 0 0', fontSize: '0.82rem', color: TONE.ok }}>MX, SPF and DMARC are OK on {domains.map(d => d.domain).join(', ')}</p>)}
      <More title="Details">
        <p style={{ ...muted, margin: 0 }}>{c.about}{c.skills.length ? ` Uses ${c.skills.join(' and ')}.` : ''}</p>
        {done?.summary && <p style={{ margin: '8px 0 0', whiteSpace: 'pre-line' }}>{done.summary}</p>}
        {c.still_unknown?.length > 0 && <p style={{ ...muted, margin: '8px 0 0' }}>Still has questions for the client: {c.still_unknown.join(', ')}</p>}
        {result?.apollo && <p style={{ ...muted, margin: '8px 0 0' }}>Apollo: {result.apollo.found} found, {result.apollo.turned_down} turned down before paying, {result.apollo.credits} credits used{result.apollo.carried ? `, ${result.apollo.carried} already paid for` : ''}{result.kept ? `. ${result.kept} kept for the next run` : ''}.</p>}
        {result?.skipped?.length > 0 && (
          <p style={{ ...muted, margin: '8px 0 0' }}>Skipped: {result.skipped.slice(0, 6).map(s => `${s.lead} (${s.reason})`).join('; ')}{result.skipped.length > 6 ? `; and ${result.skipped.length - 6} more` : ''}</p>
        )}
      </More>
      {review && result && (
        <ProposalReview run={done} keys={proposed} empty={c.empty_sections || []} showToast={showToast} onApply={(keys, claims) => onApply(done, keys, claims).then(ok => ok && setReview(false))} />
      )}
    </div>
  );
}
