import React, { useState, useEffect } from 'react';
import { CheckCircle, XCircle, Download, Upload, Phone } from 'lucide-react';
import { API_BASE } from '../../api.js';
import { api, card, muted } from './blogMonitorShared.js';
import OutboundImportCard from './OutboundImportCard.jsx';
import OutboundMeetingForm from './OutboundMeetingForm.jsx';
import OutboundReplyPanel from './OutboundReplyPanel.jsx';
import OutboundRunRow from './OutboundRunRow.jsx';
import { draftWaiting } from './outboundState.js';
import { TONE, btn, row, line, pill, when } from './outboundUi.jsx';

/** The leads, one status at a time: read the drafts, approve or reject, and record what happened. */
const CLOSED = ['won', 'lost', 'bounced', 'unsubscribed', 'rejected'];
export const VIEWS = [
  { id: 'to_approve', label: 'To approve', statuses: ['to_approve'], empty: 'New leads wait here for you to approve or reject.' },
  { id: 'approved', label: 'Ready to send', statuses: ['approved'], empty: 'Leads you approve show here until their first email goes.' },
  { id: 'in_sequence', label: 'In sequence', statuses: ['in_sequence'], empty: 'Companies being emailed show here.' },
  { id: 'replied', label: 'Replied', test: l => ['replied', 'positive'].includes(l.status) || draftWaiting(l), empty: 'Replies show here.' },
  { id: 'meetings', label: 'Meetings', statuses: ['meeting_booked', 'meeting_held', 'opportunity'], empty: 'Booked meetings show here.' },
  { id: 'to_call', label: 'To call', test: l => l.follow_up_status === 'open' && !CLOSED.includes(l.status), empty: 'Leads you choose to follow up by phone show here.' },
  { id: 'closed', label: 'Closed', statuses: ['won', 'lost', 'bounced', 'unsubscribed', 'rejected'], empty: 'Finished and rejected leads show here.' },
];
const SCORE = { hot: TONE.bad, warm: TONE.warn, cold: '#60a5fa' };
const EVENT_LABEL = {
  reply: 'Replied', positive_reply: 'Positive reply', meeting_booked: 'Meeting booked', meeting_held: 'Meeting held',
  opportunity: 'Opportunity', won: 'Won', lost: 'Lost', bounce: 'Bounced', unsubscribe: 'Unsubscribed', note: 'Note',
};
const EMAIL_CHECK = { valid: 'checked', risky: 'risky', invalid: 'does not work', unverified: 'not checked' };
// A web lead's email was published on one of its source pages. A sheet's has none, so it stays "not checked".
const onTheirSite = (l) => (l.source_urls || []).some((u) => { try { const h = new URL(u).hostname.replace(/^www\./, ''); return h === l.domain || h.endsWith(`.${l.domain}`); } catch { return false; } });
const emailCheck = (l) => (l.email_status === 'unverified' && onTheirSite(l) ? 'from their website' : EMAIL_CHECK[l.email_status] || l.email_status);
// The UAE limits cold calls, so those leads are never ticked for a call by default.
const CALL_CHECK = /^(uae|u\.a\.e\.?|united arab emirates)$/i;
const LOOKING = ['queued', 'looking'];
const day = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const HOW = { phone: 'phone call', video: 'video call', visit: 'visit' };
const meetingTime = (at) => `${new Date(at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} IST`;
const text = { margin: '0 0 8px', fontSize: '0.85rem', overflowWrap: 'anywhere' };
const emailBox = { border: '1px solid var(--border-color)', borderRadius: '8px', padding: '12px 16px', marginBottom: '8px' };

const Section = ({ title, children }) => (
  <section style={{ marginTop: '20px' }}>
    <h4 style={{ ...muted, margin: '0 0 8px', fontWeight: 700, textTransform: 'none' }}>{title}</h4>
    {children}
  </section>
);
const Fact = ({ name, children }) => (
  <>
    <dt style={{ color: 'var(--text-muted)' }}>{name}</dt>
    <dd style={{ margin: 0, overflowWrap: 'anywhere' }}>{children}</dd>
  </>
);

