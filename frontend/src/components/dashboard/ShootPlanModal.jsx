import React, { useEffect, useRef, useState } from 'react';
import { authFetch } from '../../api.js';
import { Spark } from './ReelLabModal.jsx';
import './ReelLabModal.css';
import './ShootPlanModal.css';

/**
 * Shoot plan: what worked last month, what to film next, which cuts to fix.
 * The writing happens on the Mac (scripts/ig_worker.mjs). Every number shown
 * comes from our synced data (plan.facts), not from the AI. Suggestions only.
 */

const POLL_MS = 4000;
const inFlight = (p) => ['queued', 'running'].includes(p?.status);

const monthLabel = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayLabel = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
// IST, like the server.
const nextMonth = () => {
  const d = new Date(Date.now() + 330 * 60000);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)).toISOString().slice(0, 7);
};

function Numbers({ v }) {
  const parts = [
    v.views != null && `${v.views.toLocaleString('en-IN')} views`,
    v.times_usual != null && `${v.times_usual}x usual`,
    v.skip_rate_pct != null && `${Math.round(v.skip_rate_pct)}% skipped`,
    v.avg_watch_sec != null && `${Math.round(v.avg_watch_sec)} s watched`,
    v.youtube_views != null && `${v.youtube_views.toLocaleString('en-IN')} on YouTube`,
  ].filter(Boolean);
  return <span className="rl-muted">{parts.join(' · ')}</span>;
}

function Lessons({ title, items, videos, tone }) {
  if (!items?.length) return null;
  return (
    <div className="rl-panel">
      <div className={`sp-tone ${tone}`}>{title}</div>
      {items.map((l) => {
        const v = videos.get(l.content_id);
        return v && (
          <div key={l.content_id} className="sp-lesson">
            <strong>{v.title}</strong>
            <Numbers v={v} />
            <p>{l.lesson}</p>
          </div>
        );
      })}
    </div>
  );
}

