import React, { useState, useEffect } from 'react';
import { Send, Pause, RefreshCw, UserCheck, Copy } from 'lucide-react';
import { muted } from './blogMonitorShared.js';
import { TONE, btn, when } from './outboundUi.jsx';

/**
 * On a lead who wrote back: the conversation, and Claude's draft of the
 * answer to edit, send, redo or take over. Sending books the meeting when the
 * draft confirms a time. With automatic sending on, a draft may go out by itself.
 * Server side: src/services/outboundReplies.js.
 */
const CLOSED = ['won', 'lost', 'bounced', 'unsubscribed', 'rejected'];
const bubble = (them) => ({
  padding: '10px 14px', borderRadius: '8px', fontSize: '0.9rem', lineHeight: 1.6, whiteSpace: 'pre-line', overflowWrap: 'anywhere',
  border: `1px solid ${them ? 'rgba(74, 222, 128, 0.4)' : 'var(--border-color)'}`, background: them ? 'rgba(74, 222, 128, 0.07)' : 'transparent',
});

function Conversation({ messages }) {
  const last = messages.map(m => m.from).lastIndexOf('them');
  const earlier = messages.slice(0, last);
  const Message = ({ m }) => (
    <div style={{ marginBottom: '8px' }}>
      <div style={{ ...muted, marginBottom: '4px' }}>{m.from === 'them' ? 'They wrote' : 'We wrote'} · {when(m.at)}</div>
      <div style={bubble(m.from === 'them')}>{m.text || '(no readable text: open the mailbox to see it)'}</div>
    </div>
  );
  return (
    <>
      {earlier.length > 0 && (
        <details style={{ marginBottom: '8px' }}>
          <summary style={{ cursor: 'pointer', ...muted }}>Earlier emails ({earlier.length})</summary>
          <div style={{ marginTop: '8px' }}>{earlier.map((m, i) => <Message key={i} m={m} />)}</div>
        </details>
      )}
      {messages.slice(last).map((m, i) => <Message key={i} m={m} />)}
    </>
  );
}

