import React from 'react';
import { muted } from './blogMonitorShared.js';

/** Small pieces shared by the Outbound tab's screens. */
export const TONE = { ok: '#4ade80', warn: '#facc15', bad: '#f87171', off: 'var(--text-muted)', info: '#a5b4fc' };
export const btn = { padding: '6px 12px', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '6px' };
export const row = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' };
export const heading = { fontSize: '1rem', fontWeight: 700, margin: 0, textTransform: 'none' };
export const line = { borderTop: '1px solid var(--border-color)', padding: '14px 0' };
export const pill = (color) => ({ display: 'inline-block', padding: '2px 10px', borderRadius: '999px', fontSize: '0.75rem', fontWeight: 700, border: `1px solid ${color}`, color });
export const when = (t) => (t ? new Date(`${String(t).replace(' ', 'T')}${/Z$/.test(t) ? '' : 'Z'}`).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' }) : '');

/** Text that is only needed now and then, behind a click. */
export const More = ({ title = 'How this works', children }) => (
  <details style={{ marginTop: '10px', fontSize: '0.82rem' }}>
    <summary style={{ cursor: 'pointer', ...muted }}>{title}</summary>
    <div style={{ marginTop: '8px', overflowWrap: 'anywhere' }}>{children}</div>
  </details>
);
