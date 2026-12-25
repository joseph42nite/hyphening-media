import React, { useState, useEffect, useCallback } from 'react';
import { api, muted } from './blogMonitorShared.js';

/**
 * Updates to the open-source plugins a monitor runs on, one line each:
 * claude-seo in the SEO Monitor, claude-blog in the Blog Monitor,
 * marketing-skills in Outbound, paid-ads in the Ads Monitor. A line shows only
 * while there is something to approve, an update is running, the last one
 * failed, or a newer release waits for Q's review, which has no button yet
 * (`state`, src/services/plugins.js); an up-to-date plugin, or a release Q says
 * breaks us, shows nothing. The Today page lists the ones to approve.
 *
 * The Mac's plugin_update_worker does the update, checks our skills are still
 * there, rebuilds, runs one smoke check, and rolls back on any failure.
 *
 * Script Tracker shows the vendored Instagram agent skills (monitor="reels").
 * They are tracked by commit, and their button never changes the live copy:
 * the Mac prepares a tested local branch and the job ends "Branch ready".
 */

const VERDICT = {
  safe: { text: 'Safe', color: '#4ade80' },
  test_first: { text: 'Test first', color: '#facc15' },
  wait: { text: 'Wait', color: '#fb923c' },
  breaks: { text: 'Breaks our pipeline', color: '#f87171' },
};
const JOB = {
  queued: { text: 'Queued', color: '#a5b4fc' },
  running: { text: 'Updating…', color: '#a5b4fc' },
  branch_ready: { text: 'Branch ready, not pushed', color: '#4ade80' },
  failed: { text: 'Failed, nothing changed', color: '#f87171' },
  rolled_back: { text: 'Rolled back', color: '#f87171' },
};

const tag = (color) => ({ color, fontSize: '0.78rem', fontWeight: 700 });
const btn = (primary, disabled) => ({
  padding: '4px 10px', borderRadius: '8px', fontSize: '0.78rem', fontWeight: 700,
  cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.5 : 1,
  border: `1px solid ${primary ? 'var(--accent)' : 'var(--border-color)'}`,
  background: primary ? 'var(--accent-glow)' : 'transparent', color: 'var(--text-primary)',
});
// claude-ads was renamed paid-ads in 3.0.0; its key on the server kept the old name.
const nameOf = (p) => p.display_name || p.plugin;

