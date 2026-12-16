import React, { useState } from 'react';
import { Save, Plus, ChevronDown, ChevronRight } from 'lucide-react';
import { put, post, card, muted, label, input, smallBtn, paiseToInput, inr, day } from './accountsShared.js';

/**
 * Accounts → Setup: what the invoice says about us, our bank accounts, and
 * each client's price and billing details. Everything is typed here; nothing
 * is in the code.
 */

function Field({ name, children, hint, span = 1 }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', gridColumn: `span ${span}` }}>
      <span style={{ ...label, color: 'var(--text-secondary)' }}>{name}</span>
      {children}
      {hint && <span style={muted}>{hint}</span>}
    </label>
  );
}
const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' };

function OurDetails({ settings, onSaved, showToast }) {
  const [f, setF] = useState({
    supplier_name: settings.supplier_name || '', supplier_address: settings.supplier_address || '',
    supplier_tax_id: settings.supplier_tax_id || '', payment_details: settings.payment_details || '',
    tax_percent: settings.tax_percent ?? '', due_days: settings.due_days ?? 7, invoice_prefix: settings.invoice_prefix || 'HYP',
  });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true);
    try { await put('/settings', f); showToast?.('Our details saved', 'success'); onSaved(); }
    catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };
  return (
    <div style={card}>
      <h3 style={{ margin: '0 0 4px' }}>Our details on the invoice</h3>
      <p style={{ ...muted, margin: '0 0 12px' }}>Printed on every invoice as it is approved. An approved invoice keeps what it said, even if this changes later.</p>
      <div style={grid}>
        <Field name="Legal name"><input style={input} value={f.supplier_name} onChange={set('supplier_name')} placeholder="Hyphening Media Pvt Ltd" /></Field>
        <Field name="GSTIN / tax ID"><input style={input} value={f.supplier_tax_id} onChange={set('supplier_tax_id')} placeholder="29ABCDE1234F1Z5" /></Field>
        <Field name="Address" span={2}><textarea style={{ ...input, minHeight: '64px' }} value={f.supplier_address} onChange={set('supplier_address')} /></Field>
        <Field name="Bank details printed on the invoice" span={2} hint="As the client should read them: bank, account name, number, IFSC, UPI.">
          <textarea style={{ ...input, minHeight: '80px' }} value={f.payment_details} onChange={set('payment_details')} />
        </Field>
        <Field name="Tax %" hint="Empty: no tax line at all."><input style={input} inputMode="decimal" value={f.tax_percent} onChange={set('tax_percent')} placeholder="18" /></Field>
        <Field name="Days to pay" hint="Unless a client has its own."><input style={input} inputMode="numeric" value={f.due_days} onChange={set('due_days')} /></Field>
        <Field name="Invoice prefix" hint="HYP gives HYP-2627-0001."><input style={input} value={f.invoice_prefix} onChange={e => setF({ ...f, invoice_prefix: e.target.value.toUpperCase() })} /></Field>
      </div>
      <button className="btn btn-primary" style={{ marginTop: '12px' }} disabled={busy} onClick={save}><Save size={14} /> Save our details</button>
    </div>
  );
}

function BankAccounts({ accounts, onSaved, showToast }) {
  const empty = { bank_name: '', last_four: '', ifsc: '', currency: 'INR' };
  const [f, setF] = useState(empty);
  const [busy, setBusy] = useState(false);
  const add = async () => {
    setBusy(true);
    try { await post('/bank-accounts', f); setF(empty); showToast?.('Bank account added', 'success'); onSaved(); }
    catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };
  const toggle = async (a) => {
    try { await put(`/bank-accounts/${a.id}`, { ...a, is_active: !a.is_active }); onSaved(); }
    catch (e) { showToast?.(e.message, 'error'); }
  };
  return (
    <div style={card}>
      <h3 style={{ margin: '0 0 4px' }}>Our bank accounts</h3>
      <p style={{ ...muted, margin: '0 0 12px' }}>Every statement you import belongs to one of these. Only the last 4 digits are kept.</p>
      {accounts.length === 0 && <p style={muted}>None yet.</p>}
      {accounts.map(a => (
        <div key={a.id} style={{ display: 'flex', gap: '12px', alignItems: 'center', padding: '8px 0', borderTop: '1px solid var(--border-subtle)', opacity: a.is_active ? 1 : 0.5 }}>
          <strong style={{ flex: 1 }}>{a.bank_name} ••{a.last_four}</strong>
          <span style={muted}>{a.ifsc || 'no IFSC'} · {a.currency} · {a.line_count} statement lines</span>
          <button className="btn btn-secondary" style={smallBtn} onClick={() => toggle(a)}>{a.is_active ? 'Switch off' : 'Switch on'}</button>
        </div>
      ))}
      <div style={{ ...grid, marginTop: '12px', alignItems: 'end' }}>
        <Field name="Bank"><input style={input} value={f.bank_name} onChange={e => setF({ ...f, bank_name: e.target.value })} placeholder="Federal Bank" /></Field>
        <Field name="Last 4 digits"><input style={input} inputMode="numeric" maxLength={4} value={f.last_four} onChange={e => setF({ ...f, last_four: e.target.value.replace(/\D/g, '') })} /></Field>
        <Field name="IFSC"><input style={input} value={f.ifsc} onChange={e => setF({ ...f, ifsc: e.target.value.toUpperCase() })} /></Field>
        <Field name="Currency"><input style={input} maxLength={3} value={f.currency} onChange={e => setF({ ...f, currency: e.target.value.toUpperCase() })} /></Field>
      </div>
      <button className="btn btn-secondary" style={{ marginTop: '12px' }} disabled={busy} onClick={add}><Plus size={14} /> Add bank account</button>
    </div>
  );
}

