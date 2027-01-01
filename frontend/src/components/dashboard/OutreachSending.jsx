import React, { useEffect, useState } from 'react';
import { api, muted, label } from './blogMonitorShared.js';

/**
 * Whether the Ops Center sends this client's approved outreach emails itself
 * (src/services/outreachSending.js): off, test or on, and from which mailboxes.
 * SendingBar is for admins, in the Outreach section; SendingNote and EmailLog
 * are for everyone, in the drawer.
 */
const MODE = {
  off: { title: 'Off', note: 'A person sends each email from Gmail.', color: 'var(--text-muted)' },
  test: { title: 'Test', note: 'Approved emails are written out for you to check. Nothing is sent.', color: '#facc15' },
  live: { title: 'On', note: 'Approved emails go out Monday to Friday, 10 am to 6 pm.', color: '#4ade80' },
};
const day = (d) => new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
const moment = (at) => new Date(`${at.replace(' ', 'T')}Z`).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export function SendingBar({ clientId, state, showToast, reload }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState([]);
  const [per, setPer] = useState(2);
  const saved = state.mailboxes.filter(m => m.picked).map(m => m.id).join();
  useEffect(() => { setPicked(saved ? saved.split(',').map(Number) : []); setPer(state.per_mailbox); }, [clientId, saved, state.per_mailbox]);

  const save = async (mode) => {
    if (mode === 'live' && state.mode !== 'live' && !window.confirm(`Turn on real sending?\n\nApproved emails will go to real websites.${state.waiting ? ` ${state.waiting} approved ${state.waiting === 1 ? 'email is' : 'emails are'} waiting and will be sent.` : ''}`)) return;
    setBusy(true);
    try {
      await api(`/api/outreach/sending/${clientId}`, { method: 'PUT', body: JSON.stringify({ mode, mailbox_ids: picked, per_mailbox: Number(per) }) });
      showToast(mode === state.mode ? 'Saved' : `Sending: ${MODE[mode].title.toLowerCase()}`, 'success');
    } catch (err) { showToast(err.message, 'error'); }
    setBusy(false);
    reload();
  };
  const now = MODE[state.mode];

  return (
    <div style={{ margin: '10px 0', padding: '10px 12px', borderRadius: '8px', border: '1px solid var(--border-color)', fontSize: '0.85rem' }}>
      <div style={{ display: 'flex', gap: '6px 10px', flexWrap: 'wrap', alignItems: 'center' }}>
        <strong>Sending: <span style={{ color: now.color }}>{now.title}</span></strong>
        <span style={muted}>{state.forced_test ? 'This server is in test, so nothing is sent.' : now.note}</span>
        <button type="button" className="btn btn-secondary" aria-expanded={open} style={{ marginLeft: 'auto' }} onClick={() => setOpen(!open)}>{open ? 'Close' : 'Change'}</button>
      </div>
      {state.mode === 'live' && state.missing.length > 0 && <div role="alert" style={{ color: '#f87171', marginTop: '6px' }}>Needs attention: {state.missing.join('. ')}.</div>}
      {open && (
        <div style={{ marginTop: '10px', display: 'grid', gap: '10px' }}>
          <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: '6px' }}>
            <legend style={{ ...label, padding: 0, marginBottom: '4px' }}>Send from</legend>
            {state.mailboxes.map(m => (
              <label key={m.id} style={{ display: 'flex', gap: '8px', alignItems: 'baseline', overflowWrap: 'anywhere' }}>
                <input type="checkbox" checked={picked.includes(m.id)} disabled={busy} onChange={e => setPicked(e.target.checked ? [...picked, m.id] : picked.filter(id => id !== m.id))} />
                <span>{m.from_name} · {m.email} <span style={muted}>({m.owner}{m.starts && new Date(`${m.starts}T00:00:00`) > new Date() ? `, can start ${day(m.starts)}` : ''})</span>{m.problem && <span style={{ color: '#f87171' }}> {m.problem}</span>}</span>
              </label>
            ))}
            {!state.mailboxes.length && <span style={muted}>No mailboxes yet. Add one in Outbound.</span>}
          </fieldset>
          <label style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
            Most emails a day from each
            <input type="number" min="1" max="10" className="form-control" style={{ width: '70px' }} value={per} disabled={busy} onChange={e => setPer(e.target.value)} />
            <span style={muted}>Cold emails use the rest of the mailbox's limit.</span>
          </label>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => save(state.mode)}>Save</button>
            {state.mode !== 'test' && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => save('test')}>Switch to test</button>}
            {state.mode !== 'live' && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => save('live')}>Turn on sending</button>}
            {state.mode !== 'off' && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => save('off')}>Turn off</button>}
          </div>
        </div>
      )}
    </div>
  );
}

/** Who sends this email, for one waiting to go. */
export function SendingNote({ prospect: p, sending }) {
  if (!['to_send', 'follow_up_to_send'].includes(p.status)) return null;
  const style = { marginTop: '8px', fontSize: '0.85rem' };
  if (p.send_error) return <div role="alert" style={{ ...style, color: '#f87171' }}>{p.send_error}. It needs a person.</div>;
  if (!p.automatic) return null;
  return <div style={{ ...style, color: '#a5b4fc' }}>{sending?.mode === 'live' ? 'The Ops Center sends this by itself. Nobody is copied; replies are emailed to the staff list.' : 'In test: it is written out below, but not sent.'}</div>;
}

const KIND = { sent: 'Sent', dry_run: 'Test only, not sent', failed: 'Failed', sending: 'Sending', reply: 'They replied', auto_reply: 'Automatic reply', unsubscribe: 'Asked us to stop', bounce: 'Address does not work' };

/** The conversation, oldest first: our emails on the left, theirs on the right. */
export function EmailLog({ messages, site }) {
  if (!messages?.length) return null;
  return (
    <div style={{ marginBottom: '12px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px' }}>
        <span style={{ ...label, color: '#a5b4fc' }}>From us</span>
        <span style={{ ...label, color: '#4ade80', overflowWrap: 'anywhere', textAlign: 'right' }}>From {site || 'them'}</span>
      </div>
      {messages.map(m => {
        const theirs = m.direction === 'in';
        const color = m.kind === 'failed' || m.kind === 'bounce' ? '#f87171' : theirs ? '#4ade80' : '#a5b4fc';
        return (
          <div key={m.id} style={{ display: 'flex', justifyContent: theirs ? 'flex-end' : 'flex-start', marginTop: '10px' }}>
            <div style={{ width: 'fit-content', maxWidth: '82%', minWidth: 0, padding: '10px 12px', borderRadius: '10px', fontSize: '0.85rem', border: '1px solid var(--border-color)', background: theirs ? 'rgba(74, 222, 128, 0.07)' : 'rgba(165, 180, 252, 0.07)' }}>
              <div><strong style={{ color }}>{KIND[m.kind] || m.kind}{m.follow_up ? ' (follow-up)' : ''}</strong> <span style={muted}>{moment(m.created_at)}</span></div>
              <div style={{ ...muted, overflowWrap: 'anywhere' }}>{theirs ? m.from_email || 'Unknown sender' : `${m.from_email} to ${m.to_email}`}</div>
              {m.error && <div style={{ color: '#f87171', overflowWrap: 'anywhere' }}>{m.error}</div>}
              <div style={{ fontWeight: 700, marginTop: '6px', overflowWrap: 'anywhere' }}>{m.subject}</div>
              <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', fontFamily: 'inherit', margin: '4px 0 0' }}>{m.body}</pre>
            </div>
          </div>
        );
      })}
    </div>
  );
}
