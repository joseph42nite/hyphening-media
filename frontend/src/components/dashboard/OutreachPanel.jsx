import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { RefreshCw, Search, AlertTriangle, CheckCircle, Quote } from 'lucide-react';
import OutreachDrawer from './OutreachDrawer.jsx';
import { SendingBar } from './OutreachSending.jsx';
import { api, card, muted, label } from './blogMonitorShared.js';
import { KIND_LABEL, STATUS_LABEL, VIEWS, SOURCE_LABEL, deadlineBadge } from './outreachShared.js';

/**
 * Backlink outreach, the last section of the Manual tasks tab. The Mac finds
 * prospects weekly (DataForSEO + Claude), 007 approves and assigns them, and
 * the assigned staff member sends from their own Gmail, or the Ops Center
 * sends it for clients with Sending on. Whether DataForSEO
 * worked on the last run is shown first, so a missing login or an empty
 * balance is never silent.
 *
 * PR: anyone on the team pastes a journalist's quote request (Paste request);
 * the Mac drafts the expert answer into To approve. Quote answers and article
 * pitches for a client who reviews (Dr. Divya) wait in their portal after
 * 007's approval: the With client view. Shows the client picked in the tab's dropdown
 * only. Server side: src/routes/outreach.js.
 */
const DFS_COLOR = { ok: '#4ade80', never: 'var(--text-muted)', missing: '#f87171', auth: '#f87171', funds: '#f87171', failed: '#f87171' };

const tabStyle = (active) => ({
  all: 'unset', cursor: 'pointer', padding: '6px 2px', marginRight: '16px', fontSize: '0.8rem', fontWeight: 800,
  textTransform: 'uppercase', color: active ? 'var(--text-primary)' : 'var(--text-muted)',
  borderBottom: `2px solid ${active ? 'var(--accent)' : 'transparent'}`,
});

