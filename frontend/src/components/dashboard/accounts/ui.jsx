import React from 'react';
import { label, muted } from './accountsShared.js';

/** Small layout pieces shared by the Accounts screens, so every card reads the same way. */

/** A labelled box. `span` takes more columns in a FieldGrid. */
export function Field({ name, children, hint, span = 1 }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', gridColumn: span === 'all' ? '1 / -1' : `span ${span}`, minWidth: 0 }}>
      <span style={{ ...label, color: 'var(--text-secondary)' }}>{name}</span>
      {children}
      {hint && <span style={muted}>{hint}</span>}
    </label>
  );
}

export function FieldGrid({ children, min = 200, style }) {
  return <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(${min}px, 1fr))`, gap: '12px', ...style }}>{children}</div>;
}

/** A card with a title, one line saying what it is for, an optional button on the right, and its content. */
export function Section({ title, intro, action, children, style }) {
  return (
    <section style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: '12px', padding: '18px 20px', marginBottom: '16px', ...style }}>
      <div style={{ display: 'flex', gap: '12px', alignItems: 'flex-start', justifyContent: 'space-between', marginBottom: children ? '14px' : 0 }}>
        <div style={{ minWidth: 0 }}>
          <h3 style={{ margin: 0, fontSize: '1rem' }}>{title}</h3>
          {intro && <p style={{ ...muted, margin: '4px 0 0', maxWidth: '70ch', lineHeight: 1.45 }}>{intro}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A heading inside a card, for grouping fields. */
export function Group({ title, children, first }) {
  return (
    <div style={{ paddingTop: first ? 0 : '16px', marginTop: first ? 0 : '16px', borderTop: first ? 'none' : '1px solid var(--border-subtle)' }}>
      <div style={{ ...label, color: 'var(--text-muted)', marginBottom: '10px' }}>{title}</div>
      {children}
    </div>
  );
}

/** Underlined tabs. items: [[key, name, Icon?, badge?]] */
export function Tabs({ items, value, onChange, small, end }) {
  return (
    <div role="tablist" style={{ display: 'flex', gap: small ? '2px' : '4px', borderBottom: '1px solid var(--border-color)', marginBottom: '16px', overflowX: 'auto' }}>
      {items.map(([key, name, Icon, badge]) => {
        const on = value === key;
        return (
          <button key={key} role="tab" aria-selected={on} onClick={() => onChange(key)} style={{
            all: 'unset', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px', whiteSpace: 'nowrap',
            padding: small ? '8px 12px' : '10px 14px', fontSize: small ? '0.85rem' : '0.9rem', fontWeight: on ? 700 : 500,
            color: on ? 'var(--text-primary)' : 'var(--text-muted)',
            borderBottom: `2px solid ${on ? 'var(--accent)' : 'transparent'}`, marginBottom: '-1px',
          }}>
            {Icon && <Icon size={small ? 14 : 15} />}{name}
            {badge ? <span style={{ fontSize: '0.7rem', fontWeight: 700, color: '#fbbf24' }}>{badge}</span> : null}
          </button>
        );
      })}
      {end && <div style={{ marginLeft: 'auto', alignSelf: 'center', paddingLeft: '12px', whiteSpace: 'nowrap' }}>{end}</div>}
    </div>
  );
}

/** A switch with its words beside it. */
export function Toggle({ checked, onChange, disabled, children, hint }) {
  return (
    <label style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', cursor: disabled ? 'default' : 'pointer', opacity: disabled ? 0.55 : 1 }}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)} style={{ marginTop: '3px' }} />
      <span style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
        <span style={{ fontSize: '0.88rem' }}>{children}</span>
        {hint && <span style={muted}>{hint}</span>}
      </span>
    </label>
  );
}
