import React, { useState, useEffect } from 'react';
import { api, card, muted } from './blogMonitorShared.js';
import { TONE, btn, row, heading, More, pill } from './outboundUi.jsx';
import { mailboxStatus } from './outboundState.js';

/** Automatic emails to people who send an enquiry on our own website. Server side: src/services/enquiryEmails.js. */
const Field = ({ name, children }) => <label style={{ display: 'block', minWidth: 0 }}><span style={{ ...muted, display: 'block', marginBottom: '4px' }}>{name}</span>{children}</label>;
const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 210px), 1fr))', gap: '12px' };

/** People who wrote before the emails were turned on: one late email, sent only when an admin presses the button. */
function OlderEnquiries({ base, state, isAdmin, waiting, act }) {
  const [mail, setMail] = useState(state.late_email);
  const [left, setLeft] = useState([]); // unticked
  const people = state.older.filter(p => !left.includes(p.id));
  if (!state.older.length) return null;
  const count = `${people.length} ${people.length === 1 ? 'person' : 'people'}`;
  const send = () => {
    if (!window.confirm(`Email ${count} now? ${people.map(p => p.name).join(', ')}. They get this email within a few minutes, then the usual follow-ups until they reply.`)) return;
    act('enquiries', () => api(`${base}/outbound/enquiries/older`, { method: 'POST', body: JSON.stringify({ ids: people.map(p => p.id), ...mail }) }), (d) => `Emailing ${d.started} now`);
  };
  return (
    <details style={{ borderTop: '1px solid var(--border-color)', padding: '12px 0', marginTop: '16px' }}>
      <summary style={{ cursor: 'pointer', fontSize: '0.9rem' }}><strong>Earlier enquiries nobody has answered ({state.older.length})</strong></summary>
      <p style={{ ...muted, margin: '8px 0' }}>They wrote before the emails were on and are still New in Leads. Calling is better; mark the ones you call as Contacted and they drop off this list.</p>
      {state.older.map(p => (
        <label key={p.id} style={{ display: 'flex', gap: '8px', alignItems: 'baseline', fontSize: '0.88rem', padding: '4px 0', overflowWrap: 'anywhere' }}>
          <input type="checkbox" disabled={!isAdmin} checked={!left.includes(p.id)} onChange={() => setLeft(left.includes(p.id) ? left.filter(x => x !== p.id) : [...left, p.id])} />
          <span>{p.name} <span style={muted}>{[p.date, p.phone, p.email].filter(Boolean).join(' · ')}</span></span>
        </label>
      ))}
      <div style={{ display: 'grid', gap: '8px', margin: '10px 0' }}>
        <Field name="Subject"><input className="form-control" disabled={!isAdmin} value={mail.subject} onChange={e => setMail({ ...mail, subject: e.target.value })} /></Field>
        <textarea className="form-control" aria-label="Email to earlier enquiries" rows={9} style={{ lineHeight: 1.6 }} disabled={!isAdmin} value={mail.body} onChange={e => setMail({ ...mail, body: e.target.value })} />
      </div>
      {isAdmin && <button className="btn btn-primary" style={btn} disabled={waiting || !state.on || state.paused || !people.length} onClick={send}>Email {count}</button>}
      {!state.on && <span style={{ ...muted, marginLeft: '10px' }}>Turn on the emails first.</span>}
    </details>
  );
}

