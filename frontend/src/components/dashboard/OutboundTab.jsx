import React, { useState, useEffect, useCallback } from 'react';
import { RefreshCw } from 'lucide-react';
import { api, card, muted } from './blogMonitorShared.js';
import OutboundLeads from './OutboundLeads.jsx';
import OutboundMailboxCard from './OutboundMailboxCard.jsx';
import OutboundContextCard from './OutboundContextCard.jsx';
import OutboundTasksCard from './OutboundTasksCard.jsx';
import OutboundRunRow from './OutboundRunRow.jsx';
import PluginVersionsPanel from './PluginVersionsPanel.jsx';
import OutboundEnquiries from './OutboundEnquiries.jsx';
import OutboundReplySettings from './OutboundReplySettings.jsx';
import OutboundSettings from './OutboundSettings.jsx';
import { nextStep, growthAdvice, brokenMailboxes } from './outboundState.js';
import { TONE, btn, row, heading, pill } from './outboundUi.jsx';

/**
 * The Outbound tab. At the top: the client, whether emails go out, the one
 * next step and four numbers (outboundState.js works these out). Below, four
 * screens: Leads (approve drafts, record replies), Mailboxes (sending),
 * Research and tasks (the Brain, checks, recommendations) and Settings
 * (Claude's answers and meeting times, do-not-contact, the link other tools report to). This file loads
 * everything; the screens stay mounted so switching keeps what was typed.
 * Server side: src/routes/growth.js.
 */
const TABS = [['leads', 'Leads'], ['mailboxes', 'Mailboxes'], ['research', 'Research and tasks'], ['settings', 'Settings']];
const NONE = { cards: [], leads: [], stats: null, recs: [], closedRecs: [], context: null, events: [], dnc: [], sending: null, settings: null };
const RESEARCH = ['brain_build', 'competitor_research', 'outbound_retro', 'outbound_deliverability'];

function sendingPill(sending) {
  if (!sending || sending.sending_tool !== 'titan') return null;
  if (sending.paused) return <span style={pill(TONE.bad)}>Paused</span>;
  return <span style={pill(sending.dry_run ? TONE.info : TONE.ok)}>{sending.dry_run ? 'Dry run: nothing is sent' : 'Sending is on'}</span>;
}