function ClientBillingRow({ client, onSaved, showToast, defaultDueDays }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({
    price: paiseToInput(client.price_paise), cycle: client.cycle, auto_draft: client.auto_draft,
    next_invoice_on: client.next_invoice_on || '', billing_name: client.billing_name || '', billing_address: client.billing_address || '',
    billing_tax_id: client.billing_tax_id || '', emails: client.emails.join(', '), whatsapp: client.whatsapp || '',
    due_days: client.due_days ?? '', currency: client.currency,
  });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true);
    try { await put(`/clients/${client.client_id}/billing`, f); showToast?.(`${client.client_name}: billing saved`, 'success'); onSaved(); }
    catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };
  const summary = client.price_paise
    ? `${inr(client.price_paise, client.currency)} ${client.cycle === 'one_off' ? 'one-off' : client.cycle}${client.auto_draft ? ` · auto-draft from ${day(client.next_invoice_on)}` : ''}`
    : 'No price set';
  return (
    <div style={{ borderTop: '1px solid var(--border-subtle)' }}>
      <button onClick={() => setOpen(!open)} style={{ all: 'unset', cursor: 'pointer', display: 'flex', gap: '10px', alignItems: 'center', width: '100%', padding: '10px 0' }}>
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        <strong style={{ flex: 1 }}>{client.client_name}</strong>
        <span style={muted}>{summary}{client.emails.length ? ` · ${client.emails.length} email${client.emails.length > 1 ? 's' : ''}` : ' · no email'}</span>
      </button>
      {open && (
        <div style={{ padding: '4px 0 16px 26px' }}>
          <div style={grid}>
            <Field name="Price per cycle (before tax)"><input style={input} inputMode="decimal" value={f.price} onChange={set('price')} placeholder="50000" /></Field>
            <Field name="Billing cycle">
              <select style={input} value={f.cycle} onChange={e => setF({ ...f, cycle: e.target.value, auto_draft: e.target.value === 'one_off' ? false : f.auto_draft })}>
                <option value="monthly">Monthly</option><option value="quarterly">Quarterly</option><option value="one_off">One-off</option>
              </select>
            </Field>
            <Field name="Draft invoices automatically" hint="Drafts only. Nothing is sent until someone approves it.">
              <label style={{ display: 'flex', gap: '8px', alignItems: 'center', fontSize: '0.85rem' }}>
                <input type="checkbox" checked={f.auto_draft} disabled={f.cycle === 'one_off'} onChange={e => setF({ ...f, auto_draft: e.target.checked })} /> Auto-draft
              </label>
            </Field>
            <Field name="Next cycle starts"><input style={input} type="date" value={f.next_invoice_on} onChange={set('next_invoice_on')} /></Field>
            <Field name="Bill to (name)"><input style={input} value={f.billing_name} onChange={set('billing_name')} placeholder={client.client_name} /></Field>
            <Field name="Their GSTIN / tax ID"><input style={input} value={f.billing_tax_id} onChange={set('billing_tax_id')} /></Field>
            <Field name="Billing address" span={2}><textarea style={{ ...input, minHeight: '56px' }} value={f.billing_address} onChange={set('billing_address')} /></Field>
            <Field name="Invoice emails" span={2} hint="Separate with commas. Invoices and reminders go to all of them."><input style={input} value={f.emails} onChange={set('emails')} /></Field>
            <Field name="WhatsApp number" hint="With country code: 91 98123 45678"><input style={input} inputMode="tel" value={f.whatsapp} onChange={set('whatsapp')} /></Field>
            <Field name="Days to pay" hint={`Empty: the usual ${defaultDueDays}.`}><input style={input} inputMode="numeric" value={f.due_days} onChange={set('due_days')} /></Field>
          </div>
          <button className="btn btn-primary" style={{ marginTop: '12px' }} disabled={busy} onClick={save}><Save size={14} /> Save {client.client_name}</button>
        </div>
      )}
    </div>
  );
}

export default function SetupPanel({ overview, reload, showToast }) {
  if (!overview) return null;
  return (
    <div>
      <OurDetails key={overview.settings.updated_at} settings={overview.settings} onSaved={reload} showToast={showToast} />
      <BankAccounts accounts={overview.bank_accounts} onSaved={reload} showToast={showToast} />
      <div style={card}>
        <h3 style={{ margin: '0 0 4px' }}>Clients</h3>
        <p style={{ ...muted, margin: '0 0 8px' }}>Active marketing clients. Price, cycle, who is billed and where invoices go.</p>
        {overview.clients.map(c => (
          <ClientBillingRow key={`${c.client_id}-${c.saved}-${c.price_paise}-${c.emails.join()}`} client={c} onSaved={reload} showToast={showToast} defaultDueDays={overview.settings.due_days} />
        ))}
      </div>
    </div>
  );
}
