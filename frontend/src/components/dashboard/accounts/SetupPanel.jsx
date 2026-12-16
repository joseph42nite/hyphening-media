import React, { useState } from 'react';
import { Save, Plus, ChevronDown, ChevronRight } from 'lucide-react';
import { put, post, card, muted, label, input, smallBtn, paiseToInput, inr, day, GST_STATES, gstinState, lineToForm, emptyLine } from './accountsShared.js';
import LinesEditor from './LinesEditor.jsx';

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
        <Field name="Our GSTIN" hint={gstinState(f.supplier_tax_id) ? `State: ${GST_STATES[gstinState(f.supplier_tax_id)]}` : 'Its first two digits are our state.'}>
          <input style={input} value={f.supplier_tax_id} onChange={e => setF({ ...f, supplier_tax_id: e.target.value.toUpperCase() })} placeholder="29ABCDE1234F1Z5" />
        </Field>
        <Field name="Address" span={2}><textarea style={{ ...input, minHeight: '64px' }} value={f.supplier_address} onChange={set('supplier_address')} /></Field>
        <Field name="Bank details printed on the invoice" span={2} hint="As the client should read them: bank, account name, number, IFSC, UPI.">
          <textarea style={{ ...input, minHeight: '80px' }} value={f.payment_details} onChange={set('payment_details')} />
        </Field>
        <Field name="Usual GST %" hint="For a line typed by hand. Each service has its own."><input style={input} inputMode="decimal" value={f.tax_percent} onChange={set('tax_percent')} placeholder="18" /></Field>
        <Field name="Days to pay" hint="Unless a client has its own."><input style={input} inputMode="numeric" value={f.due_days} onChange={set('due_days')} /></Field>
        <Field name="Invoice prefix" hint="HYP gives HYP-2627-0001."><input style={input} value={f.invoice_prefix} onChange={e => setF({ ...f, invoice_prefix: e.target.value.toUpperCase() })} /></Field>
      </div>
      <button className="btn btn-primary" style={{ marginTop: '12px' }} disabled={busy} onClick={save}><Save size={14} /> Save our details</button>
    </div>
  );
}