export default function OutboundTab({ auth, clients = [], showToast }) {
  const isAdmin = ['admin', 'super_admin'].includes(auth?.role);
  const [clientId, setClientId] = useState(() => {
    try { return localStorage.getItem('outbound_client') || ''; } catch { return ''; }
  });
  const [data, setData] = useState(NONE);
  const [tab, setTab] = useState('leads');
  const [view, setView] = useState('to_approve');
  const [busy, setBusy] = useState(null);

  useEffect(() => {
    // The remembered client may have been deleted or moved to Past clients.
    if (clients.length && !clients.some(c => String(c.id) === String(clientId))) setClientId(String(clients[0].id));
  }, [clients, clientId]);
  useEffect(() => { try { if (clientId) localStorage.setItem('outbound_client', clientId); } catch { /* storage off */ } }, [clientId]);

  const client = clients.find(c => String(c.id) === String(clientId));
  const base = `/api/clients/${clientId}`;

  // Each part loads on its own, so one failed request doesn't blank the tab,
  // and an answer for a client no longer selected is dropped.
  const seq = React.useRef(0);
  const load = useCallback(async () => {
    if (!clientId) return;
    const mine = ++seq.current;
    const parts = await Promise.allSettled([
      api(`${base}/growth/cards`), api(`${base}/outbound/leads`), api(`${base}/growth/recommendations`),
      api(`${base}/outbound/events?limit=30`), api(`${base}/outbound/suppression`),
      api(`${base}/growth/recommendations?status=closed`), api(`${base}/growth/context`),
      api(`${base}/outbound/titan`), api(`${base}/outbound/settings`),
    ]);
    if (mine !== seq.current) return;
    const [c, l, r, e, s, cr, cx, t, st] = parts.map(p => (p.status === 'fulfilled' ? p.value : null));
    setData(d => ({
      cards: c ? c.cards : d.cards, leads: l ? l.leads : d.leads, stats: l ? l.stats : d.stats, recs: r ? r.recommendations : d.recs,
      events: e ? e.events : d.events, dnc: s ? s.entries : d.dnc, closedRecs: cr ? cr.recommendations : d.closedRecs,
      context: cx || d.context, sending: t || d.sending, settings: st ? st.settings : d.settings,
    }));
    const failed = parts.find(p => p.status === 'rejected');
    if (failed) showToast(failed.reason?.message || 'Some of the Outbound tab did not load', 'error');
  }, [base, clientId, showToast]);
  useEffect(() => { setData(NONE); }, [clientId]);
  useEffect(() => { load(); }, [load]);

  const { cards, stats, sending } = data;
  const live = cards.some(c => c.live_run) || data.leads.some(l => ['queued', 'looking'].includes(l.phone_status) || l.reply_draft?.status === 'queued');
  useEffect(() => {
    if (!live) return undefined;
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [live, load]);

  const act = async (key, fn, ok) => {
    setBusy(key);
    try { const d = await fn(); if (ok) showToast(typeof ok === 'function' ? ok(d) : ok, 'success'); await load(); return true; } catch (err) { showToast(err.message, 'error'); return false; } finally { setBusy(null); }
  };
  const post = (path, body = {}) => api(`${base}${path}`, { method: 'POST', body: JSON.stringify(body) });
  const runCard = (c) => act(c.key, () => post(`/growth/run/${c.key}`), (d) => `${c.label} queued; ${d.starts === 'now' ? 'the Mac starts it now' : 'it starts when the Mac connects'}`);

  if (!clients.length) return <div style={card}><p style={muted}>No clients yet.</p></div>;

  const runProps = {
    onRun: runCard, busy, isAdmin, showToast,
    onCancel: (run) => act('cancel', () => post(`/growth/runs/${run.id}/cancel`), 'Cancelled'),
    onApply: (run, keys, claims) => act('apply', () => post(`/growth/runs/${run.id}/apply`, { keys, claims }), (d) => `Applied: ${d.applied.sections.length} section(s), ${d.applied.claims} claim(s), ${d.applied.learnings} learning(s)`),
  };
  // A client cold email can't be used for (healthcare, or no client group) still has its Brain and tasks.
  const blocked = cards.find(c => c.monitor === 'outbound')?.unavailable;
  const tabs = blocked ? TABS.filter(([k]) => k === 'research') : TABS;
  const shownTab = blocked ? 'research' : tab;
  const step = blocked ? null : nextStep({ cards, stats, sending, leads: data.leads });
  const advice = blocked ? null : growthAdvice({ stats, settings: data.settings, events: data.events });
  const broken = brokenMailboxes(sending).length;
  const badge = { leads: stats?.by_status.to_approve || 0, research: data.recs.length };
  const research = RESEARCH.map(k => cards.find(c => c.key === k)).filter(c => c && !(blocked && c.monitor === 'outbound'));
  const go = (a) => { if (a.type === 'run') return runCard(cards.find(c => c.key === a.card)); setTab(a.tab); if (a.view) setView(a.view); return undefined; };
  const numbers = stats && [
    ['To approve', stats.by_status.to_approve], ['Contacted', stats.contacted],
    ['Replied', stats.replied, stats.contacted ? `${stats.reply_rate}%` : ''], ['Meetings', stats.meetings],
  ];

  return (
    <div>
      <div style={{ ...row, marginBottom: '16px' }}>
        <select className="form-control" aria-label="Client" style={{ width: 'auto', maxWidth: '100%' }} value={clientId} onChange={e => { setClientId(e.target.value); setView('to_approve'); }}>
          {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          {!blocked && sendingPill(sending)}
          <button className="btn btn-secondary" style={btn} onClick={load} aria-label="Refresh" title="Refresh"><RefreshCw size={14} /></button>
        </div>
      </div>

      {isAdmin && <PluginVersionsPanel monitor="outbound" showToast={showToast} />}

      {blocked && <div style={card}><h3 style={heading}>Cold email is off for this client</h3><p style={{ ...muted, margin: '4px 0 0' }}>{blocked}</p></div>}

      {step && (
        <div style={card}>
          <div style={row}>
            <div style={{ flex: '1 1 260px', minWidth: 0 }}>
              <div style={muted}>Next step</div>
              <h2 style={{ ...heading, fontSize: '1.2rem', margin: '2px 0' }}>{step.title}</h2>
              <div style={{ color: 'var(--text-secondary)', fontSize: '0.88rem' }}>{step.detail}</div>
            </div>
            {step.action && (step.action.type !== 'run' || isAdmin) && (
              <button className="btn btn-primary" style={{ ...btn, padding: '9px 18px', fontSize: '0.88rem' }} disabled={busy === step.action.card} onClick={() => go(step.action)}>{step.action.label}</button>
            )}
          </div>
          {step.missing && <ul style={{ margin: '10px 0 0', paddingLeft: '18px', fontSize: '0.85rem' }}>{step.missing.map(m => <li key={m}>{m}</li>)}</ul>}
          {advice && <p style={{ margin: '12px 0 0', paddingTop: '12px', borderTop: '1px solid var(--border-color)', fontSize: '0.88rem', color: TONE[advice.tone] }}>{advice.text}</p>}
        </div>
      )}

      {numbers && !blocked && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '12px', marginBottom: '20px' }}>
          {numbers.map(([name, n, extra]) => (
            <div key={name} style={{ background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: '10px', padding: '12px 16px' }}>
              <div style={muted}>{name}</div>
              <div style={{ fontSize: '1.5rem', fontWeight: 700 }}>{n}{extra && <span style={{ ...muted, fontWeight: 400, marginLeft: '8px' }}>{extra}</span>}</div>
            </div>
          ))}
        </div>
      )}

      <div role="tablist" aria-label="Outbound" style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 24px', borderBottom: '1px solid var(--border-color)', marginBottom: '16px' }}>
        {tabs.map(([k, name]) => (
          <button key={k} type="button" role="tab" aria-selected={shownTab === k} onClick={() => setTab(k)}
            style={{ background: 'none', border: 'none', borderBottom: `2px solid ${shownTab === k ? 'var(--accent)' : 'transparent'}`, padding: '8px 0', cursor: 'pointer', fontFamily: 'inherit', fontSize: '0.9rem', fontWeight: 700, color: shownTab === k ? 'var(--text-primary)' : 'var(--text-secondary)' }}>
            {name}{badge[k] ? ` (${badge[k]})` : ''}{k === 'mailboxes' && broken > 0 && <span style={{ color: TONE.bad, fontWeight: 400 }}> {broken} to fix</span>}
          </button>
        ))}
      </div>

      {!blocked && (
        <>
          <div hidden={shownTab !== 'leads'}>
            <OutboundLeads key={clientId} base={base} apollo={!!data.settings?.data_sources?.includes('apollo')} leads={data.leads} cards={cards} view={view} setView={setView} ownTool={sending?.sending_tool === 'titan'}
              alerts={sending?.reply_alerts}
              hideFind={step?.action?.type === 'run' && !cards.find(c => c.key === 'outbound_prospects')?.last_run}
              isAdmin={isAdmin} busy={busy} act={act} post={post} showToast={showToast} reload={load} runProps={runProps} />
          </div>
          <div hidden={shownTab !== 'mailboxes'}>
            <OutboundMailboxCard key={clientId} base={base} state={sending} isAdmin={isAdmin} showToast={showToast} reload={load} />
          </div>
          <div hidden={shownTab !== 'settings'}>
            {sending?.sending_tool === 'titan' && <OutboundReplySettings key={`replies${clientId}`} base={base} state={sending.reply_assist} isAdmin={isAdmin} busy={busy} act={act} />}
            {sending?.enquiries && <OutboundEnquiries key={`enquiries${clientId}`} base={base} state={sending.enquiries} isAdmin={isAdmin} busy={busy} act={act} reload={load} />}
            <OutboundSettings key={clientId} base={base} dnc={data.dnc} events={data.events} isAdmin={isAdmin} busy={busy} act={act} post={post} />
          </div>
        </>
      )}
      <div hidden={shownTab !== 'research'}>
        <OutboundTasksCard key={`tasks${clientId}`} base={base} clientName={client?.name} recs={data.recs} closed={data.closedRecs} isAdmin={isAdmin} busy={busy} act={act} showToast={showToast} />
        <div style={card}>
          <h3 style={heading}>Research and checks</h3>
          <p style={{ ...muted, margin: '4px 0 12px' }}>These propose additions to the Client Brain. Edit the Brain itself in Clients → Onboarding.</p>
          {research.map(c => <OutboundRunRow key={c.key} c={c} {...runProps} />)}
        </div>
        <OutboundContextCard context={data.context} isAdmin={isAdmin} busy={busy} act={act} post={post} />
      </div>
    </div>
  );
}
