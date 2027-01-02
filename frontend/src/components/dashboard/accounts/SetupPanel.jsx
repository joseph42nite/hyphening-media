import React, { useState, useEffect } from 'react';
import { Save, Plus, ChevronDown, ChevronRight, Building2, Landmark, Package, Users, Pencil, KeyRound, X } from 'lucide-react';
import { put, post, muted, label, input, smallBtn, paiseToInput, inr, day, GST_STATES, gstinState, lineToForm, emptyLine, pill, overdueStyle, todayISO } from './accountsShared.js';
import LinesEditor from './LinesEditor.jsx';
import { Field, FieldGrid, Section, Group, Tabs, Toggle } from './ui.jsx';

/**
 * Accounts → Setup, in four tabs:
 *   Our business  what the invoice says about us, and GST return reminders
 *   Bank          our bank accounts (one is printed on invoices) and the FedCorp API keys
 *   Services      what we sell, with a usual price
 *   Clients       each client's services at their own price, schedule, who is billed, where invoices go
 * Everything is typed here; nothing is in the code.
 */

const TABS = [
  ['business', 'Our business', Building2],
  ['bank', 'Bank', Landmark],
  ['services', 'Services', Package],
  ['clients', 'Clients', Users],
];

/** The settings fields PUT /settings needs, so one card can save without wiping another's. */
const settingsBody = (s) => ({
  supplier_name: s.supplier_name || '', supplier_address: s.supplier_address || '', supplier_tax_id: s.supplier_tax_id || '',
  payment_details: s.payment_details || '', tax_percent: s.tax_percent ?? '', due_days: s.due_days ?? 7, invoice_prefix: s.invoice_prefix || 'HYP',
  invoice_number_sep: s.invoice_number_sep || '-', invoice_number_year: s.invoice_number_year || 'fy', invoice_number_digits: s.invoice_number_digits ?? 4,
});

/** What an invoice number looks like with these settings, as the server makes it (util.js formatInvoiceNumber). */
function sampleNumber(f, n) {
  const year = f.invoice_number_year === 'calendar' ? todayISO().slice(0, 4) : (() => {
    const [y, m] = todayISO().split('-').map(Number);
    const start = m >= 4 ? y : y - 1;
    if (f.invoice_number_year === 'fy_start') return String(start);
    return `${String(start % 100).padStart(2, '0')}${String((start + 1) % 100).padStart(2, '0')}`;
  })();
  const sep = f.invoice_number_sep === '/' ? '/' : '-';
  return `${f.invoice_prefix || 'HYP'}${sep}${year}${sep}${String(n).padStart(Number(f.invoice_number_digits) || 4, '0')}`;
}

function useSave(showToast) {
  const [busy, setBusy] = useState(false);
  const run = async (fn, ok) => {
    setBusy(true);
    try { const out = await fn(); if (ok) showToast?.(ok, 'success'); return out; }
    catch (e) { showToast?.(e.message, 'error'); return null; }
    finally { setBusy(false); }
  };
  return [busy, run];
}

// ================================================================ Our business

