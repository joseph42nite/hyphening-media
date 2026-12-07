import React, { useState, useEffect, useCallback } from 'react';
import { CheckCircle, MessageSquare } from 'lucide-react';
import { API_BASE } from '../api.js';

/**
 * "Quotes to approve" in the client portal: expert answers to journalists and
 * pitches to writers, written in the client's name. Hyphening has approved
 * each one; the client reads it, can reword it, and approves it or asks for
 * changes. Nothing is sent until they approve. Renders nothing when empty.
 * Server side: /api/portal/:token/outreach-reviews (src/services/outreach.js).
 */
const KIND = { quote_request: 'Answer to a journalist', article_pitch: 'Note to a writer' };

export default function PortalOutreachReviews({ token, showToast }) {
  const [items, setItems] = useState([]);
  const [open, setOpen] = useState(null);
  const [edits, setEdits] = useState({});
  const [busy, setBusy] = useState(null);

  const load = useCallback(() => {
    fetch(`${API_BASE}/api/portal/${token}/outreach-reviews`, { credentials: 'include', cache: 'no-store' })
      .then(res => (res.ok ? res.json() : { items: [] }))
      .then(d => setItems(d.items || []))
      .catch(() => setItems([]));
  }, [token]);

  useEffect(() => { load(); }, [load]);

  const send = async (item, action) => {
    const note = action === 'changes' ? window.prompt('What should we change?') : null;
    if (action === 'changes' && !note) return;
    setBusy(item.id);
    try {
      const body = action === 'approve' ? { email_body: edits[item.id] ?? item.email_body } : { note };
      const res = await fetch(`${API_BASE}/api/portal/${token}/outreach-reviews/${item.id}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not save');
      showToast(action === 'approve' ? 'Approved, thank you: we will send it' : 'Sent back with your note', 'success');
      setOpen(null);
      load();
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      setBusy(null);
    }
  };

  if (items.length === 0) return null;

  return (
    <div className="portal-bento-card" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
      <div>
        <h2 style={{ fontSize: '1.05rem', margin: 0, textTransform: 'uppercase', fontWeight: 600, letterSpacing: '0.08em', color: '#dfe7e0' }}>
          Quotes to approve ({items.length})
        </h2>
        <p style={{ color: '#8b9b90', fontSize: '0.85rem', margin: '4px 0 0' }}>
          Journalists and writers we'd like to send your expert view to. Read each one, change the wording if you like, and approve it. Nothing is sent until you do.
        </p>
      </div>
      {items.map(item => (
        <div key={item.id} style={{ borderTop: '1px solid rgba(223, 231, 224, 0.1)', paddingTop: '12px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
            <button onClick={() => setOpen(open === item.id ? null : item.id)} style={{ background: 'none', border: 'none', color: '#dfe7e0', fontWeight: 600, textAlign: 'left', cursor: 'pointer', padding: 0 }}>
              {KIND[item.kind] || 'Note'} · {item.site_domain}{item.deadline ? ` · needed by ${item.deadline}` : ''}
            </button>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button className="portal-btn" disabled={busy === item.id} onClick={() => send(item, 'changes')} style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem' }}>
                <MessageSquare size={14} /> Request changes
              </button>
              <button className="portal-btn portal-btn-primary" disabled={busy === item.id} onClick={() => send(item, 'approve')} style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem' }}>
                <CheckCircle size={14} /> Approve
              </button>
            </div>
          </div>
          <p style={{ color: '#8b9b90', fontSize: '0.85rem', margin: '6px 0 0' }}>{item.email_subject}</p>
          {open === item.id && (
            <div style={{ marginTop: '12px', color: '#dfe7e0', fontSize: '0.9rem', display: 'grid', gap: '10px' }}>
              {item.request_text && (
                <div>
                  <div style={{ color: '#8b9b90', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>What they asked</div>
                  <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>{item.request_text}</div>
                </div>
              )}
              {item.kind === 'article_pitch' && item.page_url && (
                <div>
                  <div style={{ color: '#8b9b90', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>Their article</div>
                  <a href={item.page_url} target="_blank" rel="noopener noreferrer" style={{ color: '#dfe7e0', overflowWrap: 'anywhere' }}>{item.page_title || item.page_url}</a>
                </div>
              )}
              <div>
                <div style={{ color: '#8b9b90', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.06em' }}>What we'd send (you can edit it)</div>
                <textarea
                  rows={12}
                  value={edits[item.id] ?? item.email_body ?? ''}
                  onChange={e => setEdits({ ...edits, [item.id]: e.target.value })}
                  style={{ width: '100%', boxSizing: 'border-box', marginTop: '4px', background: 'rgba(0,0,0,0.25)', color: '#dfe7e0', border: '1px solid rgba(223, 231, 224, 0.2)', borderRadius: '8px', padding: '10px', fontFamily: 'inherit', fontSize: '0.9rem', lineHeight: 1.5 }}
                />
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
