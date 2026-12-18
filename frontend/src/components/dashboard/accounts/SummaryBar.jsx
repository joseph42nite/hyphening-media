import React, { useState } from 'react';
import { ChevronDown, ChevronRight, AlertTriangle } from 'lucide-react';
import { card, muted, label, inr, day, overdueStyle, post, todayISO, smallBtn, input } from './accountsShared.js';

/**
 * The top of Accounts: revenue, money in, profit (green), what we owe in GST
 * and to staff and freelancers (yellow, red when late), TDS, and what a
 * proper GST invoice is still missing.
 * Server side: src/services/accounts/summary.js.
 */
const TONES = {
  green: { color: '#4ade80', tint: 'rgba(74, 222, 128, 0.07)' },
  yellow: { color: '#fbbf24', tint: 'rgba(251, 191, 36, 0.07)' },
  red: { color: '#f87171', tint: 'rgba(248, 113, 113, 0.08)' },
};

/** One figure. A tone colours the amount and the card's left edge: green for profit, yellow for due, red for late. */
function Tile({ name, value, sub, tone, onClick }) {
  const t = TONES[tone];
  return (
    <div onClick={onClick} style={{
      background: t ? `linear-gradient(${t.tint}, ${t.tint}), var(--bg-card)` : 'var(--bg-card)',
      border: '1px solid var(--border-color)', borderLeft: `3px solid ${t ? t.color : 'var(--border-color)'}`,
      borderRadius: '12px', padding: '12px 14px', minWidth: 0, cursor: onClick ? 'pointer' : 'default',
    }}>
      <div style={{ ...label, color: t ? t.color : 'var(--text-muted)' }}>{name}</div>
      <div style={{ fontSize: '1.25rem', fontWeight: 800, margin: '4px 0 2px', fontVariantNumeric: 'tabular-nums', color: t ? t.color : undefined }}>{value}</div>
      {sub && <div style={muted}>{sub}</div>}
    </div>
  );
}