export default function PluginVersionsPanel({ monitor, showToast, isAdmin = true }) {
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(null);

  const load = useCallback(() => {
    api(`/api/plugins?monitor=${monitor}`).then(setData).catch(err => showToast?.(err.message, 'error'));
  }, [monitor, showToast]);
  useEffect(() => { load(); }, [load]);

  const anyLive = data?.plugins.some(p => p.live_job);
  useEffect(() => {
    if (!anyLive) return undefined;
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, [anyLive, load]);

  const update = async (p) => {
    const reviewLine = p.review_verdict ? `Q's review: ${VERDICT[p.review_verdict]?.text}.` : '';
    const how = p.vendored
      ? 'The Mac re-copies upstream on a local branch, checks the skills and tools the Reel Lab uses are still there and runs the Reel Lab tests. The live copy is not touched and nothing is pushed: you read the branch and push it.'
      : 'The Mac updates it, checks every skill our workers call is still there, runs one smoke check and rolls back on any failure. It waits for running SEO, ads and blog runs, and never runs during the night runs.';
    if (!window.confirm(`Update ${nameOf(p)} ${p.installed_label} → ${p.latest_label}? ${reviewLine}\n\n${how}`)) return;
    setBusy(p.plugin);
    try {
      const r = await api(`/api/plugins/${p.plugin}/update`, { method: 'POST', body: '{}' });
      showToast?.(r.starts === 'now' ? `${nameOf(p)} update queued; the Mac starts it now` : `${nameOf(p)} update queued; it starts ${r.starts}`, 'success');
      load();
    } catch (err) {
      showToast?.(err.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  const cancel = async (job) => {
    try {
      await api(`/api/plugins/updates/${job.id}/cancel`, { method: 'POST', body: '{}' });
      load();
    } catch (err) { showToast?.(err.message, 'error'); }
  };

  const shown = (data?.plugins || []).filter(p => p.state);
  if (!shown.length) return null;
  const waiting = data.hold || (Object.keys(data.busy || {}).length ? `Waits for runs in flight: ${Object.entries(data.busy).map(([k, n]) => `${n} ${k}`).join(', ')}` : '');

  return (
    <div style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: '10px', padding: '4px 12px', marginBottom: '12px' }}>
      {shown.map((p, i) => {
        const v = VERDICT[p.review_verdict];
        const job = p.live_job || (['failed', 'branch_ready'].includes(p.state) ? p.last_job : null);
        const j = job && JOB[job.status];
        const isOpen = open === p.plugin;
        return (
          <div key={p.plugin} data-focus={`plugin-${p.plugin}`} style={{ borderTop: i ? '1px solid var(--border-color)' : 'none', padding: '6px 0' }}>
            <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px 12px', fontSize: '0.85rem' }}>
              <span><strong>{nameOf(p)}</strong> {p.installed_label || '?'} → {p.latest_label}</span>
              {p.review_current && v && <span style={tag(v.color)}>Q: {v.text}</span>}
              {!p.review_current && !p.live_job && p.state !== 'branch_ready' && <span style={muted}>Waiting for Q&apos;s review, Mondays 9:00 AM</span>}
              {j && <span style={tag(j.color)}>{j.text}</span>}
              {p.live_job?.status === 'queued' && waiting && <span style={muted}>{waiting}</span>}
              <span style={{ display: 'flex', gap: '6px', marginLeft: 'auto' }}>
                {p.state !== 'review' && <button type="button" style={btn(false)} aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : p.plugin)}>{isOpen ? 'Hide details' : 'Details'}</button>}
                {isAdmin && p.live_job?.status === 'queued' && <button type="button" style={btn(false)} onClick={() => cancel(p.live_job)}>Cancel</button>}
                {isAdmin && !p.blocker && p.state !== 'branch_ready' && (
                  <button type="button" style={btn(true, busy === p.plugin)} disabled={busy === p.plugin}
                    title={p.vendored ? 'Prepare a tested local branch with the new upstream copy; nothing live changes' : 'Update, check skills, rebuild, smoke check; rolls back on any failure'} onClick={() => update(p)}>
                    {p.state === 'failed' ? 'Try again' : 'Update & test'}
                  </button>
                )}
              </span>
            </div>
            {p.state === 'failed' && job.error && <p style={{ margin: '4px 0 0', fontSize: '0.8rem', color: '#fca5a5' }}>{job.error}</p>}
            {isOpen && (
              <div style={{ padding: '4px 0', fontSize: '0.82rem' }}>
                {p.review_current && p.review_summary && <p style={{ margin: '4px 0 0', whiteSpace: 'pre-line' }}>{p.review_summary}</p>}
                {p.review_current && p.review_impact && <p style={{ ...muted, margin: '4px 0 0' }}>Our pipelines: {p.review_impact}</p>}
                {p.new_skills.length > 0 && <p style={{ ...muted, margin: '4px 0 0' }}>New skills (no card yet): {p.new_skills.join(', ')}</p>}
                {p.blocker && !p.live_job && <p style={{ ...muted, margin: '4px 0 0' }}>{p.blocker}</p>}
                {job?.branch && <p style={{ ...muted, margin: '4px 0 0' }}>Branch: <code>{job.branch}</code></p>}
                {job?.log && <pre style={{ margin: '8px 0 0', padding: '8px', fontSize: '0.72rem', maxHeight: '240px', overflow: 'auto', background: 'rgba(0,0,0,0.25)', borderRadius: '6px', whiteSpace: 'pre-wrap' }}>{job.log}</pre>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
