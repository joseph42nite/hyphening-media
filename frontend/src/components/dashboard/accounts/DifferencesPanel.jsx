import React, { useState, useEffect, useCallback } from 'react';
import { Mail, Copy, RefreshCw, X } from 'lucide-react';
import { api, post, card, muted, pill, input, smallBtn, inr, day } from './accountsShared.js';

/**
 * Accounts → Differences: invoices paid short, invoices paid over, and money
 * that fits no invoice. "Draft query" writes an email for you to edit and
 * send yourself. NOTHING IS SENT FROM HERE.
 */

const KIND = {
  short: { title: 'Paid short', color: '#facc15', note: 'Still owed after the payment we matched.' },
  over: { title: 'Paid over', color: '#60a5fa', note: 'More arrived than the invoice asked for.' },
  unidentified: { title: 'Fits no invoice', color: '#a5b4fc', note: 'Money in the bank that matches no invoice.' },
};

function Draft({ diff, onClose, showToast }) {
  const [d, setD] = useState(null);
  useEffect(() => {
    post('/differences/draft-query', { kind: diff.kind, invoice_id: diff.invoice_id, bank_line_id: diff.bank_line_id })
      .then(r => setD({ ...r, to: r.to.join(', ') })).catch(e => showToast?.(e.message, 'error'));
  }, [diff, showToast]);
  if (!d) return <div style={{ ...muted, padding: '8px 0' }}>Writing the draft…</div>;
  const copy = async () => {
    await navigator.clipboard.writeText(`Subject: ${d.subject}\n\n${d.body}`);
    showToast?.('Copied. Paste it into your email.', 'success');
  };
  const mailto = `mailto:${encodeURIComponent(d.to)}?subject=${encodeURIComponent(d.subject)}&body=${encodeURIComponent(d.body)}`;
  return (
    <div style={{ marginTop: '10px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
      <span style={{ ...muted, fontStyle: 'italic' }}>A draft for you to edit and send yourself. Nothing has been sent.</span>
      <input style={input} value={d.to} onChange={e => setD({ ...d, to: e.target.value })} placeholder="To" />
      <input style={input} value={d.subject} onChange={e => setD({ ...d, subject: e.target.value })} />
      <textarea style={{ ...input, minHeight: '200px', fontFamily: 'inherit' }} value={d.body} onChange={e => setD({ ...d, body: e.target.value })} />
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
        <a className="btn btn-primary" style={smallBtn} href={mailto}><Mail size={13} /> Open in my email</a>
        <button className="btn btn-secondary" style={smallBtn} onClick={copy}><Copy size={13} /> Copy</button>
        <button className="btn btn-secondary" style={smallBtn} onClick={onClose}><X size={13} /> Close</button>
      </div>
    </div>
  );
}

export default function DifferencesPanel({ showToast }) {
  const [list, setList] = useState(null);
  const [tds, setTds] = useState(null);
  const [open, setOpen] = useState(null);

  const load = useCallback(async () => {
    try {
      const [d, t] = await Promise.all([api('/differences'), api('/tds')]);
      setList(d.differences); setTds(t);
    } catch (e) { showToast?.(e.message, 'error'); }
  }, [showToast]);
  useEffect(() => { load(); }, [load]);

  if (!list) return <div style={card}><span style={muted}>Loading…</span></div>;
  const keyOf = (d) => `${d.kind}-${d.invoice_id || ''}-${d.bank_line_id || ''}`;

  return (
    <div>
      <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '12px' }}>
        <button className="btn btn-secondary" style={smallBtn} onClick={load}><RefreshCw size={13} /> Refresh</button>
        {tds && tds.total_paise > 0 && <span style={{ ...muted, marginLeft: 'auto' }}>TDS receivable: <strong style={{ color: 'var(--text-primary)' }}>{inr(tds.total_paise)}</strong> across {tds.rows.length} payment{tds.rows.length === 1 ? '' : 's'}</span>}
      </div>
      {['short', 'over', 'unidentified'].map(kind => {
        const rows = list.filter(d => d.kind === kind);
        return (
          <div key={kind} style={card}>
            <div style={{ display: 'flex', gap: '10px', alignItems: 'baseline' }}>
              <h3 style={{ margin: 0 }}>{KIND[kind].title}</h3>
              <span style={muted}>{KIND[kind].note}</span>
            </div>
            {rows.length === 0 && <p style={{ ...muted, margin: '8px 0 0' }}>None.</p>}
            {rows.map(d => (
              <div key={keyOf(d)} style={{ borderTop: '1px solid var(--border-subtle)', padding: '10px 0' }}>
                <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={pill(KIND[kind].color)}>{kind === 'unidentified' ? 'unknown' : kind}</span>
                  {kind === 'unidentified' ? (
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <strong>{inr(d.received_paise, d.currency)}</strong> on {day(d.value_date)} · {d.counterparty || 'payer not given'}
                      <span style={muted}> · ref {d.reference}{d.narration ? ` · ${d.narration}` : ''}</span>
                    </span>
                  ) : (
                    <span style={{ flex: 1, minWidth: 0 }}>
                      <strong>{d.invoice_no}</strong> · {d.client_name} · billed {d.billed_text}, received {d.received_text} ·{' '}
                      <strong>{kind === 'short' ? 'short' : 'over'} by {d.difference_text}</strong>
                    </span>
                  )}
                  <button className="btn btn-secondary" style={smallBtn} onClick={() => setOpen(open === keyOf(d) ? null : keyOf(d))}><Mail size={13} /> Draft query</button>
                </div>
                {open === keyOf(d) && <Draft diff={d} onClose={() => setOpen(null)} showToast={showToast} />}
              </div>
            ))}
          </div>
        );
      })}
      <p style={muted}>Paid short means an invoice that is still part paid after money we matched. Short payments closed as TDS, bank charges or discount count as settled and don't appear here. Payments from before your books start (Opening balances) are left out too.</p>
    </div>
  );
}
