import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Copy, Upload } from 'lucide-react';
import { authFetch } from '../../api.js';
import { api, muted } from './blogMonitorShared.js';
import { copyText } from './taskActions.jsx';

/**
 * What directory forms ask about a client: one set per client, edited on the
 * Clients page and in a directory's task. An empty box falls back to the client
 * record. Server side: src/services/listingDetails.js and listingDrafts.js.
 */
const field = { padding: '6px 8px', border: '1px solid rgba(223, 231, 224, 0.18)', borderRadius: '6px', fontSize: '0.8rem', background: 'rgba(5, 7, 10, 0.85)', color: 'var(--text-primary)', width: '100%', boxSizing: 'border-box' };
const line = { display: 'flex', gap: '6px 10px', flexWrap: 'wrap', alignItems: 'center' };
const amber = { color: '#facc15', marginBottom: '8px' };
const LONG = ['description', 'services', 'portfolio'];
const LOOKING = ['queued', 'running'];

function Logo({ clientId, logo, disabled, act }) {
  const input = useRef(null);
  const upload = (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const body = new FormData();
    body.append('file', file);
    act(async () => {
      const res = await authFetch(`/api/manual-tasks/details/${clientId}/logo`, { method: 'POST', body });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'The logo could not be uploaded');
    }, 'Logo saved');
  };
  return (
    <div style={{ ...line, marginBottom: '12px' }}>
      {logo && <img src={`/api/manual-tasks/details/${clientId}/logo?v=${encodeURIComponent(logo.updated_at)}`} alt="The client's logo" style={{ height: '56px', maxWidth: '160px', objectFit: 'contain', background: '#8a938d', borderRadius: '6px', padding: '4px' }} />}
      <input ref={input} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={upload} />
      <button type="button" className="btn btn-secondary" disabled={disabled} onClick={() => input.current.click()}><Upload size={13} /> {logo ? 'Replace logo' : 'Upload logo'}</button>
      {logo && <button type="button" className="btn btn-secondary" disabled={disabled} onClick={() => act(() => api(`/api/manual-tasks/details/${clientId}/logo`, { method: 'DELETE' }), 'Logo removed')}>Remove</button>}
      <span style={muted}>PNG, JPG or WebP, under 3 MB. PNG is accepted by the most sites.</span>
    </div>
  );
}

export default function BusinessDetails({ clientId, showToast, onSaved }) {
  const [details, setDetails] = useState(null);
  const [values, setValues] = useState({});
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  /** `keep`: leave what is being typed in the boxes. */
  const load = useCallback(async (keep) => {
    try {
      const d = await api(`/api/manual-tasks/details/${clientId}`);
      setDetails(d);
      if (!keep) setValues(Object.fromEntries(d.form.map(f => [f.key, f.value])));
      setFailed(false);
    } catch { if (!keep) setFailed(true); }
  }, [clientId]);
  useEffect(() => { load(); }, [load]);

  const draft = details?.draft;
  const looking = LOOKING.includes(draft?.status);
  useEffect(() => {
    if (!looking) return undefined;
    const timer = setInterval(() => load(true), 10000);
    return () => clearInterval(timer);
  }, [looking, load]);

  if (failed) return <p style={muted}>The business details could not be loaded. Close this and try again.</p>;
  if (!details) return <p style={muted}>Loading…</p>;

  const act = async (fn, done, keep = true) => {
    setBusy(true);
    try { await fn(); showToast(done, 'success'); await load(keep); onSaved?.(); } catch (err) { showToast(err.message, 'error'); } finally { setBusy(false); }
  };
  const post = (name, body) => api(`/api/manual-tasks/site-checks/${name}`, { method: 'POST', body: JSON.stringify({ client_id: clientId, ...body }) });
  const found = draft?.status === 'ready' ? draft.found.filter(f => values[f.key] !== f.value) : [];

  return (
    <form style={{ border: '1px solid var(--border-color)', borderRadius: '8px', padding: '12px', marginTop: '8px', fontSize: '0.85rem' }}
      onSubmit={e => { e.preventDefault(); act(() => post('details', { details: values }), 'Details saved', false); }}>
      {details.missing.length > 0 && <div style={amber}>Most forms ask for these, and they are missing: {details.missing.join(', ')}.</div>}
      <Logo clientId={clientId} logo={details.logo} disabled={busy} act={act} />
      <div style={{ ...line, marginBottom: '8px' }}>
        <button type="button" className="btn btn-secondary" disabled={busy || looking} onClick={() => act(() => post('draft-details'), 'The Mac will read the website when it is next connected')}>{looking ? 'Waiting for the Mac to read the website' : 'Find details on the website'}</button>
        <span style={muted}>Services, year founded, team size, languages and portfolio. Nothing is used until you save it.</span>
      </div>
      {draft?.status === 'failed' && <div style={amber}>The website could not be read: {draft.error}</div>}
      {draft?.status === 'ready' && !draft.found.length && <div style={{ ...muted, marginBottom: '8px' }}>The website says nothing that isn&apos;t already here.</div>}
      {found.map(f => (
        <div key={f.key} style={{ display: 'flex', gap: '8px', alignItems: 'flex-start', marginBottom: '6px' }}>
          <button type="button" className="btn btn-secondary" style={{ padding: '3px 8px' }} disabled={busy} aria-label={`Use ${f.label}`} onClick={() => setValues({ ...values, [f.key]: f.value })}>Use</button>
          <span style={{ overflowWrap: 'anywhere', minWidth: 0 }}><span style={muted}>{f.label}: </span>{f.value}{f.page && <> <a href={f.page} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>Where it says so</a></>}</span>
        </div>
      ))}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '8px 12px' }}>
        {details.form.filter(f => f.key !== 'logo_url' || !details.logo || f.value).map(f => {
          const props = { value: values[f.key] ?? '', maxLength: f.max, disabled: busy, onChange: e => setValues({ ...values, [f.key]: e.target.value }), style: field };
          return (
            <label key={f.key} style={{ ...muted, display: 'block', gridColumn: LONG.includes(f.key) ? '1 / -1' : undefined }}>
              {f.key === 'logo_url' ? 'Logo link (only if there is no file)' : f.label}{LONG.includes(f.key) ? <textarea rows={f.key === 'description' ? 3 : 2} {...props} /> : <input {...props} />}
            </label>
          );
        })}
      </div>
      <div style={{ ...line, marginTop: '10px' }}>
        <button type="submit" className="btn btn-primary" disabled={busy}>Save details</button>
        <button type="button" className="btn btn-secondary" onClick={() => copyText(details.fields.map(f => `${f.label}: ${f.value}`).join('\n'), showToast, 'the details')}><Copy size={13} /> Copy all</button>
        <span style={muted}>Used for every directory of this client. Public details only, no passwords.</span>
      </div>
    </form>
  );
}
