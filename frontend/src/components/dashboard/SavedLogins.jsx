import React, { useState, useEffect, useCallback, useRef } from 'react';
import { KeyRound, Copy, Lock } from 'lucide-react';
import { authFetch } from '../../api.js';
import { muted } from './blogMonitorShared.js';
import { copyText } from './taskActions.jsx';

/**
 * Directory logins saved in the portal, for the Directory sign-ups card. A
 * laptop needs an emailed code before it can use them. Passwords are fetched
 * for one press and never kept in the page. Server side:
 * src/routes/siteLogins.js.
 */
const field = { padding: '6px 8px', border: '1px solid rgba(223, 231, 224, 0.18)', borderRadius: '6px', fontSize: '0.8rem', background: 'rgba(5, 7, 10, 0.85)', color: 'var(--text-primary)', boxSizing: 'border-box' };
const line = { display: 'flex', gap: '6px 10px', flexWrap: 'wrap', alignItems: 'center' };
const panel = { border: '1px solid var(--border-color)', borderRadius: '8px', padding: '10px 12px', marginTop: '8px', fontSize: '0.85rem' };
const amber = { color: '#facc15' };
const who = (email) => (email ? email.split('@')[0] : '');
const day = (at) => new Date(`${at.replace(' ', 'T')}Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
const moment = (at) => new Date(`${at.replace(' ', 'T')}Z`).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** What the installed extension must be (extensions/form-filler/portal.js) to fill the pages after a sign-in. */
const EXTENSION = 3;

export function useSiteLogins(showToast) {
  const [state, setState] = useState(null);
  const [asking, setAsking] = useState(false); // the code panel is open
  const [declined, setDeclined] = useState(false); // "Not now": fill forms without a saved login
  const [install, setInstall] = useState(0); // the extension's install steps are open; counts up on each press

  const load = useCallback(async () => {
    try {
      const res = await authFetch('/api/site-logins');
      setState(res.ok ? await res.json() : null);
    } catch { /* the sign-ups still work without it */ }
  }, []);
  useEffect(() => { load(); }, [load]);

  /** One call. Resolves with the reply, or null after saying what went wrong. */
  const call = async (path, body, done) => {
    try {
      const res = await authFetch(`/api/site-logins${path}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (data.code === 'LAPTOP_NOT_TRUSTED') { setAsking(true); setDeclined(false); load(); } else showToast(data.error || 'Something went wrong', 'error');
        return null;
      }
      if (done) showToast(done, 'success');
      if (body) load();
      return data;
    } catch { showToast('Could not reach the portal. Try again.', 'error'); return null; }
  };
  const needTrust = () => { if (state?.trusted) return true; setAsking(true); return false; };

  return {
    state, call, load, showToast, needTrust, asking,
    close: () => { setAsking(false); setDeclined(true); },
    unlocked: () => { setAsking(false); load(); },
    install,
    showInstall: () => setInstall(n => n + 1),
    closeInstall: () => setInstall(0),
    use: !!(state?.configured && state.allowed),
    list: state?.logins || [],
    find: (item) => state?.logins?.find(l => l.client_id === item.client_id && l.domain === item.domain.replace(/^www\./, '')),
    start: async (item, username) => {
      if (!state.trusted && declined) return {};
      return needTrust() ? call('/start', { client_id: item.client_id, domain: item.domain, username }) : null;
    },
    /** Hand the answers and login to the extension, then open the site. */
    openSite: (url, pack) => {
      const version = Number(document.documentElement.dataset.hypheningFill) || 0;
      const login = pack.login?.password ? pack.login : null;
      if (version) window.postMessage({ type: 'hyphening-fill', pack: { ...pack, login } }, window.location.origin);
      window.open(url, '_blank', 'noopener');
      if (!version) {
        setInstall(n => n + 1);
        showToast('The Hyphening extension is not in this browser yet. See the install steps, or use Copy password.', 'error');
      }
      else if (version < EXTENSION) {
        setInstall(n => n + 1);
        showToast('Update the Hyphening extension to fill the pages after the sign-in. See the steps.', 'error');
      }
      else showToast('On the page that opened, press the Hyphening button in Chrome\'s toolbar', 'success');
    },
  };
}

