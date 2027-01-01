import React, { useState, useEffect, useCallback } from 'react';
import { ExternalLink, Copy } from 'lucide-react';
import { api, card, muted, label } from './blogMonitorShared.js';
import { copyText } from './taskActions.jsx';

/**
 * Directory sign-ups, for all clients, at the top of Manual tasks: what is
 * ready to sign up for, what is waiting, what needs a decision, and what the
 * night check did. Everyone who can open the page sees it; the directory lead
 * and admins get the buttons. Server side: morningView in
 * src/services/siteChecks.js, which also decides who may do what.
 */
const SECTIONS = [
  { key: 'ready', title: 'Ready to sign up', empty: 'Nothing is ready to sign up for.' },
  { key: 'waiting', title: 'Waiting on something', empty: 'No sign-up is waiting.' },
  { key: 'decision', title: 'Needs a decision', empty: 'Nothing needs a decision.' },
  { key: 'overnight', title: 'Done overnight', empty: 'Nothing was checked in the last day.' },
];
const SHOWN = 10;
const RESULT = { skip: ['Suggests skipping', '#f87171'], closed: ['Closed', '#f87171'], decision: ['Needs a decision', '#facc15'], ready: ['Worth doing', '#4ade80'], waiting: ['Waiting', '#a5b4fc'] };
const CHECK_NAMES = { captcha: 'CAPTCHA', email: 'email check', phone: 'phone code' };
const field = { padding: '4px 8px', border: '1px solid rgba(223, 231, 224, 0.18)', borderRadius: '6px', fontSize: '0.75rem', background: 'rgba(5, 7, 10, 0.85)', color: 'var(--text-primary)' };
const line = { display: 'flex', gap: '6px 10px', flexWrap: 'wrap', alignItems: 'center' };
const shortName = (email) => (email ? email.split('@')[0] : 'Unassigned');
const days = (n) => `${n} day${n === 1 ? '' : 's'}`;

/** What the sign-up will ask for: "Expect: CAPTCHA. May need: phone code." */
function expectations(item) {
  if (item.kind !== 'directory') return null;
  const names = (v) => Object.keys(CHECK_NAMES).filter(k => (item.signup?.[k] || 'maybe') === v).map(k => CHECK_NAMES[k]);
  const sure = names('yes');
  if (item.cost === 'paid') sure.push(`payment${item.price_note ? ` (${item.price_note})` : ''}`);
  const maybe = names('maybe');
  if (!['free', 'paid'].includes(item.cost)) maybe.push('payment');
  return [sure.length && `Expect: ${sure.join(', ')}.`, maybe.length && `May need: ${maybe.join(', ')}.`, item.cost === 'free' && 'Free.'].filter(Boolean).join(' ');
}

