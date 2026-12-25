import React, { useState, useEffect, useCallback, useMemo } from 'react';
import FleetModeToggle from './FleetModeToggle.jsx';
import SiteChangesPanel, { BUSY } from './SiteChangesPanel.jsx';
import PluginVersionsPanel from './PluginVersionsPanel.jsx';
import { api, card, muted } from './blogMonitorShared.js';

/**
 * The SEO Monitor's night section. Above the client dropdown: the fleet
 * toggle, the totals, and a "waiting" line naming each client with fixes to
 * deploy (click one to select it). Below the dropdown (`selector`): the
 * selected client's fixes, SEO and ads in one queue with one Deploy
 * (SiteChangesPanel, also in the Ads Monitor). What needs a person is on the
 * Site changes page (SiteChangesTab).
 * Server side: src/routes/seoNight.js.
 */
const chip = (active) => ({
  padding: '4px 12px', borderRadius: '999px', fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer',
  border: `1px solid ${active ? 'var(--accent)' : 'var(--border-color)'}`,
  background: active ? 'var(--accent-glow)' : 'transparent', color: 'var(--text-primary)',
});

export default function SeoNightPanel({ showToast, clientId, clientName, onSelectClient, onOpenSiteChanges, selector }) {
  const [report, setReport] = useState(null);

  const load = useCallback(() => {
    api('/api/seo-night/report').then(setReport).catch(err => showToast(err.message, 'error'));
  }, [showToast]);
  useEffect(() => { load(); }, [load]);

  // While a fix or deploy is running, check back every 15 s.
  const anyBusy = report?.clients.some(c => BUSY.includes(c.batch?.status));
  useEffect(() => {
    if (!anyBusy) return undefined;
    const t = setInterval(load, 15000);
    return () => clearInterval(t);
  }, [anyBusy, load]);

  // Every client with something to act on (SEO or ads fixes), for the line above the dropdown.
  const waiting = useMemo(() => (report?.clients || []).map(c => ({
    id: c.client_id, name: c.client_name,
    ready: (c.batch?.status === 'ready' || c.retryable) ? c.fixes.filter(f => f.status === 'ready_to_deploy').length : 0,
  })).filter(c => c.ready), [report]);
  // The link opens the page on the selected client, so count that client's.
  const needsYou = (report?.clients || []).filter(c => !clientId || String(c.client_id) === String(clientId)).reduce((n, c) => n + c.needs_007.length, 0);

  if (!report) return selector;
  const t = report.totals;

  return (
    <div style={{ marginBottom: '20px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: '10px' }}>
        <div>
          <h2 style={{ fontSize: '1.1rem', textTransform: 'uppercase', fontWeight: 900, margin: 0 }}>SEO Monitor</h2>
          <p style={{ margin: '4px 0 0', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
            Fixes ready {t.fixes_ready} · Needs you {t.needs_007} · Failed {t.failed} · Marked done {t.already_done || 0} · Skills run last night {t.skills_run}
          </p>
        </div>
        <FleetModeToggle
          scope="seo"
          showToast={showToast}
          onChange={load}
          confirmText="Turn the SEO fleet to AUTO? At 01:15 IST the server will queue each SEO-on client's overdue skills, and at 03:30 safe fixes will be committed to a branch. Nothing goes live until you press Deploy here."
        />
      </div>

      {report.last_night?.tracked && !report.last_night.connected && (() => {
        // The cause comes from the Mac's night job (scripts/launchd/openmausbot-night.sh,
        // from 01:15 IST). None means it never checked: usually the Mac was asleep.
        const n = report.last_night;
        const why = {
          claude_signin: <>OpenMausBot&apos;s Claude sign-in expired, so every bot failed and Q couldn&apos;t start the connector at 00:55.
            In Terminal run <code>~/.openmausbot/tools/npm/bin/claude /login</code> and sign in with your Claude account.</>,
          app_closed: <>OpenMausBot wasn&apos;t open, so Q couldn&apos;t start the connector at 00:55. Check
            ~/Library/Logs/openmausbot-night.log (the night job opens it at 00:35).</>,
          bot_failed: <>OpenMausBot was open but Q didn&apos;t start the connector at 00:55{n.detail ? <>: {n.detail}</> : null}.
            Check ~/Library/Logs/openmausbot/server.log for &quot;failed:&quot; lines.</>,
        }[n.cause] || <>Usually OpenMausBot wasn&apos;t open or the Mac was asleep (the Mac&apos;s night job opens it
          at 00:35 and Q starts the connector at 00:55): check the Mac was awake and ~/Library/Logs/openmausbot-night.log.</>;
        return (
          <div style={{ ...card, borderColor: '#ef4444', color: '#fca5a5', fontSize: '0.85rem', marginBottom: '10px' }}>
            <strong>Nothing ran last night.</strong> The Mac never connected between{' '}
            {new Date(n.window_start).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} and{' '}
            {new Date(n.window_end).toLocaleTimeString('en-IN', { timeStyle: 'short' })}, so queued deploys,
            night SEO audits, fixes and blog drafts all waited. {why}{' '}
            Everything waiting runs tonight; to run audits, fixes and drafts today, open OpenMausBot before 11:00.
          </div>
        );
      })()}

      {(() => {
        // A warning before the sign-in lapses, so no night is lost to it.
        const exp = report.last_night?.login_expires_at;
        if (!exp) return null;
        const days = (new Date(exp).getTime() - Date.now()) / 86400000;
        if (days > 3 || (report.last_night.cause === 'claude_signin' && !report.last_night.connected)) return null;
        return (
          <div style={{ ...card, borderColor: '#facc15', color: '#fde68a', fontSize: '0.85rem', marginBottom: '10px' }}>
            <strong>OpenMausBot&apos;s Claude sign-in {days > 0 ? 'expires' : 'expired'}</strong>{' '}
            {new Date(exp).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}. When it lapses the bots stop and
            nothing runs at night. Sign in again before then: in Terminal run <code>~/.openmausbot/tools/npm/bin/claude /login</code>.
          </div>
        );
      })()}

      {report.connector && !report.connector.online && (() => {
        // Two connectors: at night launchd opens OpenMausBot at 00:35 and Q runs
        // the connector 00:55-05:30 IST; by day launchd runs a day connector
        // 11:00-18:00 (scripts/launchd/connector-day.sh). Off between those is
        // normal, unless it has been off since before last night's window opened.
        const ist = new Date(Date.now() + 330 * 60000);
        const m = ist.getUTCHours() * 60 + ist.getUTCMinutes();
        const night = m >= 55 && m < 330;
        const day = m >= 660 && m < 1080;
        const inWindow = night || day;
        const lastOpen = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), 0, 55) - 330 * 60000
          - (m < 55 ? 86400000 : 0);
        const missed = !inWindow && (new Date(report.connector.since).getTime() < lastOpen
          || (report.last_night?.tracked && !report.last_night.connected));
        const bad = inWindow || missed;
        return (
          <div style={{ ...card, borderColor: bad ? '#ef4444' : '#facc15', color: bad ? '#fca5a5' : '#fde68a', fontSize: '0.85rem', marginBottom: '10px' }}>
            <strong>Mac connector offline</strong> since {new Date(report.connector.since).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}.
            {' '}{night
              ? 'It should be running now: deploys, audits, fixes and blog drafts are waiting. Check the Mac is on and awake and OpenMausBot is open.'
              : day
                ? 'The day connector should be running now (11:00–18:00 IST, for SEO and ads cards, Reel Lab, growth and plugin updates). Check the Mac is on and awake and ~/Library/Logs/mac-connector-day.log.'
                : missed
                  ? (report.last_night?.cause === 'claude_signin'
                    ? "It missed last night (00:55–05:30 IST) because OpenMausBot's Claude sign-in expired, so nothing has run since. Sign in again: ~/.openmausbot/tools/npm/bin/claude /login."
                    : 'It missed last night (00:55–05:30 IST), so nothing has run since. Check the Mac was awake and ~/Library/Logs/openmausbot-night.log.')
                  : 'That is normal now: it runs 00:55–05:30 and 11:00–18:00 IST. Anything pressed now runs when it next connects.'}
          </div>
        );
      })()}

      {waiting.length > 0 && (
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '10px', fontSize: '0.8rem' }}>
          <span style={muted}>Waiting:</span>
          {waiting.map(c => (
            <button type="button" key={c.id} style={chip(String(c.id) === String(clientId))} onClick={() => onSelectClient?.(String(c.id))}
              title={`Select ${c.name}`}>
              {c.name}
              {c.ready > 0 && <span style={{ color: '#4ade80' }}> · {c.ready} to deploy</span>}
            </button>
          ))}
        </div>
      )}

      {needsYou > 0 && onOpenSiteChanges && (
        <button type="button" className="btn btn-secondary" style={{ marginBottom: '10px' }} onClick={() => onOpenSiteChanges(clientId)}>
          {needsYou} site change{needsYou === 1 ? '' : 's'} need{needsYou === 1 ? 's' : ''} your OK: open Site changes →
        </button>
      )}

      <PluginVersionsPanel monitor="seo" showToast={showToast} />

      {selector}

      <SiteChangesPanel showToast={showToast} clientId={clientId} clientName={clientName} report={report} onChange={load} />
    </div>
  );
}