/** How to install the extension, opened by a button that needs it. Same steps as extensions/form-filler/README.md. */
export function InstallPanel({ logins }) {
  const ref = useRef(null);
  const { install } = logins;
  useEffect(() => { if (install) ref.current?.scrollIntoView({ block: 'center' }); }, [install]);
  if (!install) return null;
  const step = { marginBottom: '6px', overflowWrap: 'anywhere' };
  if (document.documentElement.dataset.hypheningFill) {
    return (
      <div ref={ref} style={{ ...panel, marginBottom: '10px' }} role="region" aria-label="Update the Hyphening extension">
        <strong>Update the Hyphening extension</strong>
        <div style={{ ...muted, margin: '4px 0 8px' }}>The new version also fills the company profile after you sign in, with the services and logo.</div>
        <ol style={{ margin: '0 0 10px', paddingLeft: '20px' }}>
          <li style={step}>Replace the <code>form-filler</code> folder on this computer with the new one from the Hyphening project.</li>
          <li style={step}>In Chrome, open <code>chrome://extensions</code>{' '}
            <button type="button" className="btn btn-secondary" style={{ padding: '3px 8px', verticalAlign: 'middle' }} aria-label="Copy chrome://extensions" onClick={() => copyText('chrome://extensions', logins.showToast, 'the address')}><Copy size={12} /></button>
            {' '}and press the round arrow on <strong>Hyphening form filler</strong>.</li>
          <li style={step}>Reload this page, then press the button again.</li>
        </ol>
        <div style={line}>
          <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>Reload page</button>
          <button type="button" className="btn btn-secondary" onClick={logins.closeInstall}>Close</button>
        </div>
      </div>
    );
  }
  return (
    <div ref={ref} style={{ ...panel, marginBottom: '10px' }} role="region" aria-label="Install the Hyphening extension">
      <strong>Install the Hyphening extension</strong>
      <div style={{ ...muted, margin: '4px 0 8px' }}>Once per Chrome profile, on a computer. It fills the form, but never submits it.</div>
      <ol style={{ margin: '0 0 10px', paddingLeft: '20px' }}>
        <li style={step}>Get the <code>extensions/form-filler</code> folder from the Hyphening project onto this computer, and leave it there.</li>
        <li style={step}>
          In Chrome, open <code>chrome://extensions</code>{' '}
          <button type="button" className="btn btn-secondary" style={{ padding: '3px 8px', verticalAlign: 'middle' }} aria-label="Copy chrome://extensions" onClick={() => copyText('chrome://extensions', logins.showToast, 'the address')}><Copy size={12} /></button>
          {' '}and turn on <strong>Developer mode</strong>.
        </li>
        <li style={step}>Press <strong>Load unpacked</strong> and choose the <code>form-filler</code> folder.</li>
        <li style={step}>Press the puzzle icon in the toolbar and pin <strong>Hyphening form filler</strong>.</li>
        <li style={step}>Reload this page, then press the button again.</li>
      </ol>
      <div style={line}>
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>Reload page</button>
        <button type="button" className="btn btn-secondary" onClick={logins.closeInstall}>Close</button>
      </div>
    </div>
  );
}