/** "They accepted the invite. Confirmation sent. Reminder not sent: ..." */
const NOTE = { pending: 'waiting to be sent', sending: 'being sent', sent: 'sent', skipped: 'not sent', failed: 'not sent' };
const meetingNotes = ({ accepted, confirmation, reminder }) => [
  accepted && 'They accepted the invite.',
  ...[['Confirmation', confirmation], ['Reminder', reminder]].map(([name, e]) => e && `${name} ${NOTE[e.status]}${['skipped', 'failed'].includes(e.status) && e.reason ? `: ${e.reason}` : ''}.`),
].filter(Boolean).join(' ');

function LeadRow({ lead, open, apollo, onToggle, onDecide, onFollowUp, onSave, onEvent, meetingPeople, isAdmin, replyProps }) {
  const [seq, setSeq] = useState(lead.sequence);
  const [eventType, setEventType] = useState('reply');
  const [detail, setDetail] = useState('');
  useEffect(() => { setSeq(lead.sequence); }, [lead]);
  const buys = !lead.phone && apollo; // following up would look a number up
  const callCheck = CALL_CHECK.test((lead.country || '').trim());
  const [followUp, setFollowUp] = useState(lead.score === 'hot' && !callCheck && (buys || !!lead.phone));
  const editable = lead.status === 'to_approve' && isAdmin;
  const edited = JSON.stringify(seq) !== JSON.stringify(lead.sequence);
  const banned = lead.phrase_hits || [];
  const answer = draftWaiting(lead) && (lead.reply_draft.status === 'person' ? 'Needs you' : 'Answer to approve');
  const goingOut = !!lead.reply_draft?.auto_send_at && lead.reply_draft.status === 'waiting';
  const problem = banned.length ? 'Banned phrase' : lead.email_status === 'invalid' ? 'Email does not work' : lead.email_status === 'risky' ? 'Risky email' : null;
  const edit = (i, k, v) => setSeq(seq.map((x, j) => (j === i ? { ...x, [k]: v } : x)));
  const deciding = lead.status === 'to_approve';
  const reading = deciding || lead.status === 'approved'; // the drafts are what matters until they go out
  const status = lead.status.replace(/_/g, ' ');
  const place = [lead.city, lead.country, lead.tier && `tier ${lead.tier}`].filter(Boolean).join(' · ');
  const actions = isAdmin && !deciding && lead.status !== 'rejected' && (
    <Section title="Next step">
      {!CLOSED.includes(lead.status) && (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          {(!lead.follow_up_status || (buys && !LOOKING.includes(lead.phone_status))) && (
            <>
              <button className="btn btn-secondary" style={btn} onClick={() => onFollowUp(lead, buys)}><Phone size={14} /> {buys ? `Get phone${lead.follow_up_status ? '' : ' and follow up'}` : 'Follow up by phone'}</button>
              {buys && <span style={muted}>up to 9 Apollo credits</span>}
            </>
          )}
          {lead.follow_up_status === 'open' && <button className="btn btn-secondary" style={btn} onClick={() => onFollowUp(lead, false, true)}><CheckCircle size={14} /> Mark called</button>}
        </div>
      )}
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '10px' }}>
        <select className="form-control" aria-label="What happened" style={{ width: 'auto' }} value={eventType} onChange={e => setEventType(e.target.value)}>
          {Object.entries(EVENT_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        {eventType !== 'meeting_booked' && <><input className="form-control" aria-label="Note" style={{ flex: '1 1 200px', width: 'auto' }} placeholder="What they said, or a note" value={detail} onChange={e => setDetail(e.target.value)} />
        <button className="btn btn-secondary" style={btn} onClick={() => onEvent(lead, eventType, detail).then(ok => ok && setDetail(''))}>Record</button></>}
      </div>
      {eventType === 'meeting_booked' && (
        <OutboundMeetingForm lead={lead} people={meetingPeople} onSave={(...a) => onEvent(...a).then(ok => { if (ok) setEventType('reply'); return ok; })} />
      )}
    </Section>
  );
  return (
    <div style={line}>
      <button type="button" aria-expanded={open} onClick={onToggle} style={{ all: 'unset', cursor: 'pointer', boxSizing: 'border-box', width: '100%', ...row }}>
        <span style={{ flex: '1 1 220px', minWidth: 0, overflowWrap: 'anywhere' }}>
          <strong>{lead.company}</strong>
          <span style={{ display: 'block', ...muted }}>{lead.contact_name || 'General address'}{lead.contact_title ? `, ${lead.contact_title}` : ''}</span>
        </span>
        <span style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
          {lead.origin === 'enquiry' && <span style={{ fontSize: '0.8rem', color: TONE.info }}>Website enquiry</span>}
          {goingOut && <span style={{ fontSize: '0.8rem', color: TONE.info }}>Sending soon</span>}
          {answer && <span style={{ fontSize: '0.8rem', color: TONE.warn }}>{answer}</span>}
          {problem && <span style={{ fontSize: '0.8rem', color: problem === 'Risky email' ? TONE.warn : TONE.bad }}>{problem}</span>}
          {lead.score && <span style={pill(SCORE[lead.score])}>{lead.score}</span>}
          <span style={muted}>{open ? 'Close' : 'Open'}</span>
        </span>
      </button>
      {open && (
        <div style={{ maxWidth: '760px', paddingBottom: '8px' }}>
          <OutboundReplyPanel lead={lead} isAdmin={isAdmin} {...replyProps} />
          {lead.reply_note && !lead.conversation && (
            <Section title="Their reply">
              <blockquote style={{ margin: 0, padding: '12px 16px', borderLeft: `3px solid ${TONE.ok}`, borderRadius: '0 8px 8px 0', background: 'rgba(74, 222, 128, 0.07)', fontSize: '1rem', lineHeight: 1.6, whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{lead.reply_note}</blockquote>
            </Section>
          )}
          {actions}
          <Section title="Details">
            <dl style={{ display: 'grid', gridTemplateColumns: 'minmax(84px, max-content) minmax(0, 1fr)', gap: '8px 16px', margin: 0, fontSize: '0.9rem', lineHeight: 1.5 }}>
              <Fact name="Email">{lead.contact_email} <span style={muted}>({emailCheck(lead)})</span></Fact>
              {(lead.phone || lead.phone_status) && (
                <Fact name="Phone">{lead.phone ? <a href={`tel:${lead.phone.replace(/[^\d+]/g, '')}`}>{lead.phone}</a> : LOOKING.includes(lead.phone_status) ? 'being looked up on the Mac' : lead.phone_status === 'none' ? 'Apollo has none' : 'lookup failed'}
                  {lead.phone_note && <span style={{ ...muted, color: lead.phone ? TONE.warn : muted.color }}> {lead.phone_note}</span>}</Fact>
              )}
              {lead.follow_up_status && <Fact name="Follow-up">{lead.follow_up_status === 'in_leads' ? 'in the Leads section' : lead.follow_up_status === 'done' ? 'called' : `call on ${day(lead.follow_up_date)}`}</Fact>}
              {lead.meeting && <Fact name="Meeting">{[meetingTime(lead.meeting.at), HOW[lead.meeting.how], lead.meeting.place, lead.meeting.phone].filter(Boolean).join(' · ')}</Fact>}
              {lead.meeting_emails && <Fact name="Meeting emails">{meetingNotes(lead.meeting_emails)}</Fact>}
              {lead.why_prospect && <Fact name="Why them">{lead.why_prospect}</Fact>}
              {lead.signal && <Fact name={lead.origin === 'enquiry' ? 'They wrote' : 'Why now'}>{lead.signal}</Fact>}
              <Fact name="Status">{status.charAt(0).toUpperCase() + status.slice(1)}{lead.last_event_at && <span style={muted}> · last activity {when(lead.last_event_at)}</span>}</Fact>
              {place && <Fact name="Where">{place}</Fact>}
              {lead.source_urls.length > 0 && <Fact name="Sources">{lead.source_urls.map((u, i) => <React.Fragment key={u}>{i > 0 && ' · '}<a href={u} target="_blank" rel="noreferrer noopener">source {i + 1}</a></React.Fragment>)}</Fact>}
            </dl>
          </Section>
          {banned.length > 0 && <p style={{ ...text, color: TONE.bad }}>This client never says {banned.map(b => `"${b}"`).join(', ')}. Reword it, then approve.</p>}
          {seq.length > 0 && (
            <Section title={reading ? 'Emails' : `Emails (${seq.length})`}>
              {seq.map((s, i) => (editable ? (
                <div key={i} style={emailBox}>
                  <div style={{ ...muted, marginBottom: '6px' }}>Email {i + 1} · day {s.day}</div>
                  <input className="form-control" aria-label={`Email ${i + 1} subject`} style={{ marginBottom: '6px' }} value={s.subject} onChange={e => edit(i, 'subject', e.target.value)} />
                  <textarea className="form-control" aria-label={`Email ${i + 1} text`} rows="8" style={{ lineHeight: 1.6 }} value={s.body} onChange={e => edit(i, 'body', e.target.value)} />
                </div>
              ) : (
                <details key={i} style={emailBox} open={reading}>
                  <summary style={{ cursor: 'pointer', overflowWrap: 'anywhere' }}>
                    <strong style={{ fontSize: '0.9rem' }}>{s.subject}</strong>
                    <span style={muted}> · email {i + 1}, day {s.day}{i < (lead.send_step || 0) ? ' · sent' : ''}</span>
                  </summary>
                  <div style={{ marginTop: '10px', whiteSpace: 'pre-wrap', fontSize: '0.9rem', lineHeight: 1.6, overflowWrap: 'anywhere' }}>{s.body}</div>
                </details>
              )))}
            </Section>
          )}
          {editable && (
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: '8px', fontSize: '0.85rem', margin: '4px 0 12px' }}>
              <input type="checkbox" checked={followUp} onChange={e => setFollowUp(e.target.checked)} />
              <span>{buys ? 'Get phone and follow up' : 'Follow up by phone'}{buys && <span style={muted}> · up to 9 Apollo credits</span>}
                {callCheck && <span style={{ display: 'block', fontSize: '0.8rem', color: TONE.warn }}>The UAE restricts cold calls. Check that this client may call there first.</span>}</span>
            </label>
          )}
          {editable && (
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button className="btn btn-primary" style={btn} disabled={banned.length > 0 && !edited} onClick={() => onDecide(lead, 'approve', edited ? seq : null, followUp)}><CheckCircle size={14} /> {edited ? 'Save and approve' : 'Approve'}</button>
              <button className="btn btn-secondary" style={btn} onClick={() => onDecide(lead, 'reject')}><XCircle size={14} /> Reject</button>
              {edited && <button className="btn btn-secondary" style={btn} onClick={() => onSave(lead, seq)}>Save edits</button>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default function OutboundLeads({ base, apollo, leads, cards, view, setView, ownTool, alerts, hideFind, isAdmin, busy, act, post, showToast, reload, runProps }) {
  const [openLead, setOpenLead] = useState(null);
  const [importing, setImporting] = useState(false);
  const current = VIEWS.find(v => v.id === view);
  const inView = (v) => leads.filter(l => (v.test ? v.test(l) : v.statuses.includes(l.status)));
  const rows = inView(current);
  const find = cards.find(c => c.key === 'outbound_prospects');
  const replies = cards.find(c => c.key === 'outbound_replies');

  const patch = (lead, sequence) => api(`${base}/outbound/leads/${lead.id}`, { method: 'PATCH', body: JSON.stringify({ sequence }) });
  const decide = (lead, decision, sequence, follow_up = false) => act(`lead${lead.id}`, async () => {
    if (sequence) await patch(lead, sequence);
    return post(`/outbound/leads/${lead.id}/decide`, { decision, follow_up });
  }, (d) => (decision !== 'approve' ? `${lead.company} rejected` : d.warning ? `${lead.company} approved. ${d.warning}` : d.phone_queued ? `${lead.company} approved. The phone number is being looked up` : `${lead.company} approved`));
  const followUp = (lead, buys, done = false) => {
    if (buys && !window.confirm(`Look up a phone number for ${lead.contact_name || lead.company}? This uses up to 9 Apollo credits.`)) return;
    act(`lead${lead.id}`, () => post(`/outbound/leads/${lead.id}/follow-up`, { done }), (d) => (done ? 'Marked as called' : d.phone_queued ? 'Follow-up added. The phone number is being looked up' : 'Follow-up added'));
  };
  const save = (lead, sequence) => act(`lead${lead.id}`, () => patch(lead, sequence), 'Saved');
  const meetingPeople = alerts?.meeting_emails?.length ? alerts.meeting_emails : alerts?.emails || [];
  const record = (lead, type, detail, extra = {}) => act(`lead${lead.id}`, () => post(`/outbound/leads/${lead.id}/event`, { type, detail, ...extra }),
    type === 'meeting_booked' ? 'Meeting saved. The lead is under Meetings' : 'Recorded');
  const download = (mark) => {
    if (mark && !window.confirm('Download the CSV and mark these leads as in sequence? Do this when you load them into the sending tool.')) return;
    window.location.href = `${API_BASE}${base}/outbound/export.csv${mark ? '?mark=1' : ''}`;
    if (mark) setTimeout(reload, 1500);
  };

  return (
    <>
      <div style={card}>
        <div style={{ ...row, marginBottom: '12px' }}>
          <select className="form-control" aria-label="Which leads to show" style={{ width: 'auto' }} value={view} onChange={e => { setView(e.target.value); setOpenLead(null); }}>
            {VIEWS.map(v => <option key={v.id} value={v.id}>{v.label} ({inView(v).length})</option>)}
          </select>
          {isAdmin && (
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {view === 'approved' && rows.length > 0 && <button className="btn btn-secondary" style={btn} onClick={() => download(false)}><Download size={14} /> Download CSV</button>}
              {view === 'approved' && rows.length > 0 && !ownTool && <button className="btn btn-primary" style={btn} onClick={() => download(true)}><Download size={14} /> Download and mark sent</button>}
              <button className="btn btn-secondary" style={btn} onClick={() => setImporting(!importing)}><Upload size={14} /> {importing ? 'Close import' : 'Import a sheet'}</button>
            </div>
          )}
        </div>
        <OutboundImportCard base={base} open={importing} isAdmin={isAdmin} showToast={showToast} onChange={reload} />
        {view === 'approved' && rows.length > 0 && (
          <p style={{ ...muted, margin: '0 0 10px' }}>{ownTool ? 'These are emailed from your mailboxes once dry run is off.' : 'Each email in the CSV already has the signature, address and opt-out line.'}</p>
        )}
        {view === 'replied' && replies && <OutboundRunRow c={replies} title="Draft answers to the replies" {...runProps} />}
        {rows.length === 0 && <p style={{ ...muted, textAlign: 'center', padding: '28px 0', margin: 0 }}>{current.empty}</p>}
        {rows.map(l => (
          <LeadRow key={l.id} lead={l} apollo={apollo} onFollowUp={followUp} open={openLead === l.id} onToggle={() => setOpenLead(openLead === l.id ? null : l.id)}
            onDecide={decide} onSave={save} onEvent={record} meetingPeople={meetingPeople} isAdmin={isAdmin} replyProps={{ busy, act, post, showToast }} />
        ))}
      </div>
      {find && !hideFind && <div style={{ ...card, padding: '2px 16px' }}><OutboundRunRow c={find} title="Find more prospects" first {...runProps} /></div>}
    </>
  );
}