/** How we file GST, and how early Today reminds us. Server side: src/services/accounts/gst.js. */
function GstReturns({ settings, onSaved, showToast }) {
  const [f, setF] = useState({
    gst_filing: settings.gst_filing || '', gst_remind_days: settings.gst_remind_days ?? 7,
    gstr1_day: settings.gstr1_day ?? '', gstr3b_day: settings.gstr3b_day ?? '', pmt06_day: settings.pmt06_day ?? '',
  });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const state = gstinState(settings.supplier_tax_id);
  const q = f.gst_filing === 'quarterly';
  // The usual days, as the server works them out (22nd or 24th by our state for quarterly GSTR-3B).
  const QRMP_22 = ['22', '23', '24', '26', '27', '29', '30', '31', '32', '33', '34', '35', '36', '37'];
  const usual = q ? { gstr1: 13, gstr3b: state && !QRMP_22.includes(state) ? 24 : 22, pmt06: 25 } : { gstr1: 11, gstr3b: 20 };
  const save = async () => {
    setBusy(true);
    try { await put('/gst-plan', f); showToast?.(f.gst_filing ? 'GST reminders saved' : 'GST reminders off', 'success'); onSaved(); }
    catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };
  return (
    <div style={card}>
      <h3 style={{ margin: '0 0 4px' }}>GST returns and reminders</h3>
      <p style={{ ...muted, margin: '0 0 12px' }}>
        Each return shows on Today a few days before it is due, with the GST on that period's invoices, and stays until you mark it filed
        (in the GST and compliance panel at the top of Accounts). Returns due before you switch this on are not listed.
      </p>
      <div style={grid}>
        <Field name="We file GST">
          <select style={input} value={f.gst_filing} onChange={set('gst_filing')}>
            <option value="">Not set (no reminders)</option>
            <option value="monthly">Monthly</option>
            <option value="quarterly">Quarterly (QRMP)</option>
          </select>
        </Field>
        <Field name="Remind me (days before)"><input style={input} inputMode="numeric" value={f.gst_remind_days} onChange={set('gst_remind_days')} /></Field>
        {f.gst_filing && <>
          <Field name="GSTR-1 day" hint={`Empty: the ${usual.gstr1}th of the month after the ${q ? 'quarter' : 'month'}.`}>
            <input style={input} inputMode="numeric" value={f.gstr1_day} onChange={set('gstr1_day')} placeholder={String(usual.gstr1)} />
          </Field>
          <Field name="GSTR-3B day" hint={`Empty: the ${usual.gstr3b}th${q ? (state ? ` (for ${GST_STATES[state]})` : ' (set our GSTIN for the state rule)') : ''}.`}>
            <input style={input} inputMode="numeric" value={f.gstr3b_day} onChange={set('gstr3b_day')} placeholder={String(usual.gstr3b)} />
          </Field>
          {q && <Field name="Tax payment day (months 1 and 2)" hint="PMT-06. Empty: the 25th of the next month.">
            <input style={input} inputMode="numeric" value={f.pmt06_day} onChange={set('pmt06_day')} placeholder="25" />
          </Field>}
        </>}
      </div>
      <p style={{ ...muted, margin: '10px 0 0' }}>These are the usual dates. The government sometimes extends them: type the new day here when it does, and check with your CA.</p>
      <button className="btn btn-primary" style={{ marginTop: '12px' }} disabled={busy} onClick={save}><Save size={14} /> Save GST reminders</button>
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

function ServiceRow({ service, onSaved, showToast }) {
  const fresh = !service;
  const blank = { name: '', description: '', sac_code: '', rate: '', gst_percent: '18' };
  const [f, setF] = useState(fresh ? blank : {
    name: service.name, description: service.description || '', sac_code: service.sac_code || '',
    rate: paiseToInput(service.rate_paise), gst_percent: service.gst_percent ?? '18',
  });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async (extra = {}) => {
    setBusy(true);
    try {
      if (fresh) { await post('/services', f); setF(blank); showToast?.('Service added', 'success'); }
      else { await put(`/services/${service.id}`, { ...f, is_active: service.is_active, ...extra }); showToast?.('Service saved', 'success'); }
      onSaved();
    } catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };
  const cell = { ...input, padding: '6px 8px' };
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(150px, 1.2fr) minmax(160px, 2fr) 90px 110px 64px auto', gap: '6px', alignItems: 'center', padding: '6px 0', borderTop: '1px solid var(--border-subtle)', opacity: service && !service.is_active ? 0.5 : 1 }}>
      <input style={cell} value={f.name} onChange={set('name')} placeholder="Website development" />
      <input style={cell} value={f.description} onChange={set('description')} placeholder="Description printed under it" />
      <input style={cell} inputMode="numeric" value={f.sac_code} onChange={e => setF({ ...f, sac_code: e.target.value.replace(/\D/g, '') })} placeholder="998314" />
      <input style={cell} inputMode="decimal" value={f.rate} onChange={set('rate')} placeholder="Price (optional)" />
      <input style={cell} inputMode="decimal" value={f.gst_percent} onChange={set('gst_percent')} title="GST %" />
      <div style={{ display: 'flex', gap: '4px' }}>
        <button className="btn btn-primary" style={smallBtn} disabled={busy || !f.name} onClick={() => save()}>{fresh ? <><Plus size={13} /> Add</> : <Save size={13} />}</button>
        {!fresh && <button className="btn btn-secondary" style={smallBtn} disabled={busy} onClick={() => save({ is_active: !service.is_active })}>{service.is_active ? 'Hide' : 'Show'}</button>}
      </div>
    </div>
  );
}

function Services({ services, onSaved, showToast }) {
  const head = { ...label, color: 'var(--text-muted)' };
  return (
    <div style={card}>
      <h3 style={{ margin: '0 0 4px' }}>Services we sell</h3>
      <p style={{ ...muted, margin: '0 0 12px' }}>
        Added once here, then picked from a dropdown on every invoice. HSN/SAC for services starts 99: for example 998361 (advertising),
        998365 (online marketing), 998314 (IT design and development). Check the right code with your CA. Hidden services stay on old invoices.
      </p>
      <div style={{ overflowX: 'auto' }}>
        <div style={{ minWidth: '720px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(150px, 1.2fr) minmax(160px, 2fr) 90px 110px 64px auto', gap: '6px' }}>
            <span style={head}>Name</span><span style={head}>Description</span><span style={head}>HSN/SAC</span><span style={head}>Price before tax</span><span style={head}>GST %</span><span />
          </div>
          {services.map(s => <ServiceRow key={`${s.id}-${s.updated_at}`} service={s} onSaved={onSaved} showToast={showToast} />)}
          <ServiceRow key={`new-${services.length}`} service={null} onSaved={onSaved} showToast={showToast} />
        </div>
      </div>
    </div>
  );
}

function ClientBillingRow({ client, onSaved, showToast, defaultDueDays, services, settings }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({
    price: paiseToInput(client.price_paise), cycle: client.cycle, auto_draft: client.auto_draft,
    next_invoice_on: client.next_invoice_on || '', billing_name: client.billing_name || '', billing_address: client.billing_address || '',
    billing_tax_id: client.billing_tax_id || '', emails: client.emails.join(', '), whatsapp: client.whatsapp || '',
    due_days: client.due_days ?? '', currency: client.currency,
    auto_send: client.auto_send, state_code: client.state_code || '', tds_percent: client.tds_percent ?? '',
  });
  const [lines, setLines] = useState(client.lines.length ? client.lines.map(lineToForm) : []);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true);
    try {
      // Lines first: turning on auto-draft needs something to bill.
      await put(`/clients/${client.client_id}/lines`, { lines: lines.filter(l => l.service_id || l.name || l.rate) });
      await put(`/clients/${client.client_id}/billing`, f);
      showToast?.(`${client.client_name}: billing saved`, 'success'); onSaved();
    }
    catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };
  const summary = client.cycle_paise
    ? `${inr(client.cycle_paise, client.currency)} ${client.cycle === 'one_off' ? 'one-off' : client.cycle}${client.lines.length ? ` (${client.lines.length} service${client.lines.length > 1 ? 's' : ''})` : ''}${client.auto_draft ? ` · ${client.auto_send ? 'sends' : 'drafts'} from ${day(client.next_invoice_on)}` : ''}`
    : 'Nothing to bill yet';
  const theirState = gstinState(f.billing_tax_id);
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
            <Field name="Monthly services" span={4} hint="Every cycle's invoice copies these lines, so next month repeats this month. Empty: the single price below.">
              {lines.length
                ? <LinesEditor lines={lines} onChange={setLines} services={services} defaultGst={settings.tax_percent ?? '18'} currency={f.currency}
                    supplierState={gstinState(settings.supplier_tax_id)} clientState={theirState || f.state_code || null} tdsPercent={f.tds_percent} />
                : <button className="btn btn-secondary" style={{ ...smallBtn, alignSelf: 'flex-start' }} onClick={() => setLines([emptyLine(settings.tax_percent ?? '18')])}><Plus size={13} /> Add monthly services</button>}
            </Field>
            {!lines.length && <Field name="Price per cycle (before tax)"><input style={input} inputMode="decimal" value={f.price} onChange={set('price')} placeholder="50000" /></Field>}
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
            <Field name="Send automatically" hint="On the cycle date: approve, number and email it with no click. Off: it waits as a draft.">
              <label style={{ display: 'flex', gap: '8px', alignItems: 'center', fontSize: '0.85rem' }}>
                <input type="checkbox" checked={f.auto_send && f.auto_draft} disabled={!f.auto_draft} onChange={e => setF({ ...f, auto_send: e.target.checked })} /> Send automatically
              </label>
            </Field>
            <Field name="Next cycle starts"><input style={input} type="date" value={f.next_invoice_on} onChange={set('next_invoice_on')} /></Field>
            <Field name="TDS they deduct %" hint="Empty: none. Often 10 (194J) or 2 (194C)."><input style={input} inputMode="decimal" value={f.tds_percent} onChange={set('tds_percent')} /></Field>
            <Field name="Bill to (name)"><input style={input} value={f.billing_name} onChange={set('billing_name')} placeholder={client.client_name} /></Field>
            <Field name="Their GSTIN"><input style={input} value={f.billing_tax_id} onChange={e => setF({ ...f, billing_tax_id: e.target.value.toUpperCase() })} placeholder="32ABCDE1234F1Z5" /></Field>
            <Field name="State (place of supply)" hint={theirState ? 'From their GSTIN.' : 'Same state as ours: CGST + SGST. Another: IGST.'}>
              <select style={input} value={theirState || f.state_code} disabled={Boolean(theirState)} onChange={set('state_code')}>
                <option value="">Choose…</option>
                {Object.entries(GST_STATES).map(([code, name]) => <option key={code} value={code}>{name} ({code})</option>)}
              </select>
            </Field>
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
      <GstReturns key={`gst-${overview.settings.updated_at}`} settings={overview.settings} onSaved={reload} showToast={showToast} />
      <BankAccounts accounts={overview.bank_accounts} onSaved={reload} showToast={showToast} />
      <Services services={overview.services} onSaved={reload} showToast={showToast} />
      <div style={card}>
        <h3 style={{ margin: '0 0 4px' }}>Clients</h3>
        <p style={{ ...muted, margin: '0 0 8px' }}>Active marketing clients. Monthly services, cycle, who is billed (GSTIN, address, state) and where invoices go.</p>
        {overview.clients.map(c => (
          <ClientBillingRow key={`${c.client_id}-${c.saved}-${c.cycle_paise}-${c.emails.join()}-${c.lines.length}`} client={c} onSaved={reload} showToast={showToast}
            defaultDueDays={overview.settings.due_days} services={overview.services} settings={overview.settings} />
        ))}
      </div>
    </div>
  );
}