/** Asks for the emailed code, or a backup code. */
export function UnlockPanel({ logins }) {
  const [challenge, setChallenge] = useState(null);
  const [backup, setBackup] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  if (!logins.asking || !logins.state) return null;
  const to = logins.state.code_to;
  const wait = async (fn) => { setBusy(true); try { return await fn(); } finally { setBusy(false); } };
  const ask = () => wait(async () => { const r = await logins.call('/code', {}, `Code sent to ${to}`); if (r) { setChallenge(r.challenge); setBackup(false); setCode(''); } });
  const enter = (e) => {
    e.preventDefault();
    wait(async () => {
      const ok = backup ? await logins.call('/code/backup', { code }) : await logins.call('/code/verify', { challenge, code });
      setCode('');
      if (ok) { setChallenge(null); setBackup(false); logins.unlocked(); logins.showToast('This laptop can use the saved logins for 30 days. Press the button again.', 'success'); }
    });
  };
  return (
    <div style={{ ...panel, marginBottom: '10px' }} role="region" aria-label="Unlock saved logins">
      <div style={line}><Lock size={14} /><strong>This laptop needs a code first</strong></div>
      <div style={{ ...muted, margin: '4px 0 8px' }}>
        {backup ? 'Type one of the backup codes an admin keeps on paper. Each works once.'
          : challenge ? `A 6-digit code went to ${to}. Ask them for it. It works for 10 minutes.`
            : `We email a 6-digit code to ${to}. Once you enter it, this laptop is trusted for 30 days.`}
      </div>
      {(challenge || backup) && (
        <form onSubmit={enter} style={{ ...line, marginBottom: '8px' }}>
          <input autoFocus style={{ ...field, width: backup ? '190px' : '110px', letterSpacing: '0.12em' }} value={code} onChange={e => setCode(e.target.value)} inputMode={backup ? 'text' : 'numeric'} autoComplete="one-time-code" maxLength={backup ? 20 : 7} aria-label={backup ? 'Backup code' : '6-digit code'} />
          <button type="submit" className="btn btn-primary" disabled={busy || !code.trim()}>Unlock</button>
        </form>
      )}
      <div style={line}>
        <button type="button" className={`btn ${challenge || backup ? 'btn-secondary' : 'btn-primary'}`} disabled={busy} onClick={ask}>{challenge ? 'Send a new code' : 'Send the code'}</button>
        {!backup && <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { setBackup(true); setCode(''); }}>Use a backup code</button>}
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { setChallenge(null); setBackup(false); logins.close(); }}>Not now</button>
      </div>
    </div>
  );
}

/** A login that already exists: for a task (`fixed`), or for any site. */
export function AddLogin({ logins, fixed, clients = [], clientId = '', onClose }) {
  const [v, setV] = useState({ client_id: fixed?.client_id || clientId, domain: fixed?.domain || '', username: '', password: '', login_url: '' });
  const [busy, setBusy] = useState(false);
  const set = (k) => ({ value: v[k], disabled: busy, onChange: e => setV({ ...v, [k]: e.target.value }), style: { ...field, width: '100%' } });
  const save = async (e) => {
    e.preventDefault();
    setBusy(true);
    const ok = await logins.call('/add', { ...v, client_id: Number(v.client_id) }, 'Login saved');
    setBusy(false);
    if (ok) onClose();
  };
  return (
    <form style={panel} onSubmit={save} autoComplete="off">
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '8px 12px' }}>
        {!fixed && <label style={muted}>Client<select required {...set('client_id')}><option value="">Pick one</option>{clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>}
        {!fixed && <label style={muted}>Site<input required placeholder="example.com" {...set('domain')} /></label>}
        <label style={muted}>Email or username<input required autoComplete="off" {...set('username')} /></label>
        <label style={muted}>Password<input required type="password" autoComplete="new-password" {...set('password')} /></label>
        <label style={muted}>Sign-in page (optional)<input type="url" placeholder="https://" {...set('login_url')} /></label>
      </div>
      <div style={{ ...line, marginTop: '8px' }}>
        <button type="submit" className="btn btn-primary" disabled={busy}>Save login</button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
        <span style={muted}>Directory listings only. Never email, Google, hosting, bank or social media logins.</span>
      </div>
    </form>
  );
}

