import React, { useState, useEffect, useCallback } from 'react';
import { Plus, Save, Check, Undo2, Trash2, Pencil, X, UserRound } from 'lucide-react';
import { api, post, put, muted, label, input, smallBtn, inr, day, pill, todayISO, overdueStyle } from './accountsShared.js';
import { Field, FieldGrid, Section, Group, Toggle } from './ui.jsx';

/**
 * Accounts → People we pay: staff on a monthly salary and freelancers paid for
 * each piece of work. What they cost comes off revenue to give profit at the
 * top of Accounts; what is still to pay is "Staff & freelancers due".
 * Server side: src/services/accounts/payees.js.
 */

const YELLOW = '#fbbf24';
const RED = '#f87171';
const GREEN = '#4ade80';

const blankPerson = { name: '', kind: 'staff', role: '', monthly_pay: '', pay_day: 1, pay_from: `${todayISO().slice(0, 7)}-01`, tds_percent: '', payment_details: '', is_active: true };
const personForm = (p) => ({
  name: p.name, kind: p.kind, role: p.role || '', monthly_pay: p.monthly_pay || '', pay_day: p.pay_day,
  pay_from: p.pay_from || '', tds_percent: p.tds_percent ?? '', payment_details: p.payment_details || '', is_active: p.is_active,
});

