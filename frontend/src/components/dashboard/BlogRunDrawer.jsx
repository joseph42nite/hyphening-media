import React, { useEffect, useState } from 'react';
import { CheckCircle, XCircle, Send, Download, X, ChevronLeft, ChevronRight } from 'lucide-react';
import { openDownload } from '../../api.js';
import { api, muted, label, REC_COLOR, REC_LABEL, STATUS_LABEL, STATUS_COLOR, problemsOf } from './blogMonitorShared.js';

/**
 * The full draft beside the list: problems, the bots' review and the
 * actions on top, then the post. Prev / Next (or ← →) walk the queue across
 * clients so a morning's approvals are one pass. The HTML comes from the
 * server's escaping markdown renderer, never the raw draft.
 */
export default function BlogRunDrawer({ run, position, total, busy, onClose, onPrev, onNext, onApprove, onReject, onSend, onMarkSent, showToast }) {
  const [html, setHtml] = useState('');
  const [before, setBefore] = useState('');
  const [showBefore, setShowBefore] = useState(false);

  useEffect(() => {
    setHtml('');
    setBefore('');
    setShowBefore(false);
    api(`/api/blog-runs/${run.id}/preview`).then(d => { setHtml(d.html); setBefore(d.before_html || ''); }).catch(err => showToast(err.message, 'error'));
  }, [run.id, showToast]);

  useEffect(() => {
    const onKey = (e) => {
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
      if (e.key === 'Escape') onClose();
      if (e.key === 'ArrowRight') onNext?.();
      if (e.key === 'ArrowLeft') onPrev?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, onNext, onPrev]);

  const problems = problemsOf(run);
  const notes = run.evidence?.worker_notes || [];
  const asked = run.evidence?.audience_questions || [];

  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', zIndex: 1000, display: 'flex', justifyContent: 'flex-end' }}>
      <aside onClick={e => e.stopPropagation()} style={{ width: 'min(820px, 100vw)', height: '100%', background: 'var(--bg-primary, #0b0b0f)', borderLeft: '2px solid var(--border-color)', display: 'flex', flexDirection: 'column' }}>
        <header style={{ padding: '14px 18px', borderBottom: '1px solid var(--border-color)', display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'center' }}>
            <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
              <button className="btn btn-secondary" disabled={!onPrev} onClick={onPrev} title="Previous (←)"><ChevronLeft size={14} /></button>
              <span style={muted}>{position} of {total}</span>
              <button className="btn btn-secondary" disabled={!onNext} onClick={onNext} title="Next (→)"><ChevronRight size={14} /></button>
            </div>
            <button className="btn btn-secondary" onClick={onClose} title="Close (Esc)"><X size={14} /></button>
          </div>
          <div>
            <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
              <span style={{ ...label, color: STATUS_COLOR[run.status] }}>{STATUS_LABEL[run.status]}</span>
              <span style={{ ...muted, fontWeight: 700 }}>{run.client_name}</span>
              {run.quality_score != null && (
                <span style={{ fontSize: '0.75rem', fontWeight: 700, color: run.passes_bar ? '#4ade80' : '#f87171' }}>{run.quality_score}/{run.quality_bar}</span>
              )}
            </div>
            <div style={{ fontWeight: 800, fontSize: '1.05rem', marginTop: '4px' }}>{run.title}</div>
            <div style={muted}>{run.meta_title} · {run.meta_description}</div>
            {run.refresh && (
              <div style={{ fontSize: '0.82rem', marginTop: '6px', color: '#a5b4fc' }}>
                Refresh of <a href={run.refresh_url} target="_blank" rel="noopener noreferrer">the live post</a>. {run.refresh.by_hand ? 'This site does not let us change it: after you approve, paste the new text in by hand.' : 'Approve replaces its text. The address and cover stay.'}
              </div>
            )}
          </div>
          {run.status === 'ready' && (
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button className="btn btn-primary" disabled={busy === `a${run.id}`} onClick={() => onApprove(run)}><CheckCircle size={14} /> Approve</button>
              <button className="btn btn-secondary" disabled={busy === `r${run.id}`} onClick={() => onReject(run)}><XCircle size={14} /> Reject</button>
              <button className="btn btn-secondary" disabled={busy === `c${run.id}`} onClick={() => onSend(run)}><Send size={14} /> Send to client</button>
              {['handoff', 'repo_file', 'cms_api'].includes(run.publish_target) && (
                <button type="button" className="btn btn-secondary" onClick={() => openDownload(`/api/blog-runs/${run.id}/download`)} title="Download HTML"><Download size={14} /></button>
              )}
            </div>
          )}
          {run.status === 'approved' && (run.publish_target === 'handoff' || run.refresh?.by_hand) && (
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
              <button type="button" className="btn btn-secondary" onClick={() => openDownload(`/api/blog-runs/${run.id}/download`)}><Download size={14} /> Download</button>
              {onMarkSent && <button className="btn btn-primary" disabled={busy === `m${run.id}`} onClick={() => onMarkSent(run)}><CheckCircle size={14} /> {run.refresh ? 'Mark done' : 'Mark sent'}</button>}
              {!run.refresh && <span style={muted}>Marked sent by itself once /{run.slug} shows in the client's sitemap.</span>}
            </div>
          )}
        </header>

        <div style={{ overflowY: 'auto', padding: '16px 18px', flex: 1 }}>
          {run.agent_recommendation && (
            <div style={{ fontSize: '0.85rem', marginBottom: '12px', padding: '8px 10px', borderRadius: '8px', background: 'rgba(255,255,255,0.04)' }}>
              <strong style={{ color: REC_COLOR[run.agent_recommendation] }}>
                {run.agent_reviewed_by || 'Bot'} recommends: {REC_LABEL[run.agent_recommendation]}
              </strong>{' '}
              <span style={{ color: 'var(--text-muted)' }}>{run.agent_review}</span>
            </div>
          )}
          {problems.length > 0 && (
            <div style={{ marginBottom: '12px' }}>
              <div style={{ ...label, color: '#fca5a5' }}>Problems ({problems.length})</div>
              <ul style={{ margin: '4px 0 0', paddingLeft: '18px', fontSize: '0.8rem', color: '#fca5a5' }}>
                {problems.map((b, i) => <li key={i}>{b}</li>)}
              </ul>
            </div>
          )}
          {notes.length > 0 && (
            <details style={{ marginBottom: '12px' }}>
              <summary style={muted}>Worker notes ({notes.length})</summary>
              <ul style={{ margin: '4px 0 0', paddingLeft: '18px', fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                {notes.map((b, i) => <li key={i}>{b}</li>)}
              </ul>
            </details>
          )}
          {asked.length > 0 && (
            <details style={{ marginBottom: '12px' }}>
              <summary style={muted}>What people ask ({asked.length})</summary>
              <ul style={{ margin: '4px 0 0', paddingLeft: '18px', fontSize: '0.8rem' }}>
                {asked.map((q, i) => (
                  <li key={i}>
                    {q.question}{' '}
                    {(q.urls || []).filter(u => /^https?:\/\//.test(u)).map(u => (
                      <a key={u} href={u} target="_blank" rel="noopener noreferrer" style={{ ...muted, marginRight: '8px' }}>{new URL(u).hostname.replace(/^www\./, '')}</a>
                    ))}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {/^\/blog-covers\//.test(run.cover_image_url || '') ? (
            <img src={run.cover_image_url} alt={run.cover_alt || ''} style={{ width: '100%', borderRadius: '8px', margin: '4px 0 12px' }} />
          ) : !run.refresh && ['ready', 'client_review'].includes(run.status) && (
            <p style={{ ...muted, margin: '4px 0 12px' }}>No cover yet. Antigravity draws it overnight; the post can be approved once it is attached.</p>
          )}
          {run.audio_url && <audio controls src={run.audio_url} style={{ width: '100%', marginBottom: '12px' }} />}
          {before && (
            <div role="group" aria-label="Version" style={{ display: 'flex', gap: '6px', marginBottom: '12px' }}>
              <button className={`btn ${showBefore ? 'btn-secondary' : 'btn-primary'}`} aria-pressed={!showBefore} onClick={() => setShowBefore(false)}>After</button>
              <button className={`btn ${showBefore ? 'btn-primary' : 'btn-secondary'}`} aria-pressed={showBefore} onClick={() => setShowBefore(true)}>Before</button>
            </div>
          )}
          {html ? <div className="blog-preview" dangerouslySetInnerHTML={{ __html: showBefore ? before : html }} /> : <p style={muted}>Loading the draft…</p>}
          {run.evidence?.serp_urls?.length > 0 && (
            <details style={{ marginTop: '16px' }}>
              <summary style={muted}>Evidence</summary>
              <pre style={{ whiteSpace: 'pre-wrap', fontSize: '0.75rem' }}>{JSON.stringify(run.evidence, null, 2)}</pre>
            </details>
          )}
        </div>
      </aside>
    </div>
  );
}
