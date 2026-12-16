import React, { useState } from 'react';
import { ChevronDown, ChevronRight, AlertTriangle } from 'lucide-react';
import { card, muted, label, inr, day, overdueStyle } from './accountsShared.js';

/**
 * The top of Accounts: revenue, money in, what is owed, the GST we owe and by
 * when, TDS, and what a proper GST invoice is still missing.
 * Server side: src/services/accounts/summary.js.
 */
function Tile({ name, value, sub, warn }) {
  return (
    <div style={{ background: 'var(--bg-card)', border: '2px solid var(--border-color)', borderRadius: '12px', padding: '12px 14px', minWidth: 0 }}>
      <div style={{ ...label, color: 'var(--text-muted)' }}>{name}</div>
      <div style={{ fontSize: '1.25rem', fontWeight: 800, margin: '4px 0 2px', fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      {sub && <div style={warn ? overdueStyle : muted}>{sub}</div>}
    </div>
  );
}

export default function SummaryBar({ summary: s, onOpenSetup }) {
  const [open, setOpen] = useState(false);
  if (!s) return null;
  // The return still to file soonest: last month's until its 20th, then this month's.
  const due = s.returns.find(r => !r.gstr3b_past) || s.returns[s.returns.length - 1];
  const splitText = (r) => [
    r.cgst_paise ? `CGST ${inr(r.cgst_paise)}` : null,
    r.sgst_paise ? `SGST ${inr(r.sgst_paise)}` : null,
    r.igst_paise ? `IGST ${inr(r.igst_paise)}` : null,
    r.unsplit_gst_paise ? `not split ${inr(r.unsplit_gst_paise)}` : null,
  ].filter(Boolean).join(' · ') || 'No GST invoiced';

  return (
    <div style={{ marginBottom: '16px' }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px' }}>
        <Tile name={`Revenue, ${s.month.name}`} value={inr(s.month.revenue_paise)} sub={`${s.fy.label}: ${inr(s.fy.revenue_paise)} · before GST`} />
        <Tile name={`Received, ${s.month.name}`} value={inr(s.month.received_paise)} sub={`${s.fy.label}: ${inr(s.fy.received_paise)}`} />
        <Tile name="Owed to us" value={inr(s.outstanding.paise)}
          sub={s.outstanding.overdue_paise ? `${inr(s.outstanding.overdue_paise)} overdue on ${s.outstanding.overdue_count} invoice${s.outstanding.overdue_count === 1 ? '' : 's'}` : `${s.outstanding.count} unpaid invoice${s.outstanding.count === 1 ? '' : 's'}`}
          warn={s.outstanding.overdue_paise > 0} />
        <Tile name={`GST due ${day(due.gstr3b_due)}`} value={inr(due.gst_paise)} sub={`${due.month_name}${due.in_progress ? ' so far' : ''} · GSTR-3B`} />
        <Tile name="TDS to claim" value={inr(s.tds_receivable_paise)} sub={`Deducted by clients, ${s.fy.label}`} />
      </div>

      <div style={{ ...card, marginTop: '10px', marginBottom: 0, padding: '10px 14px' }}>
        <button onClick={() => setOpen(!open)} style={{ all: 'unset', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', width: '100%' }}>
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <strong style={{ fontSize: '0.9rem' }}>GST and compliance</strong>
          <span style={{ ...muted, marginLeft: 'auto' }}>
            {s.checks.length ? <span style={overdueStyle}><AlertTriangle size={12} style={{ verticalAlign: '-2px' }} /> {s.checks.length} thing{s.checks.length === 1 ? '' : 's'} missing for GST invoices</span> : 'Nothing missing'}
            {s.drafts.count > 0 && ` · ${s.drafts.count} draft${s.drafts.count === 1 ? '' : 's'} waiting (${inr(s.drafts.paise)})`}
          </span>
        </button>
        {open && (
          <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {s.returns.map(r => (
              <div key={r.month} style={{ display: 'grid', gridTemplateColumns: 'minmax(140px, 1fr) minmax(160px, 1fr) minmax(160px, 1fr) minmax(220px, 2fr)', gap: '10px', fontSize: '0.85rem', alignItems: 'baseline' }}>
                <strong>{r.month_name}{r.in_progress ? ' (so far)' : ''}</strong>
                <span style={r.gstr1_past ? muted : undefined}>GSTR-1 by {day(r.gstr1_due)}{r.gstr1_past ? ' (date passed)' : ''}</span>
                <span style={r.gstr3b_past ? muted : undefined}>GSTR-3B + pay {inr(r.gst_paise)} by {day(r.gstr3b_due)}{r.gstr3b_past ? ' (date passed)' : ''}</span>
                <span style={muted}>{r.invoices} invoice{r.invoices === 1 ? '' : 's'}, {inr(r.taxable_paise)} taxable · {splitText(r)}</span>
              </div>
            ))}
            <span style={muted}>
              GST counts every approved invoice in the month of its invoice date, paid or not. Dates are for monthly filers;
              under QRMP (quarterly) they differ. Check with your CA before filing.
            </span>
            {s.checks.length > 0 && (
              <div>
                <div style={{ ...label, color: 'var(--text-muted)', marginBottom: '4px' }}>Missing for a proper GST invoice</div>
                <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '0.85rem' }}>
                  {s.checks.map((c, i) => <li key={i}>{c.text}</li>)}
                </ul>
                <button onClick={onOpenSetup} style={{ all: 'unset', cursor: 'pointer', textDecoration: 'underline', fontSize: '0.8rem', marginTop: '6px' }}>Open Setup</button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
