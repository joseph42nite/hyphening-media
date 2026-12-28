import React, { useState } from 'react';
import { muted } from './blogMonitorShared.js';
import { btn } from './outboundUi.jsx';
import { todayIst } from './outboundState.js';

/**
 * Shown on a lead when "Meeting booked" is chosen: when and how, and who to
 * email about it. The people start as the client's own list and can be
 * changed for this one meeting. The prospect is never emailed from here.
 * Server side: src/services/outboundMeeting.js and outboundAlerts.js.
 */
const PLACE = { video: ['Meeting link', 'https://...'], visit: ['Address', 'Where you are meeting'] };
const Field = ({ name, children }) => <label style={{ display: 'block', minWidth: 0 }}><span style={{ ...muted, display: 'block', marginBottom: '4px' }}>{name}</span>{children}</label>;

export default function OutboundMeetingForm({ lead, people, onSave }) {
  const [form, setForm] = useState({ date: '', time: '', minutes: 30, how: 'phone', place: '', phone: lead.phone || '', note: '', notify: people.join(', ') });
  const [saving, setSaving] = useState(false);
  const f = (k) => ({ value: form[k], onChange: e => setForm({ ...form, [k]: e.target.value }) });
  const place = PLACE[form.how];
  const save = async () => {
    setSaving(true);
    const { note, notify, ...meeting } = form;
    const ok = await onSave(lead, 'meeting_booked', note, { meeting: { ...meeting, place: place ? form.place : '' }, notify });
    if (!ok) setSaving(false);
  };
  return (
    <div style={{ marginTop: '12px' }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 150px), 1fr))', gap: '12px' }}>
        <Field name="Date"><input className="form-control" type="date" min={todayIst()} {...f('date')} /></Field>
        <Field name="Time (India)"><input className="form-control" type="time" {...f('time')} /></Field>
        <Field name="Length">
          <select className="form-control" {...f('minutes')}>{[15, 20, 30, 45, 60].map(n => <option key={n} value={n}>{n} minutes</option>)}</select>
        </Field>
        <Field name="How">
          <select className="form-control" {...f('how')}><option value="phone">Phone call</option><option value="video">Video call</option><option value="visit">Visit</option></select>
        </Field>
        <Field name="Their phone number"><input className="form-control" type="tel" {...f('phone')} /></Field>
      </div>
      <div style={{ display: 'grid', gap: '12px', marginTop: '12px' }}>
        {place && <Field name={place[0]}><input className="form-control" placeholder={place[1]} {...f('place')} /></Field>}
        <Field name="Note (included in the email)"><input className="form-control" placeholder="What they want to talk about" {...f('note')} /></Field>
        <Field name="Email the meeting to (commas between addresses)"><input className="form-control" placeholder="name@company.com, name@company.com" {...f('notify')} /></Field>
      </div>
      <p style={{ ...muted, margin: '8px 0 12px' }}>
        {form.notify.trim() ? 'They get the details and a calendar invite within about 5 minutes.' : 'Nobody will be emailed.'} {lead.contact_name || lead.company} is not emailed: send them the invite yourself.
      </p>
      <button className="btn btn-primary" style={btn} disabled={saving || !form.date || !form.time} onClick={save}>{saving ? 'Saving…' : 'Confirm meeting'}</button>
    </div>
  );
}
