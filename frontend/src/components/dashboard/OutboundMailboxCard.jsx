import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw } from 'lucide-react';
import { api, card, muted, label } from './blogMonitorShared.js';

/**
 * Part of the Outbound tab: sending tool "Ops Center (automatic)"
 * (stored as 'titan'), from any provider's mailboxes. Shows dry run
 * and pause, each mailbox's sends today against today's warm-up cap, what is
 * still missing, and the latest emails written, sent and read. Admins add
 * mailboxes, test the login, and switch dry run and pause.
 * Server side: src/services/outboundTitan.js, routes in src/routes/growth.js.
 */
const pill = (color) => ({ display: 'inline-block', padding: '2px 8px', borderRadius: '999px', fontSize: '0.7rem', fontWeight: 800, border: `1px solid ${color}`, color });
const btn = { padding: '4px 10px', fontSize: '0.78rem' };
const when = (t) => (t ? new Date(`${String(t).replace(' ', 'T')}${/Z$/.test(t) ? '' : 'Z'}`).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '');
const KIND = { sent: ['Sent', '#4ade80'], dry_run: ['Dry run', '#a5b4fc'], failed: ['Failed', '#f87171'], reply: ['Reply', '#facc15'], auto_reply: ['Out of office', 'var(--text-muted)'], bounce: ['Bounce', '#f87171'], unsubscribe: ['Unsubscribe', '#f87171'] };
const EMPTY = { email: '', from_name: '', from_title: '', username: '', password: '', start_date: '', cap_start: 5, cap_step: 2, smtp_host: '', smtp_port: 465, imap_host: '', imap_port: 993 };

/** Where each provider's mailboxes log in. `hint` is what its login usually needs. */
const PROVIDERS = {
  godaddy: { name: 'GoDaddy Professional Email', smtp: 'smtpout.secureserver.net', imap: 'imap.secureserver.net', hint: 'Use the mailbox password you use in webmail. If it is refused, check that access from other apps is on and two-factor login is off for the mailbox.' },
  titan: { name: 'Titan', smtp: 'smtp.titan.email', imap: 'imap.titan.email', hint: 'Turn on access for third-party apps in Titan\'s settings. Two-factor login blocks other apps. Bought through GoDaddy? Choose GoDaddy.' },
  google: { name: 'Google Workspace / Gmail', smtp: 'smtp.gmail.com', imap: 'imap.gmail.com', hint: 'Needs an app password, not the normal one: turn on 2-Step Verification, then create it in the Google account.' },
  zoho: { name: 'Zoho Mail', smtp: 'smtppro.zoho.com', imap: 'imappro.zoho.com', hint: 'Turn on IMAP access in Zoho Mail, and use an app password if two-factor login is on. Accounts in India or the EU use hosts ending .in or .eu: check the hosts shown in Zoho\'s settings.' },
  hostinger: { name: 'Hostinger Email', smtp: 'smtp.hostinger.com', imap: 'imap.hostinger.com', hint: 'Use the mailbox password, not the Hostinger account password.' },
  namecheap: { name: 'Namecheap Private Email', smtp: 'mail.privateemail.com', imap: 'mail.privateemail.com', hint: 'Use the mailbox password, not the Namecheap account password.' },
};
const OTHER_HINT = 'Copy the SMTP and IMAP hosts and ports from your email provider\'s help page. The connection is always encrypted.';
const providerOf = (m) => Object.keys(PROVIDERS).find(k => PROVIDERS[k].smtp === m.smtp_host && PROVIDERS[k].imap === m.imap_host) || 'other';

/** "SMTP ok; IMAP failed: why" as the server stores it, split per server. */
function testParts(result) {
  const m = /^SMTP ([\s\S]*?)(?:; IMAP ([\s\S]*))?$/.exec(result || '');
  const part = (t) => (!t ? null : t === 'ok' ? { ok: true } : { ok: false, why: t.replace(/^failed: /, '') });
  return { smtp: part(m?.[1]), imap: part(m?.[2]) };
}
const status = (p) => (!p ? <span style={muted}>Not tested</span> : <strong style={{ color: p.ok ? '#4ade80' : '#f87171' }}>{p.ok ? 'OK' : 'Failed'}</strong>);

