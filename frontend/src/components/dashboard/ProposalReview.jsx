import React, { useState } from 'react';
import { Copy } from 'lucide-react';
import { muted, label } from './blogMonitorShared.js';
import { copyText } from './taskActions.jsx';

/**
 * A finished Brain run's proposal: tick the sections to use and the claims
 * that may be used in emails, then apply. Nothing unticked is saved. Sections
 * empty in the Brain now start ticked, unless the run found nothing for them;
 * claims start unticked, because each one becomes something emails may say.
 */
const small = { padding: '2px 8px', fontSize: '0.75rem' };
const row = { display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '0.82rem' };
const name = (k) => k.replace(/_/g, ' ');

export default function ProposalReview({ run, keys: proposed, empty, showToast, onApply }) {
  const p = run.result;
  const textOf = (k) => (k === 'competitors' && p.competitors_section ? p.competitors_section : p.sections?.[k]) || '';
  const unknown = (k) => /^\s*unknown:?\s*ask the client\.?\s*$/i.test(textOf(k));
  const claims = (p.claims || []).filter(c => c?.claim && c?.source);
  const questions = p.open_questions || [];
  const [keys, setKeys] = useState(() => proposed.filter(k => empty.includes(k) && !unknown(k)));
  const [picked, setPicked] = useState([]);
  const [saving, setSaving] = useState(false);
  const toggle = (list, set, v) => set(list.includes(v) ? list.filter(x => x !== v) : [...list, v]);
  const learnings = p.learnings || [];
  const nothing = !keys.length && !picked.length && !learnings.length;
  const apply = async () => { setSaving(true); await onApply(keys, picked); setSaving(false); };

  return (
    <div style={{ marginTop: '10px', padding: '12px', border: '1px solid var(--border-color)', borderRadius: '8px' }}>
      <p style={{ ...muted, margin: '0 0 10px' }}>A draft. Every Outbound run reads the Brain, so tick only what is right, then press Apply. Anything you leave unticked is not saved.</p>
      {proposed.length > 0 && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <div style={label}>Sections ({keys.length} of {proposed.length} ticked)</div>
            <button type="button" className="btn btn-secondary" style={small} onClick={() => copyText(proposed.map(k => `## ${name(k)}\n${textOf(k)}`).join('\n\n'), showToast, 'every section')}><Copy size={12} /> Copy all</button>
          </div>
          {proposed.map(k => (
            <div key={k} style={{ ...row, marginBottom: '6px' }}>
              <input type="checkbox" aria-label={`Use ${name(k)}`} checked={keys.includes(k)} onChange={() => toggle(keys, setKeys, k)} style={{ marginTop: '3px' }} />
              <details style={{ flex: 1, minWidth: 0 }}>
                <summary style={{ cursor: 'pointer' }}>{name(k)} <span style={muted}>{unknown(k) ? '· nothing found' : empty.includes(k) ? '· empty now' : '· replaces what is saved'}</span></summary>
                <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontSize: '0.78rem', margin: '6px 0 0' }}>{textOf(k)}</pre>
              </details>
              <button type="button" className="btn btn-secondary" style={small} title={`Copy ${name(k)}`} onClick={() => copyText(textOf(k), showToast, name(k))}><Copy size={12} /></button>
            </div>
          ))}
        </>
      )}
      {claims.length > 0 && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '14px 0 6px' }}>
            <div style={label}>Claims emails may make ({picked.length} of {claims.length} ticked)</div>
            <button type="button" className="btn btn-secondary" style={small} onClick={() => setPicked(picked.length === claims.length ? [] : claims.map(c => c.claim))}>{picked.length === claims.length ? 'Untick all' : 'Tick all'}</button>
          </div>
          {claims.map(c => (
            <label key={c.claim} style={{ ...row, marginBottom: '6px', cursor: 'pointer' }}>
              <input type="checkbox" checked={picked.includes(c.claim)} onChange={() => toggle(picked, setPicked, c.claim)} style={{ marginTop: '3px' }} />
              <span style={{ overflowWrap: 'anywhere', minWidth: 0 }}>{c.claim} <span style={muted}>({c.source})</span></span>
            </label>
          ))}
        </>
      )}
      {learnings.length > 0 && (
        <>
          <div style={{ ...label, margin: '14px 0 4px' }}>Learnings added</div>
          <ul style={{ fontSize: '0.8rem', margin: 0, paddingLeft: '18px' }}>{learnings.map((l, i) => <li key={i}>{l.learning} <span style={muted}>({l.evidence})</span></li>)}</ul>
        </>
      )}
      {questions.length > 0 && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '14px 0 4px' }}>
            <div style={label}>Ask the client</div>
            <button type="button" className="btn btn-secondary" style={small} onClick={() => copyText(questions.map((q, i) => `${i + 1}. ${q}`).join('\n'), showToast, 'the questions')}><Copy size={12} /> Copy questions</button>
          </div>
          <ul style={{ fontSize: '0.8rem', margin: 0, paddingLeft: '18px' }}>{questions.map((q, i) => <li key={i}>{q}</li>)}</ul>
        </>
      )}
      <button className="btn btn-primary" style={{ padding: '4px 12px', fontSize: '0.78rem', marginTop: '12px' }} disabled={nothing || saving} onClick={apply}>Apply to the Brain</button>
    </div>
  );
}