/** One return in the compliance panel, with Mark filed / Undo. */
function ReturnRow({ r, onChanged, showToast }) {
  const [marking, setMarking] = useState(false);
  const [f, setF] = useState({ filed_on: todayISO(), note: '' });
  const [busy, setBusy] = useState(false);
  const act = async (path, body, ok) => {
    setBusy(true);
    try { onChanged(await post(path, body)); showToast?.(ok, 'success'); setMarking(false); }
    catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };
  const id = { return_type: r.return_type, period_key: r.period_key };
  return (
    <div style={{ borderTop: '1px solid var(--border-subtle)', padding: '6px 0' }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(170px, 1.2fr) minmax(150px, 1fr) minmax(200px, 1.6fr) 110px', gap: '10px', fontSize: '0.85rem', alignItems: 'center' }}>
        <strong>{r.name} · {r.period_label}</strong>
        <span style={r.overdue ? overdueStyle : r.filed_on ? muted : undefined}>
          {r.filed_on ? `Filed ${day(r.filed_on)}` : r.overdue ? `Was due ${day(r.due_on)}` : `Due ${day(r.due_on)}${r.days_left <= 7 ? ` (${r.days_left === 0 ? 'today' : `${r.days_left}d`})` : ''}`}
        </span>
        <span style={muted}>{inr(r.gst_paise)} GST on {r.invoices} invoice{r.invoices === 1 ? '' : 's'}{r.in_progress ? ' so far' : ''}</span>
        <span style={{ justifySelf: 'end' }}>
          {r.filed_on
            ? <button className="btn btn-secondary" style={smallBtn} disabled={busy} onClick={() => act('/gst-returns/unfiled', id, 'Marked not filed')}>Undo</button>
            : !marking && !r.in_progress && <button className="btn btn-secondary" style={smallBtn} onClick={() => setMarking(true)}>Mark filed</button>}
        </span>
      </div>
      {marking && (
        <div style={{ display: 'flex', gap: '6px', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: '6px' }}>
          <span style={muted}>Filed on</span>
          <input type="date" style={{ ...input, width: 'auto', padding: '5px 8px' }} value={f.filed_on} onChange={e => setF({ ...f, filed_on: e.target.value })} />
          <input style={{ ...input, width: '180px', padding: '5px 8px' }} value={f.note} onChange={e => setF({ ...f, note: e.target.value })} placeholder="ARN or note (optional)" />
          <button className="btn btn-primary" style={smallBtn} disabled={busy} onClick={() => act('/gst-returns/filed', { ...id, ...f }, `${r.name} marked filed`)}>Save</button>
          <button className="btn btn-secondary" style={smallBtn} onClick={() => setMarking(false)}>Cancel</button>
        </div>
      )}
    </div>
  );
}

export default function SummaryBar({ summary: s, onOpenSetup, onOpenPeople, onChanged, showToast }) {
  const [open, setOpen] = useState(false);
  if (!s) return null;
  const gst = s.gst || { plan: {}, returns: [] };
  const nextReturn = gst.returns.find(r => !r.filed_on && r.return_type !== 'gstr1') || gst.returns.find(r => !r.filed_on);
  // The return still to file soonest: last month's until its 20th, then this month's.
  const due = s.returns.find(r => !r.gstr3b_past) || s.returns[s.returns.length - 1];
  const profit = s.profit;
  const people = s.people_due;
  const splitText = (r) => [
    r.cgst_paise ? `CGST ${inr(r.cgst_paise)}` : null,
    r.sgst_paise ? `SGST ${inr(r.sgst_paise)}` : null,
    r.igst_paise ? `IGST ${inr(r.igst_paise)}` : null,
    r.unsplit_gst_paise ? `not split ${inr(r.unsplit_gst_paise)}` : null,
  ].filter(Boolean).join(' · ') || 'No GST invoiced';

  return (
    <div style={{ marginBottom: '16px' }}>
      <div className="acc-tiles">
        <Tile name={`Revenue, ${s.month.name}`} value={inr(s.month.revenue_paise)} sub={`${s.fy.label}: ${inr(s.fy.revenue_paise)} · before GST`} />
        <Tile name={`Received, ${s.month.name}`} value={inr(s.month.received_paise)} sub={`${s.fy.label}: ${inr(s.fy.received_paise)}`} />
        {profit && <Tile name={`Profit, ${s.month.name}`} value={inr(profit.month.profit_paise)} tone={profit.month.profit_paise < 0 ? 'red' : 'green'}
          onClick={onOpenPeople}
          sub={profit.month.people_paise
            ? `After ${inr(profit.month.people_paise)} staff & freelancers · ${s.fy.label}: ${inr(profit.fy.profit_paise)}`
            : `No staff or freelancer pay added yet · ${s.fy.label}: ${inr(profit.fy.profit_paise)}`} />}
        {nextReturn
          ? <Tile name={`GST due ${day(nextReturn.due_on)}`} value={inr(nextReturn.gst_paise)} sub={`${nextReturn.name} · ${nextReturn.period_label}${nextReturn.in_progress ? ' so far' : ''}`}
            tone={nextReturn.overdue ? 'red' : nextReturn.gst_paise > 0 ? 'yellow' : null} />
          : <Tile name={`GST due ${day(due.gstr3b_due)}`} value={inr(due.gst_paise)} sub={`${due.month_name}${due.in_progress ? ' so far' : ''} · GSTR-3B${gst.plan.filing ? '' : ' · monthly dates'}`}
            tone={due.gst_paise > 0 ? 'yellow' : null} />}
        {people && <Tile name="Staff & freelancers due" value={inr(people.paise)} onClick={onOpenPeople}
          tone={people.overdue_paise > 0 ? 'red' : people.paise > 0 ? 'yellow' : null}
          sub={people.overdue_paise > 0 ? `${inr(people.overdue_paise)} late on ${people.overdue_count} payment${people.overdue_count === 1 ? '' : 's'}`
            : people.count ? `${people.count} to pay · next ${day(people.next_due_on)}` : 'Nothing to pay'} />}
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
            {gst.plan.filing ? (
              <div>
                <div style={{ ...label, color: 'var(--text-muted)', marginBottom: '2px' }}>
                  Returns ({gst.plan.filing === 'quarterly' ? 'quarterly, QRMP' : 'monthly'}) · on Today {gst.plan.remind_days} days before
                </div>
                {gst.returns.length === 0 && <span style={muted}>Nothing due in the next 75 days.</span>}
                {gst.returns.map(r => <ReturnRow key={r.key} r={r} onChanged={onChanged} showToast={showToast} />)}
              </div>
            ) : (
              <>
                {s.returns.map(r => (
              <div key={r.month} style={{ display: 'grid', gridTemplateColumns: 'minmax(140px, 1fr) minmax(160px, 1fr) minmax(160px, 1fr) minmax(220px, 2fr)', gap: '10px', fontSize: '0.85rem', alignItems: 'baseline' }}>
                <strong>{r.month_name}{r.in_progress ? ' (so far)' : ''}</strong>
                <span style={r.gstr1_past ? muted : undefined}>GSTR-1 by {day(r.gstr1_due)}{r.gstr1_past ? ' (date passed)' : ''}</span>
                <span style={r.gstr3b_past ? muted : undefined}>GSTR-3B + pay {inr(r.gst_paise)} by {day(r.gstr3b_due)}{r.gstr3b_past ? ' (date passed)' : ''}</span>
                <span style={muted}>{r.invoices} invoice{r.invoices === 1 ? '' : 's'}, {inr(r.taxable_paise)} taxable · {splitText(r)}</span>
              </div>
            ))}
                <span style={muted}>
                  Set how you file GST in <button onClick={onOpenSetup} style={{ all: 'unset', cursor: 'pointer', textDecoration: 'underline' }}>Setup</button> to get each return on Today before it is due, and mark it filed here.
                </span>
              </>
            )}
            <span style={muted}>
              GST counts every approved invoice in the month of its invoice date, paid or not. The amount is the GST we charged;
              what you pay is less any input tax credit. Check with your CA before filing.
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
