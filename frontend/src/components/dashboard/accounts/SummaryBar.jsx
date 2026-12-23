import React, { useState } from 'react';
import { ChevronDown, ChevronRight, AlertTriangle, Check, Undo2 } from 'lucide-react';
import { card, muted, label, inr, day, overdueStyle, post, todayISO, smallBtn, input, pill } from './accountsShared.js';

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

const RED = '#f87171';
const YELLOW = '#fbbf24';
const GREEN = '#4ade80';

/** One return in the GST list, with Mark paid (or filed, for GSTR-1) and Undo. */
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
  const done = r.pays ? 'Paid' : 'Filed';
  const status = r.filed_on
    ? { text: `${done} ${day(r.filed_on)}`, color: GREEN }
    : r.with_gstr3b === 'due' ? { text: 'Pay with GSTR-3B', color: RED }
    : r.overdue ? { text: `Late, was due ${day(r.due_on)}`, color: RED }
      : { text: `Due ${day(r.due_on)}${r.days_left <= 7 ? ` (${r.days_left === 0 ? 'today' : `${r.days_left}d`})` : ''}`, color: r.days_left <= 7 ? YELLOW : null };
  const detail = !r.pays
    ? `Filing only · ${r.invoices} invoice${r.invoices === 1 ? '' : 's'}${r.in_progress ? ' so far' : ''}`
    : r.with_gstr3b === 'due'
      ? `Not paid: its ${inr(r.gst_paise)} is now in the ${r.gstr3b_period_label} GSTR-3B`
    : r.paid_before_paise || r.separate_paise
      ? `${inr(r.gst_paise)} GST in the quarter${r.paid_before_paise ? ` less ${inr(r.paid_before_paise)} paid by PMT-06` : ''}${r.separate_paise ? ` less ${inr(r.separate_paise)} on its own PMT-06` : ''}`
      : `${inr(r.gst_paise)} GST on ${r.invoices} invoice${r.invoices === 1 ? '' : 's'}${r.in_progress ? ' so far' : ''}`;
  return (
    <div style={{ borderTop: '1px solid var(--border-subtle)', padding: '8px 0' }}>
      <div className="acc-row">
        <div className="acc-row-main">
          <strong>{r.name}<span style={{ ...muted, display: 'block', fontWeight: 400 }}>{r.period_label}</span></strong>
          <span style={muted}>{detail}{r.filed_note ? ` · ${r.filed_note}` : ''}</span>
        </div>
        <div className="acc-row-end">
          <span style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
            {r.pays && r.with_gstr3b !== 'due' && <span style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap', color: r.overdue ? RED : undefined }}>{inr(r.to_pay_paise)}</span>}
            <span style={{ ...(status.color ? pill(status.color) : muted), whiteSpace: 'nowrap' }}>{status.text}</span>
          </span>
          <span>
            {r.filed_on
              ? <button className="btn btn-secondary" style={smallBtn} disabled={busy} onClick={() => act('/gst-returns/unfiled', id, `Marked not ${done.toLowerCase()}`)}><Undo2 size={13} /> Undo</button>
              : !marking && !r.in_progress && r.with_gstr3b !== 'due' && <button className="btn btn-primary" style={smallBtn} onClick={() => setMarking(true)}><Check size={13} /> {r.pays ? 'Mark paid' : 'Mark filed'}</button>}
          </span>
        </div>
      </div>
      {marking && (
        <div style={{ display: 'flex', gap: '6px', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: '8px' }}>
          <span style={muted}>{done} on</span>
          <input type="date" style={{ ...input, width: 'auto', padding: '5px 8px' }} value={f.filed_on} onChange={e => setF({ ...f, filed_on: e.target.value })} />
          <input style={{ ...input, width: '200px', padding: '5px 8px' }} value={f.note} onChange={e => setF({ ...f, note: e.target.value })} placeholder={r.pays ? 'Challan (CPIN/CIN) or note' : 'ARN or note (optional)'} />
          <button className="btn btn-primary" style={smallBtn} disabled={busy} onClick={() => act('/gst-returns/filed', { ...id, ...f }, `${r.name} · ${r.period_label}: marked ${done.toLowerCase()}`)}>Save</button>
          <button className="btn btn-secondary" style={smallBtn} onClick={() => setMarking(false)}>Cancel</button>
        </div>
      )}
    </div>
  );
}

