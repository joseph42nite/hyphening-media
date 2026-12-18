import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { input, muted, label, smallBtn, inr, paiseToInput, previewInvoice, emptyLine, KIND_LABEL, toHundredths } from './accountsShared.js';

/**
 * Invoice lines: pick a service from the list (it fills in the description,
 * HSN/SAC, rate and GST %), change anything, add more. The totals underneath
 * are a preview; the server works out the figures that go on the invoice.
 */
export default function LinesEditor({
  lines, onChange, services = [], defaultGst = '18', supplierState, clientState,
  discountPercent = '', discountFixed = '', tdsPercent = '', currency = 'INR', showTotals = true,
  rateLabel = 'Rate', totalsTitle = null,
}) {
  const active = services.filter(s => s.is_active);
  const set = (i, patch) => onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const pick = (i, id) => {
    const s = services.find(x => String(x.id) === id);
    if (!s) return set(i, { service_id: '' });
    set(i, {
      service_id: String(s.id), name: s.name, description: s.description || '', sac_code: s.sac_code || '',
      rate: s.rate_paise !== null && s.rate_paise !== undefined ? paiseToInput(s.rate_paise) : lines[i].rate, gst_percent: s.gst_percent ?? defaultGst,
    });
  };
  const p = previewInvoice(lines, { supplierState, clientState, discountPercent, discountFixed, tdsPercent });
  const cell = { ...input, padding: '6px 8px' };
  const head = { ...label, color: 'var(--text-muted)' };

  return (
    <div>
      <div style={{ overflowX: 'auto' }}>
        <div style={{ minWidth: '760px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: '190px 1fr 86px 56px 130px 60px 110px 30px', gap: '6px', marginBottom: '4px' }}>
            <span style={head}>Service</span><span style={head}>Description</span><span style={head}>HSN/SAC</span>
            <span style={head}>Qty</span><span style={head}>{rateLabel}</span><span style={head}>GST %</span>
            <span style={{ ...head, textAlign: 'right' }}>After tax</span><span />
          </div>
          {lines.map((l, i) => (
            <div key={i} style={{ display: 'grid', gridTemplateColumns: '190px 1fr 86px 56px 130px 60px 110px 30px', gap: '6px', marginBottom: '6px', alignItems: 'start' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                <select style={cell} value={l.service_id} onChange={e => pick(i, e.target.value)}>
                  <option value="">{active.length ? 'Choose a service…' : 'Type it in (no services yet)'}</option>
                  {active.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
                {!l.service_id && <input style={cell} value={l.name} onChange={e => set(i, { name: e.target.value })} placeholder="Name on the invoice" />}
              </div>
              <textarea style={{ ...cell, minHeight: '34px', resize: 'vertical' }} rows={1} value={l.description} onChange={e => set(i, { description: e.target.value })} placeholder="What it covers" />
              <input style={cell} inputMode="numeric" value={l.sac_code} onChange={e => set(i, { sac_code: e.target.value.replace(/\D/g, '') })} placeholder="998361" />
              <input style={cell} inputMode="decimal" value={l.qty} onChange={e => set(i, { qty: e.target.value })} />
              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                <input style={cell} inputMode="decimal" value={l.rate} onChange={e => set(i, { rate: e.target.value })} placeholder="25000" />
                {(() => {
                  const svc = l.service_id && services.find(s => String(s.id) === String(l.service_id));
                  if (!svc || svc.rate_paise === null || svc.rate_paise === undefined || paiseToInput(svc.rate_paise) === l.rate) return null;
                  return <button type="button" title="Use the usual price" onClick={() => set(i, { rate: paiseToInput(svc.rate_paise) })}
                    style={{ all: 'unset', cursor: 'pointer', ...muted, fontSize: '0.72rem' }}>Usual {inr(svc.rate_paise, currency)}</button>;
                })()}
              </div>
              <input style={cell} inputMode="decimal" value={l.gst_percent} onChange={e => set(i, { gst_percent: e.target.value })} />
              <span style={{ textAlign: 'right', padding: '7px 0', fontSize: '0.85rem' }}>{inr(p.lines[i]?.total || 0, currency)}</span>
              <button className="btn btn-secondary" style={{ ...smallBtn, padding: '6px' }} title="Remove line" disabled={lines.length === 1} onClick={() => onChange(lines.filter((_, j) => j !== i))}><Trash2 size={13} /></button>
            </div>
          ))}
        </div>
      </div>
      <button className="btn btn-secondary" style={smallBtn} onClick={() => onChange([...lines, emptyLine(defaultGst)])}><Plus size={13} /> Add line</button>

      {showTotals && (
        <div style={{ marginTop: '12px', marginLeft: 'auto', maxWidth: '360px', display: 'grid', gridTemplateColumns: '1fr auto', gap: '4px 16px', fontSize: '0.85rem' }}>
          {totalsTitle && <span style={{ ...label, color: 'var(--text-muted)', gridColumn: '1 / -1', marginBottom: '2px' }}>{totalsTitle}</span>}
          {p.discount > 0 && <><span>Total before discount</span><span style={{ textAlign: 'right' }}>{inr(p.gross, currency)}</span>
            <span>Discount{toHundredths(discountFixed) ? '' : ` ${discountPercent}%`}</span><span style={{ textAlign: 'right' }}>−{inr(p.discount, currency)}</span></>}
          <span>Total before tax</span><span style={{ textAlign: 'right' }}>{inr(p.taxable, currency)}</span>
          {p.kind === 'cgst_sgst' && <><span>CGST</span><span style={{ textAlign: 'right' }}>{inr(p.cgst, currency)}</span><span>SGST</span><span style={{ textAlign: 'right' }}>{inr(p.sgst, currency)}</span></>}
          {p.kind === 'igst' && <><span>IGST</span><span style={{ textAlign: 'right' }}>{inr(p.igst, currency)}</span></>}
          {p.kind === 'gst' && <><span>GST (not split)</span><span style={{ textAlign: 'right' }}>{inr(p.tax, currency)}</span></>}
          <strong>Total after tax</strong><strong style={{ textAlign: 'right' }}>{inr(p.total, currency)}</strong>
          {p.tds > 0 && <><span>TDS {tdsPercent}% (client deducts)</span><span style={{ textAlign: 'right' }}>−{inr(p.tds, currency)}</span>
            <span>They transfer</span><span style={{ textAlign: 'right' }}>{inr(p.total - p.tds, currency)}</span></>}
          {p.kind && <span style={{ ...muted, gridColumn: '1 / -1' }}>{KIND_LABEL[p.kind]}{p.kind === 'gst' ? ': set our GSTIN and the client\'s state to split it.' : '.'}</span>}
        </div>
      )}
    </div>
  );
}