const grid = (min) => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${min}px), 1fr))`, gap: '12px' });
const Stat = ({ name, children }) => <div style={{ minWidth: 0 }}><div style={{ ...muted, fontSize: '0.72rem', marginBottom: '2px' }}>{name}</div><div style={{ fontSize: '0.85rem' }}>{children}</div></div>;
const Field = ({ name, children }) => <label style={{ display: 'block', minWidth: 0 }}><span style={{ ...muted, display: 'block', marginBottom: '4px' }}>{name}</span>{children}</label>;
const Group = ({ title, min = 220, children }) => <div style={{ marginTop: '16px' }}><div style={{ ...label, marginBottom: '8px' }}>{title}</div><div style={grid(min)}>{children}</div></div>;

export default function OutboundMailboxCard({ base, isAdmin, showToast, onChange }) {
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
    const { id, provider, ...body } = form;
    const d = await act('box', () => api(`${base}/outbound/mailboxes${id ? `/${id}` : ''}`, { method: id ? 'PUT' : 'POST', body: JSON.stringify(body) }), 'Mailbox saved');
    if (d) setForm(null);
  };
  const test = async (m) => {
    const d = await act(`test${m.id}`, () => api(`${base}/outbound/mailboxes/${m.id}/test`, { method: 'POST', body: '{}' }));
    if (!d) return;
    const ok = d.smtp === 'ok' && d.imap === 'ok';
    showToast(ok ? `${m.email}: sending and inbox both work` : `${m.email}: the connection test failed`, ok ? 'success' : 'error');
  };
  const chooseProvider = (key) => {
    const p = PROVIDERS[key];
    setForm({ ...form, provider: key, ...(p ? { smtp_host: p.smtp, smtp_port: 465, imap_host: p.imap, imap_port: 993 } : {}) });
  };
  const toggleBox = (m) => act(`box${m.id}`, () => api(`${base}/outbound/mailboxes/${m.id}`, { method: 'PUT', body: JSON.stringify({ is_active: m.is_active ? 0 : 1 }) }));

  if (!state) return null;
  const titan = state.sending_tool === 'titan';
  const f = (k) => ({ value: form[k] ?? '', onChange: e => setForm({ ...form, [k]: e.target.value }) });

  return (
    <div style={{ ...card, marginBottom: '20px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={label}>Send from your mailboxes</div>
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
          : 'Choose "Ops Center (automatic)" as the sending tool in this client\'s Outbound setup to have the Ops Center send approved leads and read the replies.'}
      </p>

      {titan && state.missing.length > 0 && (
        <div style={{ margin: '0 0 10px', padding: '8px 10px', borderRadius: '8px', border: '1px solid #facc15', background: 'rgba(250,204,21,0.06)' }}>
          <div style={{ fontSize: '0.75rem', fontWeight: 800, color: '#facc15', marginBottom: '4px' }}>ADD BEFORE SENDING</div>
          <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '0.8rem' }}>{state.missing.map(m => <li key={m}>{m}</li>)}</ul>
        </div>
      )}

      {state.mailboxes.map(m => {
        const t = testParts(m.last_test_result);
        const provider = PROVIDERS[providerOf(m)];
        const problems = [['SMTP (sending)', t.smtp?.why], ['IMAP (inbox)', t.imap?.why], ['Last inbox read', m.last_poll_error]].filter(([, why]) => why);
        return (
          <div key={m.id} style={{ marginTop: '10px', padding: '14px', border: '1px solid var(--border-color)', borderRadius: '8px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap' }}>
              <div style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
                <strong>{m.email}</strong> {!m.is_active && <span style={pill('var(--text-muted)')}>Not in use</span>}
                <div style={muted}>{m.from_name}{m.from_title ? `, ${m.from_title}` : ' (no role yet)'} · {provider?.name || m.smtp_host}{m.has_password ? '' : ' · no password'}</div>
              </div>
              {isAdmin && (
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <button className="btn btn-secondary" style={btn} disabled={busy === `test${m.id}`} onClick={() => test(m)}>{busy === `test${m.id}` ? 'Testing…' : 'Test connection'}</button>
                  <button className="btn btn-secondary" style={btn} onClick={() => setForm({ ...EMPTY, ...m, username: m.username || '', password: '', provider: providerOf(m) })}>Edit</button>
                  <button className="btn btn-secondary" style={btn} disabled={busy === `box${m.id}`} onClick={() => toggleBox(m)}>{m.is_active ? 'Stop using' : 'Use again'}</button>
                </div>
              )}
            </div>
            <div style={{ ...grid(130), marginTop: '12px', opacity: m.is_active ? 1 : 0.5 }}>
              <Stat name="Sent today"><strong>{m.sent_today}</strong> / {m.cap_today}</Stat>
              <Stat name="Warm-up from">{m.start_date}<div style={muted}>{m.cap_start} a day, +{m.cap_step} per weekday</div></Stat>
              <Stat name="Sending (SMTP)">{status(t.smtp)}</Stat>
              <Stat name="Inbox (IMAP)">{status(t.imap)}</Stat>
              <Stat name="Inbox last read">{when(m.last_polled_at) || 'Not yet'}</Stat>
            </div>
            {problems.length > 0 && (
              <div style={{ marginTop: '12px', padding: '10px 12px', borderRadius: '8px', border: '1px solid rgba(248,113,113,0.4)', background: 'rgba(248,113,113,0.06)', fontSize: '0.8rem', overflowWrap: 'anywhere' }}>
                {problems.map(([name, why]) => <div key={name} style={{ marginBottom: '4px' }}><strong>{name}:</strong> <span style={{ color: '#fca5a5' }}>{why}</span></div>)}
                {problems.some(([, why]) => /\b535\b|auth|login|credential|password/i.test(why)) && <div style={muted}>{provider?.hint || OTHER_HINT}</div>}
              </div>
            )}
          </div>
        );
      })}

      {isAdmin && !form && <button className="btn btn-secondary" style={{ ...btn, marginTop: '10px' }} onClick={() => setForm({ ...EMPTY, provider: '' })}>Add a mailbox</button>}
      {isAdmin && form && (
        <div style={{ marginTop: '12px', padding: '16px', border: '1px solid var(--border-color)', borderRadius: '8px' }}>
          <strong style={{ overflowWrap: 'anywhere' }}>{form.id ? `Edit ${state.mailboxes.find(m => m.id === form.id)?.email || 'mailbox'}` : 'Add a mailbox'}</strong>
          <Group title="Mailbox">
            <Field name="Email provider">
              <select className="form-control" value={form.provider} onChange={e => chooseProvider(e.target.value)}>
                <option value="" disabled>Choose…</option>
                {Object.entries(PROVIDERS).map(([k, p]) => <option key={k} value={k}>{p.name}</option>)}
                <option value="other">Other (enter the servers)</option>
                <option value="microsoft" disabled>Microsoft 365 (not supported yet)</option>
              </select>
            </Field>
            <Field name="Address (on a sending domain)"><input className="form-control" placeholder="name@sending-domain.com" {...f('email')} /></Field>
            <Field name="From name"><input className="form-control" placeholder="Joseph George" {...f('from_name')} /></Field>
            <Field name="Role (in the signature)"><input className="form-control" placeholder="e.g. Founder" {...f('from_title')} /></Field>
            <Field name={form.id && form.has_password ? 'Password (saved; type to change)' : 'Password'}><input className="form-control" type="password" autoComplete="new-password" {...f('password')} /></Field>
          </Group>
          {form.provider && <p style={{ ...muted, margin: '8px 0 0' }}>{PROVIDERS[form.provider]?.hint || OTHER_HINT}</p>}
          <Group title="Warm-up">
            <Field name="Starts on"><input className="form-control" type="date" {...f('start_date')} /></Field>
            <Field name="Emails on day 1"><input className="form-control" type="number" min="1" {...f('cap_start')} /></Field>
            <Field name="Added per weekday"><input className="form-control" type="number" min="0" {...f('cap_step')} /></Field>
          </Group>
          <Group title="Server settings" min={260}>
            {[['SMTP', 'smtp'], ['IMAP', 'imap']].map(([name, k]) => (
              <div key={k} style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 96px', gap: '8px' }}>
                <Field name={`${name} host`}><input className="form-control" {...f(`${k}_host`)} /></Field>
                <Field name="Port"><input className="form-control" type="number" {...f(`${k}_port`)} /></Field>
              </div>
            ))}
            <Field name="Login (blank = the address)"><input className="form-control" placeholder={form.email} {...f('username')} /></Field>
          </Group>
          <p style={{ ...muted, margin: '14px 0' }}>The password is stored encrypted and never shown again. Never a mailbox on the client's website domain. Today's cap never goes above "Cold emails per mailbox per day" in Outbound setup.</p>
          <div style={{ display: 'flex', gap: '6px' }}>
            <button className="btn btn-primary" style={btn} disabled={busy === 'box' || !form.email || !form.from_name || !form.smtp_host || !form.imap_host} onClick={saveBox}>Save mailbox</button>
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
