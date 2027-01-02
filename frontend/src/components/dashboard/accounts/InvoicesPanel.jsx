import React, { useState, useEffect, useCallback } from 'react';
import { Plus, Send, Download, Bell, Check, X, CalendarClock, RefreshCw, MessageCircle, FileText, Undo2 } from 'lucide-react';
import {
  api, post, put, card, muted, label, pill, input, smallBtn, overdueStyle, inr, day, todayISO, paiseToInput,
  STATUS_LABEL, STATUS_COLOR, download, isPhone, gstinState, lineToForm, emptyLine,
} from './accountsShared.js';
import LinesEditor from './LinesEditor.jsx';
import { Tabs } from './ui.jsx';
import { authFetch } from '../../../api.js';

/**
 * Accounts → Invoices. Draft, then approve (which numbers it, and emails the
 * PDF if asked), then send, unapprove, remind, move the due date, mark paid or void. Download PDF and
 * Share on WhatsApp are on every approved invoice.
 */

const FILTERS = [['', 'All'], ['draft', 'Drafts'], ['open', 'Unpaid'], ['overdue', 'Overdue'], ['paid', 'Paid'], ['void', 'Void']];

/** First and last day of the month a date is in. */
function monthOf(date) {
  const [y, m] = date.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, '0');
  return [`${y}-${mm}-01`, `${y}-${mm}-${last}`];
}

