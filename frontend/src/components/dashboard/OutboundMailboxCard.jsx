import React, { useState } from 'react';
import { api, card, muted, label } from './blogMonitorShared.js';
import { mailboxStatus, testParts, AUTH_ERROR } from './outboundState.js';
import { TONE, btn, row, heading, line, pill, when, More } from './outboundUi.jsx';

/**
 * Part of the Outbound tab: sending tool "Ops Center (automatic)"
 * (stored as 'titan'), from any provider's mailboxes. Shows whether
 * emails are going out, what is still missing, each mailbox on one line (its
 * login tests, warm-up and editing open under Details), and the latest emails
 * written, sent and read. Admins add mailboxes, test the login, and switch dry
 * run and pause. The tab loads the state, because its header shows it too.
 * Server side: src/services/outboundTitan.js, routes in src/routes/growth.js.
 */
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

const status = (p) => (!p ? <span style={muted}>Not tested</span> : <strong style={{ color: p.ok ? '#4ade80' : '#f87171' }}>{p.ok ? 'OK' : 'Failed'}</strong>);

const grid = (min) => ({ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(min(100%, ${min}px), 1fr))`, gap: '12px' });
const Stat = ({ name, children }) => <div style={{ minWidth: 0 }}><div style={{ ...muted, fontSize: '0.72rem', marginBottom: '2px' }}>{name}</div><div style={{ fontSize: '0.85rem' }}>{children}</div></div>;
const Field = ({ name, children }) => <label style={{ display: 'block', minWidth: 0 }}><span style={{ ...muted, display: 'block', marginBottom: '4px' }}>{name}</span>{children}</label>;
const Group = ({ title, min = 220, children }) => <div style={{ marginTop: '16px' }}><div style={{ ...label, marginBottom: '8px' }}>{title}</div><div style={grid(min)}>{children}</div></div>;

export default function OutboundMailboxCard({ base, state, isAdmin, showToast, reload }) {
  const [form, setForm] = useState(null);
  const [busy, setBusy] = useState(null);
  const [open, setOpen] = useState(null);
  const [shown, setShown] = useState(null);
  const [alertTo, setAlertTo] = useState(null); // the alert boxes that were edited, until saved

  const act = async (key, fn, ok) => {
    setBusy(key);
    try { const d = await fn(); if (ok) showToast(typeof ok === 'function' ? ok(d) : ok, 'success'); await reload(); return d; } catch (err) { showToast(err.message, 'error'); return null; } finally { setBusy(null); }
  };
  const switches = (body, ok) => act('switch', () => api(`${base}/outbound/titan`, { method: 'PUT', body: JSON.stringify(body) }), ok);
  const goLive = () => {
    if (!window.confirm('Turn dry run off? Approved leads start getting real emails from these mailboxes in sending hours (Mon-Fri 10:00-18:00 IST).')) return;
    switches({ dry_run: false }, 'Dry run off: approved leads will be emailed');
  };
  const saveAlerts = async () => {
    const d = await switches(alertTo, 'Saved who gets alerts');
    if (d) setAlertTo(null);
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
  const alerts = state.reply_alerts;
  const f = (k) => ({ value: form[k] ?? '', onChange: e => setForm({ ...form, [k]: e.target.value }) });

  const alertBox = (k, saved) => ({ value: alertTo?.[k] ?? saved.join(', '), onChange: e => setAlertTo({ ...alertTo, [k]: e.target.value }) });

  const renderForm = () => (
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
  );
  const edit = (m) => { setForm({ ...EMPTY, ...m, username: m.username || '', password: '', provider: providerOf(m) }); setShown(m.id); };
  const editor = isAdmin && form ? renderForm() : null;

  return (
    <>
      <div style={card}>
        <div style={row}>
          <div style={{ flex: '1 1 260px', minWidth: 0 }}>
            <h3 style={heading}>{!titan ? 'Another tool sends for this client' : state.paused ? 'Sending is paused' : state.dry_run ? 'Dry run is on' : 'Sending is on'}</h3>
            <p style={{ ...muted, margin: '4px 0 0' }}>
              {!titan ? 'To send from these mailboxes, choose "Ops Center (automatic)" in Outbound setup.'
                : state.paused ? 'Nothing is sent until you resume. Replies are still read.'
                  : state.dry_run ? 'Emails are written but not sent.'
                    : `Approved leads are emailed Monday to Friday, 10 am to 6 pm IST${state.in_hours ? '.' : '. Outside those hours now.'}`}
            </p>
          </div>
          {isAdmin && titan && (
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {state.dry_run
                ? <button className="btn btn-secondary" style={btn} disabled={busy === 'switch' || state.dry_run_forced || state.missing.length > 0} title={state.missing.length ? 'Add what is listed first' : state.dry_run_forced ? 'OUTBOUND_DRY_RUN is set on the server' : ''} onClick={goLive}>Turn dry run off</button>
                : <button className="btn btn-secondary" style={btn} disabled={busy === 'switch'} onClick={() => switches({ dry_run: true }, 'Back in dry run')}>Back to dry run</button>}
              {state.paused
                ? <button className="btn btn-secondary" style={btn} disabled={busy === 'switch'} onClick={() => switches({ paused: false }, 'Resumed')}>Resume</button>
                : <button className="btn btn-secondary" style={btn} disabled={busy === 'switch'} onClick={() => switches({ paused: true }, 'Paused: nothing sends until you resume. Replies are still read')}>Pause sending</button>}
            </div>
          )}
        </div>
        {titan && state.missing.length > 0 && (
          <div style={{ marginTop: '12px', fontSize: '0.85rem' }}>
            <strong style={{ color: TONE.warn }}>Needed before sending</strong>
            <ul style={{ margin: '4px 0 0', paddingLeft: '18px' }}>{state.missing.map(m => <li key={m}>{m}</li>)}</ul>
          </div>
        )}
        {titan && <More>Each approved lead gets its drafted emails from one mailbox, with follow-ups in the same thread. Inboxes are read every 5 minutes. A reply, bounce or unsubscribe stops the emails to that lead.</More>}
      </div>

      {alerts && (
        <div style={card}>
          <h3 style={heading}>{titan ? 'Reply and meeting alerts' : 'Meeting alerts'}</h3>
          <p style={{ ...muted, margin: '4px 0 10px' }}>
            {titan ? 'We email these people so they can take over. Replies that ask to meet say so in the subject.' : 'We email these people when a meeting is confirmed.'}
            {alerts.mail === 'mailbox' && ' Alerts come from the mailboxes below.'}
          </p>
          {isAdmin ? (
            <>
              <div style={grid(260)}>
                {titan && <Field name="Send replies to"><input className="form-control" placeholder="name@company.com, name@company.com" {...alertBox('reply_alert_emails', alerts.emails)} /></Field>}
                <Field name="Send confirmed meetings to"><input className="form-control" placeholder={alerts.emails.length ? 'Blank: the same people as replies' : 'name@company.com, name@company.com'} {...alertBox('meeting_alert_emails', alerts.meeting_emails)} /></Field>
              </div>
              <div style={{ ...row, marginTop: '10px' }}>
                <span style={muted}>Put commas between addresses.</span>
                <button className="btn btn-secondary" style={btn} disabled={!alertTo || busy === 'switch'} onClick={saveAlerts}>Save</button>
              </div>
            </>
          ) : (
            <div style={{ fontSize: '0.85rem', overflowWrap: 'anywhere' }}>
              {titan && <div>Replies: {alerts.emails.join(', ') || 'nobody yet'}</div>}
              <div>Meetings: {(alerts.meeting_emails.length ? alerts.meeting_emails : alerts.emails).join(', ') || 'nobody yet'}</div>
            </div>
          )}
          {(alerts.emails.length > 0 || alerts.meeting_emails.length > 0) && alerts.mail === 'off' && <p style={{ margin: '10px 0 0', fontSize: '0.85rem', color: TONE.bad }}>Alerts can't be sent yet: add a mailbox with its password below.</p>}
          {alerts.problems.map(p => (
            <p key={p.id} style={{ margin: '10px 0 0', fontSize: '0.85rem', color: TONE.bad, overflowWrap: 'anywhere' }}>
              {p.company || 'A lead'}: {p.status === 'pending' ? 'the alert failed and will be tried again' : 'the alert did not reach everyone'}. {p.error}
            </p>
          ))}
        </div>
      )}

      <div style={card}>
        <div style={{ ...row, marginBottom: '12px' }}>
          <h3 style={heading}>Mailboxes ({state.mailboxes.length})</h3>
          {isAdmin && !form && <button className="btn btn-secondary" style={btn} onClick={() => { setForm({ ...EMPTY, provider: '' }); setShown(null); }}>Add a mailbox</button>}
        </div>
        {form && !form.id && editor}
        {!state.mailboxes.length && !form && <p style={muted}>Add a mailbox on a sending domain to start.</p>}
        {state.mailboxes.map(m => {
          const t = testParts(m.last_test_result);
          const provider = PROVIDERS[providerOf(m)];
          const s = mailboxStatus(m);
          const isOpen = shown === m.id;
          const problems = [['Sending', t.smtp?.why], ['Inbox', t.imap?.why], ['Last inbox read', m.last_poll_error]].filter(([, why]) => why);
          return (
            <div key={m.id} style={line}>
              <div style={row}>
                <div style={{ flex: '1 1 200px', minWidth: 0, overflowWrap: 'anywhere' }}>
                  <strong>{m.from_name}</strong>{m.from_title ? <span style={muted}> {m.from_title}</span> : null}
                  <div style={muted}>{m.email}</div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: '0.85rem', color: TONE[s.tone] }}>{s.text}{s.tone === 'bad' && !m.is_active ? ', not in use' : ''}</span>
                  <button className="btn btn-secondary" style={btn} aria-expanded={isOpen} onClick={() => { setShown(isOpen ? null : m.id); if (form?.id) setForm(null); }}>{isOpen ? 'Close' : s.tone === 'bad' ? 'Fix' : 'Details'}</button>
                </div>
              </div>
              {isOpen && (
                <div style={{ marginTop: '14px' }}>
                  {problems.length > 0 && (
                    <div style={{ marginBottom: '14px', fontSize: '0.85rem', overflowWrap: 'anywhere' }}>
                      {problems.some(([, why]) => AUTH_ERROR.test(why)) && <p style={{ margin: '0 0 6px' }}>The email provider refused the password. {provider?.hint || OTHER_HINT}</p>}
                      {problems.map(([name, why]) => <div key={name} style={muted}>{name}: {why}</div>)}
                    </div>
                  )}
                  <div style={grid(130)}>
                    <Stat name="Sent today">{m.sent_today} of {m.cap_today}</Stat>
                    <Stat name="Warm-up">{m.start_date}<div style={muted}>{m.cap_start} a day, +{m.cap_step} each weekday</div></Stat>
                    <Stat name="Sending test">{status(t.smtp)}</Stat>
                    <Stat name="Inbox test">{status(t.imap)}</Stat>
                    <Stat name="Inbox last read">{when(m.last_polled_at) || 'Not yet'}</Stat>
                    <Stat name="Provider">{provider?.name || m.smtp_host}</Stat>
                  </div>
                  {isAdmin && form?.id !== m.id && (
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '14px' }}>
                      <button className="btn btn-secondary" style={btn} onClick={() => edit(m)}>{s.tone === 'bad' ? 'Change password or details' : 'Edit'}</button>
                      <button className="btn btn-secondary" style={btn} disabled={busy === `test${m.id}`} onClick={() => test(m)}>{busy === `test${m.id}` ? 'Testing…' : 'Test connection'}</button>
                      <button className="btn btn-secondary" style={btn} disabled={busy === `box${m.id}`} onClick={() => toggleBox(m)}>{m.is_active ? 'Stop using' : 'Use again'}</button>
                    </div>
                  )}
                  {form?.id === m.id && editor}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {state.recent.length > 0 && (
        <div style={card}>
          <h3 style={{ ...heading, marginBottom: '10px' }}>Latest emails</h3>
          <div style={{ maxHeight: '360px', overflowY: 'auto' }}>
            {state.recent.map(r => {
              const [text, color] = KIND[r.kind] || [r.kind, 'var(--text-muted)'];
              return (
                <div key={r.id} style={{ ...line, padding: '10px 0', fontSize: '0.85rem', overflowWrap: 'anywhere' }}>
                  <div style={row}>
                    <span style={{ flex: '1 1 220px', minWidth: 0 }}><strong>{r.company || r.contact_email || 'Unknown'}</strong> <span style={muted}>{r.subject || ''}</span></span>
                    <span style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                      <span style={pill(color)}>{text}</span>
                      {r.body && <button type="button" aria-expanded={open === r.id} onClick={() => setOpen(open === r.id ? null : r.id)} style={{ all: 'unset', cursor: 'pointer', ...muted }}>{open === r.id ? 'Hide' : 'Read'}</button>}
                    </span>
                  </div>
                  <div style={muted}>{[when(r.created_at), r.step && `email ${r.step}`, r.mailbox].filter(Boolean).join(' · ')}</div>
                  {r.error && <div style={{ color: TONE.bad }}>{r.error}</div>}
                  {open === r.id && <div style={{ whiteSpace: 'pre-wrap', marginTop: '8px', padding: '10px', border: '1px solid var(--border-color)', borderRadius: '8px' }}>{r.body}</div>}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </>
  );
}