function OurDetails({ settings, onSaved, showToast }) {
  const [f, setF] = useState(settingsBody(settings));
  const [busy, run] = useSave(showToast);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const state = gstinState(f.supplier_tax_id);
  return (
    <Section title="Our details on the invoice" intro="Printed at the top of every invoice. An invoice already sent keeps what it said, even if you change this later.">
      <FieldGrid>
        <Field name="Legal name" span={2}><input style={input} value={f.supplier_name} onChange={set('supplier_name')} placeholder="Hyphening Media Pvt Ltd" /></Field>
        <Field name="Our GSTIN" hint={state ? `State: ${GST_STATES[state]}` : 'The first two digits are our state.'}>
          <input style={input} value={f.supplier_tax_id} onChange={e => setF({ ...f, supplier_tax_id: e.target.value.toUpperCase() })} placeholder="32ABCDE1234F1Z5" />
        </Field>
        <Field name="Address" span="all"><textarea style={{ ...input, minHeight: '64px' }} value={f.supplier_address} onChange={set('supplier_address')} /></Field>
      </FieldGrid>
      <Group title="Invoice defaults">
        <FieldGrid min={160}>
          <Field name="Usual GST %" hint="For a line typed by hand."><input style={input} inputMode="decimal" value={f.tax_percent} onChange={set('tax_percent')} placeholder="18" /></Field>
          <Field name="Days to pay" hint="Unless a client has its own."><input style={input} inputMode="numeric" value={f.due_days} onChange={set('due_days')} /></Field>
        </FieldGrid>
      </Group>
      <Group title="Invoice numbers">
        <FieldGrid min={160}>
          <Field name="Prefix" hint="Letters or digits; may start with a dash."><input style={input} value={f.invoice_prefix} onChange={e => setF({ ...f, invoice_prefix: e.target.value.toUpperCase() })} /></Field>
          <Field name="Separator">
            <select style={input} value={f.invoice_number_sep} onChange={set('invoice_number_sep')}><option value="-">-  (dash)</option><option value="/">/  (slash)</option></select>
          </Field>
          <Field name="Year in the number" hint="Numbering starts again at 1 when it changes.">
            <select style={input} value={f.invoice_number_year} onChange={set('invoice_number_year')}>
              <option value="fy">Financial year (2627), from April</option>
              <option value="fy_start">Financial year, shown as its first year (2026), from April</option>
              <option value="calendar">Calendar year (2026), from January</option>
            </select>
          </Field>
          <Field name="Digits"><input style={input} inputMode="numeric" value={f.invoice_number_digits} onChange={set('invoice_number_digits')} /></Field>
        </FieldGrid>
        <p style={{ ...muted, margin: '10px 0 0' }}>Looks like: <strong>{sampleNumber(f, 1)}</strong>. Save to use it.</p>
      </Group>
      <button className="btn btn-primary" style={{ marginTop: '16px' }} disabled={busy}
        onClick={() => run(() => put('/settings', f), 'Our details saved').then(r => r && onSaved())}><Save size={14} /> Save</button>
    </Section>
  );
}

/** Where the invoice numbers stand this year, and carrying them on from invoices made elsewhere. */
function Numbering({ settings, onSaved, showToast }) {
  const n = settings.numbering || { last_no: 0, next_invoice_no: '', year: '' };
  const [last, setLast] = useState(String(n.last_no));
  const [busy, run] = useSave(showToast);
  return (
    <Section title="Invoice numbering" intro={`The next invoice you approve is ${n.next_invoice_no}. If you have already raised invoices this year somewhere else (Zoho, say), type the last number you used so this carries on from it.`}>
      <FieldGrid min={200}>
        <Field name={`Last number used in ${n.year}`} hint="It can only go up, so no number is ever given twice.">
          <input style={input} inputMode="numeric" value={last} onChange={e => setLast(e.target.value.replace(/[^\d]/g, ''))} />
        </Field>
      </FieldGrid>
      <button className="btn btn-primary" style={{ marginTop: '14px' }} disabled={busy || last === String(n.last_no) || last === ''}
        onClick={() => run(() => put('/settings/numbering', { last_no: Number(last) }), 'Numbering saved').then(r => r && onSaved())}><Save size={14} /> Save</button>
    </Section>
  );
}

/** How we file GST, and how early Today reminds us. Server side: src/services/accounts/gst.js. */
function GstReturns({ settings, onSaved, showToast }) {
  const [f, setF] = useState({
    gst_filing: settings.gst_filing || '', gst_remind_days: settings.gst_remind_days ?? 7,
    gstr1_day: settings.gstr1_day ?? '', gstr3b_day: settings.gstr3b_day ?? '', pmt06_day: settings.pmt06_day ?? '',
  });
  const [busy, run] = useSave(showToast);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const state = gstinState(settings.supplier_tax_id);
  const q = f.gst_filing === 'quarterly';
  // The usual days, as the server works them out (22nd or 24th by our state for quarterly GSTR-3B).
  const QRMP_22 = ['22', '23', '24', '26', '27', '29', '30', '31', '32', '33', '34', '35', '36', '37'];
  const usual = q ? { gstr1: 13, gstr3b: state && !QRMP_22.includes(state) ? 24 : 22, pmt06: 25 } : { gstr1: 11, gstr3b: 20 };
  return (
    <Section title="GST returns" intro="Each return shows on Today a few days before it is due, with the GST on that period's invoices, until you mark it filed at the top of Accounts.">
      <FieldGrid min={180}>
        <Field name="We file GST">
          <select style={input} value={f.gst_filing} onChange={set('gst_filing')}>
            <option value="">Not set (no reminders)</option>
            <option value="monthly">Monthly</option>
            <option value="quarterly">Quarterly (QRMP)</option>
          </select>
        </Field>
        <Field name="Remind me (days before)"><input style={input} inputMode="numeric" value={f.gst_remind_days} onChange={set('gst_remind_days')} /></Field>
        {f.gst_filing && <>
          <Field name="GSTR-1 day" hint={`Empty: the ${usual.gstr1}th.`}>
            <input style={input} inputMode="numeric" value={f.gstr1_day} onChange={set('gstr1_day')} placeholder={String(usual.gstr1)} />
          </Field>
          <Field name="GSTR-3B day" hint={`Empty: the ${usual.gstr3b}th${q && !state ? ' (set our GSTIN for the state rule)' : ''}.`}>
            <input style={input} inputMode="numeric" value={f.gstr3b_day} onChange={set('gstr3b_day')} placeholder={String(usual.gstr3b)} />
          </Field>
          {q && <Field name="PMT-06 day" hint="Tax for months 1 and 2. Empty: the 25th.">
            <input style={input} inputMode="numeric" value={f.pmt06_day} onChange={set('pmt06_day')} placeholder="25" />
          </Field>}
        </>}
      </FieldGrid>
      <p style={{ ...muted, margin: '12px 0 0' }}>These are the usual dates. When the government extends one, type the new day here, and check with your CA.</p>
      <button className="btn btn-primary" style={{ marginTop: '14px' }} disabled={busy}
        onClick={() => run(() => put('/gst-plan', f), f.gst_filing ? 'GST reminders saved' : 'GST reminders off').then(r => r && onSaved())}><Save size={14} /> Save</button>
    </Section>
  );
}

