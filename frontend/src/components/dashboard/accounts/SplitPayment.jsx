import React, { useState } from 'react';
import { Plus, Split, Undo2, X } from 'lucide-react';
import { post, muted, input, smallBtn, inr, paiseToInput } from './accountsShared.js';

/**
 * Divide one bank payment into parts, each then matched or sorted on its own.
 * Server side: src/services/accounts/splits.js.
 */

/** "80,000" → 8000000 paise; null if it is not an amount above zero. */
const paiseOf = (text) => {
  const s = String(text).replace(/[,\s₹]/g, '');
  return /^(\d+(\.\d{0,2})?|\.\d{1,2})$/.test(s) && Number(s) > 0 ? Math.round(Number(s) * 100) : null;
};

/** The boxes for the parts. One box left empty takes the rest. */
export function SplitForm({ line, onDone, onCancel, showToast }) {
  const [parts, setParts] = useState(['', '']);
  const [busy, setBusy] = useState(false);
  const empty = parts.filter(p => !p.trim()).length;
  const typed = parts.reduce((s, p) => s + (paiseOf(p) || 0), 0);
  const wrong = parts.some(p => p.trim() && paiseOf(p) === null);
  const left = line.amount_paise - typed;
  const ready = !wrong && (empty === 0 ? left === 0 : empty === 1 && left > 0);

  const save = async () => {
    setBusy(true);
    try {
      await post(`/bank-lines/${line.id}/split`, { parts: parts.map(p => paiseToInput(p.trim() ? paiseOf(p) : left)) });
      showToast?.(`${inr(line.amount_paise, line.currency)} split into ${parts.length} parts`, 'success');
      onDone();
    } catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };

  return (
    <div style={{ margin: '10px 0', padding: '12px', border: '1px solid var(--border-color)', borderRadius: '8px' }}>
      <div style={{ fontSize: '0.85rem', marginBottom: '8px' }}>Split <strong>{inr(line.amount_paise, line.currency)}</strong> into parts. Leave one box empty to give it the rest.</div>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
        {parts.map((p, i) => (
          <span key={i} style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <input aria-label={`Part ${i + 1}`} style={{ ...input, width: '130px' }} inputMode="decimal" value={p}
              placeholder={empty === 1 && left > 0 ? paiseToInput(left) : `Part ${i + 1}`} onChange={e => setParts(parts.map((x, j) => (j === i ? e.target.value : x)))} />
            {parts.length > 2 && <button className="btn btn-secondary" style={{ ...smallBtn, padding: '6px' }} aria-label={`Remove part ${i + 1}`} onClick={() => setParts(parts.filter((_, j) => j !== i))}><X size={12} /></button>}
          </span>
        ))}
        {parts.length < 20 && <button className="btn btn-secondary" style={smallBtn} onClick={() => setParts([...parts, ''])}><Plus size={13} /> Part</button>}
      </div>
      <div style={{ ...muted, margin: '8px 0' }}>
        {wrong ? 'Each part is an amount above zero, like 5000 or 861.85.' : left < 0 ? `${inr(-left, line.currency)} too much.`
          : left === 0 ? (empty ? 'Nothing is left for the empty box.' : 'Adds up.') : `${inr(left, line.currency)} ${empty === 1 ? 'goes to the empty box.' : 'left.'}`}
      </div>
      <div style={{ display: 'flex', gap: '8px' }}>
        <button className="btn btn-primary" style={smallBtn} disabled={busy || !ready} onClick={save}><Split size={13} /> Split</button>
        <button className="btn btn-secondary" style={smallBtn} disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

/** Split, or for a part of a split payment, put it back together. */
export function SplitButton({ line, onSplit, onDone, showToast }) {
  const [busy, setBusy] = useState(false);
  if (!line.split_total_paise) return <button className="btn btn-secondary" style={smallBtn} title="Split this payment into parts" onClick={onSplit}><Split size={13} /> Split</button>;
  const join = async () => {
    if (!window.confirm(`Put the ${inr(line.split_total_paise, line.currency)} payment back together?`)) return;
    setBusy(true);
    try { await post(`/bank-lines/${line.id}/unsplit`); showToast?.('Split undone', 'success'); onDone(); }
    catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };
  return <button className="btn btn-secondary" style={smallBtn} title="Put the payment back together" disabled={busy} onClick={join}><Undo2 size={13} /> Undo split</button>;
}

export const SplitNote = ({ line }) => (line.split_total_paise ? <div style={muted}>Part of {inr(line.split_total_paise, line.currency)}</div> : null);
