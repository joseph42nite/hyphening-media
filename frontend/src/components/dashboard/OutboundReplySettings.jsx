import React, { useState, useEffect } from 'react';
import { api, card, muted } from './blogMonitorShared.js';
import { TONE, btn, row, heading, More, pill } from './outboundUi.jsx';

/** Whether Claude drafts an answer when someone replies, and the times it may offer. Server side: src/services/outboundReplies.js. */
const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
const Field = ({ name, children }) => <label style={{ display: 'block', minWidth: 0 }}><span style={{ ...muted, display: 'block', marginBottom: '4px' }}>{name}</span>{children}</label>;
const toForm = (h) => ({ ...h, days_off: (h.days_off || []).join(', ') });

export default function OutboundReplySettings({ base, state, isAdmin, busy, act }) {
  const saved = JSON.stringify(state?.hours || null);
  const [form, setForm] = useState(state ? toForm(state.hours) : null);
  useEffect(() => { const h = JSON.parse(saved); setForm(h ? toForm(h) : null); }, [saved]);
  if (!state || !form) return null;
  const f = (k) => ({ value: form[k], disabled: !isAdmin, onChange: e => setForm({ ...form, [k]: e.target.value }) });
  const save = (body, ok) => act('replies', () => api(`${base}/outbound/reply-assist`, { method: 'PUT', body: JSON.stringify(body) }), ok);
  const turnOnAuto = () => {
    if (!window.confirm('Let Claude email prospects without your approval? It answers simple replies, books the time they accept and sends the invite. Each answer waits 10 minutes first, so you can stop it.')) return;
    save({ auto: true }, 'Claude now sends the answers it is sure of');
  };
  const changed = !state.hours_set || JSON.stringify(form) !== JSON.stringify(toForm(state.hours));
  const toggle = (d) => setForm({ ...form, days: form.days.includes(d) ? form.days.filter(x => x !== d) : [...form.days, d].sort() });

  return (
    <div style={card}>
      <div style={row}>
        <h3 style={heading}>Answers and meeting times</h3>
        <span style={pill(state.on ? TONE.ok : TONE.off)}>{!state.on ? 'Off' : state.auto ? 'Claude answers on its own' : 'Claude drafts, you approve'}</span>
      </div>
      <p style={{ ...muted, margin: '4px 0 12px' }}>When someone replies, Claude drafts the answer and offers free times. {state.auto ? 'Answers it is sure of go out on their own. The rest wait for you.' : 'Nothing is sent until a person approves it.'}</p>
      <div role="group" aria-label="Days for meetings" style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px', marginBottom: '12px' }}>
        {DAYS.map(([d, name]) => <label key={d} style={{ display: 'flex', gap: '6px', alignItems: 'center', fontSize: '0.85rem' }}><input type="checkbox" disabled={!isAdmin} checked={form.days.includes(d)} onChange={() => toggle(d)} />{name}</label>)}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 150px), 1fr))', gap: '12px' }}>
        <Field name="From (India time)"><input className="form-control" type="time" {...f('from')} /></Field>
        <Field name="To"><input className="form-control" type="time" {...f('to')} /></Field>
        <Field name="Length"><select className="form-control" {...f('minutes')}>{[15, 20, 30, 45, 60].map(n => <option key={n} value={n}>{n} minutes</option>)}</select></Field>
        <Field name="Earliest"><select className="form-control" {...f('notice_hours')}>{[[4, '4 hours ahead'], [24, '1 day ahead'], [48, '2 days ahead'], [72, '3 days ahead']].map(([n, t]) => <option key={n} value={n}>{t}</option>)}</select></Field>
        <Field name="How"><select className="form-control" {...f('how')}><option value="phone">Phone call</option><option value="video">Video call</option></select></Field>
      </div>
      <div style={{ display: 'grid', gap: '12px', marginTop: '12px' }}>
        {form.how === 'video' && <Field name="Meeting link, used for every call"><input className="form-control" placeholder="https://meet.google.com/..." {...f('place')} /></Field>}
        <Field name="Days off (commas between dates)"><input className="form-control" placeholder="2027-01-26, 2027-03-04" {...f('days_off')} /></Field>
      </div>
      <p style={{ ...muted, margin: '10px 0' }}>Meetings booked for this client are left out. Your own calendar is not read, so keep these hours free.</p>
      {isAdmin && (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button className="btn btn-secondary" style={btn} disabled={!changed || busy === 'replies'} onClick={() => save({ hours: form }, 'Meeting times saved')}>Save times</button>
          {state.on
            ? <button className="btn btn-secondary" style={btn} disabled={busy === 'replies'} onClick={() => save({ on: false }, 'Claude stops drafting on its own')}>Turn off drafting</button>
            : <button className="btn btn-primary" style={btn} disabled={busy === 'replies'} onClick={() => save({ on: true, ...(changed ? { hours: form } : {}) }, 'Claude drafts an answer to each new reply')}>Turn on drafting</button>}
          {state.on && (state.auto
            ? <button className="btn btn-secondary" style={btn} disabled={busy === 'replies'} onClick={() => save({ auto: false }, 'Every answer waits for your approval again')}>Stop automatic sending</button>
            : <button className="btn btn-primary" style={btn} disabled={busy === 'replies'} onClick={turnOnAuto}>Send automatically</button>)}
        </div>
      )}
      <More title="What Claude sends on its own">
        <p style={{ margin: 0 }}>Only when automatic sending is on: a yes, a meeting time, a simple question or a "not now", when Claude is sure and every check passes. It sends at most four per lead, between 9 am and 8 pm, after a 10-minute wait. Complaints, prices beyond what the Brain says, legal or medical questions, times that are not free and emails you asked for always wait for you.</p>
      </More>
    </div>
  );
}
