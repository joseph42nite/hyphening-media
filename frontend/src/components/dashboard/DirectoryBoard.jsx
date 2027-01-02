import React, { useState, useEffect, useCallback } from 'react';
import { ExternalLink, Copy } from 'lucide-react';
import { api, card, muted, label } from './blogMonitorShared.js';
import { copyText } from './taskActions.jsx';
import { useSiteLogins, InstallPanel, UnlockPanel, LoginBar, SavedLogins, AddLogin } from './SavedLogins.jsx';

/**
 * Directory sign-ups of the client picked on Manual tasks, at its top: what is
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
const tabStyle = (on) => ({ padding: '6px 12px', borderRadius: '8px', cursor: 'pointer', font: 'inherit', fontSize: '0.8rem', fontWeight: 700, background: on ? 'rgba(223, 231, 224, 0.1)' : 'none', color: on ? 'var(--text-primary)' : 'var(--text-muted)', border: `1px solid ${on ? 'currentColor' : 'var(--border-color)'}` });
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

const panel = { border: '1px solid var(--border-color)', borderRadius: '8px', padding: '10px 12px', marginTop: '8px' };

/** The prepared answers, each ready to copy, and what is left for a person. */
function PreparedForm({ prep, showToast }) {
  return (
    <div style={panel}>
      {prep.answers.map(a => (
        <div key={a.sel} style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', marginBottom: '6px' }}>
          <button type="button" className="btn btn-secondary" style={{ padding: '3px 8px' }} aria-label={`Copy ${a.label}`} onClick={() => copyText(a.value, showToast, a.label)}><Copy size={12} /></button>
          <span style={{ overflowWrap: 'anywhere', minWidth: 0 }}><span style={muted}>{a.label}: </span>{a.value}</span>
        </div>
      ))}
      {prep.missing.length > 0 && <div style={{ color: '#facc15', marginTop: '4px' }}>Missing: {prep.missing.join(', ')}. Add them under Business details, or type them in.</div>}
      {prep.by_hand.length > 0 && <div style={{ ...muted, marginTop: '4px' }}>Left for you: {prep.by_hand.join(', ')}.</div>}
      {prep.has_shot && <a href={`/api/manual-tasks/preps/${prep.id}/shot`} target="_blank" rel="noopener noreferrer" style={{ display: 'inline-block', marginTop: '6px', color: 'inherit' }}>See the filled form</a>}
    </div>
  );
}

/** What the sign-up forms ask about this client. An empty box falls back to the client record. */
function DetailsForm({ details, disabled, showToast, onSave, onDraft }) {
  const [values, setValues] = useState(() => Object.fromEntries(details.form.map(f => [f.key, f.value])));
  const long = ['description', 'services', 'portfolio'];
  const { draft } = details;
  const looking = ['queued', 'running'].includes(draft?.status);
  const found = draft?.status === 'ready' ? draft.found.filter(f => values[f.key] !== f.value) : [];
  return (
    <form style={panel} onSubmit={e => { e.preventDefault(); onSave(values); }}>
      <div style={{ ...line, marginBottom: '8px' }}>
        <button type="button" className="btn btn-secondary" disabled={disabled || looking} onClick={onDraft}>{looking ? 'The Mac is reading the website' : 'Find details on the website'}</button>
        <span style={muted}>Services, year founded, team size, languages and portfolio. Nothing is used until you save it.</span>
      </div>
      {draft?.status === 'failed' && <div style={{ color: '#facc15', marginBottom: '8px' }}>The website could not be read: {draft.error}</div>}
      {draft?.status === 'ready' && !draft.found.length && <div style={{ ...muted, marginBottom: '8px' }}>The website says nothing that isn't already here.</div>}
      {found.map(f => (
        <div key={f.key} style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', marginBottom: '6px' }}>
          <button type="button" className="btn btn-secondary" style={{ padding: '3px 8px' }} disabled={disabled} aria-label={`Use ${f.label}`} onClick={() => setValues({ ...values, [f.key]: f.value })}>Use</button>
          <span style={{ overflowWrap: 'anywhere', minWidth: 0 }}><span style={muted}>{f.label}: </span>{f.value}{f.page && <> <a href={f.page} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>Where it says so</a></>}</span>
        </div>
      ))}
      {details.missing.length > 0 && <div style={{ color: '#facc15', marginBottom: '8px' }}>Most forms ask for these, and they are missing: {details.missing.join(', ')}.</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '8px 12px' }}>
        {details.form.map(f => {
          const props = { value: values[f.key], maxLength: f.max, disabled, onChange: e => setValues({ ...values, [f.key]: e.target.value }), style: { ...field, width: '100%', boxSizing: 'border-box' } };
          return (
            <label key={f.key} style={{ ...muted, display: 'block', gridColumn: long.includes(f.key) ? '1 / -1' : undefined }}>
              {f.label}{long.includes(f.key) ? <textarea rows={f.key === 'description' ? 3 : 2} {...props} /> : <input {...props} />}
            </label>
          );
        })}
      </div>
      <div style={{ ...line, marginTop: '8px' }}>
        <button type="submit" className="btn btn-secondary" disabled={disabled}>Save details</button>
        <button type="button" className="btn btn-secondary" onClick={() => copyText(details.fields.map(f => `${f.label}: ${f.value}`).join('\n'), showToast, 'the details')}><Copy size={13} /> Copy all</button>
        <span style={muted}>Used for every sign-up of this client. Public details only, no passwords.</span>
      </div>
    </form>
  );
}