// ================================================================ Bank

const blankBank = { bank_name: '', account_name: '', account_number: '', ifsc: '', branch: '', upi_id: '', currency: 'INR' };

function BankForm({ start, onDone, onCancel, showToast, isNew }) {
  const [f, setF] = useState(start);
  const [busy, run] = useSave(showToast);
  const set = (k, upper) => (e) => setF({ ...f, [k]: upper ? e.target.value.toUpperCase() : e.target.value });
  const save = () => run(
    () => (isNew ? post('/bank-accounts', f) : put(`/bank-accounts/${start.id}`, f)),
    isNew ? 'Bank account added' : 'Bank account saved',
  ).then(r => r && onDone());
  return (
    <div style={{ padding: '14px', border: '1px solid var(--border-hover)', borderRadius: '10px', margin: '8px 0' }}>
      <FieldGrid min={190}>
        <Field name="Account holder name"><input style={input} value={f.account_name || ''} onChange={set('account_name')} placeholder="Hyphening Media Pvt Ltd" /></Field>
        <Field name="Bank"><input style={input} value={f.bank_name} onChange={set('bank_name')} placeholder="Federal Bank" /></Field>
        <Field name="Branch"><input style={input} value={f.branch || ''} onChange={set('branch')} placeholder="Kochi" /></Field>
        <Field name="Account number"><input style={input} inputMode="numeric" value={f.account_number || ''} onChange={set('account_number', true)} placeholder="Full number" /></Field>
        <Field name="IFSC"><input style={input} value={f.ifsc || ''} onChange={set('ifsc', true)} placeholder="FDRL0001234" /></Field>
        <Field name="UPI ID (optional)"><input style={input} value={f.upi_id || ''} onChange={set('upi_id')} placeholder="hyphening@fbl" /></Field>
      </FieldGrid>
      <div style={{ display: 'flex', gap: '8px', marginTop: '14px' }}>
        <button className="btn btn-primary" style={smallBtn} disabled={busy || !f.bank_name} onClick={save}>{isNew ? <><Plus size={13} /> Add account</> : <><Save size={13} /> Save</>}</button>
        <button className="btn btn-secondary" style={smallBtn} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function BankAccounts({ accounts, onSaved, showToast }) {
  const [editing, setEditing] = useState(null); // an account id, or 'new'
  const [, run] = useSave(showToast);
  const update = (a, patch, ok) => run(() => put(`/bank-accounts/${a.id}`, { ...a, ...patch }), ok).then(r => r && onSaved());
  return (
    <Section title="Our bank accounts"
      intro="The account marked “On invoices” is printed in full on every invoice, so clients know where to pay. Bank statements you import are matched against these accounts."
      action={editing !== 'new' && <button className="btn btn-secondary" style={smallBtn} onClick={() => setEditing('new')}><Plus size={13} /> Add account</button>}>
      {accounts.length === 0 && editing !== 'new' && <p style={{ ...muted, margin: 0 }}>No bank account yet. Add the one clients should pay into.</p>}
      {accounts.map(a => (editing === a.id
        ? <BankForm key={a.id} start={{ ...blankBank, ...a }} onDone={() => { setEditing(null); onSaved(); }} onCancel={() => setEditing(null)} showToast={showToast} />
        : (
          <div key={a.id} style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap', padding: '12px 0', borderTop: '1px solid var(--border-subtle)', opacity: a.is_active ? 1 : 0.5 }}>
            <div style={{ flex: '1 1 260px', minWidth: 0 }}>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                <strong>{a.bank_name}</strong>
                <span style={{ fontFamily: 'var(--font-mono)', fontSize: '0.85rem' }}>{a.account_number || `•• ${a.last_four}`}</span>
                {a.on_invoice && <span style={pill('#4ade80')}>On invoices</span>}
                {!a.is_active && <span style={pill('var(--text-muted)')}>Off</span>}
              </div>
              <div style={{ ...muted, marginTop: '3px' }}>
                {[a.account_name, a.ifsc && `IFSC ${a.ifsc}`, a.branch, a.upi_id && `UPI ${a.upi_id}`].filter(Boolean).join(' · ') || 'No other details yet'}
                {a.line_count ? ` · ${a.line_count} statement lines` : ''}
              </div>
              {!a.account_number && <div style={{ ...overdueStyle, marginTop: '3px' }}>Only the last 4 digits are saved. Edit it to add the full number so it can go on invoices.</div>}
            </div>
            <div style={{ display: 'flex', gap: '6px' }}>
              <button className="btn btn-secondary" style={smallBtn} onClick={() => setEditing(a.id)}><Pencil size={13} /> Edit</button>
              {a.is_active && !a.on_invoice && a.account_number && <button className="btn btn-secondary" style={smallBtn} onClick={() => update(a, { on_invoice: true }, `${a.bank_name} is now printed on invoices`)}>Put on invoices</button>}
              <button className="btn btn-secondary" style={smallBtn} onClick={() => update(a, { is_active: !a.is_active }, a.is_active ? 'Switched off' : 'Switched on')}>{a.is_active ? 'Switch off' : 'Switch on'}</button>
            </div>
          </div>
        )))}
      {editing === 'new' && <BankForm start={blankBank} isNew onDone={() => { setEditing(null); onSaved(); }} onCancel={() => setEditing(null)} showToast={showToast} />}
    </Section>
  );
}

/** The "How to pay" block as the invoice prints it (the server builds the real one the same way). */
function HowToPay({ settings, accounts, onSaved, showToast }) {
  const [notes, setNotes] = useState(settings.payment_details || '');
  const [busy, run] = useSave(showToast);
  const a = accounts.find(x => x.on_invoice && x.is_active);
  const bankText = a ? [
    ['Account name', a.account_name], ['Bank', a.bank_name + (a.branch ? `, ${a.branch}` : '')],
    ['Account number', a.account_number], ['IFSC', a.ifsc], ['UPI', a.upi_id],
  ].filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('\n') : '';
  const preview = [bankText, notes.trim()].filter(Boolean).join('\n\n');
  return (
    <Section title="How to pay, as printed on the invoice" intro="Our bank account above, then any notes you add here (for example: please quote the invoice number).">
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '16px' }}>
        <Field name="Other payment notes (optional)" hint={a && [a.account_number, a.ifsc].some(v => v && notes.includes(v)) ? 'These notes repeat the bank details already printed above: you can remove them here.' : null}>
          <textarea style={{ ...input, minHeight: '110px' }} value={notes} onChange={e => setNotes(e.target.value)} placeholder="Please quote the invoice number with your payment." />
        </Field>
        <div>
          <div style={{ ...label, color: 'var(--text-secondary)', marginBottom: '4px' }}>Preview</div>
          <pre style={{ margin: 0, padding: '10px 12px', background: 'var(--bg-input)', borderRadius: '8px', fontFamily: 'inherit', fontSize: '0.82rem', whiteSpace: 'pre-wrap', minHeight: '90px' }}>
            {preview || <span style={muted}>Nothing yet: put one of our bank accounts on invoices.</span>}
          </pre>
        </div>
      </div>
      <button className="btn btn-primary" style={{ marginTop: '14px' }} disabled={busy}
        onClick={() => run(() => put('/settings', { ...settingsBody(settings), payment_details: notes }), 'Payment notes saved').then(r => r && onSaved())}><Save size={14} /> Save notes</button>
    </Section>
  );
}