function Item({ item, section, data, details, busy, run, showToast }) {
  const [form, setForm] = useState(null); // 'waiting' | 'vault' | 'skip'
  const [choice, setChoice] = useState('email_confirmation');
  const [text, setText] = useState('');
  const [showDetails, setShowDetails] = useState(false);
  const may = data.can_lead && (data.is_admin || !item.admin_only) && item.stage !== 'closed';
  const body = { client_id: item.client_id };
  const post = (name, extra, done) => run(item.key || item.id, () => api(`/api/manual-tasks/site-checks/${name}`, { method: 'POST', body: JSON.stringify({ ...body, ...extra }) }), done).then(() => setForm(null));
  const task = (action, extra, done) => run(item.key, () => api(`/api/manual-tasks/${item.key}/${action}`, { method: 'POST', body: JSON.stringify(extra || {}) }), done).then(() => setForm(null));
  const open = (name) => { setForm(name); setText(name === 'vault' ? item.account_vault || '' : ''); };
  const disabled = busy !== null;
  const button = (children, onClick, props) => <button type="button" className="btn btn-secondary" disabled={disabled} onClick={onClick} {...props}>{children}</button>;
  const [result, color] = RESULT[item.stage];
  const option = data.waiting_options.find(o => o.key === item.waiting_for);
  const canPick = may && ['ready', 'waiting'].includes(section) && item.kind === 'directory';

  return (
    <div style={{ borderTop: '1px solid var(--border-color)', padding: '10px 0', fontSize: '0.85rem' }}>
      <div style={{ ...line, justifyContent: 'space-between' }}>
        <div style={{ ...line, minWidth: 0 }}>
          <strong style={{ overflowWrap: 'anywhere' }}>{item.domain}</strong>
          <span style={muted}>{item.client}{item.kind === 'news_pr' ? ' · paid placement' : ''}</span>
          {section === 'overnight' && <span style={{ ...label, color }}>{result}</span>}
          {section === 'waiting' && option && <span style={{ ...label, color: '#a5b4fc' }}>{option.label}</span>}
          {item.late && <span style={{ ...label, color: '#fb923c' }}>Nothing for {days(item.quiet_days)}</span>}
        </div>
        {item.key && (may && item.kind === 'directory' ? (
          <select aria-label={`Who does ${item.domain}`} style={field} value={item.assigned_to || ''} disabled={disabled} onChange={e => task('assign', { assigned_to: e.target.value || null }, e.target.value ? `Assigned to ${shortName(e.target.value)}` : 'Unassigned')}>
            <option value="">Unassigned</option>
            {data.assignees.map(a => <option key={a} value={a}>{shortName(a)}</option>)}
          </select>
        ) : <span style={muted}>{shortName(item.assigned_to)}</span>)}
      </div>

      <div style={{ marginTop: '4px', overflowWrap: 'anywhere' }}>{item.reason}</div>
      {section === 'decision' && item.waiting_for === 'payment' && <div style={{ marginTop: '2px' }}>It asked for payment{item.waiting_note ? `: ${item.waiting_note}` : ''}.</div>}
      {section === 'waiting' && item.waiting_note && <div style={{ marginTop: '2px' }}>{item.waiting_note}</div>}
      {section !== 'overnight' && expectations(item) && <div style={{ ...muted, marginTop: '4px' }}>{expectations(item)}</div>}
      {section === 'ready' && item.client_approves && <div style={{ marginTop: '4px', color: '#facc15', fontSize: '0.8rem' }}>The client must approve the profile text before it is submitted.</div>}
      {item.account_vault && <div style={{ ...muted, marginTop: '4px' }}>Account exists. Login is in the vault: {item.account_vault}</div>}
      {section === 'decision' && item.admin_only && !data.is_admin && <div style={{ ...muted, marginTop: '4px' }}>It costs money, so an admin decides.</div>}

      <div style={{ ...line, marginTop: '8px' }}>
        {item.submit_url && <a className="btn btn-secondary" href={item.submit_url} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} /> {item.kind === 'directory' ? 'Open sign-up' : 'Open page'}</a>}
        {!item.submit_url && section !== 'overnight' && <a className="btn btn-secondary" href={`https://${item.domain}/`} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} /> Open site</a>}
        {section === 'ready' && details && button(showDetails ? 'Hide details' : 'Business details', () => setShowDetails(!showDetails), { disabled: false, 'aria-expanded': showDetails })}
        {may && !form && (
          <>
            {canPick && button(section === 'waiting' ? 'Change' : 'Started, waiting on…', () => open('waiting'))}
            {canPick && button(item.account_vault ? 'Change vault' : 'Account made', () => open('vault'))}
            {section === 'waiting' && button('Ready again', () => post('waiting', { id: item.id, waiting_for: null }, 'Back to ready'))}
            {['ready', 'waiting'].includes(section) && button('Listed: done', () => task('done', {}, 'Marked done'))}
            {(section === 'decision' ? item.verdict : section === 'overnight' && item.stage === 'skip') && button(section === 'decision' && item.admin_only ? 'Go ahead' : 'Keep', () => post('decide', { ids: [item.id], decision: 'keep' }, 'Kept'))}
            {section === 'overnight' && item.stage === 'skip' && button('Skip it', () => post('decide', { ids: [item.id], decision: 'skip' }, 'Skipped. You can reopen it below.'))}
            {section !== 'overnight' && button('Not doing', () => open('skip'))}
          </>
        )}
      </div>

      {form && (
        <form style={{ ...line, marginTop: '8px' }} onSubmit={e => {
          e.preventDefault();
          if (form === 'waiting') post('waiting', { id: item.id, waiting_for: choice, note: text }, choice === 'payment' ? 'Sent to an admin to decide' : 'Saved');
          if (form === 'vault') post('account', { id: item.id, vault: text }, 'Saved');
          if (form === 'skip') task('skip', { reason: text }, 'Marked not doing');
        }}>
          {form === 'waiting' && (
            <select aria-label="What it is waiting for" style={field} value={choice} onChange={e => setChoice(e.target.value)}>
              {data.waiting_options.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
            </select>
          )}
          <input autoFocus style={{ ...field, flex: '1 1 200px', maxWidth: '320px' }} value={text} onChange={e => setText(e.target.value)} maxLength={form === 'vault' ? 60 : 200} autoComplete="off"
            placeholder={{ waiting: 'Note (optional)', vault: 'Name of the vault', skip: 'Why not?' }[form]} aria-label={{ waiting: 'Note', vault: 'Name of the vault', skip: 'Why not?' }[form]} />
          <button type="submit" className="btn btn-secondary" disabled={disabled || (form === 'skip' && !text.trim())}>Save</button>
          {button('Cancel', () => setForm(null))}
          {form === 'vault' && <span style={muted}>Only where the login is kept. Never type the password here.</span>}
        </form>
      )}

      {showDetails && details && (
        <div style={{ border: '1px solid var(--border-color)', borderRadius: '8px', padding: '10px 12px', marginTop: '8px' }}>
          {details.fields.map(f => <div key={f.label} style={{ marginBottom: '4px', overflowWrap: 'anywhere' }}><span style={muted}>{f.label}: </span>{f.value}</div>)}
          <div style={{ ...muted, margin: '6px 0' }}>Not in the portal, ask for these: {details.missing.join(', ')}.</div>
          <button type="button" className="btn btn-secondary" onClick={() => copyText(details.fields.map(f => `${f.label}: ${f.value}`).join('\n'), showToast, 'the details')}><Copy size={13} /> Copy details</button>
        </div>
      )}
    </div>
  );
}

