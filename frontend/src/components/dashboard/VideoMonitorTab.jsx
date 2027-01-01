import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Check, Download, Play, RotateCcw } from 'lucide-react';
import FleetModeToggle from './FleetModeToggle.jsx';
import { API_BASE, openDownload } from '../../api.js';
import { api, card, muted, label } from './blogMonitorShared.js';

/**
 * Content → Video Monitor: every approved reel script with its video. Attach the
 * footage; the Mac cuts it overnight; approve it here in the morning, from a
 * preview and a picture per line; then download the finished video and the
 * Premiere Pro package. `focus` ({ client_id }) opens it on one client (Today).
 * Server side: src/routes/videoEdits.js. The editing: scripts/video_worker.mjs.
 */
const STATUS = {
  none: ['Needs footage', '#aab4ad'], ready: ['Ready for tonight', '#60a5fa'], queued: ['Waiting for the Mac', '#a5b4fc'], running: ['Being cut', '#a5b4fc'],
  review: ['Waiting for approval', '#facc15'], approved: ['Approved, export waiting', '#60a5fa'], exporting: ['Exporting', '#a5b4fc'], done: ['Finished', '#4ade80'], failed: ['Failed', '#f87171'],
};
const GROUPS = [
  ['Waiting for approval', ['review']],
  ['Needs attention', ['failed']],
  ['In progress', ['running', 'exporting', 'queued', 'approved']],
  ['Ready for tonight', ['ready']],
  ['Approved scripts without footage', ['none']],
  ['Finished', ['done']],
];
const BUSY = ['queued', 'running', 'approved', 'exporting'];
const statusOf = (v) => v.edit?.status || 'none';
const send = (path, body, method = 'POST') => api(path, { method, body: JSON.stringify(body || {}) });
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const day = (s) => new Date(`${s.replace(' ', 'T')}Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const small = { padding: '6px 14px', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '6px' };
const warnBox = { border: '1px solid #facc15', borderRadius: '8px', padding: '10px 12px', fontSize: '0.83rem', color: '#fde68a', textAlign: 'left' };

/** The latest cut: preview, a picture per line, what to check, and the decision. */
function Review({ v, canApprove, canEdit, act, busy }) {
  const { edit } = v;
  const r = edit.result || {};
  const video = useRef(null);
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const url = (name) => `${API_BASE}/api/video-edits/${edit.id}/files/${name}?v=${edit.revision}`;
  const jump = (at) => { if (video.current) { video.current.currentTime = at; video.current.play().catch(() => {}); } };
  return (
    <>
      <div style={{ display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
        {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
        <video ref={video} src={url(r.preview)} controls playsInline preload="metadata" style={{ width: '250px', maxWidth: '100%', aspectRatio: '9 / 16', borderRadius: '10px', background: '#000' }} />
        <div style={{ flex: '1 1 320px', minWidth: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(104px, 1fr))', gap: '10px', alignItems: 'start' }}>
          {(r.scenes || []).map((s, i) => (
            <button type="button" key={s.file} onClick={() => jump(s.at)} title="Play from here" style={{ background: 'none', border: 0, padding: 0, cursor: 'pointer', textAlign: 'left', color: 'var(--text-secondary)', fontSize: '0.72rem', lineHeight: 1.35 }}>
              <img src={url(s.file)} alt={`Scene ${i + 1}: ${s.text}`} loading="lazy" style={{ width: '100%', aspectRatio: '9 / 16', objectFit: 'cover', borderRadius: '6px', display: 'block', marginBottom: '4px' }} />
              <strong>{mmss(s.at)}</strong> {s.text.length > 60 ? `${s.text.slice(0, 57)}…` : s.text}
            </button>
          ))}
        </div>
      </div>
      {r.warnings?.length > 0 && <div style={warnBox}><strong>Check before approving</strong><ul style={{ margin: '6px 0 0', paddingLeft: '18px' }}>{r.warnings.map((w) => <li key={w}>{w}</li>)}</ul></div>}
      {r.notes?.length > 0 && <details style={{ ...muted, textAlign: 'left' }}><summary style={{ cursor: 'pointer' }}>What was cut and kept ({r.notes.length})</summary><ul style={{ margin: '6px 0 0', paddingLeft: '18px' }}>{r.notes.map((n) => <li key={n}>{n}</li>)}</ul></details>}
      {asking ? (
        <div>
          <label style={{ ...label, display: 'block', marginBottom: '6px' }} htmlFor={`note-${edit.id}`}>What should change?</label>
          <textarea className="form-control" id={`note-${edit.id}`} value={note} onChange={(e) => setNote(e.target.value)} rows={3} maxLength={2000} autoFocus placeholder="For example: leave out the line about home remedies, and highlight the word retinoids" style={{ width: '100%', marginBottom: '8px' }} />
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <button className="btn btn-primary" style={small} disabled={busy || !note.trim()} onClick={() => act(() => send(`/api/video-edits/${edit.id}/changes`, { note }), 'Sent back. The Mac will make a new version.')}>Send back</button>
            <button className="btn btn-secondary" style={small} onClick={() => setAsking(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          {canApprove && <button className="btn btn-primary" style={small} disabled={busy} onClick={() => act(() => send(`/api/video-edits/${edit.id}/approve`, { revision: edit.revision }), 'Approved. Its preview and pictures are deleted; the final files come next.')}><Check size={14} /> Approve</button>}
          {canEdit && <button className="btn btn-secondary" style={small} disabled={busy} onClick={() => setAsking(true)}><RotateCcw size={14} /> Request changes</button>}
          <span style={muted}>{mmss(r.duration || 0)} long{edit.revision > 1 ? ` · version ${edit.revision}` : ''}</span>
        </div>
      )}
    </>
  );
}

function Footage({ v, act, busy, onDone }) {
  const [link, setLink] = useState(v.edit?.footage_link || '');
  const save = (value) => act(() => send('/api/video-edits/footage', { script_id: v.script_id, link: value }, 'PUT'), 'Footage saved').then((ok) => ok && onDone?.());
  return (
    <form onSubmit={(e) => { e.preventDefault(); if (link.trim()) save(link.trim()); }} style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
      <input className="form-control" type="url" aria-label="Google Drive link to the footage" value={link} onChange={(e) => setLink(e.target.value)} placeholder="Google Drive link to the clip or folder" style={{ flex: '1 1 260px' }} />
      <button className="btn btn-primary" style={small} disabled={busy || !link.trim()}>Save footage</button>
      <button type="button" className="btn btn-secondary" style={small} disabled={busy} onClick={() => save('')} title="For footage copied to the Mac by hand">It is on the Mac</button>
    </form>
  );
}

function VideoCard({ v, role, act, busy, keepDays }) {
  const { edit } = v;
  const status = statusOf(v);
  const [changing, setChanging] = useState(false);
  const [text, color] = STATUS[status];
  const canEdit = role.admin || role.smm;
  const run = (title, icon) => <button className="btn btn-secondary" style={small} disabled={busy || !v.brand} onClick={() => act(() => send(`/api/video-edits/${edit.id}/run`), (d) => (d.connector_online ? 'Started on the Mac' : 'Queued. It starts when the Mac is next online.'))}>{icon} {title}</button>;
  return (
    <div data-focus={`video-${v.script_id}`} style={{ ...card, display: 'flex', flexDirection: 'column', gap: '12px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap', alignItems: 'baseline' }}>
        <div style={{ minWidth: 0, textAlign: 'left' }}>
          <h4 style={{ margin: 0, fontSize: '1.05rem', overflowWrap: 'anywhere' }}>{v.title}</h4>
          <div style={muted}>{v.client_name} · {v.month}{v.reference_video_link && <> · <a href={v.reference_video_link} target="_blank" rel="noopener noreferrer">Reference video</a></>}</div>
        </div>
        <span style={{ color, fontWeight: 800, fontSize: '0.8rem' }}>{text}</span>
      </div>

      {v.script_changed && !['none', 'ready'].includes(status) && <div style={warnBox}>The script was edited after this version was cut, so the two may not match.</div>}
      {status === 'review' && <Review key={edit.revision} v={v} canApprove={role.admin} canEdit={canEdit} act={act} busy={busy} />}
      {status === 'failed' && <div role="alert" style={{ ...warnBox, borderColor: '#f87171', color: '#fca5a5', overflowWrap: 'anywhere' }}>{edit.error}</div>}
      {status === 'done' && (edit.files ? (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          {edit.files.map((f) => (
            <button key={f.name} className="btn btn-secondary" style={small} onClick={() => openDownload(`/api/video-edits/${edit.id}/files/${f.name}?download=1`)}>
              <Download size={14} /> {f.name.endsWith('.zip') ? 'For Premiere Pro' : 'Finished video'} ({Math.max(1, Math.round(f.bytes / 1e6))} MB)
            </button>
          ))}
          <span style={muted}>Here until {day(edit.files_expire_at)}</span>
        </div>
      ) : <div style={muted}>The downloads were removed (after {keepDays} days, or sooner if the website needed the space). The Mac still has them{edit.mac_folder ? ` in ${edit.mac_folder}` : ''}.</div>)}

      {edit?.change_notes?.length > 0 && status !== 'done' && (
        <div style={{ ...muted, textAlign: 'left' }}>{edit.change_notes.map((n) => <div key={n.at}>Asked after version {n.revision}: {n.note}</div>)}</div>
      )}
      {canEdit && (status === 'none' || changing) && <Footage v={v} act={act} busy={busy} onDone={() => setChanging(false)} />}
      {canEdit && ['ready', 'failed'].includes(status) && !changing && (
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          {status === 'failed' ? run(edit.failed_step === 'export' ? 'Export again' : 'Try again', <RotateCcw size={14} />) : run('Run now', <Play size={14} />)}
          {edit.failed_step !== 'export' && <button className="btn btn-secondary" style={small} onClick={() => setChanging(true)}>Change footage</button>}
          {!v.brand && <span style={{ ...muted, color: '#fde68a' }}>Pick a brand look for {v.client_name} first (at the top).</span>}
        </div>
      )}

      <details style={{ textAlign: 'left', fontSize: '0.82rem' }}>
        <summary style={{ cursor: 'pointer', color: 'var(--text-secondary)' }}>Script{edit ? ', footage and progress' : ''}</summary>
        <div style={{ whiteSpace: 'pre-wrap', padding: '10px 0', maxHeight: '260px', overflowY: 'auto' }}>{v.script_text}</div>
        {edit && <div style={muted}>Footage: {edit.footage_link ? <a href={edit.footage_link} target="_blank" rel="noopener noreferrer">Google Drive</a> : 'on the Mac'}</div>}
        {edit?.log.length > 0 && <pre style={{ ...muted, whiteSpace: 'pre-wrap', margin: '8px 0 0' }}>{edit.log.join('\n')}</pre>}
      </details>
    </div>
  );
}

export default function VideoMonitorTab({ auth, showToast, focus, fetchTabCounts }) {
  const role = { admin: ['admin', 'super_admin'].includes(auth?.role), smm: auth?.role === 'ops_social_media_manager' };
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [client, setClient] = useState(() => String(focus?.client_id || ''));
  const [busy, setBusy] = useState(null);

  const load = useCallback(() => api('/api/video-edits').then((d) => { setData(d); setError(null); }).catch((err) => setError(err.message)), []);
  useEffect(() => { load(); }, [load]);
  const working = data?.videos.some((v) => BUSY.includes(statusOf(v)));
  useEffect(() => {
    if (!working) return undefined;
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [working, load]);

  const act = async (key, fn, done) => {
    setBusy(key);
    try {
      const d = await fn();
      showToast(typeof done === 'function' ? done(d) : done, 'success');
      fetchTabCounts?.();
      return true;
    } catch (err) {
      showToast(err.message, 'error');
      return false;
    } finally {
      await load();
      setBusy(null);
    }
  };

  if (!data) return <div style={{ ...card, ...muted }}>{error ? `The videos could not be loaded: ${error}` : 'Loading videos…'}</div>;

  const clients = [...new Map(data.videos.map((v) => [v.client_id, { id: v.client_id, name: v.client_name, brand: v.brand }])).values()].sort((a, b) => a.name.localeCompare(b.name));
  const shown = data.videos.filter((v) => !client || String(v.client_id) === client);
  const noBrand = clients.filter((c) => !c.brand && (!client || String(c.id) === client));
  const picked = clients.find((c) => String(c.id) === client);

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
        <div style={{ textAlign: 'left' }}>
          <h2 style={{ fontSize: '1.1rem', textTransform: 'uppercase', fontWeight: 900, margin: 0 }}>Video Monitor</h2>
          <p style={{ ...muted, fontSize: '0.85rem', margin: '4px 0 16px', maxWidth: '60ch' }}>Add footage to an approved script. The Mac cuts one video a night to match the script, and it waits here for approval.</p>
        </div>
        {role.admin && <FleetModeToggle scope="video" showToast={showToast} confirmText="Turn videos to AUTO? At 02:00 IST each night, the video that has waited longest will be cut on the Mac. Nothing is posted, and every video waits here for your approval." />}
      </div>

      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '16px' }}>
        <select className="form-control" aria-label="Client" value={client} onChange={(e) => setClient(e.target.value)} style={{ width: 'auto', maxWidth: '100%' }}>
          <option value="">All clients</option>
          {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {role.admin && picked && (
          <label style={{ ...muted, display: 'flex', gap: '8px', alignItems: 'center' }}>Brand look
            <select className="form-control" value={picked.brand || ''} disabled={!!busy} onChange={(e) => act('brand', () => send('/api/video-edits/brand', { client_id: picked.id, brand: e.target.value }, 'PUT'), 'Brand look saved')} style={{ width: 'auto' }}>
              <option value="">Not set</option>
              {data.brands.map((b) => <option key={b.key} value={b.key}>{b.name}</option>)}
            </select>
          </label>
        )}
        {!data.connector.online && <span style={{ ...muted, color: '#fde68a' }}>The Mac is offline. Videos start when it connects (00:55–05:30 and 11:00–18:00 IST).</span>}
      </div>
      {noBrand.length > 0 && <div style={{ ...warnBox, marginBottom: '16px' }}>No brand look yet: {noBrand.map((c) => c.name).join(', ')}. Their videos can&apos;t be cut until {role.admin ? 'one is picked above (choose the client first)' : 'an admin picks one'}. A new client&apos;s font, colours and logo have to be added once.</div>}

      {shown.length === 0 && <div style={{ ...card, ...muted }}>No approved reel scripts yet. A script appears here once the client approves it in Scripts.</div>}
      {GROUPS.map(([title, statuses]) => {
        const rows = shown.filter((v) => statuses.includes(statusOf(v)));
        return rows.length > 0 && (
          <section key={title}>
            <h3 style={{ fontSize: '0.95rem', fontWeight: 800, margin: '0 0 10px', textAlign: 'left' }}>{title} ({rows.length})</h3>
            {rows.map((v) => <VideoCard key={v.script_id} v={v} role={role} busy={busy === v.script_id} keepDays={data.keep_days} act={(fn, done) => act(v.script_id, fn, done)} />)}
          </section>
        );
      })}
    </div>
  );
}