export default function OutboundEnquiries({ base, state, isAdmin, busy, act, reload }) {
  const saved = JSON.stringify(state?.emails || []);
  const [emails, setEmails] = useState(state?.emails || []);
  const [box, setBox] = useState(null); // the mailbox form, while it is open
  useEffect(() => { setEmails(JSON.parse(saved)); }, [saved]);
  if (!state) return null;
  const m = state.mailbox;
  const status = m && mailboxStatus(m);
  const put = (body, ok) => act('enquiries', () => api(`${base}/outbound/enquiries`, { method: 'PUT', body: JSON.stringify(body) }), ok);
  const edit = (i, k, v) => setEmails(emails.map((e, j) => (j === i ? { ...e, [k]: v } : e)));
  const changed = JSON.stringify(emails) !== saved;
  const waiting = busy === 'enquiries';
  const saveBox = async () => { if (await put({ mailbox: box }, 'Mailbox saved. Test it next')) setBox(null); };
  const test = () => act('enquiries', async () => {
    const d = await api(`${base}/outbound/mailboxes/${m.id}/test`, { method: 'POST', body: '{}' });
    if (d.smtp !== 'ok' || d.imap !== 'ok') { await reload(); throw new Error(`Sending ${d.smtp}. Inbox ${d.imap}`); }
    return d;
  }, 'Sending and inbox both work');
  const turnOn = () => {
    if (!window.confirm(`Email everyone who sends an enquiry on the website from now on? They get ${emails.length} email${emails.length === 1 ? '' : 's'} from ${m?.email}, until they reply. Earlier enquiries are only emailed if you choose to, below.`)) return;
    put({ on: true }, 'New enquiries now get an email');
  };

  return (
    <div style={card}>
      <div style={row}>
        <h3 style={heading}>Website enquiries</h3>
        <span style={pill(!state.on ? TONE.off : state.paused ? TONE.warn : TONE.ok)}>{!state.on ? 'Off' : state.paused ? 'Paused with sending' : 'Emailing new enquiries'}</span>
      </div>
      <p style={{ ...muted, margin: '4px 0 12px' }}>When someone sends an enquiry on our website, the team gets an alert and they get these emails. They stop as soon as the person replies.</p>
      {state.emailed > 0 && <p style={{ margin: '0 0 12px', fontSize: '0.88rem' }}>{state.emailed} emailed, {state.replied} replied.</p>}
      {state.problems.map(p => <p key={p.id} style={{ margin: '0 0 8px', fontSize: '0.85rem', color: TONE.bad, overflowWrap: 'anywhere' }}>{p.text}</p>)}

      <div style={{ ...row, justifyContent: 'flex-start', marginBottom: '12px', fontSize: '0.9rem', overflowWrap: 'anywhere' }}>
        <span>From: {m ? <><strong>{m.from_name}</strong> ({m.email})</> : 'no mailbox yet'}</span>
        {status && <span style={{ fontSize: '0.8rem', color: TONE[status.tone] }}>{status.tone === 'ok' ? 'Working' : status.text}</span>}
        {isAdmin && !box && <button className="btn btn-secondary" style={btn} onClick={() => setBox({ email: m?.email || '', from_name: m?.from_name || '', password: '' })}>{m ? 'Edit mailbox' : 'Add mailbox'}</button>}
        {isAdmin && !box && m?.has_password && <button className="btn btn-secondary" style={btn} disabled={waiting} onClick={test}>Test mailbox</button>}
      </div>
      {box && (
        <div style={{ marginBottom: '16px' }}>
          <div style={grid}>
            <Field name="Address"><input className="form-control" type="email" value={box.email} onChange={e => setBox({ ...box, email: e.target.value })} /></Field>
            <Field name="Name people see"><input className="form-control" placeholder="Team Hyphening" value={box.from_name} onChange={e => setBox({ ...box, from_name: e.target.value })} /></Field>
            <Field name="Google app password"><input className="form-control" type="password" autoComplete="new-password" placeholder={m?.has_password ? 'Saved. Type to replace it' : ''} value={box.password} onChange={e => setBox({ ...box, password: e.target.value })} /></Field>
          </div>
          <p style={{ ...muted, margin: '8px 0' }}>Not the normal password. While signed in to that Google account, make one at <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer noopener">myaccount.google.com/apppasswords</a>. It needs 2-Step Verification on.</p>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button className="btn btn-primary" style={btn} disabled={waiting || !box.email || !box.from_name} onClick={saveBox}>Save mailbox</button>
            <button className="btn btn-secondary" style={btn} onClick={() => setBox(null)}>Cancel</button>
          </div>
        </div>
      )}

      {emails.map((e, i) => (
        <details key={i} open={!state.on} style={{ borderTop: '1px solid var(--border-color)', padding: '12px 0' }}>
          <summary style={{ cursor: 'pointer', fontSize: '0.9rem' }}><strong>Email {i + 1}</strong> <span style={muted}>{i === 0 ? 'a few minutes after they write' : `day ${e.day}`}</span></summary>
          <div style={{ display: 'grid', gap: '8px', marginTop: '10px' }}>
            {i === 0
              ? <Field name="Subject"><input className="form-control" disabled={!isAdmin} value={e.subject} onChange={x => edit(i, 'subject', x.target.value)} /></Field>
              : <Field name="Days after the enquiry"><input className="form-control" type="number" min="1" max="60" style={{ maxWidth: '110px' }} disabled={!isAdmin} value={e.day} onChange={x => edit(i, 'day', x.target.value)} /></Field>}
            <textarea className="form-control" aria-label={`Email ${i + 1} text`} rows={i === 0 ? 9 : 7} style={{ lineHeight: 1.6 }} disabled={!isAdmin} value={e.body} onChange={x => edit(i, 'body', x.target.value)} />
          </div>
        </details>
      ))}

      {!state.on && state.missing.length > 0 && (
        <div style={{ margin: '4px 0 12px', fontSize: '0.85rem' }}>Before turning it on:
          <ul style={{ margin: '4px 0 0', paddingLeft: '18px' }}>{state.missing.map(x => <li key={x}>{x}</li>)}</ul>
        </div>
      )}
      {isAdmin && (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button className="btn btn-secondary" style={btn} disabled={!changed || waiting} onClick={() => put({ emails }, 'Wording saved. It is used for enquiries from now on')}>Save wording</button>
          {state.on
            ? <button className="btn btn-secondary" style={btn} disabled={waiting} onClick={() => put({ on: false }, 'New enquiries are no longer emailed')}>Turn off</button>
            : <button className="btn btn-primary" style={btn} disabled={waiting || changed || state.missing.length > 0} onClick={turnOn}>Turn on</button>}
        </div>
      )}
      <OlderEnquiries base={base} state={state} isAdmin={isAdmin} waiting={waiting} act={act} />
      <More>
        <p style={{ margin: '0 0 8px' }}>{'{{first_name}}'} is their name, {'{{service}}'} is the service page they wrote from, and {'{{times}}'} is up to three free call times from the meeting hours above. If no times are free, that paragraph is left out. The name, company, address and an unsubscribe line are added below each email.</p>
        <p style={{ margin: 0 }}>The emails stop when they reply, unsubscribe, or someone changes the lead from New in the Leads tab. Turning this off stops the emails that are still to come as well. Spam, leads marked "Check", current clients and people Outbound already wrote to get no automatic emails. Follow-ups go out Monday to Friday, 10 am to 6 pm.</p>
      </More>
    </div>
  );
}