function NewDraft({ overview, onMade, showToast }) {
  const clients = overview?.clients || [];
  const settings = overview?.settings || {};
  const services = overview?.services || [];
  const gst = settings.tax_percent ?? '18';
  const [from, to] = monthOf(todayISO());
  const blank = { client_id: '', kind: 'recurring', period_from: from, period_to: to, description: '', discount_percent: '', discount_fixed: '', tds_percent: '' };
  const [open, setOpen] = useState(false);
  const [f, setF] = useState(blank);
  const [lines, setLines] = useState([emptyLine(gst)]);
  const [busy, setBusy] = useState(false);
  const client = clients.find(c => String(c.client_id) === String(f.client_id));

  /** A monthly invoice starts from the client's monthly services; a one-off from an empty line. */
  const startLines = (c, kind) => {
    if (kind === 'recurring' && c?.lines?.length) return c.lines.map(lineToForm);
    if (kind === 'recurring' && c?.price_paise) return [{ ...emptyLine(gst), name: 'Hyphening Media services', rate: paiseToInput(c.price_paise) }];
    return [emptyLine(gst)];
  };
  const chooseClient = (id) => {
    const c = clients.find(x => String(x.client_id) === id);
    setF({ ...f, client_id: id, tds_percent: c?.tds_percent ?? '', discount_percent: c?.discount_percent ?? '', discount_fixed: c?.discount_fixed ?? '' });
    setLines(startLines(c, f.kind));
  };
  const chooseKind = (kind) => { setF({ ...f, kind }); setLines(startLines(client, kind)); };

  const make = async () => {
    setBusy(true);
    try {
      const body = {
        client_id: f.client_id, kind: f.kind, lines, description: f.description,
        discount_percent: f.discount_percent, discount_fixed: f.discount_fixed, tds_percent: f.tds_percent,
        ...(f.kind === 'recurring' ? { period_from: f.period_from, period_to: f.period_to } : {}),
      };
      const inv = await post('/invoices', body);
      showToast?.('Draft made. Nothing has been sent.', 'success');
      setOpen(false); setF(blank); setLines([emptyLine(gst)]);
      onMade(inv.id);
    } catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };
  if (!open) return <button className="btn btn-primary" onClick={() => setOpen(true)}><Plus size={14} /> New invoice</button>;
  const field = { display: 'flex', flexDirection: 'column', gap: '4px' };
  return (
    <div style={{ ...card, borderColor: 'var(--border-hover)', width: '100%' }}>
      <h3 style={{ margin: '0 0 12px' }}>New invoice</h3>
      <div style={{ display: 'flex', gap: '8px', marginBottom: '12px' }}>
        <button className={`btn ${f.kind === 'recurring' ? 'btn-primary' : 'btn-secondary'}`} style={smallBtn} onClick={() => chooseKind('recurring')}>Monthly</button>
        <button className={`btn ${f.kind === 'one_off' ? 'btn-primary' : 'btn-secondary'}`} style={smallBtn} onClick={() => chooseKind('one_off')}>One-off (e.g. web development)</button>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', marginBottom: '12px' }}>
        <label style={field}>
          <span style={label}>Client</span>
          <select style={input} value={f.client_id} onChange={e => chooseClient(e.target.value)}>
            <option value="">Choose…</option>
            {clients.map(c => <option key={c.client_id} value={c.client_id}>{c.client_name}</option>)}
          </select>
        </label>
        {f.kind === 'recurring' && <>
          <label style={field}><span style={label}>Period from</span><input style={input} type="date" value={f.period_from} onChange={e => setF({ ...f, period_from: e.target.value })} /></label>
          <label style={field}><span style={label}>Period to</span><input style={input} type="date" value={f.period_to} onChange={e => setF({ ...f, period_to: e.target.value })} /></label>
        </>}
        <label style={field}><span style={label}>Discount % (optional)</span><input style={input} inputMode="decimal" value={f.discount_percent} onChange={e => setF({ ...f, discount_percent: e.target.value, discount_fixed: e.target.value ? '' : f.discount_fixed })} /></label>
        <label style={field}><span style={label}>Or fixed discount ₹</span><input style={input} inputMode="decimal" value={f.discount_fixed} onChange={e => setF({ ...f, discount_fixed: e.target.value, discount_percent: e.target.value ? '' : f.discount_percent })} /></label>
        <label style={field}><span style={label}>TDS % (if they deduct)</span><input style={input} inputMode="decimal" value={f.tds_percent} onChange={e => setF({ ...f, tds_percent: e.target.value })} /></label>
      </div>
      {client && !client.billing_tax_id && !client.state_code && <p style={{ ...muted, color: '#fbbf24', margin: '0 0 8px' }}>{client.client_name} has no GSTIN or state yet, so GST will not be split. Add them in Setup → Clients.</p>}
      {client && f.kind === 'recurring' && !client.lines.length && <p style={{ ...muted, margin: '0 0 8px' }}>{client.client_name} has no services saved yet. Add them in Setup → Clients so every invoice fills itself in.</p>}
      <LinesEditor lines={lines} onChange={setLines} services={services} defaultGst={gst} currency={client?.currency || 'INR'}
        supplierState={gstinState(settings.supplier_tax_id)} clientState={client?.state_code || null}
        discountPercent={f.discount_percent} discountFixed={f.discount_fixed} tdsPercent={f.tds_percent} />
      <label style={{ ...field, marginTop: '12px' }}>
        <span style={label}>Invoice title (optional)</span>
        <input style={input} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} placeholder="Empty: the services' names and the period" />
      </label>
      <div style={{ display: 'flex', gap: '8px', marginTop: '12px' }}>
        <button className="btn btn-primary" disabled={busy || !f.client_id} onClick={make}>Make draft</button>
        <button className="btn btn-secondary" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}

/**
 * Share on WhatsApp. On a phone with the share sheet, the PDF itself goes to
 * WhatsApp. Elsewhere, wa.me opens with a short message and a signed link that
 * dies in 7 days. Never a public, guessable URL.
 */
