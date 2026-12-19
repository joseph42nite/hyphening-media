import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw } from 'lucide-react';
import { api, card, muted, label } from './blogMonitorShared.js';

/**
 * Part of the Outbound tab: sending tool "Titan (automatic)". Shows dry run
 * and pause, each mailbox's sends today against today's warm-up cap, what is
 * still missing, and the latest emails written, sent and read. Admins add
 * mailboxes, test the login, and switch dry run and pause.
 * Server side: src/services/outboundTitan.js, routes in src/routes/growth.js.
 */
const pill = (color) => ({ display: 'inline-block', padding: '2px 8px', borderRadius: '999px', fontSize: '0.7rem', fontWeight: 800, border: `1px solid ${color}`, color });
const btn = { padding: '4px 10px', fontSize: '0.78rem' };
const when = (t) => (t ? new Date(`${String(t).replace(' ', 'T')}${/Z$/.test(t) ? '' : 'Z'}`).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const KIND = { sent: ['Sent', '#4ade80'], dry_run: ['Dry run', '#a5b4fc'], failed: ['Failed', '#f87171'], reply: ['Reply', '#facc15'], auto_reply: ['Out of office', 'var(--text-muted)'], bounce: ['Bounce', '#f87171'], unsubscribe: ['Unsubscribe', '#f87171'] };
const EMPTY = { email: '', from_name: '', username: '', password: '', start_date: '', cap_start: 5, cap_step: 2, smtp_host: 'smtp.titan.email', smtp_port: 465, imap_host: 'imap.titan.email', imap_port: 993 };

export default function OutboundTitanCard({ base, isAdmin, showToast, onChange }) {
  const [state, setState] = useState(null);
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(null);
  const [open, setOpen] = useState(null);

  const load = useCallback(() => api(`${base}/outbound/titan`).then(setState).catch(err => showToast(err.message, 'error')), [base, showToast]);
  useEffect(() => { setState(null); setForm(null); load(); }, [load]);

  const act = async (key, fn, ok) => {
    setBusy(key);
    try { const d = await fn(); if (ok) showToast(typeof ok === 'function' ? ok(d) : ok, 'success'); await load(); onChange?.(); return d; } catch (err) { showToast(err.message, 'error'); return null; } finally { setBusy(null); }
  };
  const switches = (body, ok) => act('switch', () => api(`${base}/outbound/titan`, { method: 'PUT', body: JSON.stringify(body) }), ok);
  const goLive = () => {
    if (!window.confirm('Turn dry run off? Approved leads start getting real emails from these mailboxes in sending hours (Mon-Fri 10:00-18:00 IST).')) return;
    switches({ dry_run: false }, 'Dry run off: approved leads will be emailed');
  };
  const saveBox = async () => {
    const { id, ...body } = form;
    const d = await act('box', () => api(`${base}/outbound/mailboxes${id ? `/${id}` : ''}`, { method: id ? 'PUT' : 'POST', body: JSON.stringify(body) }), 'Mailbox saved');
    if (d) setForm(null);
  };
  const test = (m) => act(`test${m.id}`, () => api(`${base}/outbound/mailboxes/${m.id}/test`, { method: 'POST', body: '{}' }), (d) => `SMTP ${d.smtp}; IMAP ${d.imap}`);
  const toggleBox = (m) => act(`box${m.id}`, () => api(`${base}/outbound/mailboxes/${m.id}`, { method: 'PUT', body: JSON.stringify({ is_active: m.is_active ? 0 : 1 }) }));

  if (!state) return null;
  const titan = state.sending_tool === 'titan';
  const f = (k) => ({ value: form[k] ?? '', onChange: e => setForm({ ...form, [k]: e.target.value }) });

  return (
    <div style={{ ...card, marginBottom: '20px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={label}>Send from Titan</div>
          {!titan && <span style={pill('var(--text-muted)')}>Not the sending tool</span>}
          {titan && state.paused && <span style={pill('#f87171')}>Paused</span>}
          {titan && !state.paused && <span style={pill(state.dry_run ? '#a5b4fc' : '#4ade80')}>{state.dry_run ? 'Dry run: nothing is sent' : 'Live: sending'}</span>}
          {titan && <span style={muted}>{state.in_hours ? 'In sending hours' : 'Outside sending hours (Mon-Fri 10:00-18:00 IST)'}</span>}
        </div>
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
          <button className="btn btn-secondary" style={btn} onClick={load} title="Refresh"><RefreshCw size={12} /></button>
          {isAdmin && titan && (state.paused
            ? <button className="btn btn-secondary" style={btn} disabled={busy === 'switch'} onClick={() => switches({ paused: false }, 'Resumed')}>Resume</button>
            : <button className="btn btn-secondary" style={{ ...btn, color: '#f87171' }} disabled={busy === 'switch'} onClick={() => switches({ paused: true }, 'Paused: nothing sends or is read until you resume')}>Pause everything</button>)}
          {isAdmin && titan && (state.dry_run
            ? <button className="btn btn-primary" style={btn} disabled={busy === 'switch' || state.dry_run_forced || state.missing.length > 0} title={state.missing.length ? 'Add what is listed first' : state.dry_run_forced ? 'OUTBOUND_DRY_RUN is set on the server' : ''} onClick={goLive}>Turn dry run off</button>
            : <button className="btn btn-secondary" style={btn} disabled={busy === 'switch'} onClick={() => switches({ dry_run: true }, 'Back in dry run')}>Back to dry run</button>)}
        </div>
      </div>
      <p style={{ ...muted, margin: '4px 0 10px' }}>
        {titan
          ? 'The Ops Center emails approved leads their 3 drafted steps from these mailboxes, follow-ups as replies in the same thread, and reads the inboxes every 5 minutes. Replies, bounces and unsubscribes stop the sequence and show in the leads and events like any sending tool.'
          : 'Choose "Titan (automatic)" as the sending tool in this client\'s Outbound setup to have the Ops Center send approved leads and read the replies.'}
      </p>

      {titan && state.missing.length > 0 && (
        <div style={{ margin: '0 0 10px', padding: '8px 10px', borderRadius: '8px', border: '1px solid #facc15', background: 'rgba(250,204,21,0.06)' }}>
          <div style={{ fontSize: '0.75rem', fontWeight: 800, color: '#facc15', marginBottom: '4px' }}>ADD BEFORE SENDING</div>
          <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '0.8rem' }}>{state.missing.map(m => <li key={m}>{m}</li>)}</ul>
        </div>
      )}

      {state.mailboxes.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', fontSize: '0.8rem', borderCollapse: 'collapse' }}>
          <thead><tr style={{ textAlign: 'left', color: 'var(--text-muted)' }}><th>Mailbox</th><th>Today</th><th>Warm-up from</th><th>Last test</th><th>Inbox read</th><th /></tr></thead>
          <tbody>
            {state.mailboxes.map(m => (
              <tr key={m.id} style={{ borderTop: '1px solid var(--border-color)', opacity: m.is_active ? 1 : 0.5 }}>
                <td style={{ padding: '6px 4px' }}><strong>{m.email}</strong><div style={muted}>{m.from_name}{m.has_password ? '' : ' · no password'}</div></td>
                <td><strong>{m.sent_today}</strong> / {m.cap_today}</td>
                <td>{m.start_date} <span style={muted}>({m.cap_start} +{m.cap_step}/weekday)</span></td>
                <td style={{ maxWidth: '260px', wordBreak: 'break-word', color: /SMTP ok; IMAP ok/.test(m.last_test_result || '') ? '#4ade80' : '#fca5a5' }}>{m.last_test_result || 'Not tested'}</td>
                <td style={{ maxWidth: '200px', wordBreak: 'break-word' }}>{m.last_poll_error ? <span style={{ color: '#fca5a5' }}>{m.last_poll_error}</span> : when(m.last_polled_at) || '-'}</td>
                <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {isAdmin && <>
                    <button className="btn btn-secondary" style={{ ...btn, marginRight: '4px' }} disabled={busy === `test${m.id}`} onClick={() => test(m)}>{busy === `test${m.id}` ? 'Testing…' : 'Test connection'}</button>
                    <button className="btn btn-secondary" style={{ ...btn, marginRight: '4px' }} onClick={() => setForm({ ...EMPTY, ...m, password: '' })}>Edit</button>
                    <button className="btn btn-secondary" style={btn} disabled={busy === `box${m.id}`} onClick={() => toggleBox(m)}>{m.is_active ? 'Stop using' : 'Use again'}</button>
                  </>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}

      {isAdmin && !form && <button className="btn btn-secondary" style={{ ...btn, marginTop: '10px' }} onClick={() => setForm({ ...EMPTY })}>Add a Titan mailbox</button>}
      {isAdmin && form && (
        <div style={{ marginTop: '12px', padding: '12px', border: '1px solid var(--border-color)', borderRadius: '8px' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '10px' }}>
            <div><div style={muted}>Address (on a sending domain)</div><input className="form-control" placeholder="joseph@getf16s.com" {...f('email')} /></div>
            <div><div style={muted}>From name</div><input className="form-control" placeholder="Joseph George" {...f('from_name')} /></div>
            <div><div style={muted}>Password {form.id && form.has_password ? '(saved; type to change)' : ''}</div><input className="form-control" type="password" autoComplete="new-password" {...f('password')} /></div>
            <div><div style={muted}>Warm-up starts</div><input className="form-control" type="date" {...f('start_date')} /></div>
            <div><div style={muted}>Emails on day 1 / added per weekday</div><div style={{ display: 'flex', gap: '6px' }}><input className="form-control" type="number" min="1" {...f('cap_start')} /><input className="form-control" type="number" min="0" {...f('cap_step')} /></div></div>
            <div><div style={muted}>Login (blank = the address)</div><input className="form-control" {...f('username')} /></div>
            <div><div style={muted}>SMTP host / port</div><div style={{ display: 'flex', gap: '6px' }}><input className="form-control" {...f('smtp_host')} /><input className="form-control" style={{ maxWidth: '80px' }} type="number" {...f('smtp_port')} /></div></div>
            <div><div style={muted}>IMAP host / port</div><div style={{ display: 'flex', gap: '6px' }}><input className="form-control" {...f('imap_host')} /><input className="form-control" style={{ maxWidth: '80px' }} type="number" {...f('imap_port')} /></div></div>
          </div>
          <p style={{ ...muted, margin: '8px 0' }}>The password is stored encrypted and never shown again. Never a mailbox on the client's website domain. Today's cap never goes above "Cold emails per mailbox per day" in Outbound setup.</p>
          <div style={{ display: 'flex', gap: '6px' }}>
            <button className="btn btn-primary" style={btn} disabled={busy === 'box' || !form.email || !form.from_name} onClick={saveBox}>Save mailbox</button>
            <button className="btn btn-secondary" style={btn} onClick={() => setForm(null)}>Cancel</button>
          </div>
        </div>
      )}

      {state.recent.length > 0 && (
        <div style={{ marginTop: '14px' }}>
          <div style={{ ...muted, fontWeight: 700, marginBottom: '4px' }}>Latest emails</div>
          <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '0.78rem', maxHeight: '260px', overflowY: 'auto' }}>
            {state.recent.map(r => {
              const [text, color] = KIND[r.kind] || [r.kind, 'var(--text-muted)'];
              return (
                <li key={r.id} style={{ marginBottom: '4px' }}>
                  {when(r.created_at)} <span style={pill(color)}>{text}</span> {r.step ? `step ${r.step} · ` : ''}{r.company || r.contact_email || 'unknown'} <span style={muted}>· {r.subject || ''}{r.mailbox ? ` · ${r.mailbox}` : ''}</span>
                  {r.error && <span style={{ color: '#fca5a5' }}> · {r.error}</span>}
                  {r.body && <button type="button" onClick={() => setOpen(open === r.id ? null : r.id)} style={{ all: 'unset', cursor: 'pointer', marginLeft: '6px', color: 'var(--accent)' }}>{open === r.id ? 'hide' : 'show'}</button>}
                  {open === r.id && <pre style={{ whiteSpace: 'pre-wrap', fontSize: '0.78rem', margin: '4px 0', padding: '8px', border: '1px solid var(--border-color)', borderRadius: '6px' }}>{r.body}</pre>}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}
