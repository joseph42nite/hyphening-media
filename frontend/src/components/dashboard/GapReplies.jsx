import React, { useState, useEffect } from 'react';
import { MessageCircle, Copy, Check, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { api, muted } from './blogMonitorShared.js';
import { TONE, btn, pill, when } from './outboundUi.jsx';

/**
 * Replies to the posts behind one gap: the post itself, a drafted answer to
 * edit, and "Copy and open post". A person posts it; nothing is posted for them.
 * Server side: src/services/gapReplies.js.
 */
const STATE = {
  queued: ['Waiting for the Mac', TONE.info], drafting: ['Writing…', TONE.info], draft: ['Draft ready', TONE.warn],
  needs_post: ['Paste the post', TONE.warn], failed: ['No draft', TONE.bad], posted: ['Posted', TONE.ok],
};
const host = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return 'link'; } };
// These refuse robots, so the post is always pasted in.
const mustPaste = (u) => /(^|\.)(quora|reddit)\.com$/.test(host(u));
const small = { fontSize: '0.85rem', marginTop: '6px' };
const actions = { display: 'flex', gap: '6px', flexWrap: 'wrap', marginTop: '8px' };
const field = { width: '100%', fontSize: '0.85rem' };
const Out = ({ url, children }) => <a href={url} target="_blank" rel="noopener noreferrer">{children || host(url)}</a>;

/** The post pasted by hand, and its link when it is a new one. */
function PasteForm({ withUrl, busy, onSend, onClose }) {
  const [url, setUrl] = useState('');
  const [text, setText] = useState('');
  const needsText = !withUrl || mustPaste(url.trim());
  return (
    <form onSubmit={e => { e.preventDefault(); onSend(withUrl ? url.trim() : null, text); }} style={{ marginTop: '8px' }}>
      {withUrl && <input className="form-control" style={{ ...field, marginBottom: '6px' }} type="url" required placeholder="Link to the post (https://…)" aria-label="Link to the post" value={url} onChange={e => setUrl(e.target.value)} />}
      <textarea className="form-control" style={field} rows={4} maxLength={6000} required={needsText} aria-label="Text of the post"
        placeholder={withUrl ? 'Text of the post (needed for Quora and Reddit, optional elsewhere)' : 'Open the post, copy its text and paste it here'} value={text} onChange={e => setText(e.target.value)} />
      <div style={actions}>
        <button className="btn btn-primary" style={btn} disabled={busy}><MessageCircle size={13} /> Draft a reply</button>
        <button type="button" className="btn btn-secondary" style={btn} onClick={onClose}>Close</button>
      </div>
    </form>
  );
}