function WhatsAppShare({ inv, showToast }) {
  const [ready, setReady] = useState(null); // a prepared file, when the phone needs a second tap
  const [busy, setBusy] = useState(false);
  const fileText = `Invoice ${inv.invoice_no}: ${inv.balance_paise > 0 ? inr(inv.balance_paise, inv.currency) : inr(inv.total_paise, inv.currency)}${inv.status === 'paid' ? ' (paid)' : `, due ${day(inv.due_on)}`}.`;

  const viaLink = async () => {
    const s = await post(`/invoices/${inv.id}/share-link`);
    window.open(s.wa_url, '_blank', 'noopener');
    if (!s.whatsapp) showToast?.('No WhatsApp number for this client: choose the chat in WhatsApp.', 'info');
  };

  const shareFile = async (file) => {
    await navigator.share({ files: [file], title: `Invoice ${inv.invoice_no}`, text: fileText });
    setReady(null);
  };

  const share = async () => {
    setBusy(true);
    try {
      if (isPhone() && navigator.canShare) {
        const res = await authFetch(`/api/accounts/invoices/${inv.id}/pdf`);
        if (!res.ok) throw new Error('Could not get the PDF');
        const name = (res.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/)?.[1] || `${inv.invoice_no}.pdf`;
        const file = new File([await res.blob()], name, { type: 'application/pdf' });
        if (navigator.canShare({ files: [file] })) {
          try { await shareFile(file); return; }
          catch (e) {
            if (e.name === 'AbortError') return; // they closed the share sheet
            if (e.name === 'NotAllowedError') { setReady(file); return; } // the tap expired while the PDF loaded
            throw e;
          }
        }
      }
      await viaLink();
    } catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };

  if (ready) {
    return <button className="btn btn-success" style={smallBtn} onClick={() => shareFile(ready).catch(e => e.name !== 'AbortError' && showToast?.(e.message, 'error'))}><MessageCircle size={13} /> Tap to share PDF</button>;
  }
  return <button className="btn btn-secondary" style={smallBtn} disabled={busy} onClick={share}><MessageCircle size={13} /> Share on WhatsApp</button>;
}

/** Approved but never emailed reads "Approved", not "Sent". */
const statusLabel = (inv) => (inv.status === 'sent' && !inv.sent_at && !inv.reminded_at && !inv.source ? 'Approved' : STATUS_LABEL[inv.status]);

