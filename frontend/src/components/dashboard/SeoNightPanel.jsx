import React, { useState, useEffect, useCallback, useMemo } from 'react';
import FleetModeToggle from './FleetModeToggle.jsx';
import SiteChangesPanel, { BUSY } from './SiteChangesPanel.jsx';
import PluginVersionsPanel from './PluginVersionsPanel.jsx';
import { api, card, muted } from './blogMonitorShared.js';

/**
 * The SEO Monitor's night section. Above the client dropdown: the fleet
 * toggle, the totals, and a "waiting" line naming each client with fixes to
 * deploy or items that need you (click one to select it). Below the dropdown
 * (`selector`): Site changes for the selected client — SEO and ads fixes in
 * one queue with one Deploy (SiteChangesPanel, also in the Ads Monitor).
 * Server side: src/routes/seoNight.js.
 */
const chip = (active) => ({
  padding: '4px 12px', borderRadius: '999px', fontSize: '0.78rem', fontWeight: 700, cursor: 'pointer',
  border: `1px solid ${active ? 'var(--accent)' : 'var(--border-color)'}`,
  background: active ? 'var(--accent-glow)' : 'transparent', color: 'var(--text-primary)',
});

export default function SeoNightPanel({ showToast, clientId, clientName, onSelectClient, selector }) {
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
    needs: c.needs_007.length,
  })).filter(c => c.ready || c.needs), [report]);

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

      {report.last_night?.tracked && !report.last_night.connected && (
        <div style={{ ...card, borderColor: '#ef4444', color: '#fca5a5', fontSize: '0.85rem', marginBottom: '10px' }}>
          <strong>Nothing ran last night.</strong> The Mac never connected between{' '}
          {new Date(report.last_night.window_start).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })} and{' '}
          {new Date(report.last_night.window_end).toLocaleTimeString('en-IN', { timeStyle: 'short' })}, so queued deploys,
          night SEO audits, fixes and blog drafts all waited. Usually OpenMausBot wasn't open (the Mac&apos;s night job opens it
          at 00:35 and Q starts the connector at 00:55): check the Mac was awake and ~/Library/Logs/openmausbot-night.log.
          Everything waiting runs tonight; to run audits, fixes and drafts today, open OpenMausBot before 11:00.
        </div>
      )}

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
                  ? 'It missed last night (00:55–05:30 IST), so nothing has run since. Check the Mac was awake and ~/Library/Logs/openmausbot-night.log.'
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
              {c.needs > 0 && <span style={{ color: '#facc15' }}> · {c.needs} need you</span>}
            </button>
          ))}
        </div>
      )}

      <PluginVersionsPanel monitor="seo" showToast={showToast} />

      {selector}

      <SiteChangesPanel showToast={showToast} clientId={clientId} clientName={clientName} report={report} onChange={load} />
    </div>
  );
}
