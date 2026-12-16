import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw, Check, X, ExternalLink, Moon, MessageSquare, ChevronDown, ChevronRight } from 'lucide-react';
import { api, card, muted, label } from './blogMonitorShared.js';
import OutreachPanel from './OutreachPanel.jsx';
import { gapSummary } from './outreachShared.js';
import FixNoteBox from './FixNoteBox.jsx';

/**
 * Manual tasks: every open SEO and ads finding a person has to do by hand, one
 * client at a time: Outreach first (emails to send, OutreachPanel), then the
 * tasks grouped by where the work happens. Backlinks & off-site opens with which approved
 * competitors have had a backlink gap check. Shares the SEO Monitor's client
 * choice. Server side: src/routes/manualTasks.js, src/services/manualTasks.js.
 */
const CLIENT_KEY = 'seo_monitor_selected_client_id';
const PRIORITY_COLOR = { Critical: '#f87171', High: '#fb923c', Medium: '#facc15', Low: 'var(--text-muted)' };
// Same as the Outreach section's title, so every section reads at one size.
const areaTitle = { margin: '0 0 8px', fontSize: '1rem', fontWeight: 800, textTransform: 'uppercase' };
// Done green, Not doing red: the same greens and reds as the SEO Monitor's approve and reject buttons.
const doneStyle = { border: '1px solid rgba(34, 197, 94, 0.4)', background: 'rgba(34, 197, 94, 0.2)', color: '#4ade80', fontWeight: 700 };
const notDoingStyle = { border: '1px solid rgba(239, 68, 68, 0.4)', background: 'rgba(239, 68, 68, 0.18)', color: '#f87171', fontWeight: 700 };
const shortName = (email) => (email ? email.split('@')[0] : 'Unassigned');
const selectStyle = { padding: '4px 8px', border: '1px solid rgba(223, 231, 224, 0.18)', borderRadius: '6px', fontSize: '0.75rem', background: 'rgba(5, 7, 10, 0.85)', color: 'var(--text-primary)' };

/** Which approved competitors have a backlink gap report, and what it found. */
function GapLine({ competitors }) {
  if (!competitors?.length) return null;
  return (
    <div style={{ fontSize: '0.8rem', margin: '2px 0 10px', display: 'flex', flexDirection: 'column', gap: '2px' }}>
      <span style={{ ...muted, fontWeight: 700 }}>Backlink gap (SEO Monitor → Backlink gap card)</span>
      {competitors.map(c => (
        <span key={c.domain} style={{ color: c.gap ? '#4ade80' : 'var(--text-muted)' }}>
          {c.label || c.domain}: {gapSummary(c.gap) || 'not checked yet'}
        </span>
      ))}
    </div>
  );
}