/** "Paid everything up to <month>": for returns paid before this list existed. */
function PaidUpTo({ onChanged, showToast }) {
  const [month, setMonth] = useState('');
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!month) return;
    const [y, m] = month.split('-');
    const name = new Date(Date.UTC(+y, +m - 1, 1)).toLocaleString('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
    if (!window.confirm(`Mark every GST return up to ${name} as paid (and GSTR-1s as filed), each on its due date?`)) return;
    setBusy(true);
    try {
      const r = await post('/gst-returns/paid-up-to', { month });
      onChanged(r);
      showToast?.(r.marked ? `${r.marked} return${r.marked === 1 ? '' : 's'} marked up to ${name}` : `Nothing left to mark up to ${name}`, 'success');
      setMonth('');
    } catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };
  return (
    <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', fontSize: '0.82rem' }}>
      <span style={muted}>Already paid some before this list? Mark everything up to</span>
      <input type="month" style={{ ...input, width: 'auto', padding: '5px 8px' }} value={month} max={todayISO().slice(0, 7)} onChange={e => setMonth(e.target.value)} />
      <button className="btn btn-secondary" style={smallBtn} disabled={!month || busy} onClick={run}>Mark paid</button>
    </div>
  );
}

export default function SummaryBar({ summary: s, onOpenSetup, onOpenPeople, onOpenBooks, onChanged, showToast }) {
  const [open, setOpen] = useState(false);
  if (!s) return null;
  const gst = s.gst || { plan: {}, returns: [], late: {} };
  const late = gst.late || {};
  const upcoming = gst.returns.filter(r => !r.filed_on && !r.overdue && !r.with_gstr3b);
  const nextReturn = upcoming.find(r => r.pays) || upcoming[0];
  // Late first (oldest at the top), then what is coming, then what is done (newest first).
  const ordered = [
    ...gst.returns.filter(r => !r.filed_on && (r.overdue || r.with_gstr3b === 'due')),
    ...gst.returns.filter(r => !r.filed_on && !r.overdue && r.with_gstr3b !== 'due'),
    ...gst.returns.filter(r => r.filed_on).reverse(),
  ];
  const openGst = () => setOpen(true);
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
        <Tile name={`Total revenue, ${s.fy.label}`} value={inr(s.fy.revenue_paise)} sub={`${s.month.name}: ${inr(s.month.revenue_paise)} · before GST`} />
        <Tile name={`TDS to be received, ${s.fy.label}`} value={inr(s.tds.total_paise)}
          sub={s.tds.expected_paise
            ? `${inr(s.tds.confirmed_paise)} confirmed · ${inr(s.tds.expected_paise)} estimated on ${s.tds.expected_count} invoice${s.tds.expected_count === 1 ? '' : 's'}`
            : s.tds.confirmed_paise ? 'Confirmed: deducted by clients' : 'No TDS recorded or expected'} />
        <Tile name={`Received, ${s.month.name}`} value={inr(s.month.received_paise)} sub={`${s.fy.label}: ${inr(s.fy.received_paise)}`} />
        {profit && (profit.month.costs_paise || profit.fy.costs_paise
          ? <Tile name={`Profit, ${s.fy.label}`} value={inr(profit.fy.profit_paise)} tone={profit.fy.profit_paise < 0 ? 'red' : 'green'}
            onClick={onOpenBooks}
            sub={`After ${inr(profit.fy.costs_paise)} costs${profit.fy.unsorted_count ? ` · ${profit.fy.unsorted_count} payments not sorted yet` : ''} · ${s.month.name}: ${inr(profit.month.profit_paise)}`} />
          : <Tile name={`Profit, ${s.fy.label}`} value="No costs added" onClick={onOpenBooks}
            sub="Would only repeat revenue. Import the bank statement and sort payments to see profit" />)}
        {late.count > 0 || late.filings > 0
          ? <Tile name="GST late" value={inr(late.paise)} tone="red" onClick={openGst}
            sub={[
              late.count ? `${late.count} payment${late.count === 1 ? '' : 's'} late since ${day(late.oldest_due_on)}` : null,
              late.filings ? `${late.filings} GSTR-1 not filed` : null,
              nextReturn ? `next ${inr(nextReturn.to_pay_paise)} by ${day(nextReturn.due_on)}` : null,
            ].filter(Boolean).join(' · ')} />
          : nextReturn
          ? <Tile name={`GST due ${day(nextReturn.due_on)}`} value={inr(nextReturn.to_pay_paise)} onClick={openGst}
            sub={`${nextReturn.name} · ${nextReturn.period_label}${nextReturn.in_progress ? ' so far' : ''}`}
            tone={nextReturn.to_pay_paise > 0 ? 'yellow' : null} />
          : <Tile name={`GST due ${day(due.gstr3b_due)}`} value={inr(due.gst_paise)} sub={`${due.month_name}${due.in_progress ? ' so far' : ''} · GSTR-3B${gst.plan.filing ? '' : ' · monthly dates'}`}
            tone={due.gst_paise > 0 ? 'yellow' : null} />}
        {people && <Tile name="Staff & freelancers due" value={inr(people.paise)} onClick={onOpenPeople}
          tone={people.overdue_paise > 0 ? 'red' : people.paise > 0 ? 'yellow' : null}
          sub={people.overdue_paise > 0 ? `${inr(people.overdue_paise)} late on ${people.overdue_count} payment${people.overdue_count === 1 ? '' : 's'}`
            : people.count ? `${people.count} to pay · next ${day(people.next_due_on)}` : 'Nothing to pay'} />}
      </div>

      <div style={{ ...card, marginTop: '10px', marginBottom: 0, padding: '10px 14px' }}>
        <button onClick={() => setOpen(!open)} style={{ all: 'unset', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', width: '100%' }}>
          {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
          <strong style={{ fontSize: '0.9rem' }}>GST and compliance</strong>
          <span style={{ ...muted, marginLeft: 'auto', textAlign: 'right' }}>
            {(late.count > 0 || late.filings > 0) && <span style={{ color: RED }}>{inr(late.paise)} GST late · </span>}
            {s.checks.length ? <span style={overdueStyle}><AlertTriangle size={12} style={{ verticalAlign: '-2px' }} /> {s.checks.length} thing{s.checks.length === 1 ? '' : 's'} missing for GST invoices</span> : 'Nothing missing'}
            {s.drafts.count > 0 && ` · ${s.drafts.count} draft${s.drafts.count === 1 ? '' : 's'} waiting (${inr(s.drafts.paise)})`}
          </span>
        </button>
        {open && (
          <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {gst.plan.filing ? (
              <div>
                <div style={{ ...label, color: 'var(--text-muted)', marginBottom: '2px' }}>
                  GST returns since {day(gst.track_from)} ({gst.plan.filing === 'quarterly' ? 'quarterly, QRMP' : 'monthly'}) · on Today {gst.plan.remind_days} days before
                </div>
                {gst.returns.length === 0 && <span style={muted}>Nothing due in the next 75 days.</span>}
                {ordered.map(r => <ReturnRow key={r.key} r={r} onChanged={onChanged} showToast={showToast} />)}
                <div style={{ borderTop: '1px solid var(--border-subtle)', paddingTop: '10px', marginTop: '2px' }}>
                  <PaidUpTo onChanged={onChanged} showToast={showToast} />
                </div>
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