function ChangeLogin({ login, logins, onClose }) {
  const [v, setV] = useState({ username: login.username, password: '', login_url: login.login_url || '' });
  const [sure, setSure] = useState(false);
  const set = (k) => ({ value: v[k], onChange: e => setV({ ...v, [k]: e.target.value }), style: { ...field, width: '100%' } });
  const act = async (path, body, done) => { if (await logins.call(`/${login.id}/${path}`, body, done)) onClose(); };
  return (
    <form style={panel} autoComplete="off" onSubmit={e => { e.preventDefault(); act('change', v, 'Login saved'); }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '8px 12px' }}>
        <label style={muted}>Email or username<input required autoComplete="off" {...set('username')} /></label>
        <label style={muted}>New password (empty keeps the old one)<input type="password" autoComplete="new-password" {...set('password')} /></label>
        <label style={muted}>Sign-in page<input type="url" placeholder="https://" {...set('login_url')} /></label>
      </div>
      <div style={{ ...line, marginTop: '8px' }}>
        <button type="submit" className="btn btn-primary">Save</button>
        {login.has_previous && <button type="button" className="btn btn-secondary" onClick={() => act('restore', {}, 'The earlier password is back')}>Use the earlier password</button>}
        {logins.state.is_admin && <button type="button" className="btn btn-secondary" style={{ color: '#f87171' }} onClick={() => (sure ? act('remove', {}, 'Login removed') : setSure(true))}>{sure ? 'Remove for good?' : 'Remove login'}</button>}
        <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
      </div>
      <div style={{ ...muted, marginTop: '6px' }}>This changes what the portal remembers. Change it on the site too.</div>
    </form>
  );
}

/** One saved login and what can be done with it. */
export function LoginBar({ login, logins, client }) {
  const [open, setOpen] = useState(null); // 'change' | history rows
  const [busy, setBusy] = useState(false);
  const get = async (how, then) => {
    if (!logins.needTrust()) return;
    setBusy(true);
    const r = await logins.call(`/${login.id}/use`, { how });
    setBusy(false);
    if (r) then(r);
  };
  const signIn = () => get('signin', r => logins.openSite(r.login_url || `https://${r.domain}/`, { client_id: login.client_id, domain: r.domain, client, answers: [], details: [], login: { mode: 'signin', username: r.username, password: r.password } }));
  const copy = () => get('copy', r => copyText(r.password, logins.showToast, 'the password'));
  const history = async () => {
    if (Array.isArray(open)) return setOpen(null);
    const r = logins.needTrust() && await logins.call(`/${login.id}/history`);
    if (r) setOpen(r.history);
  };
  const button = (text, onClick) => <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClick}>{text}</button>;
  return (
    <div style={{ ...panel, marginTop: '6px' }}>
      <div style={{ ...line, justifyContent: 'space-between' }}>
        <span style={{ ...line, minWidth: 0 }}><Lock size={13} /><span style={{ overflowWrap: 'anywhere' }}>{login.username}</span><span aria-label="Password saved" style={{ letterSpacing: '2px' }}>••••••••</span></span>
        <span style={muted}>{login.last_used_at ? `Last used by ${who(login.last_used_by)}, ${moment(login.last_used_at)}` : `Saved ${day(login.created_at)}`}</span>
      </div>
      <div style={{ ...line, marginTop: '8px' }}>
        {button(<><KeyRound size={13} /> Sign in</>, signIn)}
        {button(<><Copy size={13} /> Copy password</>, copy)}
        {button('Change login', () => logins.needTrust() && setOpen(open === 'change' ? null : 'change'))}
        {button(Array.isArray(open) ? 'Hide history' : 'History', history)}
      </div>
      {open === 'change' && <ChangeLogin login={login} logins={logins} onClose={() => setOpen(null)} />}
      {Array.isArray(open) && <div style={{ marginTop: '8px' }}>{open.map((h, i) => <div key={i} style={muted}>{moment(h.at)}: {who(h.user_email)} {h.action}</div>)}</div>}
    </div>
  );
}