export default function OutreachPanel({ showToast, clientId, seoOn = true }) {
  const [data, setData] = useState(null);
  const [view, setView] = useState('approve');
  const [openId, setOpenId] = useState(null);
  const [busy, setBusy] = useState(null);
  const [ccDraft, setCcDraft] = useState(null);
  const [quote, setQuote] = useState(null); // the Paste request form, open when set

  const load = useCallback(() => {
    api('/api/outreach').then(setData).catch(err => showToast(err.message, 'error'));
  }, [showToast]);
  useEffect(() => { load(); }, [load]);

  const mine = (r) => String(r.client_id) === String(clientId);
  const running = data?.runs.some(r => mine(r) && ['queued', 'running'].includes(r.status));
  // Poll while the Mac works: a run, or a quote request being drafted.
  const drafting = (data?.prospects || []).some(p => mine(p) && p.status === 'drafting');
  useEffect(() => {
    if (!running && !drafting) return undefined;
    const t = setInterval(load, 20000);
    return () => clearInterval(t);
  }, [running, drafting, load]);

  const prospects = useMemo(() => (data?.prospects || []).filter(mine), [data, clientId]);
  const inView = (v) => prospects.filter(p => v.statuses.includes(p.status));
  const current = VIEWS.find(v => v.id === view);
  const rows = data ? inView(current) : [];
  const open = prospects.find(p => p.id === openId);

  const act = async (key, fn, success) => {
    setBusy(key);
    try {
      const d = await fn();
      showToast(d?.note || success, 'success');
      return true;
    } catch (err) {
      showToast(err.message, 'error');
      return false;
    } finally {
      setBusy(null);
      load();
    }
  };

  const findNow = () => act('find', async () => {
    const d = await api('/api/outreach/run', { method: 'POST', body: JSON.stringify({ client_id: Number(clientId) }) });
    return { note: d.connector_online ? `Finding prospects for ${d.queued.map(q => q.client_name).join(', ')}` : 'Queued; the Mac connector is offline, it starts when it next connects' };
  });
  const pasteRequest = () => act('quote', async () => {
    const d = await api('/api/outreach/quote-requests', { method: 'POST', body: JSON.stringify({ ...quote, client_id: Number(clientId) }) });
    setQuote(null);
    setView('approve');
    return { note: d.connector_online ? 'The Mac is drafting the answer; it lands in To approve' : 'Saved; the Mac drafts it when it next connects (11:00-18:00 or at night)' };
  });
  const saveCc = () => act('cc', async () => { await api('/api/outreach/cc', { method: 'PUT', body: JSON.stringify({ emails: ccDraft }) }); setCcDraft(null); }, 'CC list saved');
  const approve = (p, draft) => act(`a${p.id}`, async () => {
    const send = (extra) => api(`/api/outreach/${p.id}/approve`, { method: 'POST', body: JSON.stringify({ ...draft, ...extra, seen_at: p.updated_at }) });
    let d = await send();
    // The link it calls dead opens now.
    if (d.confirm) {
      if (!window.confirm(d.confirm)) return { note: 'Not approved. Edit the email or reject it' };
      d = await send({ link_checked: true });
    }
    return { note: d.prospect?.status === 'client_review' ? `Approved: it waits for ${p.client_name} in their portal, then goes to the sender` : d.prospect?.by_hand || data.sending?.[clientId]?.mode !== 'live' ? 'Approved: it\'s in the To send list' : 'Approved. To send shows whether it goes by itself' };
  });
  const save = (p, { email_subject, email_body, contact_email }) => act(`e${p.id}`, () => api(`/api/outreach/${p.id}`, {
    method: 'PATCH', body: JSON.stringify({ email_subject, email_body, contact_email, seen_at: p.updated_at }),
  }), 'Saved. It still waits for approval');
  const byHand = (p) => act(`h${p.id}`, () => api(`/api/outreach/${p.id}/by-hand`, { method: 'POST' }), 'The Ops Center will not send this one');
  const sample = (p, to) => act(`t${p.id}`, async () => { const d = await api(`/api/outreach/${p.id}/sample`, { method: 'POST', body: JSON.stringify({ to }) }); return { note: `Sample sent to ${to} from ${d.from}. Reply to it to check the alert` }; });
  const reject = (p) => act(`r${p.id}`, () => api(`/api/outreach/${p.id}/reject`, { method: 'POST' }), 'Rejected').then(ok => ok && setOpenId(null));
  const sent = (p) => act(`s${p.id}`, () => api(`/api/outreach/${p.id}/sent`, { method: 'POST' }), 'Marked sent; a follow-up is drafted after 5 days without a reply');
  const outcome = (p, kind) => {
    let body = { outcome: kind };
    if (kind === 'won') {
      const live = window.prompt('Paste the page where the link is now live:');
      if (!live) return;
      body = { ...body, live_url: live };
    }
    if (kind !== 'won') {
      const note = window.prompt(kind === 'replied' ? 'What did they say? (short note)' : 'Why was it lost? (optional)');
      if (note === null) return;
      body = { ...body, note };
    }
    act(`o${p.id}`, () => api(`/api/outreach/${p.id}/outcome`, { method: 'POST', body: JSON.stringify(body) }), STATUS_LABEL[kind]);
  };

  // Outreach runs only for clients with SEO on; for the rest it could only fail.
  if (!data || !clientId || !seoOn) return null;
  const dfs = data.dataforseo;
  const reviews = (data.client_review || []).map(String).includes(String(clientId));
  const views = VIEWS.filter(v => v.id !== 'client' || reviews || inView(v).length > 0);
  const failedRuns = data.runs.filter(r => mine(r) && r.status === 'failed');

  return (
    <div style={{ ...card, marginBottom: '20px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
        <div>
          <h3 style={{ margin: 0, fontSize: '1rem', fontWeight: 800, textTransform: 'uppercase' }}>Outreach</h3>
          <span style={muted}>Expert quotes, article pitches and link asks. Approve and assign each one; Sending says who sends it.</span>
        </div>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
          <button className="btn btn-secondary" onClick={load} title="Refresh"><RefreshCw size={14} /></button>
          <button className="btn btn-secondary" onClick={() => setQuote(quote ? null : { source: 'qwoted', request_text: '' })} title="A journalist asked for an expert: paste it and the Mac drafts the answer"><Quote size={14} /> Paste request</button>
          {data.admin && <button className="btn btn-secondary" disabled={busy === 'find' || running} onClick={findNow}><Search size={14} /> {running ? 'Finding…' : 'Find now'}</button>}
        </div>
      </div>

      {/* DataForSEO first: a problem here means no new prospects until it's fixed. */}
      {data.admin && (
        <div style={{ margin: '10px 0', padding: '8px 10px', borderRadius: '8px', fontSize: '0.82rem', display: 'flex', gap: '8px', alignItems: 'flex-start',
          background: dfs.state === 'ok' || dfs.state === 'never' ? 'rgba(255,255,255,0.03)' : 'rgba(239, 68, 68, 0.12)', border: `1px solid ${DFS_COLOR[dfs.state]}` }}>
          {dfs.state === 'ok' ? <CheckCircle size={15} color={DFS_COLOR.ok} /> : <AlertTriangle size={15} color={DFS_COLOR[dfs.state]} />}
          <div>
            <strong style={{ color: DFS_COLOR[dfs.state] }}>DataForSEO: {dfs.state === 'ok' ? 'working' : dfs.state === 'never' ? 'not run yet' : 'needs you'}</strong>{' '}
            <span>{dfs.message}</span>
            {dfs.state === 'funds' && <> · <a href="https://app.dataforseo.com/" target="_blank" rel="noopener noreferrer">Top up</a></>}
            {failedRuns.length > 0 && <div style={{ ...muted, marginTop: '2px' }}>Failed last run: {failedRuns.map(r => r.client_name).join(', ')}</div>}
          </div>
        </div>
      )}

      {data.admin && (
        <div style={{ ...muted, marginBottom: '8px' }}>
          Staff list (told about replies; copied on emails sent by hand): {ccDraft === null
            ? <><strong style={{ color: 'var(--text-primary)' }}>{data.cc.join(', ') || 'nobody yet'}</strong> · <button type="button" style={{ all: 'unset', cursor: 'pointer', textDecoration: 'underline' }} onClick={() => setCcDraft(data.cc.join(', '))}>edit</button></>
            : <span style={{ display: 'inline-flex', gap: '6px' }}>
                <input className="form-control" style={{ minWidth: '320px' }} value={ccDraft} onChange={e => setCcDraft(e.target.value)} placeholder="name@hypheningmedia.com, …" />
                <button className="btn btn-primary" disabled={busy === 'cc'} onClick={saveCc}>Save</button>
                <button className="btn btn-secondary" onClick={() => setCcDraft(null)}>Cancel</button>
              </span>}
        </div>
      )}

      {data.admin && data.sending?.[clientId] && <SendingBar clientId={clientId} state={data.sending[clientId]} showToast={showToast} reload={load} />}

      {quote && (
        <div style={{ margin: '10px 0', padding: '12px', borderRadius: '8px', border: '1px solid var(--border-color)', display: 'grid', gap: '8px' }}>
          <div style={{ fontWeight: 800, fontSize: '0.85rem' }}>Journalist request{reviews ? ' · the client approves the answer in their portal before it is sent' : ''}</div>
          <textarea className="form-control" rows={6} placeholder="Paste the whole request: who they are, what they need, the questions" value={quote.request_text} onChange={e => setQuote({ ...quote, request_text: e.target.value })} />
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <select className="form-control" style={{ flex: '1 1 150px' }} value={quote.source} onChange={e => setQuote({ ...quote, source: e.target.value })}>
              {(data.sources || Object.keys(SOURCE_LABEL)).map(s => <option key={s} value={s}>{SOURCE_LABEL[s] || s}</option>)}
            </select>
            <input className="form-control" style={{ flex: '1 1 150px' }} placeholder="Publication" value={quote.outlet || ''} onChange={e => setQuote({ ...quote, outlet: e.target.value })} />
            <input className="form-control" style={{ flex: '1 1 140px' }} type="date" title="Deadline" value={quote.deadline || ''} onChange={e => setQuote({ ...quote, deadline: e.target.value })} />
          </div>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            <input className="form-control" style={{ flex: '2 1 240px' }} placeholder="Link to the request (optional)" value={quote.url || ''} onChange={e => setQuote({ ...quote, url: e.target.value })} />
            <input className="form-control" style={{ flex: '1 1 150px' }} placeholder="Journalist" value={quote.contact_name || ''} onChange={e => setQuote({ ...quote, contact_name: e.target.value })} />
            <input className="form-control" style={{ flex: '1 1 180px' }} placeholder="Their email (if given)" value={quote.contact_email || ''} onChange={e => setQuote({ ...quote, contact_email: e.target.value })} />
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button className="btn btn-primary" disabled={busy === 'quote' || quote.request_text.trim().length < 30} onClick={pasteRequest}>Draft the answer</button>
            <button className="btn btn-secondary" onClick={() => setQuote(null)}>Cancel</button>
          </div>
        </div>
      )}

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid var(--border-color)', flexWrap: 'wrap', gap: '8px' }}>
        <div>
          {views.map(v => (
            <button type="button" key={v.id} style={tabStyle(view === v.id)} onClick={() => setView(v.id)}>
              {v.label} ({inView(v).length})
            </button>
          ))}
        </div>
      </div>

      {rows.length === 0 ? <p style={{ ...muted, margin: '10px 0 0' }}>Nothing here.</p> : rows.map(p => { const due = deadlineBadge(p.deadline); return (
        <button type="button" key={p.id} onClick={() => setOpenId(p.id)}
          style={{ all: 'unset', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', gap: '12px', padding: '10px 0', borderBottom: '1px solid var(--border-color)', width: '100%', flexWrap: 'wrap' }}>
          <span style={{ minWidth: 0, flex: '1 1 380px' }}>
            <span style={{ ...label, color: '#a5b4fc', marginRight: '8px' }}>{KIND_LABEL[p.kind]}</span>
            {due && <span style={{ ...label, color: due.urgent ? '#f87171' : '#facc15', marginRight: '8px' }}>{due.text}</span>}
            <strong>{p.site_domain}</strong>
            {p.domain_rank != null && <span style={muted}> · rank {p.domain_rank}</span>}
            <span style={{ display: 'block', fontSize: '0.8rem', color: 'var(--text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.client_note ? `Client: ${p.client_note}` : p.draft_error ? `Couldn't draft: ${p.draft_error}` : p.reason || p.page_title || p.request_text || p.page_url}</span>
          </span>
          <span style={{ ...muted, alignSelf: 'center' }}>
            {STATUS_LABEL[p.status]}{p.assignee_name ? ` · ${p.assignee_name}` : ''}{!p.contact_email && ['to_approve', 'to_send'].includes(p.status) ? ' · no email found' : ''}
            {p.send_error ? <span style={{ color: '#f87171' }}> · needs a person</span> : p.automatic && view === 'send' ? (data.sending?.[clientId]?.mode === 'live' ? ' · sends by itself' : ' · in test') : ''}
          </span>
        </button>
      ); })}

      {open && (
        <OutreachDrawer
          prospect={open}
          admin={data.admin}
          canEdit={data.can_edit}
          staff={data.staff}
          defaultCc={data.cc}
          busy={busy}
          showToast={showToast}
          onClose={() => setOpenId(null)}
          onApprove={approve}
          onSave={save}
          onReject={reject}
          onSent={sent}
          sending={data.sending?.[clientId]}
          onByHand={byHand}
          onSample={sample}
          onOutcome={outcome}
        />
      )}
    </div>
  );
}