function Post({ url, reply: r, base, busy, canDraft, act, onAsk }) {
  const [body, setBody] = useState(r?.body || '');
  const [open, setOpen] = useState(null); // 'paste' | 'posted'
  const [postedUrl, setPostedUrl] = useState('');
  const saved = r?.body || '';
  useEffect(() => { setBody(saved); }, [saved]);

  const dirty = body.trim() !== saved.trim();
  const patch = (data) => api(`${base}/gap-replies/${r.id}`, { method: 'PATCH', body: JSON.stringify(data) });
  const save = () => act(`r${r.id}`, () => patch({ body }), 'Saved');
  const copy = () => act(`r${r.id}`, async () => {
    const { reply } = dirty ? await patch({ body }) : { reply: r };
    if (!reply.can_post) throw new Error(reply.checks.find(c => c.stop)?.text || 'Fix the reply first');
    await navigator.clipboard.writeText(reply.body);
    window.open(url, '_blank', 'noopener');
    setOpen('posted');
  }, 'Reply copied. Paste it into the post.');
  const markPosted = (e) => {
    e.preventDefault();
    act(`r${r.id}`, async () => { await patch({ posted: true, posted_url: postedUrl.trim() || null }); setOpen(null); }, 'Marked as posted');
  };
  const ask = (_url, text) => onAsk(url, text).then(ok => ok && setOpen(null));
  const again = () => {
    if (dirty && !window.confirm('Your unsaved changes to this reply will be replaced. Draft it again?')) return;
    onAsk(url, null);
  };
  const [label, color] = STATE[r?.status] || [];

  return (
    <div style={{ border: '1px solid var(--border-color)', borderRadius: '8px', padding: '12px', marginTop: '8px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
        <span style={{ fontSize: '0.85rem', minWidth: 0, overflowWrap: 'anywhere' }}><Out url={url}>{r?.post_title || url}</Out> <span style={muted}>{host(url)}{r?.post_date ? `, ${r.post_date}` : ''}</span></span>
        {label && <span style={pill(color)}>{label}</span>}
      </div>
      {(r?.post_excerpt || r?.pasted_text) && (
        <blockquote style={{ ...small, margin: '8px 0 0', padding: '0 0 0 10px', borderLeft: '3px solid var(--border-color)', whiteSpace: 'pre-line', maxHeight: '180px', overflowY: 'auto' }}>{r.post_excerpt || r.pasted_text}</blockquote>
      )}
      {r?.note && r.status !== 'needs_post' && <div style={small}><strong>Check:</strong> {r.note}</div>}
      {r?.status === 'needs_post' && <div style={small}>We couldn't read this post. Open it, copy its text and paste it below.</div>}

      {r?.status === 'draft' && (
        <>
          <textarea className="form-control" style={{ ...field, marginTop: '8px' }} rows={8} maxLength={5000} aria-label="Reply" value={body} onChange={e => setBody(e.target.value)} />
          {r.checks.map(c => <div key={c.text} style={{ ...small, color: c.stop ? TONE.bad : TONE.warn }}>{c.text}</div>)}
          <div style={actions}>
            <button className="btn btn-primary" style={btn} disabled={busy || !body.trim() || (!dirty && !r.can_post)} onClick={copy}><Copy size={13} /> Copy and open post</button>
            {dirty && <button className="btn btn-secondary" style={btn} disabled={busy || !body.trim()} onClick={save}>Save</button>}
            {!dirty && <button className="btn btn-secondary" style={btn} disabled={busy || !r.can_post} onClick={() => setOpen(open === 'posted' ? null : 'posted')}><Check size={13} /> I posted it</button>}
          </div>
          {open === 'posted' && !dirty && (
            <form onSubmit={markPosted} style={{ ...actions, alignItems: 'center' }}>
              <input className="form-control" style={{ ...field, flex: '1 1 220px', width: 'auto' }} type="url" placeholder="Link to your reply (optional)" aria-label="Link to your reply" value={postedUrl} onChange={e => setPostedUrl(e.target.value)} />
              <button className="btn btn-primary" style={btn} disabled={busy}>Mark as posted</button>
            </form>
          )}
        </>
      )}
      {r?.status === 'posted' && (
        <>
          <div style={{ ...small, whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>{r.body}</div>
          <div style={{ ...muted, marginTop: '6px' }}>Posted {when(r.posted_at)} by {r.posted_by}{r.posted_url && <>, <Out url={r.posted_url}>see the reply</Out></>}</div>
        </>
      )}

      {open === 'paste' ? <PasteForm busy={busy} onSend={ask} onClose={() => setOpen(null)} /> : (
        <div style={actions}>
          {canDraft && !r && !mustPaste(url) && <button className="btn btn-secondary" style={btn} disabled={busy} onClick={() => onAsk(url, null)}><MessageCircle size={13} /> Draft a reply</button>}
          {canDraft && ['draft', 'failed'].includes(r?.status) && <button className="btn btn-secondary" style={btn} disabled={busy} onClick={again}><RotateCcw size={13} /> Draft again</button>}
          {canDraft && (!r || ['draft', 'failed', 'needs_post'].includes(r.status)) && <button className={`btn ${r?.status === 'needs_post' ? 'btn-primary' : 'btn-secondary'}`} style={btn} disabled={busy} onClick={() => setOpen('paste')}>{!r && mustPaste(url) ? 'Paste the post to draft a reply' : 'Paste the post'}</button>}
          {r && !['drafting', 'posted'].includes(r.status) && <button className="btn btn-secondary" style={btn} disabled={busy} onClick={() => act(`r${r.id}`, () => api(`${base}/gap-replies/${r.id}`, { method: 'DELETE' }), 'Reply removed')}><Trash2 size={13} /> Remove</button>}
          {r?.status === 'posted' && <button className="btn btn-secondary" style={btn} disabled={busy} onClick={() => act(`r${r.id}`, () => patch({ posted: false }), 'Back to draft')}><RotateCcw size={13} /> Not posted</button>}
        </div>
      )}
    </div>
  );
}

export default function GapReplies({ gap, replies, setup, base, busy, act }) {
  const [adding, setAdding] = useState(false);
  const canDraft = !setup.unavailable && !setup.missing.length;
  const byUrl = new Map(replies.map(r => [r.url, r]));
  const urls = [...new Set([...gap.urls, ...byUrl.keys()])];
  const ask = (url, text) => act(`g${gap.id}`, () => api(`${base}/gaps/${gap.id}/replies`, { method: 'POST', body: JSON.stringify({ url, post_text: text || undefined }) }),
    (d) => (d.starts === 'now' ? 'The Mac is drafting it now, a few minutes' : 'Queued: it starts when the Mac connects'));
  const count = (s) => replies.filter(r => r.status === s).length;
  const tally = [[count('draft'), 'to post'], [count('needs_post'), 'to paste'], [count('posted'), 'posted']].filter(([n]) => n).map(([n, t]) => `${n} ${t}`).join(', ');
  return (
    <details style={{ flex: '1 1 100%', minWidth: 0 }}>
      <summary style={{ cursor: 'pointer', fontSize: '0.85rem', fontWeight: 600 }}>Reply where it was asked{tally ? ` (${tally})` : ''}</summary>
      {urls.map(u => <Post key={u} url={u} reply={byUrl.get(u)} base={base} busy={busy} canDraft={canDraft} act={act} onAsk={ask} />)}
      {canDraft && (adding
        ? <PasteForm withUrl busy={busy} onSend={(u, t) => ask(u, t).then(ok => ok && setAdding(false))} onClose={() => setAdding(false)} />
        : <button className="btn btn-secondary" style={{ ...btn, marginTop: '8px' }} onClick={() => setAdding(true)}><Plus size={13} /> Add a post you found</button>)}
    </details>
  );
}
