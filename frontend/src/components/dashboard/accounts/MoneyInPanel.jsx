import React, { useState, useEffect, useCallback } from 'react';
import { Upload, Link2, Unlink, RefreshCw } from 'lucide-react';
import { api, post, card, muted, label, pill, input, smallBtn, inr, day, CONFIDENCE_COLOR } from './accountsShared.js';
import { Tabs } from './ui.jsx';
import { SplitForm, SplitButton, SplitNote } from './SplitPayment.jsx';

/**
 * Accounts → Money in. Import a bank statement (CSV, MT940, CAMT.053) against
 * one of our accounts; importing never matches anything. Then, on the left,
 * the credits not yet matched; click one for the invoices it probably pays,
 * best first. Matching claims the bank line in one database UPDATE, so two
 * people can never settle the same money twice.
 */

function Importer({ accounts, onImported, showToast }) {
  const active = accounts.filter(a => a.is_active);
  const [accountId, setAccountId] = useState(active[0]?.id || '');
  const [file, setFile] = useState(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  useEffect(() => { if (!accountId && active[0]) setAccountId(active[0].id); }, [active, accountId]);

  const run = async () => {
    setBusy(true); setResult(null);
    try {
      const fd = new FormData();
      fd.append('bank_account_id', accountId);
      fd.append('file', file);
      const r = await api('/statements/import', { method: 'POST', body: fd });
      setResult(r);
      showToast?.(`Imported ${r.imported} new line${r.imported === 1 ? '' : 's'}`, 'success');
      onImported();
    } catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };

  if (!active.length) return <div style={card}><span style={muted}>Add our bank account in Setup → Bank first: every statement belongs to one.</span></div>;
  return (
    <div style={card}>
      <h3 style={{ margin: '0 0 4px' }}>Import a bank statement</h3>
      <p style={{ ...muted, margin: '0 0 12px' }}>CSV as the bank exports it, MT940 or CAMT.053. Importing the same lines twice never counts them twice, and nothing is matched until you choose.</p>
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
        <select style={{ ...input, width: 'auto' }} value={accountId} onChange={e => setAccountId(e.target.value)}>
          {active.map(a => <option key={a.id} value={a.id}>{a.bank_name} •• {a.last_four} ({a.currency})</option>)}
        </select>
        <input type="file" accept=".csv,.txt,.sta,.mt940,.940,.xml" onChange={e => setFile(e.target.files?.[0] || null)} style={{ fontSize: '0.85rem' }} />
        <button className="btn btn-primary" disabled={busy || !file || !accountId} onClick={run}><Upload size={14} /> {busy ? 'Importing…' : 'Import'}</button>
      </div>
      {result && (
        <div style={{ marginTop: '10px', fontSize: '0.85rem' }}>
          Read as <strong>{result.format.toUpperCase()}</strong>: {result.imported} new, {result.repeated} already imported (updated), {result.skipped} skipped
          {result.skipped > 0 && <span style={muted}> (no reference, a zero amount, or a date that could not be read)</span>}.
        </div>
      )}
    </div>
  );
}

function Suggestions({ lineId, onMatched, showToast }) {
  const [data, setData] = useState(null);
  const [pick, setPick] = useState(null);
  const [resolution, setResolution] = useState('short_paid');
  const [manual, setManual] = useState('');
  const [splitting, setSplitting] = useState(false);
  const [busy, setBusy] = useState(false);

  // The usual answer for this invoice's shortfall, to be changed below if it is something else.
  const choose = (inv, suggested = null) => {
    setPick(inv.id); setManual('');
    setResolution(suggested || (inv.marked_paid ? 'rest_by_hand' : 'short_paid'));
  };

  useEffect(() => {
    let live = true;
    setData(null); setSplitting(false); setPick(null); setManual(''); setResolution('short_paid');
    api(`/bank-lines/${lineId}/candidates`).then(d => { if (live) { setData(d); if (d.candidates[0]?.confidence === 'high') choose(d.candidates[0].invoice, d.candidates[0].suggested_resolution); } })
      .catch(e => showToast?.(e.message, 'error'));
    return () => { live = false; };
  }, [lineId, showToast]);

  if (!data) return <div style={card}><span style={muted}>Looking for invoices…</span></div>;
  const line = data.line;
  const chosenId = pick || (manual ? Number(manual) : null);
  const chosen = data.candidates.find(c => c.invoice.id === chosenId)?.invoice || [...data.open_invoices, ...data.paid_invoices].find(i => i.id === chosenId);
  const owed = chosen?.marked_paid ? 'amount marked paid' : 'balance';
  const resolutions = data.resolutions.filter(r => r.value !== 'rest_by_hand' || chosen?.marked_paid);
  const short = chosen ? chosen.balance_paise - line.amount_paise : 0;

  const match = async () => {
    setBusy(true);
    try {
      const r = await post(`/bank-lines/${lineId}/match`, { invoice_id: chosenId, resolution });
      showToast?.(`${inr(line.amount_paise, line.currency)} matched to ${r.invoice.invoice_no}: now ${r.status.replace('_', ' ')}`, 'success');
      onMatched();
    } catch (e) { showToast?.(e.message, 'error'); onMatched(); }
    finally { setBusy(false); }
  };

  return (
    <div style={card}>
      <div style={{ marginBottom: '10px' }}>
        <div style={{ fontSize: '1.2rem', fontWeight: 800 }}>{inr(line.amount_paise, line.currency)}</div>
        <div style={muted}>{day(line.value_date)} · {line.bank_name} ••{line.last_four} · ref {line.reference}</div>
        {line.counterparty && <div style={{ fontSize: '0.85rem' }}>From: {line.counterparty}</div>}
        {line.narration && <div style={{ fontSize: '0.85rem', overflowWrap: 'anywhere' }}>{line.narration}</div>}
        <SplitNote line={line} />
        {!splitting && <div style={{ marginTop: '8px' }}><SplitButton line={line} onSplit={() => setSplitting(true)} onDone={onMatched} showToast={showToast} /></div>}
      </div>
      {splitting && <SplitForm line={line} onDone={onMatched} onCancel={() => setSplitting(false)} showToast={showToast} />}

      <div style={{ ...label, margin: '12px 0 6px' }}>Suggested invoices</div>
      {data.candidates.length === 0 && <p style={muted}>No invoice fits this amount. Pick one below, or leave it for the Differences list.</p>}
      {data.candidates.map(c => (
        <label key={c.invoice.id} style={{ display: 'flex', gap: '10px', alignItems: 'flex-start', padding: '8px', borderRadius: '8px', cursor: 'pointer', background: pick === c.invoice.id ? 'var(--bg-card-hover)' : 'transparent', borderTop: '1px solid var(--border-subtle)' }}>
          <input type="radio" name="cand" checked={pick === c.invoice.id} onChange={() => choose(c.invoice, c.suggested_resolution)} style={{ marginTop: '4px' }} />
          <div style={{ flex: 1 }}>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'baseline', flexWrap: 'wrap' }}>
              <span style={pill(CONFIDENCE_COLOR[c.confidence])}>{c.confidence}</span>
              <strong>{c.invoice.invoice_no}</strong>
              <span>{c.invoice.client_name}</span>
              {c.invoice.marked_paid && <span style={pill('#a5b4fc')}>marked paid by hand</span>}
              <span style={{ marginLeft: 'auto' }}>{c.invoice.marked_paid ? 'marked' : 'balance'} {inr(c.invoice.balance_paise, c.invoice.currency)}</span>
            </div>
            <div style={muted}>{c.reason}{c.hints.length ? ` ${c.hints.join(' ')}` : ''} {c.invoice.marked_paid ? `Issued ${day(c.invoice.issued_on)}` : `Due ${day(c.invoice.due_on)}`}.</div>
          </div>
        </label>
      ))}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', marginTop: '10px' }}>
        <span style={{ ...muted, whiteSpace: 'nowrap' }}>Or another invoice:</span>
        <select style={{ ...input, width: 'auto', flex: '1 1 220px', minWidth: 0, maxWidth: '100%' }} value={manual} onChange={e => {
            const inv = data.paid_invoices.find(i => i.id === Number(e.target.value));
            setManual(e.target.value); setPick(null); setResolution(inv ? 'rest_by_hand' : 'short_paid');
          }}>
          <option value="">Choose…</option>
          {data.open_invoices.length > 0 && <optgroup label="Open">
            {data.open_invoices.map(i => <option key={i.id} value={i.id}>{i.invoice_no} · {i.client_name} · balance {i.balance_text}</option>)}
          </optgroup>}
          {data.paid_invoices.length > 0 && <optgroup label="Marked paid by hand, no bank payment yet">
            {data.paid_invoices.map(i => <option key={i.id} value={i.id}>{i.invoice_no} · {i.client_name} · {day(i.issued_on)} · {i.balance_text}</option>)}
          </optgroup>}
        </select>
      </div>

      {chosen && short > 0 && (
        <div style={{ marginTop: '12px' }}>
          <div style={{ fontSize: '0.85rem', marginBottom: '6px' }}>This pays <strong>{inr(short, line.currency)}</strong> less than the {owed}. What is the difference?</div>
          {resolutions.map(r => (
            <label key={r.value} style={{ display: 'flex', gap: '8px', alignItems: 'center', fontSize: '0.85rem', padding: '3px 0' }}>
              <input type="radio" name="res" checked={resolution === r.value} onChange={() => setResolution(r.value)} /> {r.label}
              {r.value === 'tds' && <span style={muted}>(counts as paid; recorded as TDS receivable)</span>}
              {r.value === 'short_paid' && <span style={muted}>(the invoice {chosen.marked_paid ? 'goes back to' : 'stays'} part paid)</span>}
            </label>
          ))}
        </div>
      )}
      {chosen && short < 0 && <div style={{ marginTop: '12px', fontSize: '0.85rem' }}>This pays <strong>{inr(-short, line.currency)}</strong> more than the {owed}. The invoice will be paid, and the extra shows in Differences.</div>}

      {chosen?.marked_paid && <p style={{ ...muted, margin: '12px 0 0' }}>This bank payment replaces the one marked by hand. Unmatching puts it back.</p>}

      <button className="btn btn-primary" style={{ marginTop: '12px' }} disabled={busy || !chosen} onClick={match}><Link2 size={14} /> Match{chosen ? ` to ${chosen.invoice_no}` : ''}</button>
    </div>
  );
}