/** An admin's: people, laptops and backup codes. */
function Access({ logins }) {
  const [data, setData] = useState(null);
  const [codes, setCodes] = useState(null);
  const load = async () => { const r = await logins.call('/access'); if (r) setData(r); };
  useEffect(() => { load(); }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, when opened
  if (!data) return null;
  const act = async (path, body, done) => { const r = await logins.call(path, body, done); if (r) await load(); return r; };
  return (
    <div style={panel}>
      <strong>People</strong>
      {data.people.map(p => (
        <label key={p.id} style={{ ...line, marginTop: '4px' }}>
          <input type="checkbox" checked={p.allowed} disabled={p.admin} onChange={e => act('/access/person', { user_id: p.id, allowed: e.target.checked }, e.target.checked ? `${p.name} can use the logins` : `${p.name} can no longer use the logins`)} />
          <span>{p.name}</span><span style={muted}>{p.email}{p.admin ? ' · admin, always allowed' : ''}</span>
        </label>
      ))}
      <div style={{ marginTop: '12px' }}><strong>Trusted laptops</strong></div>
      {!data.devices.length && <div style={muted}>None yet.</div>}
      {data.devices.map(d => (
        <div key={d.id} style={{ ...line, marginTop: '4px' }}>
          <span>{d.name}, {d.label}</span><span style={muted}>added {day(d.created_at)}, until {day(d.expires_at)}</span>
          <button type="button" className="btn btn-secondary" onClick={() => act('/access/device', { id: d.id }, 'Laptop removed')}>Remove</button>
        </div>
      ))}
      <div style={{ marginTop: '12px' }}><strong>Backup codes</strong></div>
      <div style={data.backup_codes_left ? muted : amber}>{data.backup_codes_left ? `${data.backup_codes_left} left. Making new ones cancels these.` : 'None left. Make some and keep them on paper, for a day when email is down.'}</div>
      {codes && (
        <div style={{ ...panel, fontFamily: 'monospace' }}>
          {codes.map(c => <div key={c}>{c}</div>)}
          <div style={{ ...amber, fontFamily: 'inherit', marginTop: '6px' }}>Write these down now. They are not shown again.</div>
        </div>
      )}
      <button type="button" className="btn btn-secondary" style={{ marginTop: '6px' }} onClick={async () => { const r = await act('/access/backup-codes', {}); if (r) setCodes(r.codes); }}>Make new backup codes</button>
    </div>
  );
}

/** `list` is the picked client's logins; a new one starts on that client. */
export function SavedLogins({ logins, list, clients, clientId }) {
  const [adding, setAdding] = useState(false);
  const [access, setAccess] = useState(false);
  const byClient = new Map();
  for (const l of list) byClient.set(l.client, [...(byClient.get(l.client) || []), l]);
  return (
    <div>
      <div style={line}>
        <button type="button" className="btn btn-primary" onClick={() => logins.needTrust() && setAdding(!adding)}>Add a login</button>
        {logins.state.is_admin && <button type="button" className="btn btn-secondary" aria-expanded={access} onClick={() => logins.needTrust() && setAccess(!access)}>Who can use them</button>}
      </div>
      {adding && <AddLogin logins={logins} clients={clients} clientId={clientId} onClose={() => setAdding(false)} />}
      {access && logins.state.trusted && <Access logins={logins} />}
      {!list.length && <p style={{ ...muted, margin: '10px 0 0' }}>No logins saved for this client yet. Fill form makes one for each new sign-up.</p>}
      {[...byClient].map(([client, rows]) => (
        <div key={client} style={{ marginTop: '14px' }}>
          <strong>{client}</strong>
          {rows.map(l => <div key={l.id} style={{ marginTop: '8px', fontSize: '0.85rem' }}><span style={{ overflowWrap: 'anywhere' }}>{l.domain}</span><LoginBar login={l} logins={logins} client={client} /></div>)}
        </div>
      ))}
    </div>
  );
}
