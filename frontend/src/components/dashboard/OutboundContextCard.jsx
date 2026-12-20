import React, { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { card, muted, label } from './blogMonitorShared.js';

/**
 * What every Brain and Outbound run reads from the other pages, with how old
 * each part is, and competitors a run suggested. The competitor list is the
 * SEO Monitor's: a choice here changes it for SEO, Ads and Outbound.
 * Server side: src/services/marketingContext.js.
 */
const btn = { padding: '4px 10px', fontSize: '0.78rem' };

function Suggestion({ s, competitors, isAdmin, busy, decide }) {
  const [replaces, setReplaces] = useState(s.suggested_replaces || '');
  const disabled = busy === `comp${s.id}`;
  return (
    <div style={{ borderTop: '1px solid var(--border-color)', padding: '10px 0', display: 'flex', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
      <div style={{ flex: '1 1 320px', minWidth: 0, fontSize: '0.85rem', overflowWrap: 'anywhere' }}>
        <strong>{s.label || s.domain}</strong> <a href={s.url} target="_blank" rel="noreferrer noopener" style={muted}>{s.domain} <ExternalLink size={11} /></a>
        <div style={{ marginTop: '4px' }}>{s.suggested_reason} <a href={s.suggested_source_url} target="_blank" rel="noreferrer noopener" style={muted}>source <ExternalLink size={11} /></a></div>
      </div>
      {isAdmin && (
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <button className="btn btn-primary" style={btn} disabled={disabled} onClick={() => decide(s, 'add')}>Add</button>
          {competitors.length > 0 && (
            <>
              <select className="form-control" aria-label="Competitor it replaces" style={{ ...btn, width: 'auto', maxWidth: '190px' }} value={replaces} onChange={e => setReplaces(e.target.value)}>
                <option value="">Replace which?</option>
                {competitors.map(c => <option key={c.domain} value={c.domain}>{c.label || c.domain}</option>)}
              </select>
              <button className="btn btn-secondary" style={btn} disabled={disabled || !replaces} onClick={() => decide(s, 'replace', replaces)}>Replace</button>
            </>
          )}
          <button className="btn btn-secondary" style={btn} disabled={disabled} onClick={() => decide(s, 'reject')}>Not a competitor</button>
        </div>
      )}
    </div>
  );
}

export default function OutboundContextCard({ context, isAdmin, busy, act, post }) {
  if (!context) return null;
  const { sources = [], suggestions = [], competitors = [] } = context;
  const decide = (s, decision, replaces) => act(`comp${s.id}`, () => post(`/growth/competitors/${s.id}/decide`, { decision, replaces }),
    (d) => (decision === 'reject' ? `${d.domain} won't be suggested again` : d.replaced ? `${d.domain} replaces ${d.replaced}` : `${d.domain} added`));
  return (
    <div style={card}>
      <div style={label}>What these runs read from the other pages</div>
      <p style={{ ...muted, margin: '4px 0 10px' }}>Read fresh each time a run starts. It guides the angle; only approved claims go in an email.</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '8px 16px' }}>
        {sources.map(s => (
          <div key={s.key} style={{ fontSize: '0.82rem' }}>
            <span style={{ color: s.count ? '#4ade80' : '#facc15' }} aria-hidden="true">{s.count ? '●' : '○'}</span> {s.label}{s.count > 1 ? ` (${s.count})` : ''}
            <div style={muted}>{s.count ? (s.as_of ? `as of ${s.as_of}` : 'on file') : 'nothing yet'} · {s.where}</div>
          </div>
        ))}
      </div>
      {suggestions.length > 0 && (
        <div style={{ marginTop: '14px' }}>
          <div style={{ ...label, color: '#facc15', marginBottom: '6px' }}>Suggested competitors ({suggestions.length})</div>
          {suggestions.map(s => <Suggestion key={s.id} s={s} competitors={competitors} isAdmin={isAdmin} busy={busy} decide={decide} />)}
        </div>
      )}
    </div>
  );
}