/** `version` changes when the tasks below changed; `onChange` tells them this did. */
export default function DirectoryBoard({ showToast, version, onChange }) {
  const [data, setData] = useState(null);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState('ready');
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(null);

  const load = useCallback(() => api('/api/manual-tasks/morning').then((d) => { setData(d); setFailed(false); }).catch(() => setFailed(true)), []);
  useEffect(() => { load(); }, [load, version]);

  const run = async (key, fn, done) => {
    setBusy(key);
    try { await fn(); showToast(done, 'success'); } catch (err) { showToast(err.message, 'error'); } finally { setBusy(null); onChange(); }
  };

  if (failed && !data) return <div style={card}><p style={{ ...muted, margin: 0 }}>Directory sign-ups could not be loaded. Refresh to try again.</p></div>;
  if (!data || !SECTIONS.some(s => data[s.key].length)) return null;
  const section = SECTIONS.find(s => s.key === tab);
  const items = data[tab];
  const shown = all ? items : items.slice(0, SHOWN);

  return (
    <div style={card}>
      <h3 style={{ margin: '0 0 2px', fontSize: '1rem', fontWeight: 800, textTransform: 'uppercase' }}>Directory sign-ups</h3>
      <span style={muted}>All clients. Sites the night check looked at, and where each sign-up stands.</span>
      <div style={{ ...line, margin: '12px 0 8px' }}>
        {SECTIONS.map(s => {
          const late = data[s.key].filter(i => i.late).length;
          return (
            <button key={s.key} type="button" aria-pressed={tab === s.key} onClick={() => { setTab(s.key); setAll(false); }}
              style={{ padding: '6px 12px', borderRadius: '8px', cursor: 'pointer', font: 'inherit', fontSize: '0.8rem', fontWeight: 700, background: tab === s.key ? 'rgba(223, 231, 224, 0.1)' : 'none', color: tab === s.key ? 'var(--text-primary)' : 'var(--text-muted)', border: `1px solid ${tab === s.key ? 'currentColor' : 'var(--border-color)'}` }}>
              {s.title} ({data[s.key].length}){late > 0 && s.key !== 'overnight' && <span style={{ color: '#fb923c' }}> · {late} late</span>}
            </button>
          );
        })}
      </div>
      {!items.length && <p style={{ ...muted, margin: '8px 0 0' }}>{section.empty}</p>}
      {shown.map(i => <Item key={`${tab}-${i.id}`} item={i} section={tab} data={data} details={data.details[i.client_id]} busy={busy} run={run} showToast={showToast} />)}
      {items.length > SHOWN && <button type="button" className="btn btn-secondary" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${items.length}`}</button>}
    </div>
  );
}