export default function ShootPlanModal({ client, showToast, onClose, onWriteScript, onOpenScript }) {
  const [plans, setPlans] = useState(null);
  const [plan, setPlan] = useState(null);
  const [connector, setConnector] = useState(null);
  const [month, setMonth] = useState(nextMonth);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);
  const pollRef = useRef(null);

  const stop = () => { clearInterval(pollRef.current); pollRef.current = null; };
  const poll = (id) => {
    stop();
    pollRef.current = setInterval(async () => {
      try {
        const res = await authFetch(`/api/shoot-plans/${id}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not load the plan');
        setConnector(data.connector);
        setPlan(data.plan);
        if (!inFlight(data.plan)) stop();
      } catch (err) {
        stop();
        showToast?.(err.message, 'error');
      }
    }, POLL_MS);
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await authFetch(`/api/shoot-plans?client_id=${client.id}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not load shoot plans');
        if (cancelled) return;
        setConnector(data.connector);
        setPlans(data.plans);
        const latest = data.plans[0];
        if (latest && latest.status !== 'failed') setPlan(latest);
        if (inFlight(latest)) poll(latest.id);
      } catch (err) {
        if (cancelled) return;
        showToast?.(err.message, 'error');
        setPlans([]);
      }
    })();
    return () => { cancelled = true; stop(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client.id]);

  const start = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await authFetch('/api/shoot-plans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ client_id: client.id, month, notes }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not start the shoot plan');
      setConnector((c) => ({ ...(c || {}), online: !!data.connector_online }));
      setPlans((ps) => [data.plan, ...(ps || [])]);
      setPlan(data.plan);
      poll(data.plan.id);
    } catch (err) {
      showToast?.(err.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  const setIdea = async (idea, status) => {
    try {
      const res = await authFetch(`/api/shoot-plans/ideas/${idea.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not update the idea');
      setPlan(data.plan);
      setPlans((ps) => (ps || []).map((p) => (p.id === data.plan.id ? data.plan : p)));
    } catch (err) {
      showToast?.(err.message, 'error');
    }
  };

  const facts = plan?.facts;
  const videos = new Map((facts?.videos || []).map((v) => [v.content_id, v]));
  const upcoming = new Map((facts?.upcoming || []).map((u) => [u.content_id, u]));
  const ideas = plan?.ideas || [];
  const shown = ideas.filter((i) => i.status !== 'dismissed');
  const dismissed = ideas.filter((i) => i.status === 'dismissed');

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content glass-premium rl-modal" role="dialog" aria-modal="true" aria-labelledby="sp-title" onClick={(e) => e.stopPropagation()}>
        <div className="rl-head">
          <div className="rl-orb" aria-hidden="true"><span><Spark /></span></div>
          <div className="rl-head-text">
            <h2 id="sp-title" className="rl-title">Shoot plan: {client.name}</h2>
            <p className="rl-sub">What worked last month, what to film next, and which cuts to fix. These are suggestions: nothing is added to the calendar, sent to the client or posted.</p>
          </div>
          <button type="button" className="rl-close" onClick={onClose} aria-label="Close">×</button>
        </div>

        {connector && !connector.online && (
          <div className="rl-notice">The Mac is offline. A plan waits in the queue and starts when it reconnects.</div>
        )}

        <div className="rl-body rl-stack">
          {plans === null && <div className="rl-skeleton" aria-label="Loading"><span style={{ width: '60%' }} /><span style={{ width: '85%' }} /></div>}

          {plans !== null && !plan && (
            <form onSubmit={start} className="rl-form rl-stack">
              {plans[0]?.status === 'failed' && <div className="rl-notice bad" style={{ margin: 0 }}>The last plan failed: {plans[0].error}</div>}
              <div>
                <label className="rl-label" htmlFor="sp-month">Month you're filming in</label>
                <input id="sp-month" type="month" className="form-control" value={month} onChange={(e) => setMonth(e.target.value)} required style={{ maxWidth: '200px' }} />
              </div>
              <div>
                <label className="rl-label" htmlFor="sp-notes">Anything to push or avoid <small>optional</small></label>
                <textarea id="sp-notes" className="form-control" rows="2" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="e.g. Push Invisalign. The doctor is away in the last week." />
              </div>
              <div className="rl-actions">
                <span className="rl-muted">Runs on the Mac between 11:00 and 18:00, or overnight.</span>
                <button type="submit" className="rl-cta" disabled={busy}><Spark />{busy ? 'Starting...' : 'Run'}</button>
              </div>
            </form>
          )}

          {plan && (
            <div className="sp-bar">
              <strong>{monthLabel(plan.month)} shoot</strong>
              {plans?.length > 1 && (
                <select className="form-control" aria-label="Earlier plans" value={plan.id} disabled={inFlight(plan)}
                  onChange={(e) => setPlan(plans.find((p) => p.id === Number(e.target.value)))}>
                  {plans.map((p) => <option key={p.id} value={p.id}>{monthLabel(p.month)}, run {p.created_at.slice(0, 10)}{p.status === 'failed' ? ' (failed)' : ''}</option>)}
                </select>
              )}
              {!inFlight(plan) && <button type="button" className="rl-ghost" onClick={() => setPlan(null)}>New plan</button>}
            </div>
          )}

          {plan?.status === 'failed' && <div className="rl-notice bad" style={{ margin: 0 }}>This plan failed: {plan.error}</div>}

          {inFlight(plan) && (
            <div className="rl-thinking" role="status">
              <div className="rl-thinking-line">
                <span className="rl-dots" aria-hidden="true"><i /><i /><i /></span>
                {plan.status === 'queued' ? 'Waiting for the Mac to pick this up' : 'Reading the videos and planning the shoot'}
              </div>
              <div className="rl-muted" style={{ marginTop: '6px' }}>You can close this. The plan will be here when you come back.</div>
              {plan.log.length > 0 && <div className="rl-terminal">{plan.log.map((l, i) => <div key={i}>{l}</div>)}</div>}
            </div>
          )}

          {plan?.status === 'ready' && plan.result && (
            <>
              {plan.result.summary && <p className="sp-summary">{plan.result.summary}</p>}
              {facts?.data_notes?.map((n, i) => <div key={i} className="rl-notice" style={{ margin: 0 }}>{n}</div>)}

              {(plan.result.worked.length > 0 || plan.result.weak.length > 0) && (
                <section>
                  <div className="rl-label">Last month</div>
                  <div className="rl-grid">
                    <Lessons title="Worked" tone="good" items={plan.result.worked} videos={videos} />
                    <Lessons title="Didn't work" tone="bad" items={plan.result.weak} videos={videos} />
                  </div>
                </section>
              )}

              {plan.result.cuts.length > 0 && (
                <section>
                  <div className="rl-label">Fix these cuts before posting <small>already shot; from the script, not the footage</small></div>
                  <div className="rl-stack" style={{ gap: '10px' }}>
                    {plan.result.cuts.map((c) => {
                      const u = upcoming.get(c.content_id);
                      return u && (
                        <div key={c.content_id} className="rl-panel sp-cut">
                          <div className="sp-date">{dayLabel(u.date)}</div>
                          <div>
                            <strong>{u.title}</strong>
                            {c.problem && <p className="rl-muted">{c.problem}</p>}
                            <p><b>Change:</b> {c.fix}</p>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              <section>
                <div className="rl-label">Film these <small>{shown.length} idea{shown.length === 1 ? '' : 's'}, best first</small></div>
                <div className="rl-stack" style={{ gap: '12px' }}>
                  {shown.map((i) => (
                    <article key={i.id} className={`rl-panel sp-idea${i.status === 'used' ? ' used' : ''}`}>
                      <header>
                        <h3>{i.title}</h3>
                        <span className="rl-muted">{[i.format, i.style, i.date && `post ${dayLabel(i.date)}`, i.day && `for ${i.day.name}`].filter(Boolean).join(' · ')}</span>
                      </header>
                      <p className="sp-hook">"{i.hook}"{i.hook_score != null && <span className="rl-muted" title="hookscore.py, out of 100"> hook score {i.hook_score}</span>}</p>
                      {i.why && <p>{i.why}</p>}
                      {i.based_on?.map((id) => videos.get(id) && <div key={id} className="sp-basis">Based on <strong>{videos.get(id).title}</strong> <Numbers v={videos.get(id)} /></div>)}
                      {i.shoot?.length > 0 && <><b>Filming</b><ul>{i.shoot.map((s, n) => <li key={n}>{s}</li>)}</ul></>}
                      {i.cut && <p><b>Edit:</b> {i.cut}</p>}
                      <footer>
                        {i.status === 'used' && <span className="rl-pill good">Picked</span>}
                        {i.reuse_script ? (
                          <button type="button" className="rl-cta" onClick={() => { setIdea(i, 'used'); onOpenScript(i.reuse_script); }}>Open the approved script ({monthLabel(i.reuse_script.month)})</button>
                        ) : (
                          <button type="button" className="rl-cta" onClick={() => onWriteScript(i, plan.month, () => setIdea(i, 'used'))}><Spark />Write this script</button>
                        )}
                        {i.status === 'open' && <button type="button" className="rl-ghost" onClick={() => setIdea(i, 'dismissed')}>Dismiss</button>}
                      </footer>
                    </article>
                  ))}
                  {shown.length === 0 && <p className="rl-muted">Every idea was dismissed. Start a new plan for more.</p>}
                </div>
              </section>

              {(dismissed.length > 0 || plan.result.dropped.length > 0) && (
                <details className="rl-muted">
                  <summary>Left out ({dismissed.length + plan.result.dropped.length})</summary>
                  {dismissed.map((i) => <div key={i.id} className="sp-left">{i.title}, dismissed <button type="button" className="rl-ghost" onClick={() => setIdea(i, 'open')}>Bring back</button></div>)}
                  {plan.result.dropped.map((d, n) => <div key={n} className="sp-left">{d}</div>)}
                </details>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