function PersonForm({ person, canStore, onSaved, onCancel, showToast }) {
  const [f, setF] = useState(person ? personForm(person) : blankPerson);
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    setBusy(true);
    try {
      const body = { ...f };
      // Details stay as they are unless typed here.
      if (person?.has_payment_details && !person.payment_details && !f.payment_details) delete body.payment_details;
      await (person ? put(`/people/${person.id}`, body) : post('/people', body));
      showToast?.(`${f.name}: saved`, 'success');
      onSaved();
    } catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };
  const staff = f.kind === 'staff';
  return (
    <div style={{ padding: '6px 0 4px' }}>
      <FieldGrid min={180}>
        <Field name="Name"><input style={input} value={f.name} onChange={set('name')} placeholder="Full name" /></Field>
        <Field name="Staff or freelancer">
          <select style={input} value={f.kind} onChange={set('kind')}><option value="staff">Staff (monthly salary)</option><option value="freelancer">Freelancer (paid per job)</option></select>
        </Field>
        <Field name="Role"><input style={input} value={f.role} onChange={set('role')} placeholder="Editor, DOP, designer…" /></Field>
        {staff && <>
          <Field name="Monthly salary ₹" hint="Empty: no salary added each month."><input style={input} inputMode="decimal" value={f.monthly_pay} onChange={set('monthly_pay')} placeholder="30000" /></Field>
          <Field name="Paid on day" hint="Of the next month: December's salary on this day in January."><input style={input} inputMode="numeric" value={f.pay_day} onChange={set('pay_day')} /></Field>
          <Field name="Salary from" hint="The first month their salary counts."><input style={input} type="date" value={f.pay_from} onChange={set('pay_from')} /></Field>
        </>}
        <Field name="TDS we deduct %" hint={staff ? 'Empty: none.' : 'Empty: none. Often 10 for a freelancer.'}><input style={input} inputMode="decimal" value={f.tds_percent} onChange={set('tds_percent')} /></Field>
        <Field name="How to pay them" span={2} hint={canStore ? 'UPI ID or bank account and IFSC. Stored encrypted.' : 'Not available: CLIENT_CREDENTIALS_KEY is not set on this server.'}>
          <textarea style={{ ...input, minHeight: '52px' }} disabled={!canStore} value={f.payment_details} onChange={set('payment_details')} placeholder="name@upi, or A/c 1234… IFSC …" />
        </Field>
      </FieldGrid>
      {person && <div style={{ marginTop: '12px' }}><Toggle checked={f.is_active} onChange={v => setF({ ...f, is_active: v })} hint="Inactive: kept in the records, no new salary months.">Active</Toggle></div>}
      <div style={{ display: 'flex', gap: '8px', marginTop: '14px' }}>
        <button className="btn btn-primary" style={smallBtn} disabled={busy} onClick={save}><Save size={13} /> Save</button>
        <button className="btn btn-secondary" style={smallBtn} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function PaymentForm({ people, clients, payment, onSaved, onCancel, showToast }) {
  const [f, setF] = useState(payment ? {
    payee_id: String(payment.payee_id), description: payment.description, amount: payment.amount, due_on: payment.due_on,
    month: payment.month, client_id: payment.client_id ? String(payment.client_id) : '', tds_percent: undefined,
  } : { payee_id: '', description: '', amount: '', due_on: todayISO(), month: todayISO().slice(0, 7), client_id: '', tds_percent: undefined });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const who = people.find(p => String(p.id) === f.payee_id);
  const save = async () => {
    setBusy(true);
    try {
      const body = { ...f };
      if (body.tds_percent === undefined) delete body.tds_percent;
      await (payment ? put(`/people-payments/${payment.id}`, body) : post('/people-payments', body));
      showToast?.('Payment saved', 'success');
      onSaved();
    } catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };
  return (
    <div style={{ padding: '6px 0 4px' }}>
      <FieldGrid min={170}>
        <Field name="Who">
          <select style={input} value={f.payee_id} disabled={Boolean(payment)} onChange={set('payee_id')}>
            <option value="">Choose…</option>
            {people.filter(p => p.is_active || String(p.id) === f.payee_id).map(p => <option key={p.id} value={p.id}>{p.name}{p.role ? ` (${p.role})` : ''}</option>)}
          </select>
        </Field>
        <Field name="For" span={2}><input style={input} value={f.description} onChange={set('description')} placeholder="10 reels for DentAlchemy, December" /></Field>
        <Field name="Amount ₹" hint={who?.tds_percent ? `${who.tds_percent}% TDS comes off what you transfer.` : null}><input style={input} inputMode="decimal" value={f.amount} onChange={set('amount')} /></Field>
        <Field name="Pay by"><input style={input} type="date" value={f.due_on} onChange={set('due_on')} /></Field>
        <Field name="Counts in month" hint="For profit: the month the work was for."><input style={input} type="month" value={f.month} onChange={set('month')} /></Field>
        <Field name="Client (optional)">
          <select style={input} value={f.client_id} onChange={set('client_id')}>
            <option value="">None</option>
            {clients.map(c => <option key={c.client_id} value={c.client_id}>{c.client_name}</option>)}
          </select>
        </Field>
      </FieldGrid>
      <div style={{ display: 'flex', gap: '8px', marginTop: '14px' }}>
        <button className="btn btn-primary" style={smallBtn} disabled={busy} onClick={save}><Save size={13} /> Save</button>
        <button className="btn btn-secondary" style={smallBtn} onClick={onCancel}>Cancel</button>
      </div>
    </div>
  );
}

function PaymentRow({ x, people, clients, reload, showToast }) {
  const [mode, setMode] = useState(null);
  const [paid, setPaid] = useState({ paid_on: todayISO(), note: '' });
  const [busy, setBusy] = useState(false);
  const act = async (fn, ok) => {
    setBusy(true);
    try { await fn(); showToast?.(ok, 'success'); setMode(null); reload(); }
    catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };
  const color = x.status === 'paid' ? GREEN : x.overdue ? RED : YELLOW;
  return (
    <div style={{ borderTop: '1px solid var(--border-subtle)', padding: '9px 0' }}>
      <div className="acc-row">
        <div className="acc-row-main">
          <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{x.payee_name}</strong>
          <span>
            {x.description}
            <span style={{ ...muted, display: 'block' }}>{x.kind === 'salary' ? 'Salary' : 'Work'}{x.client_name ? ` · ${x.client_name}` : ''}{x.tds_paise ? ` · TDS ${inr(x.tds_paise)}, transfer ${inr(x.transfer_paise)}` : ''}</span>
          </span>
        </div>
        <div className="acc-row-end">
          <span style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
            <span style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{inr(x.amount_paise)}</span>
            <span style={{ ...pill(color), whiteSpace: 'nowrap' }}>{x.status === 'paid' ? `Paid ${day(x.paid_on)}` : x.overdue ? `Late, was ${day(x.due_on)}` : `Due ${day(x.due_on)}`}</span>
          </span>
          <span style={{ display: 'flex', gap: '6px' }}>
            {x.status === 'due' ? <>
              <button className="btn btn-primary" style={smallBtn} onClick={() => setMode(mode === 'paid' ? null : 'paid')}><Check size={13} /> Paid</button>
              <button className="btn btn-secondary" style={{ ...smallBtn, padding: '6px' }} title="Change" onClick={() => setMode(mode === 'edit' ? null : 'edit')}><Pencil size={13} /></button>
              {x.kind === 'work' && <button className="btn btn-secondary" style={{ ...smallBtn, padding: '6px' }} title="Remove" disabled={busy}
                onClick={() => window.confirm('Remove this payment?') && act(() => post(`/people-payments/${x.id}/delete`), 'Payment removed')}><Trash2 size={13} /></button>}
            </> : <button className="btn btn-secondary" style={smallBtn} disabled={busy} onClick={() => act(() => post(`/people-payments/${x.id}/mark-unpaid`), 'Marked not paid')}><Undo2 size={13} /> Undo</button>}
          </span>
        </div>
      </div>
      {mode === 'paid' && (
        <div style={{ display: 'flex', gap: '6px', alignItems: 'center', justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: '8px' }}>
          <span style={muted}>Paid on</span>
          <input type="date" style={{ ...input, width: 'auto', padding: '5px 8px' }} value={paid.paid_on} onChange={e => setPaid({ ...paid, paid_on: e.target.value })} />
          <input style={{ ...input, width: '200px', padding: '5px 8px' }} value={paid.note} onChange={e => setPaid({ ...paid, note: e.target.value })} placeholder="UTR or note (optional)" />
          <button className="btn btn-primary" style={smallBtn} disabled={busy} onClick={() => act(() => post(`/people-payments/${x.id}/mark-paid`, paid), `${x.payee_name}: marked paid`)}>Save</button>
          <button className="btn btn-secondary" style={smallBtn} onClick={() => setMode(null)}><X size={13} /></button>
        </div>
      )}
      {mode === 'edit' && <PaymentForm people={people} clients={clients} payment={x} onSaved={() => { setMode(null); reload(); }} onCancel={() => setMode(null)} showToast={showToast} />}
    </div>
  );
}

export default function PeoplePanel({ overview, showToast, onChanged }) {
  const [data, setData] = useState(null);
  const [filter, setFilter] = useState('due');
  const [adding, setAdding] = useState(null); // 'person' | 'payment'
  const [editing, setEditing] = useState(null);

  const reload = useCallback(async () => {
    try { setData(await api(`/people${filter === 'all' ? '' : `?status=${filter}`}`)); }
    catch (e) { showToast?.(e.message, 'error'); }
    onChanged?.();
  }, [filter, showToast, onChanged]);
  useEffect(() => { reload(); }, [reload]);

  if (!data) return <div style={muted}>Loading…</div>;
  const clients = overview?.clients || [];
  const active = data.people.filter(p => p.is_active);

  return (
    <div>
      <Section title="Payments" intro="Salaries are added each month on their own; add a freelancer's payment when the work is done. Mark each one paid when the money goes out."
        action={<button className="btn btn-primary" style={smallBtn} disabled={!active.length} onClick={() => setAdding(adding === 'payment' ? null : 'payment')}><Plus size={13} /> Add a payment</button>}>
        {adding === 'payment' && <PaymentForm people={data.people} clients={clients} onSaved={() => { setAdding(null); reload(); }} onCancel={() => setAdding(null)} showToast={showToast} />}
        <div style={{ display: 'flex', gap: '6px', margin: '4px 0 6px', flexWrap: 'wrap', alignItems: 'center' }}>
          {[['due', 'To pay'], ['overdue', 'Late'], ['paid', 'Paid'], ['all', 'All']].map(([k, n]) => (
            <button key={k} className={`btn ${filter === k ? 'btn-primary' : 'btn-secondary'}`} style={smallBtn} onClick={() => setFilter(k)}>{n}</button>
          ))}
          {data.due.count > 0 && <span style={{ ...muted, marginLeft: 'auto', textAlign: 'right' }}>
            {inr(data.due.paise)} to pay on {data.due.count} payment{data.due.count === 1 ? '' : 's'}
            {data.due.overdue_count > 0 && <span style={{ ...overdueStyle, color: RED }}> · {inr(data.due.overdue_paise)} late</span>}
          </span>}
        </div>
        {data.payments.length === 0
          ? <div style={{ ...muted, padding: '10px 0' }}>{active.length ? 'Nothing here.' : 'Add the people you pay below first.'}</div>
          : data.payments.map(x => <PaymentRow key={x.id} x={x} people={data.people} clients={clients} reload={reload} showToast={showToast} />)}
      </Section>

      <Section title="People" intro="Your staff and the freelancers you pay. What they cost is taken off revenue to show profit at the top."
        action={<button className="btn btn-secondary" style={smallBtn} onClick={() => setAdding(adding === 'person' ? null : 'person')}><Plus size={13} /> Add a person</button>}>
        {adding === 'person' && <PersonForm canStore={data.can_store_details} onSaved={() => { setAdding(null); reload(); }} onCancel={() => setAdding(null)} showToast={showToast} />}
        {data.people.length === 0 && adding !== 'person' && <div style={{ ...muted, padding: '6px 0' }}>No one yet. Add your staff and freelancers.</div>}
        {['staff', 'freelancer'].map(kind => {
          const list = data.people.filter(p => p.kind === kind);
          if (!list.length) return null;
          return (
            <Group key={kind} title={kind === 'staff' ? 'Staff' : 'Freelancers'} first={kind === 'staff' || !data.people.some(p => p.kind === 'staff')}>
              {list.map(p => (
                <div key={p.id} style={{ borderTop: '1px solid var(--border-subtle)', padding: '9px 0', opacity: p.is_active ? 1 : 0.6 }}>
                  <div className="acc-row">
                    <div className="acc-row-main">
                      <span style={{ display: 'flex', gap: '8px', alignItems: 'flex-start' }}>
                        <UserRound size={15} color="var(--text-muted)" style={{ flexShrink: 0, marginTop: '2px' }} />
                        <span style={{ minWidth: 0 }}><strong>{p.name}</strong>{p.role && <span style={{ ...muted, display: 'block' }}>{p.role}</span>}</span>
                      </span>
                      <span style={muted}>{p.kind === 'staff' && p.monthly_pay_paise ? `${inr(p.monthly_pay_paise)} a month, paid on the ${p.pay_day}` : p.kind === 'staff' ? 'No salary set' : 'Paid per job'}{p.tds_percent ? ` · TDS ${p.tds_percent}%` : ''}{p.is_active ? '' : ' · inactive'}</span>
                    </div>
                    <div className="acc-row-end">
                      <span style={{ fontSize: '0.8rem', whiteSpace: 'nowrap' }}>{p.due_paise > 0 ? <span style={{ color: YELLOW }}>{inr(p.due_paise)} to pay</span> : <span style={muted}>Nothing to pay</span>}</span>
                      <button className="btn btn-secondary" style={{ ...smallBtn, padding: '6px' }} title="Change" onClick={() => setEditing(editing === p.id ? null : p.id)}><Pencil size={13} /></button>
                    </div>
                  </div>
                  {editing === p.id && <PersonForm person={p} canStore={data.can_store_details} onSaved={() => { setEditing(null); reload(); }} onCancel={() => setEditing(null)} showToast={showToast} />}
                </div>
              ))}
            </Group>
          );
        })}
      </Section>
      <p style={{ ...muted, margin: '0 0 12px' }}>
        <span style={label}>Profit</span> at the top is revenue before GST less what these people cost in the same months, paid or not. Other costs (rent, software, ads) are not in it.
      </p>
    </div>
  );
}