function TaskRow({ task, isAdmin, assignees, busy, onAssign, onDone, onSkip, onFixTonight }) {
  const [skipping, setSkipping] = useState(false);
  const [noting, setNoting] = useState(false);
  const [reason, setReason] = useState('');
  const disabled = busy === task.key;

  return (
    <div style={{ borderTop: '1px solid var(--border-color)', padding: '12px 0', display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'space-between' }}>
      <div style={{ flex: '1 1 380px', minWidth: 0 }}>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'baseline', flexWrap: 'wrap' }}>
          <span style={{ ...label, color: PRIORITY_COLOR[task.priority] }}>{task.priority}</span>
          <strong style={{ fontSize: '0.9rem', overflowWrap: 'anywhere' }}>{task.issue}</strong>
        </div>
        <div style={{ fontSize: '0.85rem', marginTop: '4px', whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{task.steps}</div>
        <div style={{ ...muted, marginTop: '4px', display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
          <span>
            {task.keys.length > 1 ? `Raised by ${task.keys.length} audits: ${task.cards.join(', ')}` : `From ${task.card}`}
            {' · '}{new Date(task.created_at.replace(' ', 'T') + 'Z').toLocaleDateString()}
          </span>
          {task.page_url && (
            <a href={task.page_url} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit' }}>
              {task.page_url.replace(/^https?:\/\//, '')} <ExternalLink size={11} />
            </a>
          )}
          {task.campaign && <span>Campaign: {task.campaign}{task.platform ? ` (${task.platform})` : ''}</span>}
        </div>
        {task.why_manual && <div style={{ ...muted, marginTop: '2px', fontStyle: 'italic' }}>{task.why_manual}</div>}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', alignItems: 'flex-end', flex: '0 0 auto' }}>
        {isAdmin ? (
          <select style={selectStyle} value={task.assigned_to || ''} disabled={disabled} onChange={e => onAssign(task, e.target.value || null)}>
            <option value="">Unassigned</option>
            {assignees.map(a => <option key={a} value={a}>{shortName(a)}</option>)}
          </select>
        ) : (
          <span style={muted}>{shortName(task.assigned_to)}</span>
        )}
        {!skipping ? (
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {(task.area === 'site' || task.area === 'failed') && isAdmin && (
              <>
                <button className="btn btn-secondary" disabled={disabled || noting} onClick={() => onFixTonight(task, null)} title="Let the night worker make this change tonight">
                  <Moon size={13} /> Fix tonight
                </button>
                <button className="btn btn-secondary" disabled={disabled || noting} onClick={() => setNoting(true)} title="Fix tonight, with a note on how the night worker should do it">
                  <MessageSquare size={13} /> Add note
                </button>
              </>
            )}
            {task.area !== 'site' && (
              <button className="btn" style={doneStyle} disabled={disabled} onClick={() => onDone(task)}><Check size={13} /> Done</button>
            )}
            <button className="btn" style={notDoingStyle} disabled={disabled} onClick={() => setSkipping(true)}><X size={13} /> Not doing</button>
          </div>
        ) : (
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <input
              autoFocus value={reason} onChange={e => setReason(e.target.value)} placeholder="Why not?"
              onKeyDown={e => { if (e.key === 'Enter' && reason.trim()) onSkip(task, reason); if (e.key === 'Escape') setSkipping(false); }}
              style={{ ...selectStyle, width: '180px' }}
            />
            <button className="btn btn-secondary" disabled={disabled || !reason.trim()} onClick={() => onSkip(task, reason)}>Save</button>
            <button className="btn btn-secondary" onClick={() => setSkipping(false)}>Cancel</button>
          </div>
        )}
      </div>
      {noting && (
        <FixNoteBox
          confirmLabel="Fix tonight with note"
          disabled={disabled}
          onConfirm={(note) => { setNoting(false); onFixTonight(task, note); }}
          onCancel={() => setNoting(false)}
        />
      )}
    </div>
  );
}

/**
 * A client's failed night fixes as one task: assign, Done – all and Not doing
 * act on every item; each item still has its own buttons (TaskRow).
 */
function FailedBucket({ task, isAdmin, assignees, busy, handlers }) {
  const [open, setOpen] = useState(false);
  const [skipping, setSkipping] = useState(false);
  const [reason, setReason] = useState('');
  const disabled = busy === task.key;
  const n = task.items.length;
  const doneAll = () => {
    if (window.confirm(`Mark all ${n} failed fixes as done? Only do this once every change is live on the site.`)) handlers.onDone(task);
  };

  return (
    <div style={{ borderTop: '1px solid var(--border-color)', padding: '12px 0' }}>
      <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'space-between' }}>
        <div style={{ flex: '1 1 380px', minWidth: 0 }}>
          <div style={{ display: 'flex', gap: '8px', alignItems: 'baseline', flexWrap: 'wrap' }}>
            <span style={{ ...label, color: PRIORITY_COLOR[task.priority] }}>{task.priority}</span>
            <strong style={{ fontSize: '0.9rem' }}>{task.issue}</strong>
          </div>
          <div style={{ fontSize: '0.85rem', marginTop: '4px' }}>{task.steps}</div>
          <div style={{ ...muted, marginTop: '4px' }}>
            {['Critical', 'High', 'Medium', 'Low'].map(p => [p, task.items.filter(t => t.priority === p).length]).filter(([, c]) => c).map(([p, c]) => `${c} ${p}`).join(' · ')}
            {' · from '}{task.cards.join(', ')}
          </div>
          <button className="btn btn-secondary" style={{ marginTop: '8px' }} onClick={() => setOpen(o => !o)}>
            {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />} {open ? 'Hide' : 'Show'} the {n} change{n === 1 ? '' : 's'}
          </button>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', alignItems: 'flex-end', flex: '0 0 auto' }}>
          {isAdmin ? (
            <select style={selectStyle} value={task.assigned_to || ''} disabled={disabled} onChange={e => handlers.onAssign(task, e.target.value || null)}>
              <option value="">{task.items.some(t => t.assigned_to) ? 'Mixed / unassigned' : 'Unassigned'}</option>
              {assignees.map(a => <option key={a} value={a}>{shortName(a)}</option>)}
            </select>
          ) : (
            <span style={muted}>{shortName(task.assigned_to)}</span>
          )}
          {!skipping ? (
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <button className="btn" style={doneStyle} disabled={disabled} onClick={doneAll}><Check size={13} /> Done – all</button>
              <button className="btn" style={notDoingStyle} disabled={disabled} onClick={() => setSkipping(true)}><X size={13} /> Not doing any</button>
            </div>
          ) : (
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
              <input
                autoFocus value={reason} onChange={e => setReason(e.target.value)} placeholder="Why not?"
                onKeyDown={e => { if (e.key === 'Enter' && reason.trim()) handlers.onSkip(task, reason); if (e.key === 'Escape') setSkipping(false); }}
                style={{ ...selectStyle, width: '180px' }}
              />
              <button className="btn btn-secondary" disabled={disabled || !reason.trim()} onClick={() => handlers.onSkip(task, reason)}>Save</button>
              <button className="btn btn-secondary" onClick={() => setSkipping(false)}>Cancel</button>
            </div>
          )}
        </div>
      </div>
      {open && (
        <div style={{ marginTop: '8px', paddingLeft: '14px', borderLeft: '2px solid rgba(251, 146, 60, 0.35)' }}>
          {task.items.map(t => (
            <TaskRow key={t.key} task={t} isAdmin={isAdmin} assignees={assignees} busy={busy} {...handlers} />
          ))}
        </div>
      )}
    </div>
  );
}

export default function ManualTasksTab({ clients, showToast, isAdmin }) {
  const activeClients = clients.filter(c => c.client_type !== 'artist_curation');
  const [clientId, setClientId] = useState(() => {
    try { return localStorage.getItem(CLIENT_KEY) || ''; } catch { return ''; }
  });
  const [data, setData] = useState(null);
  const [who, setWho] = useState('all');
  const [busy, setBusy] = useState(null);

  useEffect(() => {
    if (!activeClients.length) return;
    if (!activeClients.some(c => String(c.id) === String(clientId))) setClientId(String(activeClients[0].id));
  }, [clients]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(() => {
    if (!clientId) return;
    api(`/api/manual-tasks?client_id=${clientId}`).then(setData).catch(err => showToast(err.message, 'error'));
  }, [clientId, showToast]);
  useEffect(() => { setData(null); load(); }, [load]);

  const pickClient = (id) => {
    setClientId(id);
    try { localStorage.setItem(CLIENT_KEY, id); } catch { /* per-viewer convenience only */ }
  };

  const act = async (task, fn, success) => {
    setBusy(task.key);
    try {
      await fn();
      showToast(success, 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusy(null);
      load();
    }
  };
  const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body || {}) });

  const handlers = {
    onAssign: (t, to) => act(t, () => post(`/api/manual-tasks/${t.key}/assign`, { assigned_to: to }), to ? `Assigned to ${shortName(to)}` : 'Unassigned'),
    onDone: (t) => act(t, () => post(`/api/manual-tasks/${t.key}/done`), 'Marked done'),
    onSkip: (t, reason) => act(t, () => post(`/api/manual-tasks/${t.key}/skip`, { reason }), 'Marked not doing'),
    onFixTonight: (t, note) => act(t, () => post(`/api/seo-night/recommendations/${t.key}/fix-tonight`, { note: note || null }), note ? 'The night worker will make this change tonight, with your note' : 'The night worker will make this change tonight'),
  };

  const mine = (t) => who === 'all' || (who === 'none' ? !t.assigned_to : t.assigned_to === who);
  // A bucket shows when any of its items match, with just those items.
  const visible = (tasks) => tasks
    .map(t => (t.bucket && who !== 'all' ? { ...t, items: t.items.filter(mine) } : t))
    .filter(t => (t.bucket ? t.items.length > 0 : mine(t)));
  const areas = (data?.areas || []).map(a => ({ ...a, tasks: visible(a.tasks) })).filter(a => a.tasks.length);

  return (
    <div>
      <div style={card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, textTransform: 'uppercase' }}>Manual tasks</h3>
            <span style={muted}>Work a person has to do outside our code: Business Profile, directories and backlinks, GA4 and Search Console settings, ad accounts, the client's team. Plus site changes waiting for your OK, and the night fixes that failed, to do by hand. Code changes go to the night fixes, new articles to the Keywords panel, and re-checks run on their own.</span>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <select className="form-control" style={{ ...selectStyle, minWidth: '180px', fontSize: '0.85rem', fontWeight: 600 }} value={clientId} onChange={e => pickClient(e.target.value)}>
              {activeClients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <select style={{ ...selectStyle, fontSize: '0.85rem' }} value={who} onChange={e => setWho(e.target.value)}>
              <option value="all">Everyone</option>
              <option value="none">Unassigned</option>
              {(data?.assignees || []).map(a => <option key={a} value={a}>{shortName(a)}</option>)}
            </select>
            <button className="btn btn-secondary" onClick={load} title="Refresh"><RefreshCw size={14} /></button>
          </div>
        </div>
        {data && <div style={{ ...muted, marginTop: '8px' }}>{data.total} open{who !== 'all' ? ` · showing ${areas.reduce((n, a) => n + a.tasks.length, 0)}` : ''}</div>}
      </div>

      {/* Outreach first: its emails are the time-sensitive part (follow-ups after 5 days). */}
      <OutreachPanel
        showToast={showToast}
        clientId={clientId}
        seoOn={!!activeClients.find(c => String(c.id) === String(clientId))?.seo_enabled}
      />

      {!data && <p style={muted}>Loading…</p>}
      {data && areas.length === 0 && (
        <div style={card}><p style={{ ...muted, margin: 0 }}>Nothing to do by hand here{who !== 'all' ? ' for this person' : ''}. New findings are sorted at night, after the audits.</p></div>
      )}
      {/* No off-site tasks to show: the gap line still gets its own card. */}
      {data?.backlink_gap?.length > 0 && !areas.some(a => a.key === 'offsite') && (
        <div style={card}>
          <h3 style={areaTitle}>Backlinks & off-site (0)</h3>
          <GapLine competitors={data.backlink_gap} />
        </div>
      )}
      {areas.map(area => (
        <div key={area.key} style={card}>
          <h3 style={areaTitle}>{area.label} ({area.tasks.length})</h3>
          {area.key === 'offsite' && <GapLine competitors={data.backlink_gap} />}
          {area.tasks.map(t => (t.bucket
            ? <FailedBucket key={t.key} task={t} isAdmin={isAdmin} assignees={data.assignees} busy={busy} handlers={handlers} />
            : <TaskRow key={t.key} task={t} isAdmin={isAdmin} assignees={data.assignees} busy={busy} {...handlers} />
          ))}
        </div>
      ))}

    </div>
  );
}
