import React, { useEffect, useId, useRef, useState } from 'react';
import { authFetch } from '../../api.js';
import './ReelLabModal.css';

/**
 * Reel Lab: viral reels in, five scored hooks and a script out.
 * The writing happens on the Mac (scripts/ig_worker.mjs); this queues the
 * run, shows its progress, and saves the chosen hook as a Draft script (or,
 * for "Improve hooks", back into the script it came from). Nothing is posted.
 */

const EMPTY_REF = { url: '', notes: '' };
const POLL_MS = 4000;

const tone = (v) => (['STRONG', 'PASS', 'READY'].includes(v) ? 'good' : ['WEAK', 'FLAGGED', 'FAIL'].includes(v) ? 'bad' : 'warn');
const ringColor = { good: '#4ade80', warn: '#facc15', bad: '#f87171' };
// What the worker runs each mode with (scripts/ig_worker.mjs); the finished
// run's footer shows the model it actually used.
const MODEL_LABEL = { improve: 'Opus 5.5', new: 'Sonnet 5.5' };
const fmt = (s) => {
  const t = Math.max(0, Number(s) || 0);
  return `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
};

/** The AI mark: a four-point spark, drawn rather than an emoji. */
export function Spark(props) {
  const id = `rl-spark-${useId().replace(/:/g, '')}`;
  return (
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true" {...props}>
      <path d="M12 2c.6 4.7 2.6 7.4 8 8.6v.8c-5.4 1.2-7.4 3.9-8 8.6h-.8c-.6-4.7-2.6-7.4-8-8.6v-.8c5.4-1.2 7.4-3.9 8-8.6H12Z" fill={`url(#${id})`} />
      <defs>
        <linearGradient id={id} x1="3" y1="3" x2="21" y2="21" gradientUnits="userSpaceOnUse">
          <stop stopColor="#f472b6" /><stop offset="0.5" stopColor="#a78bfa" /><stop offset="1" stopColor="#7dd3fc" />
        </linearGradient>
      </defs>
    </svg>
  );
}

/** A hook's score as a ring, coloured by its verdict. */
function ScoreRing({ score, verdict }) {
  const r = 19;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, Number(score) || 0)) / 100;
  return (
    <div className="rl-ring" title={`Hook score ${score ?? '?'} (${verdict})`}>
      <svg viewBox="0 0 46 46">
        <circle cx="23" cy="23" r={r} stroke="rgba(255,255,255,0.08)" strokeWidth="4" fill="none" />
        <circle cx="23" cy="23" r={r} stroke={ringColor[tone(verdict)]} strokeWidth="4" fill="none" strokeLinecap="round"
          strokeDasharray={c} strokeDashoffset={c * (1 - pct)} />
      </svg>
      <b>{score ?? '?'}</b>
    </div>
  );
}