function Item({ item, section, data, details, busy, run, showToast, logins }) {
  const [form, setForm] = useState(null); // 'waiting' | 'login' | 'skip'
  const [choice, setChoice] = useState('email_confirmation');
  const [text, setText] = useState('');
  const [showDetails, setShowDetails] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const may = data.can_lead && (data.is_admin || !item.admin_only) && item.stage !== 'closed';
  const body = { client_id: item.client_id };
  const post = (name, extra, done) => run(item.key || item.id, () => api(`/api/manual-tasks/site-checks/${name}`, { method: 'POST', body: JSON.stringify({ ...body, ...extra }) }), done).then(() => setForm(null));
  const task = (action, extra, done) => run(item.key, () => api(`/api/manual-tasks/${item.key}/${action}`, { method: 'POST', body: JSON.stringify(extra || {}) }), done).then(() => setForm(null));
  const open = (name) => { setForm(name); setText(''); };
  const disabled = busy !== null;
  const button = (children, onClick, props) => <button type="button" className="btn btn-secondary" disabled={disabled} onClick={onClick} {...props}>{children}</button>;
  const [result, color] = RESULT[item.stage];
  const option = data.waiting_options.find(o => o.key === item.waiting_for);
  const prep = section === 'ready' ? item.prep : null;
  // The extension (extensions/form-filler) takes the answers from here; the page then opens in a new tab.
  const login = logins.find(item);
  const fillForm = async () => {
    if (!document.documentElement.dataset.hypheningFill) {
      setShowForm(true);
      logins.showInstall();
      showToast('The Fill form extension is not in this browser yet. See the install steps, or copy the answers.', 'error');
      return;
    }
    let saved = null;
    const email = prep.answers.find(a => a.type === 'email')?.value || details.fields.find(f => f.key === 'email')?.value;
    if (logins.use && (login || email)) {
      saved = await logins.start(item, email);
      if (!saved) return; // it asked for a code, or said what went wrong
    }
    logins.openSite(prep.form_url, { client_id: item.client_id, domain: item.domain, client: item.client, answers: prep.answers, details: details.fields, login: saved && { mode: 'signup', username: saved.username, password: saved.password } });
  };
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
      {item.account_vault && !login && <div style={{ ...muted, marginTop: '4px' }}>Account exists. Add its login to Saved logins.</div>}
      {login && <LoginBar login={login} logins={logins} client={item.client} />}
      {section === 'decision' && item.admin_only && !data.is_admin && <div style={{ ...muted, marginTop: '4px' }}>It costs money, so an admin decides.</div>}

      {prep && prep.status !== 'ready' && <div style={{ ...muted, marginTop: '4px' }}>{prep.status === 'failed' ? `Form not prepared: ${prep.error}` : 'The form is being prepared on the Mac.'}</div>}
      {prep?.status === 'ready' && <div style={{ marginTop: '4px' }}>Form prepared: {prep.answers.length} answer{prep.answers.length === 1 ? '' : 's'} ready{prep.missing.length ? `, ${prep.missing.length} missing` : ''}.{prep.stale && <span style={{ color: '#facc15' }}> The client's details changed since. Prepare it again.</span>}</div>}

      <div style={{ ...line, marginTop: '8px' }}>
        {prep?.status === 'ready' && may && details && <button type="button" className="btn btn-primary" onClick={fillForm}><ExternalLink size={13} /> Fill form</button>}
        {prep?.status === 'ready' && button(showForm ? 'Hide answers' : 'Answers', () => setShowForm(!showForm), { disabled: false, 'aria-expanded': showForm })}
        {prep?.status !== 'ready' && item.submit_url && <a className="btn btn-secondary" href={item.submit_url} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} /> {item.kind === 'directory' ? 'Open sign-up' : 'Open page'}</a>}
        {prep?.status !== 'ready' && !item.submit_url && section !== 'overnight' && <a className="btn btn-secondary" href={`https://${item.domain}/`} target="_blank" rel="noopener noreferrer"><ExternalLink size={13} /> Open site</a>}
        {['ready', 'waiting'].includes(section) && details && button(showDetails ? 'Hide details' : 'Business details', () => setShowDetails(!showDetails), { disabled: false, 'aria-expanded': showDetails })}
        {may && !form && (
          <>
            {canPick && button(section === 'waiting' ? 'Change' : 'Started, waiting on…', () => open('waiting'))}
            {canPick && logins.use && !login && button('Already have a login', () => logins.needTrust() && open('login'))}
            {section === 'waiting' && button('Ready again', () => post('waiting', { id: item.id, waiting_for: null }, 'Back to ready'))}
            {['ready', 'waiting'].includes(section) && button('Listed: done', () => task('done', {}, 'Marked done'))}
            {(section === 'decision' ? item.verdict : section === 'overnight' && item.stage === 'skip') && button(section === 'decision' && item.admin_only ? 'Go ahead' : 'Keep', () => post('decide', { ids: [item.id], decision: 'keep' }, 'Kept'))}
            {section === 'overnight' && item.stage === 'skip' && button('Skip it', () => post('decide', { ids: [item.id], decision: 'skip' }, 'Skipped. You can reopen it below.'))}
            {section !== 'overnight' && button('Not doing', () => open('skip'))}
          </>
        )}
      </div>

      {form === 'login' && <AddLogin logins={logins} fixed={item} onClose={() => setForm(null)} />}
      {form && form !== 'login' && (
        <form style={{ ...line, marginTop: '8px' }} onSubmit={e => {
          e.preventDefault();
          if (form === 'waiting') post('waiting', { id: item.id, waiting_for: choice, note: text }, choice === 'payment' ? 'Sent to an admin to decide' : 'Saved');
          if (form === 'skip') task('skip', { reason: text }, 'Marked not doing');
        }}>
          {form === 'waiting' && (
            <select aria-label="What it is waiting for" style={field} value={choice} onChange={e => setChoice(e.target.value)}>
              {data.waiting_options.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
            </select>
          )}
          <input autoFocus style={{ ...field, flex: '1 1 200px', maxWidth: '320px' }} value={text} onChange={e => setText(e.target.value)} maxLength={200} autoComplete="off"
            placeholder={form === 'waiting' ? 'Note (optional)' : 'Why not?'} aria-label={form === 'waiting' ? 'Note' : 'Why not?'} />
          <button type="submit" className="btn btn-secondary" disabled={disabled || (form === 'skip' && !text.trim())}>Save</button>
          {button('Cancel', () => setForm(null))}
        </form>
      )}

      {showForm && prep?.status === 'ready' && <PreparedForm prep={prep} showToast={showToast} />}

      {showDetails && details && may && <DetailsForm key={details.updated_at || 'new'} details={details} disabled={disabled} showToast={showToast} onSave={(values) => post('details', { details: values }, 'Details saved')} onDraft={() => post('draft-details', {}, 'The Mac will read the website when it is next connected')} />}
      {showDetails && details && !may && <div style={panel}>{details.fields.map(f => <div key={f.key} style={{ overflowWrap: 'anywhere' }}><span style={muted}>{f.label}: </span>{f.value}</div>)}</div>}
    </div>
  );
}

/** `version` changes when the tasks below changed; `onChange` tells them this did. */
export default function DirectoryBoard({ clientId, showToast, version, onChange }) {
  const [everyone, setEveryone] = useState(null); // all clients; `data` below is the picked one's
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState('ready');
  const [all, setAll] = useState(false);
  const [busy, setBusy] = useState(null);
  const logins = useSiteLogins(showToast);

  const load = useCallback(() => api('/api/manual-tasks/morning').then((d) => { setEveryone(d); setFailed(false); }).catch(() => setFailed(true)), []);
  useEffect(() => { load(); }, [load, version]);
  useEffect(() => { setAll(false); }, [clientId]);

  const run = async (key, fn, done) => {
    setBusy(key);
    try { await fn(); showToast(done, 'success'); } catch (err) { showToast(err.message, 'error'); } finally { setBusy(null); onChange(); }
  };

  if (failed && !everyone) return <div style={card}><p style={{ ...muted, margin: 0 }}>Directory sign-ups could not be loaded. Refresh to try again.</p></div>;
  if (!everyone || (!SECTIONS.some(s => everyone[s.key].length) && !logins.use)) return null;
  const mine = (rows) => rows.filter(r => String(r.client_id) === String(clientId));
  const data = { ...everyone, ...Object.fromEntries(SECTIONS.map(s => [s.key, mine(everyone[s.key])])) };
  const client = (data.clients || []).find(c => String(c.id) === String(clientId));
  const savedLogins = mine(logins.list);
  const section = SECTIONS.find(s => s.key === tab);
  const items = data[tab] || [];
  // Ready directories with no form yet, a failed one, or answers from old details, by client.
  const byClient = new Map();
  for (const i of data.ready) {
    if (i.kind !== 'directory' || ['queued', 'running'].includes(i.prep?.status) || (i.prep?.status === 'ready' && !i.prep.stale)) continue;
    const t = byClient.get(i.client_id) || { client: i.client, count: 0 };
    byClient.set(i.client_id, { ...t, count: t.count + 1 });
  }
  const toPrepare = [...byClient];
  const shown = all ? items : items.slice(0, SHOWN);

  return (
    <div style={card}>
      <h3 style={{ margin: '0 0 2px', fontSize: '1rem', fontWeight: 800, textTransform: 'uppercase' }}>Directory sign-ups</h3>
      <span style={muted}>{client ? `${client.name}. ` : ''}Sites the night check looked at, and where each sign-up stands.</span>
      <div style={{ ...line, margin: '12px 0 8px' }}>
        {SECTIONS.map(s => {
          const late = data[s.key].filter(i => i.late).length;
          return (
            <button key={s.key} type="button" aria-pressed={tab === s.key} onClick={() => { setTab(s.key); setAll(false); }}
              style={tabStyle(tab === s.key)}>
              {s.title} ({data[s.key].length}){late > 0 && s.key !== 'overnight' && <span style={{ color: '#fb923c' }}> · {late} late</span>}
            </button>
          );
        })}
        {logins.use && <button type="button" aria-pressed={tab === 'logins'} onClick={() => setTab('logins')} style={tabStyle(tab === 'logins')}>Saved logins ({savedLogins.length})</button>}
      </div>
      <InstallPanel logins={logins} />
      <UnlockPanel logins={logins} />
      {tab === 'logins' && <SavedLogins key={clientId} logins={logins} list={savedLogins} clients={data.clients || []} clientId={clientId} />}
      {tab === 'ready' && data.can_lead && toPrepare.length > 0 && (
        <div style={{ ...line, marginBottom: '8px' }}>
          {toPrepare.map(([id, t]) => (
            <button key={id} type="button" className="btn btn-secondary" disabled={busy !== null} title="Runs on the Mac, next time it is connected"
              onClick={() => run(`prep-${id}`, () => api('/api/manual-tasks/site-checks/prepare', { method: 'POST', body: JSON.stringify({ client_id: id }) }), 'Waiting for the Mac to prepare them')}>
              Prepare {t.count} form{t.count === 1 ? '' : 's'} · {t.client}
            </button>
          ))}
        </div>
      )}
      {section && !items.length && <p style={{ ...muted, margin: '8px 0 0' }}>{section.empty}</p>}
      {shown.map(i => <Item key={`${tab}-${i.id}`} item={i} section={tab} data={data} details={data.details[i.client_id]} busy={busy} run={run} showToast={showToast} logins={logins} />)}
      {items.length > SHOWN && <button type="button" className="btn btn-secondary" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${items.length}`}</button>}
    </div>
  );
}