export default function MoneyInPanel({ overview, showToast }) {
  const [view, setView] = useState('unreconciled');
  const [lines, setLines] = useState([]);
  const [selected, setSelected] = useState(null);

  const load = useCallback(async () => {
    try { setLines((await api(`/bank-lines?status=${view}`)).lines); }
    catch (e) { showToast?.(e.message, 'error'); }
  }, [view, showToast]);
  useEffect(() => { load(); setSelected(null); }, [load]);

  const unmatch = async (l) => {
    if (!window.confirm(`Unmatch ${inr(l.amount_paise, l.currency)} from ${l.invoice_no}? ${l.replaced_by_hand ? 'The invoice goes back to marked paid by hand.' : 'The invoice gets the amount back as owed.'}`)) return;
    try { await post(`/bank-lines/${l.id}/unmatch`); showToast?.('Unmatched', 'success'); load(); }
    catch (e) { showToast?.(e.message, 'error'); load(); }
  };

  return (
    <div>
      <Importer accounts={overview?.bank_accounts || []} onImported={load} showToast={showToast} />
      <Tabs small items={[['unreconciled', 'Not matched'], ['matched', 'Matched']]} value={view} onChange={setView}
        end={<span style={{ display: 'flex', gap: '8px', alignItems: 'center' }}><span style={muted}>{lines.length} credit{lines.length === 1 ? '' : 's'}</span>
          <button className="btn btn-secondary" style={smallBtn} title="Refresh" onClick={load}><RefreshCw size={13} /></button></span>} />
      <div style={{ display: 'grid', gridTemplateColumns: view === 'unreconciled' ? 'minmax(280px, 1fr) minmax(320px, 1.3fr)' : '1fr', gap: '16px', alignItems: 'start' }}>
        <div style={card}>
          {lines.length === 0 && <span style={muted}>{view === 'unreconciled' ? 'Every credit is matched.' : 'Nothing matched yet.'}</span>}
          {lines.map(l => (
            <div key={l.id} onClick={() => view === 'unreconciled' && setSelected(l.id)} style={{
              display: 'flex', gap: '10px', alignItems: 'center', padding: '10px 8px', borderTop: '1px solid var(--border-subtle)', borderRadius: '6px',
              cursor: view === 'unreconciled' ? 'pointer' : 'default', background: selected === l.id ? 'var(--bg-card-hover)' : 'transparent',
            }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                  <strong>{inr(l.amount_paise, l.currency)}</strong>
                  <span style={muted}>{day(l.value_date)}</span>
                </div>
                <div style={{ ...muted, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{l.counterparty || l.narration || l.reference}</div>
                <SplitNote line={l} />
                {view === 'matched' && <div style={{ fontSize: '0.8rem' }}>→ {l.invoice_no} · {l.client_name}</div>}
              </div>
              {view === 'matched' && <button className="btn btn-secondary" style={smallBtn} onClick={() => unmatch(l)}><Unlink size={13} /> Unmatch</button>}
            </div>
          ))}
        </div>
        {view === 'unreconciled' && (selected
          ? <Suggestions lineId={selected} onMatched={() => { setSelected(null); load(); }} showToast={showToast} />
          : <div style={card}><span style={muted}>Click a credit to see which invoices it pays.</span></div>)}
      </div>
    </div>
  );
}