function InvoiceDetail({ invoiceId, onChanged, onClose, showToast, mail, overview }) {
  const [data, setData] = useState(null);
  const [mode, setMode] = useState(null); // 'approve' | 'remind' | 'due' | 'paid' | 'edit'
  const [f, setF] = useState({});
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try { setData(await api(`/invoices/${invoiceId}`)); }
    catch (e) { showToast?.(e.message, 'error'); }
  }, [invoiceId, showToast]);
  useEffect(() => { load(); setMode(null); }, [load]);

  if (!data) return <div style={card}><span style={muted}>Loading…</span></div>;
  const inv = data.invoice;
  const open = ['sent', 'partially_paid'].includes(inv.status);

  const act = async (fn, ok) => {
    setBusy(true);
    try {
      const out = await fn();
      if (out?.sent === false) showToast?.(`Approved as ${out.invoice.invoice_no}, but not emailed: ${out.send_error}`, 'error');
      else if (ok) showToast?.(typeof ok === 'function' ? ok(out) : ok, 'success');
      setMode(null);
      if (out?.deleted) { onClose(); onChanged(); return; }
      await load(); onChanged();
    } catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };
  const mailNote = mail.mode === 'outbox' ? ' (development: written to data/outbox, not emailed)' : '';

  return (
    <div style={{ ...card, borderColor: 'var(--border-hover)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', alignItems: 'baseline' }}>
        <div>
          <div style={{ display: 'flex', gap: '10px', alignItems: 'baseline', flexWrap: 'wrap' }}>
            <h3 style={{ margin: 0 }}>{inv.invoice_no || 'Draft, number given on approval'}</h3>
            <span style={pill(STATUS_COLOR[inv.status])}>{statusLabel(inv)}</span>
            {inv.overdue && <span style={overdueStyle}>Overdue by {inv.days_overdue} day{inv.days_overdue === 1 ? '' : 's'}</span>}
          </div>
          <div style={{ marginTop: '4px' }}>{inv.client_name} · {inv.description}{inv.kind === 'one_off' ? <span style={{ ...muted, marginLeft: '6px' }}>(one-off)</span> : null}</div>
        </div>
        <button className="btn btn-secondary" style={smallBtn} onClick={onClose}><X size={13} /> Close</button>
      </div>

      {inv.lines?.length > 0 && mode !== 'edit' && (
        <div style={{ overflowX: 'auto', margin: '14px 0 0' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem', minWidth: '620px' }}>
            <thead><tr style={{ color: 'var(--text-muted)', textAlign: 'right' }}>
              {['Service', 'HSN/SAC', 'Qty', 'Rate', 'Taxable', 'GST', 'Total'].map((h, i) => <th key={h} style={{ ...label, padding: '4px 6px', textAlign: i < 2 ? 'left' : 'right' }}>{h}</th>)}
            </tr></thead>
            <tbody>{inv.lines.map(l => (
              <tr key={l.id} style={{ borderTop: '1px solid var(--border-subtle)' }}>
                <td style={{ padding: '6px' }}><strong>{l.name}</strong>{l.description && <div style={muted}>{l.description}</div>}</td>
                <td style={{ padding: '6px' }}>{l.sac_code || <span style={{ color: '#fbbf24' }}>missing</span>}</td>
                <td style={{ padding: '6px', textAlign: 'right' }}>{l.qty}</td>
                <td style={{ padding: '6px', textAlign: 'right' }}>{inr(l.rate_paise, inv.currency)}</td>
                <td style={{ padding: '6px', textAlign: 'right' }}>{inr(l.taxable_paise, inv.currency)}</td>
                <td style={{ padding: '6px', textAlign: 'right' }}>{inr(l.cgst_paise + l.sgst_paise + l.igst_paise + (inv.tax_kind === 'gst' ? l.total_paise - l.taxable_paise : 0), inv.currency)} <span style={muted}>{l.gst_percent}%</span></td>
                <td style={{ padding: '6px', textAlign: 'right' }}>{inr(l.total_paise, inv.currency)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '10px', margin: '14px 0' }}>
        {inv.discount_paise > 0 && <div><div style={label}>Discount{inv.discount_percent ? ` ${inv.discount_percent}%` : ''}</div>−{inr(inv.discount_paise, inv.currency)}</div>}
        <div><div style={label}>Before tax</div>{inr(inv.subtotal_paise, inv.currency)}</div>
        {inv.tax_kind === 'cgst_sgst' && <div><div style={label}>CGST + SGST</div>{inr(inv.cgst_paise, inv.currency)} + {inr(inv.sgst_paise, inv.currency)}</div>}
        {inv.tax_kind === 'igst' && <div><div style={label}>IGST</div>{inr(inv.igst_paise, inv.currency)}</div>}
        {(inv.tax_kind === 'gst' || (!inv.lines?.length && inv.tax_kind && !inv.cgst_paise && !inv.igst_paise)) && <div><div style={label}>{inv.tax_kind === 'gst' ? 'GST (not split)' : `Tax${inv.tax_percent ? ` ${inv.tax_percent}%` : ''}`}</div>{inr(inv.tax_paise, inv.currency)}</div>}
        {inv.tds_paise > 0 && <div><div style={label}>TDS {inv.tds_percent}% · they transfer</div>{inr(inv.net_payable_paise, inv.currency)}</div>}
        {inv.place_of_supply_name && <div><div style={label}>Place of supply</div>{inv.place_of_supply_name}</div>}
        <div><div style={label}>Total</div><strong>{inr(inv.total_paise, inv.currency)}</strong></div>
        {inv.status !== 'draft' && <div><div style={label}>Balance</div>{inr(inv.balance_paise, inv.currency)}</div>}
        {inv.issued_on && inv.status !== 'draft' && <div><div style={label}>Issued</div>{day(inv.issued_on)}</div>}
        {inv.due_on && inv.status !== 'draft' && <div><div style={label}>Due</div>{day(inv.due_on)}</div>}
      </div>

      <div style={{ ...muted, display: 'flex', flexDirection: 'column', gap: '2px', marginBottom: '12px' }}>
        {inv.status === 'draft' && <span>{inv.invoice_no ? `Unapproved. It keeps the number ${inv.invoice_no}, and gets new dates when you approve it.` : 'A draft has no number and has not been sent. Approving it gives it one.'} If you also send it, it goes to: {data.recipients.length ? data.recipients.join(', ') : 'nobody yet (add an email in Setup)'}.</span>}
        {inv.sent_at && <span>Emailed {day(inv.sent_at)} to {inv.sent_to.join(', ')}</span>}
        {inv.reminded_at && <span>Last reminder {day(inv.reminded_at)}</span>}
        {inv.send_error && <span style={{ color: '#fbbf24' }}>Last send failed: {inv.send_error}</span>}
        {inv.source === 'zoho' && <span>Brought in from Zoho Invoice, where it was raised and sent. It is never emailed from here.</span>}
        {inv.source === 'muse-ing' && <span>Raised on Muse-ing to {inv.bill_to?.name}, out of a booking payment. Only this part is our income: in Accounts, split the bank payment, match this much here, and sort the rest as money held for Muse-ing’s artists.</span>}
        {inv.paid_at && <span>Paid {day(inv.paid_at)}{inv.paid_note ? `: ${inv.paid_note}` : ''}</span>}
        {inv.adjusted_paise > 0 && <span>Settled without cash: {inr(inv.adjusted_paise, inv.currency)} (TDS, bank charges or discount)</span>}
        {data.payments.map(p => (
          <span key={p.id}>Received {inr(p.received_paise, inv.currency)} on {day(p.paid_on)}{p.reference ? ` (bank ref ${p.reference})` : p.note ? ` (${p.note})` : ''}{p.adjustment_kind ? `, plus ${inr(p.adjustment_paise, inv.currency)} as ${p.adjustment_kind.replace('_', ' ')}` : ''}</span>
        ))}
      </div>

      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <button className="btn btn-secondary" style={smallBtn} onClick={() => download(`/api/accounts/invoices/${inv.id}/pdf`).catch(e => showToast?.(e.message, 'error'))}>
          <Download size={13} /> Download PDF
        </button>
        {inv.status === 'draft' && <>
          <button className="btn btn-primary" style={smallBtn} onClick={() => { setMode('approve'); setF({ message: inv.message || '', due_on: '' }); }}><Check size={13} /> Approve…</button>
          <button className="btn btn-secondary" style={smallBtn} onClick={() => {
            setMode('edit');
            setF({
              description: inv.description, discount_percent: inv.discount_percent ?? '', discount_fixed: inv.discount_fixed ?? '', tds_percent: inv.tds_percent ?? '', save_as_monthly: false,
              lines: inv.lines?.length ? inv.lines.map(lineToForm) : [{ ...emptyLine(inv.tax_percent ?? ''), name: inv.description, rate: paiseToInput(inv.subtotal_paise) }],
            });
          }}><FileText size={13} /> Edit</button>
          <button className="btn btn-secondary" style={smallBtn} disabled={busy} onClick={() => window.confirm(inv.invoice_no ? `Void ${inv.invoice_no}? It keeps its number and is marked cancelled.` : 'Delete this draft?') && act(() => post(`/invoices/${inv.id}/void`), inv.invoice_no ? 'Invoice voided' : 'Draft deleted')}><X size={13} /> {inv.invoice_no ? 'Void' : 'Delete draft'}</button>
        </>}
        {inv.status !== 'draft' && inv.status !== 'void' && <WhatsAppShare inv={inv} showToast={showToast} />}
        {open && <>
          {!inv.sent_at && <button className="btn btn-primary" style={smallBtn} disabled={busy} onClick={() => act(() => post(`/invoices/${inv.id}/send`), (o) => `Sent to ${o.sent_to.join(', ')}${mailNote}`)}><Send size={13} /> Send now</button>}
          <button className="btn btn-secondary" style={smallBtn} onClick={() => { setMode('remind'); setF({ message: '' }); }}><Bell size={13} /> Send reminder</button>
          <button className="btn btn-secondary" style={smallBtn} onClick={() => { setMode('due'); setF({ due_on: inv.due_on }); }}><CalendarClock size={13} /> Change due date</button>
          <button className="btn btn-secondary" style={smallBtn} onClick={() => { setMode('paid'); setF({ paid_on: todayISO(), note: '' }); }}><Check size={13} /> Mark paid</button>
          {inv.amount_paid_paise === 0 && inv.adjusted_paise === 0 && inv.status === 'sent' && !inv.sent_at && !inv.reminded_at && !inv.source && (
            <button className="btn btn-secondary" style={smallBtn} disabled={busy} onClick={() => window.confirm(`Unapprove ${inv.invoice_no}? It goes back to a draft and keeps its number. If you already shared it on WhatsApp or as a PDF, the client still has that copy.`) && act(() => post(`/invoices/${inv.id}/unapprove`), `${inv.invoice_no} is a draft again`)}><Undo2 size={13} /> Unapprove</button>
          )}
          {inv.amount_paid_paise === 0 && inv.adjusted_paise === 0 && inv.status === 'sent' && (
            <button className="btn btn-secondary" style={smallBtn} disabled={busy} onClick={() => window.confirm(`Void ${inv.invoice_no}? It keeps its number and is marked cancelled.`) && act(() => post(`/invoices/${inv.id}/void`), 'Invoice voided')}><X size={13} /> Void</button>
          )}
        </>}
      </div>

      {mode === 'approve' && (
        <div style={{ marginTop: '14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <span style={label}>A personal message at the top of the email (optional)</span>
          <textarea style={{ ...input, minHeight: '70px' }} value={f.message} onChange={e => setF({ ...f, message: e.target.value })} placeholder="Hi, here's this month's invoice. Thanks!" />
          <label style={{ display: 'flex', gap: '8px', alignItems: 'center', fontSize: '0.85rem' }}>Due date (empty: the usual days to pay)
            <input type="date" style={{ ...input, width: 'auto' }} value={f.due_on} onChange={e => setF({ ...f, due_on: e.target.value })} />
          </label>
          {mail.problem
            ? <span style={{ ...muted, color: '#fbbf24' }}>{mail.problem} Until then, the invoice will be approved but {mail.mode === 'off' ? 'not' : 'probably not'} emailed.</span>
            : <span style={muted}>Sends from {mail.from}{mailNote}.</span>}
          <div style={{ display: 'flex', gap: '8px' }}>
            <button className="btn btn-primary" disabled={busy} onClick={() => act(() => post(`/invoices/${inv.id}/approve`, f), (o) => `${o.invoice.invoice_no} approved and sent to ${o.sent_to.join(', ')}${mailNote}`)}><Send size={13} /> Approve and send</button>
            <button className="btn btn-secondary" disabled={busy} onClick={() => act(() => post(`/invoices/${inv.id}/approve`, { ...f, send: false }), (o) => `${o.invoice.invoice_no} approved, not emailed`)}><Check size={13} /> Approve only</button>
            <button className="btn btn-secondary" onClick={() => setMode(null)}>Cancel</button>
          </div>
        </div>
      )}
      {mode === 'edit' && (() => {
        const client = overview?.clients?.find(c => c.client_id === inv.client_id);
        return (
          <div style={{ marginTop: '14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <LinesEditor lines={f.lines} onChange={(lines) => setF({ ...f, lines })} services={overview?.services || []} defaultGst={overview?.settings?.tax_percent ?? '18'}
              currency={inv.currency} supplierState={gstinState(overview?.settings?.supplier_tax_id)} clientState={client?.state_code || null}
              discountPercent={f.discount_percent} discountFixed={f.discount_fixed} tdsPercent={f.tds_percent} />
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr', gap: '8px' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}><span style={label}>Invoice title</span><input style={input} value={f.description} onChange={e => setF({ ...f, description: e.target.value })} /></label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}><span style={label}>Discount %</span><input style={input} inputMode="decimal" value={f.discount_percent} onChange={e => setF({ ...f, discount_percent: e.target.value, discount_fixed: e.target.value ? '' : f.discount_fixed })} /></label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}><span style={label}>Or fixed ₹</span><input style={input} inputMode="decimal" value={f.discount_fixed} onChange={e => setF({ ...f, discount_fixed: e.target.value, discount_percent: e.target.value ? '' : f.discount_percent })} /></label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}><span style={label}>TDS %</span><input style={input} inputMode="decimal" value={f.tds_percent} onChange={e => setF({ ...f, tds_percent: e.target.value })} /></label>
            </div>
            {inv.kind === 'recurring' && (
              <label style={{ display: 'flex', gap: '8px', alignItems: 'center', fontSize: '0.85rem' }}>
                <input type="checkbox" checked={f.save_as_monthly} onChange={e => setF({ ...f, save_as_monthly: e.target.checked })} />
                Use these lines every month from now on (saves them as {inv.client_name}'s monthly services)
              </label>
            )}
            <div style={{ display: 'flex', gap: '8px' }}>
              <button className="btn btn-primary" disabled={busy} onClick={() => act(() => put(`/invoices/${inv.id}`, f), 'Draft saved')}>Save draft</button>
              <button className="btn btn-secondary" onClick={() => setMode(null)}>Cancel</button>
            </div>
          </div>
        );
      })()}
      {mode === 'remind' && (
        <div style={{ marginTop: '14px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <textarea style={{ ...input, minHeight: '60px' }} value={f.message} onChange={e => setF({ ...f, message: e.target.value })} placeholder="A personal line for the reminder (optional)" />
          <div style={{ display: 'flex', gap: '8px' }}>
            <button className="btn btn-primary" disabled={busy} onClick={() => act(() => post(`/invoices/${inv.id}/remind`, f), (o) => `Reminder sent to ${o.sent_to.join(', ')}${mailNote}`)}><Bell size={13} /> Send reminder</button>
            <button className="btn btn-secondary" onClick={() => setMode(null)}>Cancel</button>
          </div>
        </div>
      )}
      {mode === 'due' && (
        <div style={{ marginTop: '14px', display: 'flex', gap: '8px', alignItems: 'center' }}>
          <input type="date" style={{ ...input, width: 'auto' }} value={f.due_on} onChange={e => setF({ ...f, due_on: e.target.value })} />
          <button className="btn btn-primary" disabled={busy} onClick={() => act(() => post(`/invoices/${inv.id}/due-date`, f), 'Due date changed')}>Save</button>
          <button className="btn btn-secondary" onClick={() => setMode(null)}>Cancel</button>
        </div>
      )}
      {mode === 'paid' && (
        <div style={{ marginTop: '14px', display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <input type="date" style={{ ...input, width: 'auto' }} value={f.paid_on} onChange={e => setF({ ...f, paid_on: e.target.value })} />
          <input style={{ ...input, flex: 1, minWidth: '200px' }} value={f.note} onChange={e => setF({ ...f, note: e.target.value })} placeholder="Note (e.g. paid by cheque 001234)" />
          <button className="btn btn-primary" disabled={busy} onClick={() => act(() => post(`/invoices/${inv.id}/mark-paid`, f), 'Marked paid')}>Mark paid</button>
          <button className="btn btn-secondary" onClick={() => setMode(null)}>Cancel</button>
        </div>
      )}
    </div>
  );
}

export default function InvoicesPanel({ startClient, overview, showToast, onChanged }) {
  const [filter, setFilter] = useState('');
  const [clientId, setClientId] = useState(String(startClient || ''));
  const [invoices, setInvoices] = useState([]);
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const q = new URLSearchParams();
      if (filter) q.set('status', filter);
      if (clientId) q.set('client_id', clientId);
      setInvoices((await api(`/invoices?${q}`)).invoices);
    } catch (e) { showToast?.(e.message, 'error'); }
    finally { setLoading(false); }
  }, [filter, clientId, showToast]);
  useEffect(() => { load(); }, [load]);

  const clients = overview?.clients || [];
  const outstanding = invoices.filter(i => ['sent', 'partially_paid'].includes(i.status)).reduce((s, i) => s + i.balance_paise, 0);

  return (
    <div>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '12px' }}>
        <NewDraft overview={overview} onMade={(id) => { setFilter(''); setSelected(id); load(); onChanged?.(); }} showToast={showToast} />
        <select style={{ ...input, width: 'auto' }} value={clientId} onChange={e => setClientId(e.target.value)}>
          <option value="">All clients</option>
          {clients.map(c => <option key={c.client_id} value={c.client_id}>{c.client_name}</option>)}
        </select>
        {outstanding > 0 && <span style={{ ...muted, marginLeft: 'auto' }}>Unpaid in this list: <strong style={{ color: 'var(--text-primary)' }}>{inr(outstanding)}</strong></span>}
      </div>
      <Tabs small items={FILTERS} value={filter} onChange={setFilter}
        end={<button className="btn btn-secondary" style={smallBtn} title="Refresh" onClick={load}><RefreshCw size={13} /></button>} />

      {selected && <InvoiceDetail invoiceId={selected} onChanged={() => { load(); onChanged?.(); }} onClose={() => setSelected(null)} showToast={showToast} mail={overview?.mail || {}} overview={overview} />}

      <div style={card}>
        {loading && <span style={muted}>Loading…</span>}
        {!loading && invoices.length === 0 && <span style={muted}>No invoices here yet.</span>}
        {invoices.map(inv => (
          <button key={inv.id} data-focus={`invoice-${inv.id}`} onClick={() => setSelected(inv.id)} style={{
            all: 'unset', boxSizing: 'border-box', cursor: 'pointer', display: 'grid', width: '100%',
            gridTemplateColumns: 'minmax(130px, 1fr) minmax(160px, 2fr) 110px 120px minmax(120px, 1fr)', gap: '12px', alignItems: 'center',
            padding: '10px 8px', borderTop: '1px solid var(--border-subtle)', background: selected === inv.id ? 'var(--bg-card-hover)' : 'transparent', borderRadius: '6px',
          }}>
            <strong style={{ fontFamily: 'var(--font-mono)', fontSize: '0.85rem' }}>{inv.invoice_no || 'Draft, number given on approval'}</strong>
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{inv.client_name}</span>
            <span><span style={pill(STATUS_COLOR[inv.status])}>{statusLabel(inv)}</span></span>
            <span style={{ textAlign: 'right' }}>{inr(inv.total_paise, inv.currency)}</span>
            <span style={{ fontSize: '0.8rem' }}>
              {inv.overdue ? <span style={overdueStyle}>Overdue {inv.days_overdue}d · {inr(inv.balance_paise, inv.currency)} owed</span>
                : inv.due_on && ['sent', 'partially_paid'].includes(inv.status) ? <span style={muted}>Due {day(inv.due_on)}</span>
                  : inv.status === 'paid' ? <span style={muted}>Paid {day(inv.paid_at)}</span>
                    : inv.status === 'draft' ? <span style={muted}>Not sent</span> : null}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
