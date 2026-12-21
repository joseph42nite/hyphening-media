import React, { useState } from 'react';
import { Key } from 'lucide-react';
import { api, card, muted } from './blogMonitorShared.js';
import { btn, row, heading, More, when } from './outboundUi.jsx';

/** Set once, rarely touched: who is never emailed, and the link other tools report replies and bookings to. */
const REASONS = ['customer', 'do_not_contact', 'competitor', 'unsubscribed', 'bounced', 'complaint'];
const words = (s) => String(s).replace(/_/g, ' ');

export default function OutboundSettings({ base, dnc, events, isAdmin, busy, act, post }) {
  const [text, setText] = useState('');
  const [reason, setReason] = useState('customer');
  const [newKey, setNewKey] = useState(null);

  const add = () => act('dnc', () => post('/outbound/suppression', { entries: text, reason }), (d) => { setText(''); return `${d.added} added${d.rejected?.length ? `, ${d.rejected.length} not an email or domain` : ''}`; });
  const remove = (e) => {
    if (!window.confirm(`Remove ${e.value}? It could be emailed again.`)) return;
    act(`dnc${e.id}`, () => api(`${base}/outbound/suppression/${e.id}`, { method: 'DELETE' }), 'Removed');
  };
  const rotateKey = async () => {
    if (!window.confirm('Make a new key? A tool still using an older key stops working until you give it this one.')) return;
    await act('key', async () => { const d = await post('/outbound/events-key'); setNewKey(d.events_key); return d; }, 'New key made: copy it now, it is shown once');
  };

  return (
    <>
      <div style={card}>
        <h3 style={heading}>Do not contact ({dnc.length})</h3>
        <p style={{ ...muted, margin: '4px 0 12px' }}>These people and companies are never emailed.</p>
        {isAdmin && (
          <div style={{ display: 'grid', gap: '8px', marginBottom: '8px' }}>
            <textarea className="form-control" rows="2" aria-label="Emails or domains to add" placeholder="One email or domain per line" value={text} onChange={e => setText(e.target.value)} />
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <select className="form-control" aria-label="Reason" style={{ width: 'auto' }} value={reason} onChange={e => setReason(e.target.value)}>
                {REASONS.map(r => <option key={r} value={r}>{words(r)}</option>)}
              </select>
              <button className="btn btn-secondary" style={btn} disabled={!text.trim() || busy === 'dnc'} onClick={add}>Add</button>
            </div>
          </div>
        )}
        <div style={{ maxHeight: '320px', overflowY: 'auto' }}>
          {dnc.slice(0, 200).map(e => (
            <div key={e.id} style={{ ...row, flexWrap: 'nowrap', borderTop: '1px solid var(--border-color)', padding: '8px 0', fontSize: '0.85rem' }}>
              <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{e.value} <span style={muted}>{words(e.reason)}</span></span>
              {isAdmin && <button type="button" onClick={() => remove(e)} style={{ all: 'unset', cursor: 'pointer', ...muted }}>Remove</button>}
            </div>
          ))}
        </div>
        {dnc.length > 200 && <p style={muted}>Showing the latest 200.</p>}
        <More>Competitors, and sites our link outreach is writing to, are left out on their own. The list is checked when leads come in, when they are approved, and again before sending.</More>
      </div>

      <div style={card}>
        <h3 style={heading}>Booking and sending tools</h3>
        <p style={{ ...muted, margin: '4px 0 12px' }}>Lets another tool, like the client's booking page, report meetings and replies here.</p>
        {newKey && <code style={{ display: 'block', fontSize: '0.8rem', wordBreak: 'break-all', padding: '10px', border: '1px solid #4ade80', borderRadius: '8px', marginBottom: '10px' }}>{newKey}</code>}
        {isAdmin && <button className="btn btn-secondary" style={btn} disabled={busy === 'key'} onClick={rotateKey}><Key size={14} /> {newKey ? 'Make another key' : 'Make a new key'}</button>}
        <More title="Details for the developer">
          <p style={{ margin: '0 0 6px' }}>Send the key in the <code>x-outbound-key</code> header:</p>
          <code style={{ display: 'block', wordBreak: 'break-all' }}>POST {window.location.origin}/api/outbound/events</code>
          <code style={{ display: 'block', wordBreak: 'break-all', marginTop: '4px' }}>{'{ "email": "...", "type": "meeting_booked", "detail": "...", "meeting_at": "2026-12-22T13:00:00+05:30" }'}</code>
        </More>
        {events.length > 0 && (
          <More title={`Latest activity (${events.length})`}>
            {events.map(e => <div key={e.id} style={{ padding: '4px 0' }}>{when(e.occurred_at)} · {words(e.type)} · {e.company || e.email || 'unknown'} <span style={muted}>({words(e.source)})</span></div>)}
          </More>
        )}
      </div>
    </>
  );
}
