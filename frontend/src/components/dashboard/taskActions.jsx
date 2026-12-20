import React, { useState } from 'react';
import { X } from 'lucide-react';

/** Copy, Done and Not doing, shared by Site changes (SiteChangeBuckets) and Outbound's recommendations (OutboundTasksCard). */
export const doneStyle = { border: '1px solid rgba(34, 197, 94, 0.4)', background: 'rgba(34, 197, 94, 0.2)', color: '#4ade80', fontWeight: 700 };
export const notDoingStyle = { border: '1px solid rgba(239, 68, 68, 0.4)', background: 'rgba(239, 68, 68, 0.18)', color: '#f87171', fontWeight: 700 };
export const inputStyle = { padding: '4px 8px', border: '1px solid rgba(223, 231, 224, 0.18)', borderRadius: '6px', fontSize: '0.75rem', background: 'rgba(5, 7, 10, 0.85)', color: 'var(--text-primary)', width: '180px' };

export async function copyText(text, showToast, what) {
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
export function SkipButton({ label: text, disabled, onSkip, style }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  if (!open) return <button className="btn" style={{ ...notDoingStyle, ...style }} disabled={disabled} onClick={() => setOpen(true)}><X size={13} /> {text}</button>;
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