export default function OutboundReplyPanel({ lead, isAdmin, busy, act, post, showToast }) {
  const d = lead.reply_draft;
  const [body, setBody] = useState(d?.body || '');
  const [note, setNote] = useState('');
  const [asking, setAsking] = useState(false);
  useEffect(() => { setBody(d?.body || ''); }, [d?.id, d?.body]);
  useEffect(() => { setAsking(false); setNote(''); }, [d?.id]);
  if (!lead.conversation && !d) return null;

  const key = `reply${lead.id}`;
  const working = busy === key;
  const who = lead.contact_name || lead.company;
  const send = () => {
    if (!window.confirm(d.book ? `Send this to ${who}, book ${d.book} (India time) and send the calendar invite?` : `Send this to ${who}?`)) return;
    act(key, () => post(`/outbound/replies/${d.id}/send`, { body }), (r) => (r.booked ? `Sent. Meeting booked for ${r.booked}` : 'Sent'));
  };
  const ask = () => act(key, () => post(`/outbound/leads/${lead.id}/draft`, { note }), (r) => (r.starts === 'now' ? 'Claude is writing it now' : 'Claude writes it when the Mac connects'));
  const hold = () => act(key, () => post(`/outbound/replies/${d.id}/hold`), 'On hold. It waits for you to send it');
  const take = (on) => act(key, () => post(`/outbound/leads/${lead.id}/take`, { take: on }), on ? 'It is yours. Claude leaves this lead alone' : 'Handed back to Claude');
  const copy = () => navigator.clipboard.writeText(body).then(() => showToast('Copied', 'success'), () => showToast('Could not copy', 'error'));

  const canAct = isAdmin && !CLOSED.includes(lead.status);
  const shown = lead.reply_taken_by ? null : d;
  const status = lead.reply_taken_by ? `${lead.reply_taken_by} is answering this one.`
    : !d || d.status === 'dismissed' ? null
      : { queued: 'Claude is drafting an answer. It starts when the Mac is connected.', person: `This one needs you. ${d.reason || ''}`, no_reply: `No answer needed: ${(d.category || '').replace(/_/g, ' ')}.`, sending: 'Sending…', sent: `Answered ${when(d.sent_at)}${d.approved_by === 'Claude' ? ' by Claude, automatically' : d.approved_by ? `, approved by ${d.approved_by}` : ''}.${d.error ? ` ${d.error}` : ''}`, failed: d.error }[d.status];

  return (
    <section style={{ marginTop: '20px' }}>
      <h4 style={{ ...muted, margin: '0 0 8px', fontWeight: 700, textTransform: 'none' }}>Conversation</h4>
      {lead.conversation && <Conversation messages={lead.conversation} />}
      {status && <p style={{ margin: '12px 0 0', fontSize: '0.9rem', color: ['person', 'failed'].includes(shown?.status) ? TONE.warn : 'var(--text-secondary)' }}>{status}</p>}

      {shown?.status === 'waiting' && (
        <div style={{ marginTop: '12px' }}>
          <label htmlFor={`draft${d.id}`} style={{ ...muted, display: 'block', marginBottom: '4px' }}>{d.kind === 'nudge' ? 'Follow-up drafted by Claude. They have been quiet for three days.' : 'Answer drafted by Claude'}</label>
          {d.auto_send_at && <p style={{ margin: '0 0 8px', fontSize: '0.9rem', color: TONE.info }}>This goes out on its own after {when(d.auto_send_at)}, between 9 am and 8 pm. To change it, hold it first.</p>}
          <textarea id={`draft${d.id}`} className="form-control" rows={Math.min(14, Math.max(6, body.split('\n').length + 2))} style={{ lineHeight: 1.6 }} readOnly={!canAct || !!d.auto_send_at} value={body} onChange={e => setBody(e.target.value)} />
          <p style={{ ...muted, margin: '6px 0 0' }}>Your name and company are added below it.</p>
          {d.book && <p style={{ margin: '8px 0 0', fontSize: '0.9rem', color: TONE.ok }}>Sending this books {d.book} (India time) and sends them a calendar invite. A highlighted note asking them to press Yes on it is added above the signature.</p>}
          {d.reason && <p style={{ margin: '8px 0 0', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>Claude's note: {d.reason}</p>}
          {d.error && <p style={{ margin: '8px 0 0', fontSize: '0.85rem', color: TONE.bad }}>{d.error}</p>}
        </div>
      )}

      {canAct && shown?.status !== 'sending' && (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '12px' }}>
          {shown?.status === 'waiting' && lead.conversation && <button className="btn btn-primary" style={btn} disabled={working || !body.trim()} onClick={send}><Send size={14} /> {d.book ? 'Send and book' : 'Send'}{d.auto_send_at ? ' now' : ''}</button>}
          {shown?.status === 'waiting' && d.auto_send_at && <button className="btn btn-secondary" style={btn} disabled={working} onClick={hold}><Pause size={14} /> Hold it</button>}
          {shown?.status === 'waiting' && !lead.conversation && <button className="btn btn-primary" style={btn} onClick={copy}><Copy size={14} /> Copy</button>}
          {shown?.status !== 'queued' && <button className="btn btn-secondary" style={btn} disabled={working} aria-expanded={asking} onClick={() => setAsking(!asking)}><RefreshCw size={14} /> {shown?.status === 'waiting' ? 'Ask for a new draft' : 'Draft an email'}</button>}
          {lead.reply_taken_by
            ? <button className="btn btn-secondary" style={btn} disabled={working} onClick={() => take(false)}>Hand back to Claude</button>
            : <button className="btn btn-secondary" style={btn} disabled={working} onClick={() => take(true)}><UserCheck size={14} /> I'll take this one</button>}
        </div>
      )}
      {asking && canAct && (
        <div style={{ marginTop: '10px' }}>
          <label htmlFor={`note${lead.id}`} style={{ ...muted, display: 'block', marginBottom: '4px' }}>What should it say? For example: the check is ready, the link, and the main finding.</label>
          <textarea id={`note${lead.id}`} className="form-control" rows="3" value={note} onChange={e => setNote(e.target.value)} />
          <button className="btn btn-primary" style={{ ...btn, marginTop: '8px' }} disabled={working} onClick={ask}>Write the draft</button>
        </div>
      )}
      {canAct && shown?.status === 'waiting' && <p style={{ ...muted, margin: '8px 0 0' }}>Replies sent from your own inbox don't show here. If a colleague already answered, choose "I'll take this one".</p>}
    </section>
  );
}