// `initial` { topic, notes, onStarted }: a shoot plan idea to write, which fills the form in.
export default function ReelLabModal({ client, month, script = null, initial = null, onClose, onSaved, showToast }) {
  const mode = script ? 'improve' : 'new';
  const [view, setView] = useState('loading'); // loading | form | run
  const [refs, setRefs] = useState([{ ...EMPTY_REF }]);
  const [topic, setTopic] = useState(initial?.topic || '');
  const [notes, setNotes] = useState(initial?.notes || '');
  const [submitting, setSubmitting] = useState(false);
  const [run, setRun] = useState(null);
  const [connector, setConnector] = useState(null);
  const [earlier, setEarlier] = useState([]);
  const [hookIndex, setHookIndex] = useState(0);
  const [title, setTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const pollRef = useRef(null);

  const stopPolling = () => { if (pollRef.current) clearInterval(pollRef.current); pollRef.current = null; };

  const showRun = (r) => {
    setRun(r);
    setView('run');
    if (r?.result) {
      setHookIndex(0);
      setTitle(mode === 'improve' ? (script?.title || r.result.title) : r.result.title);
    }
  };

  const poll = (id) => {
    stopPolling();
    pollRef.current = setInterval(async () => {
      try {
        const res = await authFetch(`/api/reel-lab/${id}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not load the run');
        setConnector(data.connector);
        if (!['queued', 'running'].includes(data.run.status)) {
          stopPolling();
          showRun(data.run);
        } else {
          setRun(data.run);
        }
      } catch (err) {
        stopPolling();
        showToast?.(err.message, 'error');
      }
    }, POLL_MS);
  };

  // On open, pick up a run already in flight (or waiting to be saved) for this client.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await authFetch(`/api/reel-lab?client_id=${client.id}&limit=8`);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Could not load Reel Lab');
        if (cancelled) return;
        setConnector(data.connector);
        const mine = (data.runs || []).filter((r) => (mode === 'improve' ? r.script_id === script.id : r.mode === 'new'));
        setEarlier(mine);
        // With an idea to write, an old unsaved result waits under "Earlier runs" instead of taking over.
        const open = mine.find((r) => (initial ? ['queued', 'running'] : ['queued', 'running', 'ready']).includes(r.status));
        if (open) {
          showRun(open);
          if (['queued', 'running'].includes(open.status)) poll(open.id);
        } else {
          setView('form');
        }
      } catch (err) {
        showToast?.(err.message, 'error');
        setView('form');
      }
    })();
    return () => { cancelled = true; stopPolling(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client.id, script?.id]);

  const queue = async (body) => {
    setSubmitting(true);
    try {
      const res = await authFetch('/api/reel-lab', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not start Reel Lab');
      if (!data.connector_online) showToast?.('The Mac is offline. The run will start when it reconnects.', 'info');
      setConnector((c) => ({ ...(c || {}), online: !!data.connector_online }));
      initial?.onStarted?.();
      showRun(data.run);
      poll(data.run.id);
    } catch (err) {
      showToast?.(err.message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const start = (e) => {
    e.preventDefault();
    queue({
      client_id: client.id, mode, script_id: script?.id || null, month,
      topic, notes, references: refs.filter((r) => r.url.trim() || r.notes.trim()),
    });
  };

  // Same script, same idea: the worker gets this run's hooks and why they scored low.
  const improveAgain = () => queue({ client_id: client.id, previous_run_id: run.id });

  const save = async () => {
    setSaving(true);
    try {
      const res = await authFetch(`/api/reel-lab/${run.id}/save`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ hook_index: hookIndex, title, month: run.month }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Could not save');
      showToast?.(mode === 'improve' ? 'Script updated with the new hook' : 'Saved as a Draft script', 'success');
      onSaved?.(data.script_id);
      onClose();
    } catch (err) {
      showToast?.(err.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const retry = () => {
    if (run) {
      setRefs(run.references?.length ? run.references.map((r) => ({ url: r.url || '', notes: r.notes || '' })) : [{ ...EMPTY_REF }]);
      setTopic(run.topic || '');
      setNotes(run.notes || '');
    }
    setRun(null);
    setView('form');
  };

  const setRef = (i, field, value) => setRefs(refs.map((r, j) => (j === i ? { ...r, [field]: value } : r)));

  const heading = mode === 'improve' ? `Improve hooks: ${script.title}` : `Reel Lab: ${client.name}`;
  const result = run?.result;
  const noneStrong = !!result?.hooks?.length && !result.hooks.some((h) => h.verdict === 'STRONG');
  const hook = result?.hooks?.[hookIndex];
  const writer = mode === 'improve' ? 'AI hook writer' : 'AI reel writer';

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content glass-premium rl-modal" role="dialog" aria-modal="true" aria-labelledby="rl-title"
        onClick={(e) => e.stopPropagation()}>
        <div className="rl-head">
          <div className="rl-orb" aria-hidden="true"><span><Spark /></span></div>
          <div className="rl-head-text">
            <h2 id="rl-title" className="rl-title">{heading}</h2>
            <div className="rl-chip"><i />{writer} · {MODEL_LABEL[mode]}</div>
            <p className="rl-sub">
              {mode === 'improve'
                ? 'Five new hooks for this script, scored, with the body tightened to fit. Saving replaces the script text.'
                : 'Paste the viral reels you found. You get five scored hooks, a timed script, on-screen text and a checked caption. Saving makes a Draft script the client cannot see yet.'}
            </p>
          </div>
          <button type="button" className="rl-close" onClick={onClose} aria-label="Close">×</button>
        </div>

        {connector && !connector.online && (
          <div className="rl-notice">The Mac connector is offline. Runs wait in the queue and start when it reconnects.</div>
        )}

        <div className="rl-body">
          {view === 'loading' && (
            <div className="rl-skeleton" aria-label="Loading"><span style={{ width: '60%' }} /><span style={{ width: '85%' }} /><span style={{ width: '40%' }} /></div>
          )}

          {view === 'form' && (
            <form onSubmit={start} className="rl-form rl-stack">
              {mode === 'new' && (
                <div>
                  <div className="rl-label">Viral reels <small>up to 3</small></div>
                  <p className="rl-muted" style={{ marginTop: 0 }}>
                    The AI can't watch videos, so tell it what happens: the hook line, what's on screen, how it pays off.
                    A pasted caption or transcript is even better.
                  </p>
                  <div className="rl-stack" style={{ gap: '10px' }}>
                    {refs.map((r, i) => (
                      <div key={i} className="rl-panel">
                        <div style={{ display: 'flex', gap: '8px', marginBottom: '8px' }}>
                          <input type="url" className="form-control" placeholder="https://www.instagram.com/reel/..." value={r.url}
                            onChange={(e) => setRef(i, 'url', e.target.value)} style={{ flexGrow: 1, minWidth: 0 }} aria-label={`Reel ${i + 1} link`} />
                          {refs.length > 1 && (
                            <button type="button" className="rl-ghost" onClick={() => setRefs(refs.filter((_, j) => j !== i))}>Remove</button>
                          )}
                        </div>
                        <textarea className="form-control" rows="3" value={r.notes} onChange={(e) => setRef(i, 'notes', e.target.value)}
                          aria-label={`What happens in reel ${i + 1}`}
                          placeholder={'Opens on: "Nobody tells you your first IVF cycle..."\nOn screen: big number 35, doctor walking\nPays off with: one test to ask for'} />
                      </div>
                    ))}
                  </div>
                  {refs.length < 3 && (
                    <button type="button" className="rl-ghost" onClick={() => setRefs([...refs, { ...EMPTY_REF }])} style={{ marginTop: '10px' }}>
                      + Another reel
                    </button>
                  )}
                </div>
              )}
              <div>
                <label className="rl-label" htmlFor="rl-topic">Topic <small>{mode === 'new' ? 'optional if you described a reel' : 'optional'}</small></label>
                <input id="rl-topic" type="text" className="form-control" value={topic} onChange={(e) => setTopic(e.target.value)}
                  placeholder="e.g. Why IVF odds change after 35" />
              </div>
              <div>
                <label className="rl-label" htmlFor="rl-notes">Notes for the AI <small>optional</small></label>
                <textarea id="rl-notes" className="form-control" rows="2" value={notes} onChange={(e) => setNotes(e.target.value)}
                  placeholder="Facts it can use, who is on camera, what to avoid" />
              </div>
              <div className="rl-actions">
                <span className="rl-muted">Takes about 2 to 4 minutes. Goes into {month}.</span>
                <button type="submit" className="rl-cta" disabled={submitting}>
                  <Spark />{submitting ? 'Sending to the AI...' : mode === 'improve' ? 'Write new hooks' : 'Write hooks and script'}
                </button>
              </div>
              {earlier.length > 0 && (
                <div>
                  <div className="rl-label">Earlier runs</div>
                  <div className="rl-history">
                    {earlier.slice(0, 5).map((r) => (
                      <button key={r.id} type="button" onClick={() => showRun(r)}>
                        #{r.id} · {r.status} · {r.result?.title || r.topic || r.references?.[0]?.url || 'run'} · {r.created_at?.slice(0, 16)}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </form>
          )}

          {view === 'run' && run && ['queued', 'running'].includes(run.status) && (
            <div className="rl-thinking" role="status">
              <div className="rl-thinking-line">
                <span className="rl-dots" aria-hidden="true"><i /><i /><i /></span>
                {run.status === 'queued'
                  ? 'Waiting for the Mac to pick this up'
                  : `${MODEL_LABEL[mode].split(' ')[0]} is writing ${mode === 'improve' ? 'new hooks' : 'your reel'}`}
              </div>
              <div className="rl-muted" style={{ marginTop: '6px' }}>Run #{run.id}. You can close this; the result waits here when you come back.</div>
              <div className="rl-skeleton"><span style={{ width: '72%' }} /><span style={{ width: '90%' }} /><span style={{ width: '55%' }} /></div>
              <div className="rl-terminal">
                {(run.log || []).length ? run.log.map((l, i) => <div key={i}>{l}</div>) : <div>No progress yet.</div>}
              </div>
            </div>
          )}

          {view === 'run' && run?.status === 'failed' && (
            <div className="rl-stack" style={{ gap: '12px' }}>
              <div className="rl-notice bad" style={{ margin: 0 }}>Run #{run.id} failed: {run.error}</div>
              <div><button type="button" className="rl-cta" onClick={retry}><Spark />Try again</button></div>
            </div>
          )}

          {view === 'run' && run?.status === 'saved' && (
            <div className="rl-stack" style={{ gap: '12px' }}>
              <p style={{ margin: 0 }}>Run #{run.id} was already saved {mode === 'improve' ? 'into this script' : `as script #${run.saved_script_id}`}.</p>
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                {mode === 'improve' && (
                  <button type="button" className="rl-cta" disabled={submitting} onClick={improveAgain}><Spark />{submitting ? 'Sending to the AI...' : 'Improve these hooks again'}</button>
                )}
                <button type="button" className={mode === 'improve' ? 'rl-ghost' : 'rl-cta'} onClick={retry}>{mode === 'improve' ? 'Write another' : <><Spark />Write another</>}</button>
              </div>
            </div>
          )}

          {view === 'run' && run?.status === 'ready' && result && hook && (
            <div className="rl-stack">
              {(result.angle || result.reference_lessons?.length > 0) && (
                <div className="rl-panel">
                  {result.angle && <div><strong>The idea:</strong> {result.angle}</div>}
                  {result.reference_lessons?.map((l, i) => <div key={i} className="rl-muted" style={{ marginTop: '6px' }}>Why reel {i + 1} worked: {l}</div>)}
                </div>
              )}

              <div>
                <div className="rl-label">Pick a hook <small>scored by hookscore.py, best first</small></div>
                <div className="rl-hooks" role="radiogroup" aria-label="Hooks">
                  {result.hooks.map((h, i) => (
                    <label key={i} className={`rl-hook${i === hookIndex ? ' on' : ''}`}>
                      <input type="radio" name="hook" checked={i === hookIndex} onChange={() => setHookIndex(i)} />
                      <ScoreRing score={h.score} verdict={h.verdict} />
                      <div className="rl-hook-main">
                        <div className="rl-hook-meta">
                          <span className={`rl-pill ${tone(h.verdict)}`}>{h.verdict}</span>
                          <span>{h.formula_id ? `#${h.formula_id} ` : ''}{h.formula_name}</span>
                          {h.weakest && <span title={h.checks?.[h.weakest]?.detail || undefined}>· weakest: {h.weakest}{h.checks?.[h.weakest]?.score != null ? ` (${Math.round(h.checks[h.weakest].score)})` : ''}</span>}
                          {h.total_seconds != null && <span>· {Math.round(h.total_seconds)} s</span>}
                        </div>
                        <div className="rl-hook-line">"{h.spoken}"</div>
                        {h.on_screen && <div className="rl-muted" style={{ marginTop: '4px' }}>On screen: {h.on_screen}</div>}
                        {h.why && <div className="rl-muted" style={{ marginTop: '4px' }}>{h.why}</div>}
                        {h.weakest && h.checks?.[h.weakest]?.detail && h.verdict !== 'STRONG' && (
                          <div className="rl-muted" style={{ marginTop: '4px' }}>Weakest: {h.checks[h.weakest].detail}</div>
                        )}
                        {h.flags?.map((f, j) => <div key={j} className="rl-flag">⚠ {f}</div>)}
                      </div>
                    </label>
                  ))}
                </div>
              </div>

              <div>
                <div className="rl-label">Beat sheet with this hook <small>beats.py</small></div>
                <div className="rl-panel rl-table">
                  <table>
                    <tbody>
                      {(hook.beats?.length ? hook.beats : [hook.spoken, ...result.body].map((text) => ({ text }))).map((b, i) => {
                        const cards = result.on_screen.filter((c) => c.line === i);
                        return (
                          <tr key={i}>
                            <td className="t">{b.start != null ? fmt(b.start) : ''}</td>
                            <td className="d">{b.dur ? `${b.dur.toFixed(1)}s` : ''} {b.label}</td>
                            <td className="x">
                              {b.text}
                              {cards.length > 0 && <div>{cards.map((c, j) => <span key={j} className="rl-card-text">ON SCREEN: {c.text}</span>)}</div>}
                              {b.flags?.map((f, j) => <div key={j} className="rl-flag">⚠ {f}</div>)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {hook.beat_notes?.map((n, i) => <div key={i} className="rl-muted" style={{ marginTop: '6px' }}>• {n}</div>)}
              </div>

              {result.caption?.text && (
                <div>
                  <div className="rl-label">Caption <small>caption.py</small></div>
                  <div className="rl-grid">
                    <div>
                      <div className="rl-muted">What the feed shows before "more":</div>
                      <div className="rl-panel" style={{ whiteSpace: 'pre-wrap', marginTop: '4px', overflowWrap: 'anywhere' }}>
                        {result.caption.visible || result.caption.text.slice(0, 125)}{result.caption.truncated && <span className="rl-muted"> ... more</span>}
                      </div>
                      <details style={{ marginTop: '8px' }}>
                        <summary className="rl-muted" style={{ cursor: 'pointer' }}>Full caption</summary>
                        <div className="rl-panel" style={{ whiteSpace: 'pre-wrap', marginTop: '4px', overflowWrap: 'anywhere' }}>{result.caption.text}</div>
                      </details>
                    </div>
                    <div>
                      {result.caption.checks.map((c, i) => (
                        <div key={i} className="rl-check">
                          <span className={`rl-pill ${tone(c.status)}`}>{c.status}</span>
                          <span><strong>{c.check}</strong> {c.detail}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {result.human && (
                <div>
                  <div className="rl-label">Human score <small>detect.py, after humanize.py</small></div>
                  <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
                    <ScoreRing score={result.human.score} verdict={result.human.verdict} />
                    <span className={`rl-pill ${tone(result.human.verdict)}`}>{result.human.verdict}</span>
                    {Object.entries(result.human.checks || {}).map(([k, v]) => (
                      <span key={k} className="rl-muted" title={v.detail}>{k} {Math.round(v.score)}</span>
                    ))}
                  </div>
                  {result.human.cleaned?.length > 0 && <div className="rl-muted" style={{ marginTop: '6px' }}>Cleaned automatically: {result.human.cleaned.join('; ')}</div>}
                </div>
              )}

              {result.placeholders?.length > 0 && (
                <div className="rl-notice" style={{ margin: 0 }}>Fill these before sending to the client: {result.placeholders.join(', ')}</div>
              )}
              {result.notes?.map((n, i) => <div key={i} className="rl-muted">• {n}</div>)}

              {!noneStrong ? null : (
                <div className="rl-notice" style={{ margin: 0, display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between' }}>
                  <span>No hook here is STRONG yet (70+). Run it again and the AI rewrites them, fixing what each one scored weakest on.</span>
                  <button type="button" className="rl-cta" disabled={submitting} onClick={improveAgain}><Spark />{submitting ? 'Sending to the AI...' : 'Improve these hooks again'}</button>
                </div>
              )}

              <div className="rl-savebar">
                {mode === 'new' && (
                  <div className="form-group">
                    <label className="rl-label" htmlFor="rl-script-title">Script title</label>
                    <input id="rl-script-title" type="text" className="form-control" value={title} onChange={(e) => setTitle(e.target.value)} />
                  </div>
                )}
                <div className="rl-savebar-buttons">
                  <button type="button" className="rl-ghost" onClick={retry}>New run</button>
                  {!noneStrong && (
                    <button type="button" className="rl-ghost" disabled={submitting} onClick={improveAgain}>Improve these hooks again</button>
                  )}
                  <button type="button" className="rl-cta" disabled={saving} onClick={save}>
                    {saving ? 'Saving...' : mode === 'improve' ? 'Apply this hook to the script' : `Save as Draft (${run.month})`}
                  </button>
                </div>
              </div>
              <div className="rl-muted">Run #{run.id}{run.previous_run_id ? ` (improves run #${run.previous_run_id})` : ''} · {run.model} · nothing is posted to Instagram.</div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
