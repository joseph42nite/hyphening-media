import React, { useState } from 'react';
import { Check, Copy, ChevronDown, ChevronRight } from 'lucide-react';
import { api, card, muted, label } from './blogMonitorShared.js';
import { SkipButton, copyText, doneStyle } from './taskActions.jsx';
import { heading } from './outboundUi.jsx';

/**
 * What the Brain and Outbound runs recommend, by who does it, and reply drafts.
 * The same rows show in Manual tasks (ask the client, by hand) and the SEO
 * Monitor's Site changes (website), so closing one here closes it there.
 * Server side: src/services/growthTasks.js.
 */
const GROUPS = [
  { kind: 'reply', title: 'Reply drafts', where: 'Copy, check and send it yourself.' },
  { kind: 'ask_client', title: 'Ask the client', where: 'Also in Manual tasks.' },
  { kind: 'by_hand', title: 'Do by hand', where: 'Also in Manual tasks.' },
  { kind: 'site_change', title: 'Website changes', where: 'Also in SEO Monitor → Site changes → You do by hand.' },
];
const COLOR = { high: '#f87171', medium: '#facc15', low: '#60a5fa' };
const small = { padding: '2px 8px', fontSize: '0.75rem' };
const day = (t) => (t ? new Date(`${String(t).replace(' ', 'T')}Z`).toLocaleDateString('en-IN', { dateStyle: 'medium' }) : '');
const asText = (r) => [r.title, r.detail, r.page_url && `Page: ${r.page_url}`].filter(Boolean).join('\n');

export default function OutboundTasksCard({ base, clientName, recs, closed, isAdmin, busy, act, showToast }) {
  const [showClosed, setShowClosed] = useState(false);
  if (!recs.length && !closed.length) return null;
  const patch = (r, body, ok) => act(`rec${r.id}`, () => api(`${base}/growth/recommendations/${r.id}`, { method: 'PATCH', body: JSON.stringify(body) }), ok);
  const copyAll = (title, list) => copyText(`${title}${clientName ? ` — ${clientName}` : ''}\n\n${list.map((r, i) => `${i + 1}. ${asText(r)}`).join('\n\n')}`, showToast, `${list.length} item(s)`);
  const work = recs.filter(r => r.kind !== 'reply');

  return (
    <div style={card}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
        <h3 style={heading}>Tasks ({recs.length} open)</h3>
        {work.length > 1 && <button className="btn btn-secondary" style={small} onClick={() => copyAll('Recommendations', work)}><Copy size={12} /> Copy all</button>}
      </div>
      {!recs.length && <p style={{ ...muted, margin: '6px 0 0' }}>Nothing open.</p>}
      {GROUPS.map(g => {
        const list = recs.filter(r => r.kind === g.kind);
        if (!list.length) return null;
        return (
          <div key={g.kind} style={{ marginTop: '14px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '0.88rem' }}><strong>{g.title} ({list.length})</strong> <span style={muted}>{g.where}</span></span>
              {list.length > 1 && <button className="btn btn-secondary" style={small} onClick={() => copyAll(g.title, list)}><Copy size={12} /> Copy these</button>}
            </div>
            {list.map(r => {
              const disabled = busy === `rec${r.id}`;
              return (
                <div key={r.id} style={{ borderTop: '1px solid var(--border-color)', marginTop: '6px', padding: '8px 0', display: 'flex', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
                  <div style={{ flex: '1 1 320px', minWidth: 0, overflowWrap: 'anywhere' }}>
                    <span style={{ ...label, color: COLOR[r.priority], marginRight: '6px' }}>{r.priority}</span>
                    <strong style={{ fontSize: '0.85rem' }}>{r.title}</strong>
                    {r.detail && (g.kind === 'reply'
                      ? <div style={{ whiteSpace: 'pre-wrap', fontSize: '0.85rem', margin: '4px 0 0' }}>{r.detail}</div>
                      : <details style={{ fontSize: '0.82rem', marginTop: '4px' }}><summary style={{ cursor: 'pointer', ...muted }}>Details</summary><div style={{ whiteSpace: 'pre-wrap', marginTop: '4px' }}>{r.detail}</div></details>)}
                    {r.page_url && <a href={r.page_url} target="_blank" rel="noreferrer noopener" style={muted}>{r.page_url.replace(/^https?:\/\//, '')}</a>}
                  </div>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
                    {isAdmin && g.kind !== 'reply' && (
                      <select className="form-control" aria-label="Type of work" title="Move it to another list" style={{ ...small, width: 'auto' }} value={r.kind} disabled={disabled}
                        onChange={e => patch(r, { kind: e.target.value }, 'Moved')}>
                        {GROUPS.filter(x => x.kind !== 'reply').map(x => <option key={x.kind} value={x.kind}>{x.title}</option>)}
                      </select>
                    )}
                    <button className="btn btn-secondary" style={small} onClick={() => copyText(g.kind === 'reply' ? r.detail || r.title : asText(r), showToast, g.kind === 'reply' ? 'the reply' : 'it')}><Copy size={12} /> Copy</button>
                    {isAdmin && (
                      <>
                        <button className="btn" style={{ ...doneStyle, ...small }} disabled={disabled} onClick={() => patch(r, { status: 'done' }, 'Marked done')}><Check size={12} /> Done</button>
                        <SkipButton label="Not doing" style={small} disabled={disabled} onSkip={(note) => patch(r, { status: 'dismissed', note }, 'Marked not doing')} />
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        );
      })}
      {closed.length > 0 && (
        <div style={{ marginTop: '14px', borderTop: '1px solid var(--border-color)', paddingTop: '10px' }}>
          <button type="button" aria-expanded={showClosed} onClick={() => setShowClosed(!showClosed)} style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'inherit', fontWeight: 700, fontSize: '0.85rem', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
            {showClosed ? <ChevronDown size={14} /> : <ChevronRight size={14} />} Finished ({closed.length})
          </button>
          {showClosed && closed.map(r => (
            <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', padding: '6px 0', fontSize: '0.82rem' }}>
              <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <span style={{ color: r.status === 'done' ? '#4ade80' : '#f87171' }}>{r.status === 'done' ? 'Done' : 'Not doing'}</span> · {r.title}
                <span style={muted}> · {[r.closed_by, day(r.closed_at || r.updated_at), r.closed_note].filter(Boolean).join(' · ')}</span>
              </span>
              {isAdmin && <button className="btn btn-secondary" style={small} disabled={busy === `rec${r.id}`} onClick={() => patch(r, { status: 'open' }, 'Reopened')}>Reopen</button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
