import React, { useState, useEffect } from 'react';
import { Save } from 'lucide-react';
import { api, put, GST_STATES, gstinState } from './accounts/accountsShared.js';

/**
 * Onboarding → Billing & GST: who the invoice is made out to. Saves into the
 * same billing record as Accounts → Setup (only these fields; the price and
 * monthly services are set there).
 */
export default function ClientBillingCard({ clientId, showToast }) {
  const [f, setF] = useState(null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    api(`/clients/${clientId}/billing`)
      .then(b => live && setF({
        billing_name: b.billing_name || '', billing_tax_id: b.billing_tax_id || '', state_code: b.state_code || '',
        billing_address: b.billing_address || '', emails: b.emails.join(', '), placeholder: b.client_name,
      }))
      .catch(() => live && setHidden(true)); // not a billable client, or not an admin
    return () => { live = false; };
  }, [clientId]);

  if (hidden || !f) return null;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const theirState = gstinState(f.billing_tax_id);
  const save = async () => {
    setBusy(true);
    try {
      const { placeholder, ...body } = f;
      await put(`/clients/${clientId}/billing`, body);
      showToast?.('Billing & GST saved', 'success');
    } catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };

  return (
    <div style={{ marginBottom: '16px' }}>
      <h4 style={{ margin: '20px 0 8px', borderBottom: '1px solid var(--border-color)', paddingBottom: '4px' }}>Billing & GST (→ invoices)</h4>
      <p style={{ margin: '0 0 10px', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
        Printed on every GST invoice. Same details as Accounts → Setup, where the monthly services and price are set.
      </p>
      <div className="form-grid-3" style={{ marginBottom: '12px' }}>
        <div className="form-group">
          <label className="form-label">Legal / billing name</label>
          <input type="text" className="form-control" placeholder={f.placeholder} value={f.billing_name} onChange={set('billing_name')} />
        </div>
        <div className="form-group">
          <label className="form-label">GSTIN</label>
          <input type="text" className="form-control" placeholder="32ABCDE1234F1Z5" value={f.billing_tax_id} onChange={e => setF({ ...f, billing_tax_id: e.target.value.toUpperCase() })} />
        </div>
        <div className="form-group">
          <label className="form-label">State (place of supply)</label>
          <select className="form-control" value={theirState || f.state_code} disabled={Boolean(theirState)} onChange={set('state_code')}>
            <option value="">Choose…</option>
            {Object.entries(GST_STATES).map(([code, name]) => <option key={code} value={code}>{name} ({code})</option>)}
          </select>
        </div>
      </div>
      <div className="form-grid-2" style={{ marginBottom: '12px' }}>
        <div className="form-group">
          <label className="form-label">Billing address <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>— as it should read on the invoice, with PIN</span></label>
          <textarea className="form-control" rows="3" value={f.billing_address} onChange={set('billing_address')} />
        </div>
        <div className="form-group">
          <label className="form-label">Invoice emails <span style={{ fontWeight: 400, color: 'var(--text-muted)' }}>— separate with commas</span></label>
          <textarea className="form-control" rows="3" value={f.emails} onChange={set('emails')} />
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={save}><Save size={14} /> {busy ? 'Saving...' : 'Save Billing & GST'}</button>
      </div>
    </div>
  );
}