/** Federal Bank's FedCorp API keys, stored encrypted on the server. Nothing pulls from the bank yet. */
function FedcorpKeys({ accounts, canStore, onSaved, showToast }) {
  const usable = accounts.filter(a => a.is_active);
  const pickDefault = () => (usable.find(a => a.fedcorp?.saved) || usable.find(a => /federal/i.test(a.bank_name)) || usable[0])?.id || '';
  const [accountId, setAccountId] = useState(pickDefault);
  const a = usable.find(x => x.id === Number(accountId));
  const fresh = (acc) => ({ env: acc?.fedcorp?.env || 'uat', corporate_id: acc?.fedcorp?.corporate_id || '', client_id: acc?.fedcorp?.client_id || '', client_secret: '', api_key: '' });
  const [f, setF] = useState(fresh(a));
  useEffect(() => { setF(fresh(a)); }, [accountId, a?.fedcorp?.saved_at]); // eslint-disable-line react-hooks/exhaustive-deps
  const [busy, run] = useSave(showToast);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const fc = a?.fedcorp;
  return (
    <Section title="Bank feed: FedCorp API (Federal Bank)"
      intro="Save the API keys Federal Bank gives you for FedCorp. They are stored encrypted and never shown again. Pulling transactions in automatically comes next; until then, import statements in Money in."
      action={fc?.saved ? <span style={pill('#facc15')}>Keys saved · not connected yet</span> : <span style={pill('var(--text-muted)')}>Not set up</span>}>
      {!usable.length ? <p style={{ ...muted, margin: 0 }}>Add our bank account first.</p> : (
        <>
          {!canStore && <p style={{ ...overdueStyle, margin: '0 0 12px' }}>This server has no encryption key (CLIENT_CREDENTIALS_KEY), so keys cannot be saved yet. Add it to the server's settings first.</p>}
          <FieldGrid min={190}>
            {usable.length > 1 && (
              <Field name="For account">
                <select style={input} value={accountId} onChange={e => setAccountId(e.target.value)}>
                  {usable.map(x => <option key={x.id} value={x.id}>{x.bank_name} •• {x.last_four}</option>)}
                </select>
              </Field>
            )}
            <Field name="Environment">
              <select style={input} value={f.env} onChange={set('env')}>
                <option value="uat">Test (UAT)</option>
                <option value="production">Live (production)</option>
              </select>
            </Field>
            <Field name="Corporate ID"><input style={input} value={f.corporate_id} onChange={set('corporate_id')} autoComplete="off" /></Field>
            <Field name="Client ID"><input style={input} value={f.client_id} onChange={set('client_id')} autoComplete="off" /></Field>
            <Field name="Client secret" hint={fc?.secret_last4 ? `Saved, ends in ${fc.secret_last4}. Leave empty to keep it.` : null}>
              <input style={input} type="password" value={f.client_secret} onChange={set('client_secret')} autoComplete="new-password" placeholder={fc?.secret_last4 ? '••••••••' : ''} />
            </Field>
            <Field name="API key (if given)" hint={fc?.api_key_last4 ? `Saved, ends in ${fc.api_key_last4}. Leave empty to keep it.` : null}>
              <input style={input} type="password" value={f.api_key} onChange={set('api_key')} autoComplete="new-password" placeholder={fc?.api_key_last4 ? '••••••••' : ''} />
            </Field>
          </FieldGrid>
          {fc?.saved_at && <p style={{ ...muted, margin: '10px 0 0' }}>Last saved {day(fc.saved_at)}.</p>}
          <div style={{ display: 'flex', gap: '8px', marginTop: '14px' }}>
            <button className="btn btn-primary" disabled={busy || !canStore || !a || !f.client_id}
              onClick={() => run(() => put(`/bank-accounts/${a.id}/fedcorp`, f), 'FedCorp keys saved').then(r => r && onSaved())}><KeyRound size={14} /> Save keys</button>
            {fc?.saved && <button className="btn btn-secondary" disabled={busy}
              onClick={() => window.confirm('Remove the saved FedCorp keys?') && run(() => put(`/bank-accounts/${a.id}/fedcorp`, { clear: true }), 'FedCorp keys removed').then(r => r && onSaved())}><X size={14} /> Remove keys</button>}
          </div>
        </>
      )}
    </Section>
  );
}

// ================================================================ Services

const SERVICE_COLS = 'minmax(160px, 1.2fr) minmax(180px, 2fr) 92px 130px 64px 120px';

function ServiceRow({ service, onSaved, showToast }) {
  const fresh = !service;
  const blank = { name: '', description: '', sac_code: '', rate: '', gst_percent: '18' };
  const [f, setF] = useState(fresh ? blank : {
    name: service.name, description: service.description || '', sac_code: service.sac_code || '',
    rate: paiseToInput(service.rate_paise), gst_percent: service.gst_percent ?? '18',
  });
  const [busy, run] = useSave(showToast);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = (extra = {}) => run(async () => {
    if (fresh) { await post('/services', f); setF(blank); }
    else await put(`/services/${service.id}`, { ...f, is_active: service.is_active, ...extra });
    return true;
  }, fresh ? 'Service added' : 'Service saved').then(r => r && onSaved());
  const cell = { ...input, padding: '7px 9px' };
  return (
    <div style={{ display: 'grid', gridTemplateColumns: SERVICE_COLS, gap: '8px', alignItems: 'center', padding: '8px 0', borderTop: '1px solid var(--border-subtle)', opacity: service && !service.is_active ? 0.5 : 1 }}>
      <input style={cell} value={f.name} onChange={set('name')} placeholder={fresh ? 'New service, e.g. SEO' : ''} />
      <input style={cell} value={f.description} onChange={set('description')} placeholder="Printed under the name" />
      <input style={cell} inputMode="numeric" value={f.sac_code} onChange={e => setF({ ...f, sac_code: e.target.value.replace(/\D/g, '') })} placeholder="998365" />
      <input style={cell} inputMode="decimal" value={f.rate} onChange={set('rate')} placeholder="Optional" />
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
    <Section title="Services we sell"
      intro="Add each service once. On a client or an invoice you pick it from a list and it fills in the description, HSN/SAC, GST and usual price. You can change the price for each client.">
      <div style={{ overflowX: 'auto' }}>
        <div style={{ minWidth: '760px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: SERVICE_COLS, gap: '8px', paddingBottom: '6px' }}>
            <span style={head}>Name</span><span style={head}>Description</span><span style={head}>HSN/SAC</span><span style={head}>Usual price</span><span style={head}>GST %</span><span />
          </div>
          {services.map(s => <ServiceRow key={`${s.id}-${s.updated_at}`} service={s} onSaved={onSaved} showToast={showToast} />)}
          <ServiceRow key={`new-${services.length}`} service={null} onSaved={onSaved} showToast={showToast} />
        </div>
      </div>
      <p style={{ ...muted, margin: '12px 0 0' }}>
        Prices are before tax. Service codes start with 99, for example 998361 advertising, 998365 online marketing, 998314 web design and development: check yours with your CA.
        A hidden service stays on old invoices.
      </p>
    </Section>
  );
}

// ================================================================ Clients

const CYCLE_WORD = { monthly: 'month', quarterly: 'quarter', one_off: 'one-off' };

function ClientBillingRow({ client, onSaved, showToast, defaultDueDays, services, settings }) {
  const [open, setOpen] = useState(false);
  const gst = settings.tax_percent ?? '18';
  const [f, setF] = useState({
    cycle: client.cycle, auto_draft: client.auto_draft,
    next_invoice_on: client.next_invoice_on || '', billing_name: client.billing_name || '', billing_address: client.billing_address || '',
    billing_tax_id: client.billing_tax_id || '', emails: client.emails.join(', '), whatsapp: client.whatsapp || '',
    due_days: client.due_days ?? '', currency: client.currency,
    auto_send: client.auto_send, state_code: client.state_code || '', tds_percent: client.tds_percent ?? '',
    discount_percent: client.discount_percent ?? '', discount_fixed: client.discount_fixed ?? '',
  });
  const [lines, setLines] = useState(client.lines.length ? client.lines.map(lineToForm) : [emptyLine(gst)]);
  const [busy, run] = useSave(showToast);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = () => run(async () => {
    // Lines first: turning on auto-draft needs something to bill. The old single price is cleared.
    await put(`/clients/${client.client_id}/lines`, { lines: lines.filter(l => l.service_id || l.name || l.rate) });
    await put(`/clients/${client.client_id}/billing`, { ...f, price: '' });
    return true;
  }, `${client.client_name}: saved`).then(r => r && onSaved());

  const theirState = gstinState(f.billing_tax_id);
  const missing = [
    !client.cycle_paise && 'no services',
    !client.emails.length && 'no email',
    !client.billing_tax_id && !client.state_code && 'no GSTIN or state',
  ].filter(Boolean);
  const cycleWord = CYCLE_WORD[client.cycle];

  return (
    <div style={{ borderTop: '1px solid var(--border-subtle)' }}>
      <button onClick={() => setOpen(!open)} aria-expanded={open} style={{
        all: 'unset', boxSizing: 'border-box', cursor: 'pointer', width: '100%', padding: '12px 4px',
        display: 'grid', gridTemplateColumns: '18px minmax(140px, 1.4fr) minmax(120px, 1fr) minmax(160px, 1.4fr)', gap: '12px', alignItems: 'center',
      }}>
        {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
        <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{client.client_name}</strong>
        <span style={{ fontVariantNumeric: 'tabular-nums' }}>
          {client.cycle_paise ? <>{inr(client.cycle_paise, client.currency)} <span style={muted}>/ {cycleWord}{client.discount_percent ? `, ${client.discount_percent}% off` : client.discount_fixed_paise ? `, ${inr(client.discount_fixed_paise, client.currency)} off` : ''}</span></> : <span style={muted}>—</span>}
        </span>
        <span style={{ fontSize: '0.8rem' }}>
          {missing.length ? <span style={overdueStyle}>Missing: {missing.join(', ')}</span>
            : client.auto_draft ? <span style={muted}>{client.auto_send ? 'Sends' : 'Drafts'} on {day(client.next_invoice_on)}</span>
              : <span style={muted}>Invoiced by hand</span>}
        </span>
      </button>
      {open && (
        <div style={{ padding: '6px 4px 20px 34px' }}>
          <Group title="Services and price" first>
            <p style={{ ...muted, margin: '0 0 10px' }}>Pick a service: it fills in the usual price, which you can change for {client.client_name} only. Every invoice repeats these lines.</p>
            <LinesEditor lines={lines} onChange={setLines} services={services} defaultGst={gst} currency={f.currency}
              supplierState={gstinState(settings.supplier_tax_id)} clientState={theirState || f.state_code || null} tdsPercent={f.tds_percent} discountPercent={f.discount_percent} discountFixed={f.discount_fixed}
              rateLabel="Price for client" totalsTitle={f.cycle === 'one_off' ? 'The invoice' : `Each ${CYCLE_WORD[f.cycle]}`} />
          </Group>

          <Group title="When we bill">
            <FieldGrid min={170}>
              <Field name="Bills every">
                <select style={input} value={f.cycle} onChange={e => setF({ ...f, cycle: e.target.value, auto_draft: e.target.value === 'one_off' ? false : f.auto_draft })}>
                  <option value="monthly">Month</option><option value="quarterly">Quarter</option><option value="one_off">One-off (no repeat)</option>
                </select>
              </Field>
              <Field name="Next invoice on" hint="The day the next invoice is made."><input style={input} type="date" value={f.next_invoice_on} onChange={set('next_invoice_on')} /></Field>
              <Field name="Days to pay" hint={`Empty: the usual ${defaultDueDays}.`}><input style={input} inputMode="numeric" value={f.due_days} onChange={set('due_days')} /></Field>
              <Field name="TDS they deduct %" hint="Empty: none. Often 10 or 2."><input style={input} inputMode="decimal" value={f.tds_percent} onChange={set('tds_percent')} /></Field>
              <Field name="Discount on the total %" hint="Empty: none. Off before GST, on every new invoice."><input style={input} inputMode="decimal" value={f.discount_percent} onChange={e => setF({ ...f, discount_percent: e.target.value, discount_fixed: e.target.value ? '' : f.discount_fixed })} /></Field>
              <Field name="Or a fixed discount ₹" hint="Instead of the %. Off before GST, on every new invoice."><input style={input} inputMode="decimal" value={f.discount_fixed} onChange={e => setF({ ...f, discount_fixed: e.target.value, discount_percent: e.target.value ? '' : f.discount_percent })} /></Field>
            </FieldGrid>
            <div style={{ display: 'flex', gap: '28px', flexWrap: 'wrap', marginTop: '14px' }}>
              <Toggle checked={f.auto_draft} disabled={f.cycle === 'one_off'} onChange={v => setF({ ...f, auto_draft: v, auto_send: v && f.auto_send })}
                hint="A draft waits for you to approve it.">Make the invoice automatically</Toggle>
              <Toggle checked={f.auto_send && f.auto_draft} disabled={!f.auto_draft} onChange={v => setF({ ...f, auto_send: v })}
                hint="Approved and emailed on the day, with no click.">Send it automatically too</Toggle>
            </div>
          </Group>

          <Group title="Who we bill">
            <FieldGrid min={200}>
              <Field name="Name on the invoice"><input style={input} value={f.billing_name} onChange={set('billing_name')} placeholder={client.client_name} /></Field>
              <Field name="Their GSTIN"><input style={input} value={f.billing_tax_id} onChange={e => setF({ ...f, billing_tax_id: e.target.value.toUpperCase() })} placeholder="32ABCDE1234F1Z5" /></Field>
              <Field name="State (place of supply)" hint={theirState ? 'From their GSTIN.' : 'Our state: CGST + SGST. Another: IGST.'}>
                <select style={input} value={theirState || f.state_code} disabled={Boolean(theirState)} onChange={set('state_code')}>
                  <option value="">Choose…</option>
                  {Object.entries(GST_STATES).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
                </select>
              </Field>
              <Field name="Billing address" span="all"><textarea style={{ ...input, minHeight: '56px' }} value={f.billing_address} onChange={set('billing_address')} /></Field>
            </FieldGrid>
          </Group>

          <Group title="Where invoices go">
            <FieldGrid min={200}>
              <Field name="Emails" span={2} hint="Separate with commas. Invoices and reminders go to all of them."><input style={input} value={f.emails} onChange={set('emails')} placeholder="accounts@client.com" /></Field>
              <Field name="WhatsApp" hint="With country code."><input style={input} inputMode="tel" value={f.whatsapp} onChange={set('whatsapp')} placeholder="91 98123 45678" /></Field>
            </FieldGrid>
          </Group>

          <div style={{ display: 'flex', gap: '8px', marginTop: '18px' }}>
            <button className="btn btn-primary" disabled={busy} onClick={save}><Save size={14} /> Save {client.client_name}</button>
            <button className="btn btn-secondary" onClick={() => setOpen(false)}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}

function Clients({ overview, reload, showToast }) {
  const head = { ...label, color: 'var(--text-muted)' };
  return (
    <Section title="Clients" intro="Active marketing clients. Open one to set its services and prices, when it is billed, who is billed and where invoices go.">
      {overview.clients.length === 0 ? <p style={{ ...muted, margin: 0 }}>No active marketing clients.</p> : (
        <div style={{ overflowX: 'auto' }}>
          <div style={{ minWidth: '560px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: '18px minmax(140px, 1.4fr) minmax(120px, 1fr) minmax(160px, 1.4fr)', gap: '12px', padding: '0 4px 8px' }}>
              <span /><span style={head}>Client</span><span style={head}>Before tax</span><span style={head}>Status</span>
            </div>
            {overview.clients.map(c => (
              <ClientBillingRow key={`${c.client_id}-${c.saved}-${c.cycle_paise}-${c.emails.join()}-${c.lines.length}-${c.auto_draft}-${c.next_invoice_on}`} client={c} onSaved={reload} showToast={showToast}
                defaultDueDays={overview.settings.due_days} services={overview.services} settings={overview.settings} />
            ))}
          </div>
        </div>
      )}
    </Section>
  );
}

// ================================================================ the panel

export default function SetupPanel({ overview, reload, showToast, tab: tabProp, onTab }) {
  const [own, setOwn] = useState(() => sessionStorage.getItem('accounts_setup_tab') || 'business');
  const tab = tabProp || own;
  const setTab = (t) => { setOwn(t); sessionStorage.setItem('accounts_setup_tab', t); onTab?.(t); };
  if (!overview) return null;
  const s = overview.settings;
  const accounts = overview.bank_accounts;
  const badges = {
    business: !s.supplier_name ? '•' : null,
    bank: !accounts.some(a => a.on_invoice && a.is_active) ? '•' : null,
    clients: overview.clients.some(c => !c.cycle_paise || !c.emails.length) ? '•' : null,
  };
  return (
    <div>
      <Tabs small items={TABS.map(([k, n, I]) => [k, n, I, badges[k]])} value={tab} onChange={setTab} />
      {tab === 'business' && <>
        <OurDetails key={s.updated_at} settings={s} onSaved={reload} showToast={showToast} />
        <Numbering key={`num-${s.updated_at}-${s.numbering?.last_no}`} settings={s} onSaved={reload} showToast={showToast} />
        <GstReturns key={`gst-${s.updated_at}`} settings={s} onSaved={reload} showToast={showToast} />
      </>}
      {tab === 'bank' && <>
        <BankAccounts accounts={accounts} onSaved={reload} showToast={showToast} />
        <HowToPay key={`pay-${s.updated_at}`} settings={s} accounts={accounts} onSaved={reload} showToast={showToast} />
        <FedcorpKeys accounts={accounts} canStore={overview.can_store_keys} onSaved={reload} showToast={showToast} />
      </>}
      {tab === 'services' && <Services services={overview.services} onSaved={reload} showToast={showToast} />}
      {tab === 'clients' && <Clients overview={overview} reload={reload} showToast={showToast} />}
    </div>
  );
}
