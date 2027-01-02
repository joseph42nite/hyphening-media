import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw, Check, X, ExternalLink, Copy } from 'lucide-react';
import { api, card, muted, label } from './blogMonitorShared.js';
import OutreachPanel from './OutreachPanel.jsx';
import DirectoryBoard from './DirectoryBoard.jsx';
import { gapSummary } from './outreachShared.js';
import { SiteChecksBar, SiteLine, siteOf, onBoard } from './SiteChecks.jsx';
import { GoogleChecksBar, GoogleLine } from './GoogleChecks.jsx';
import { copyText } from './taskActions.jsx';

/**
 * Manual tasks: every open SEO and ads finding a person has to do by hand, and
 * what the Brain and Outbound runs need from the client or a person, one
 * client at a time: its directory sign-ups first (DirectoryBoard),
 * then Outreach (emails to send, OutreachPanel), then the
 * tasks grouped by where the work happens. Backlinks & off-site opens with which approved
 * competitors have had a backlink gap check, and leaves out the sites already
 * in the directory sign-ups, so each shows once. Shares the SEO Monitor's client
 * choice. Site changes are not here: they have their own page (SiteChangesTab).
 * Server side: src/routes/manualTasks.js, src/services/manualTasks.js.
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

function TaskRow({ task, check, canAssign, assignees, busy, onAssign, onDone, onSkip, onCopy }) {
  const [skipping, setSkipping] = useState(false);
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
        <SiteLine check={check} />
        <GoogleLine task={task} />
        {task.why_manual && <div style={{ ...muted, marginTop: '2px', fontStyle: 'italic' }}>{task.why_manual}</div>}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', alignItems: 'flex-end', flex: '0 0 auto' }}>
        {canAssign ? (
          <select style={selectStyle} value={task.assigned_to || ''} disabled={disabled} onChange={e => onAssign(task, e.target.value || null)}>
            <option value="">Unassigned</option>
            {assignees.map(a => <option key={a} value={a}>{shortName(a)}</option>)}
          </select>
        ) : (
          <span style={muted}>{shortName(task.assigned_to)}</span>
        )}
        {!skipping ? (
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            <button className="btn btn-secondary" onClick={() => onCopy(task)} title="Copy this task as text"><Copy size={13} /> Copy</button>
            <button className="btn" style={doneStyle} disabled={disabled} onClick={() => onDone(task)}><Check size={13} /> Done</button>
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
    </div>
  );
}

export default function ManualTasksTab({ clients, showToast, isAdmin }) {
  const [clientId, setClientId] = useState(() => {
    try { return localStorage.getItem(CLIENT_KEY) || ''; } catch { return ''; }
  });
  const [data, setData] = useState(null);
  const [who, setWho] = useState('all');
  const [busy, setBusy] = useState(null);
  const [version, setVersion] = useState(0); // bumped on every reload, so the directory sections follow

  useEffect(() => {
    if (!clients.length) return;
    if (!clients.some(c => String(c.id) === String(clientId))) setClientId(String(clients[0].id));
  }, [clients]); // eslint-disable-line react-hooks/exhaustive-deps

  const load = useCallback(() => {
    if (!clientId) return;
    setVersion(v => v + 1);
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
    onCopy: (t) => copyText([t.issue, t.steps, t.page_url && `Page: ${t.page_url}`, ...(t.pages || []).map(p => p.url)].filter(Boolean).join('\n'), showToast, 'the task'),
    onAssign: (t, to) => act(t, () => post(`/api/manual-tasks/${t.key}/assign`, { assigned_to: to }), to ? `Assigned to ${shortName(to)}` : 'Unassigned'),
    onDone: (t) => act(t, () => post(`/api/manual-tasks/${t.key}/done`), 'Marked done'),
    onSkip: (t, reason) => act(t, () => post(`/api/manual-tasks/${t.key}/skip`, { reason }), 'Marked not doing'),
  };

  const sites = data?.site_checks?.sites || {};
  const isDirectory = (t) => data.site_checks?.kinds[siteOf(t)] === 'directory';
  const visible = (tasks) => tasks.filter(t => who === 'all' || (who === 'none' ? !t.assigned_to : t.assigned_to === who));
  const filled = (list) => list.filter(a => a.tasks.length);
  const everything = filled((data?.areas || []).map(a => ({ ...a, tasks: visible(a.tasks) })));
  // A checked site is in Directory sign-ups above, so it is not repeated here.
  const areas = filled(everything.map(a => ({ ...a, tasks: a.tasks.filter(t => !siteOf(t) || !onBoard(sites[siteOf(t)])) })));
  const siteBar = data?.site_checks && (
    <SiteChecksBar data={data.site_checks} clientId={clientId} isAdmin={isAdmin} canLead={data.can_lead} showToast={showToast} reload={load} />
  );

  const seoOn = !!clients.find(c => String(c.id) === String(clientId))?.seo_enabled;
  const googleBar = data?.google && <GoogleChecksBar key={clientId} data={data.google} clientId={clientId} isAdmin={isAdmin} showToast={showToast} reload={load} />;

  return (
    <div>
      <div style={card}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <div style={{ minWidth: 0 }}>
            <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, textTransform: 'uppercase' }}>Manual tasks</h3>
            <span style={muted}>Work a person has to do outside our code: Business Profile, directories and backlinks, GA4 and Search Console settings, ad accounts, the client's team, and what Outbound needs from the client. Website and blog changes are on the Site changes page. Code changes go to the night fixes, new articles to the Keywords panel, and re-checks run on their own.</span>
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <select className="form-control" style={{ ...selectStyle, minWidth: '180px', fontSize: '0.85rem', fontWeight: 600 }} value={clientId} onChange={e => pickClient(e.target.value)}>
              {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
            <select style={{ ...selectStyle, fontSize: '0.85rem' }} value={who} onChange={e => setWho(e.target.value)}>
              <option value="all">Everyone</option>
              <option value="none">Unassigned</option>
              {(data?.assignees || []).map(a => <option key={a} value={a}>{shortName(a)}</option>)}
            </select>
            <button className="btn btn-secondary" onClick={load} title="Refresh"><RefreshCw size={14} /></button>
          </div>
        </div>
        {data && <div style={{ ...muted, marginTop: '8px' }}>{data.total} open{who !== 'all' ? ` · showing ${everything.reduce((n, a) => n + a.tasks.length, 0)}` : ''}</div>}
      </div>

      <DirectoryBoard clientId={clientId} showToast={showToast} who={who} version={version} onChange={load} />

      {/* Outreach first: its emails are the time-sensitive part (follow-ups after 5 days). */}
      <OutreachPanel
        showToast={showToast}
        clientId={clientId}
        seoOn={seoOn}
      />

      {!data && <p style={muted}>Loading…</p>}
      {data && everything.length === 0 && (
        <div style={card}><p style={{ ...muted, margin: 0 }}>Nothing to do by hand here{who !== 'all' ? ' for this person' : ''}. New findings are sorted at night, after the audits.</p></div>
      )}
      {/* No off-site tasks to show: the gap line and the site checks still get their own card. */}
      {(data?.backlink_gap?.length > 0 || Object.values(sites).some(onBoard) || data?.site_checks?.closed.length > 0) && !areas.some(a => a.key === 'offsite') && (
        <div style={card}>
          <h3 style={areaTitle}>Backlinks & off-site (0)</h3>
          <GapLine competitors={data.backlink_gap} />
          {siteBar}
        </div>
      )}
      {googleBar && seoOn && !areas.some(a => a.key === 'google') && (
        <div style={card}><h3 style={areaTitle}>Search Console & analytics (0)</h3>{googleBar}</div>
      )}
      {areas.map(area => (
        <div key={area.key} style={card}>
          <h3 style={areaTitle}>{area.label} ({area.tasks.length})</h3>
          {area.key === 'offsite' && <GapLine competitors={data.backlink_gap} />}
          {area.key === 'offsite' && siteBar}
          {area.key === 'google' && googleBar}
          {area.tasks.map(t => (
            <TaskRow key={t.key} task={t} check={siteOf(t) ? sites[siteOf(t)] : null}
              canAssign={isAdmin || (data.can_lead && isDirectory(t))}
              assignees={data.assignees} busy={busy} {...handlers} />
          ))}
        </div>
      ))}

    </div>
  );
}
