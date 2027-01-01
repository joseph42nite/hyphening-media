#!/usr/bin/env node
/**
 * Mac-side half of the push channel in src/services/macConnector.js.
 *
 * Dials out to the Ops Center's WebSocket endpoint (outbound only — nothing
 * on this machine needs to be reachable from the internet) and holds the
 * connection open. On a 'run' message it shells out to the matching worker's
 * --once pass, same as a human running it from the terminal.
 *
 * Runs a catch-up pass for both workers immediately on connect, so a run
 * queued while this was offline (asleep, outside the 11am-6pm window) gets
 * drained the moment the window opens instead of needing a fresh click.
 *
 * Env (from .env, same file the workers already read):
 *   HYPHENING_API_URL      Ops Center base URL (default http://localhost:3000)
 *   MAC_CONNECTOR_SECRET   shared token, verified by macConnector.js (required)
 *
 * Usage: node scripts/mac_connector.mjs
 * Stop with SIGTERM/SIGINT — exits cleanly, no cleanup needed.
 */

import path from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import dotenv from 'dotenv';
import WebSocket from 'ws';
import { parseKinds, parseHours, withinHours } from './lib/connectorOptions.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
dotenv.config({ path: path.join(REPO_ROOT, '.env') });

const API = (process.env.HYPHENING_API_URL || 'http://localhost:3000').replace(/\/$/, '');
const SECRET = process.env.MAC_CONNECTOR_SECRET;
const WS_URL = `${API.replace(/^http/, 'ws')}/ws/mac-connector?token=${encodeURIComponent(SECRET || '')}`;

if (!SECRET) {
  console.error('[MAC CONNECTOR] MAC_CONNECTOR_SECRET is not set in .env — refusing to start.');
  process.exit(1);
}

const WORKERS = {
  seo: { cmd: 'node', args: ['scripts/seo_worker.mjs', '--once'] },
  ads: { cmd: 'node', args: ['plugins/hyphening-ads/scripts/ads_worker.mjs', '--once'] },
  blog: { cmd: 'node', args: ['scripts/blog_worker.mjs', '--once'] },
  // Approved posts for sites whose blog lives in their repo (Dr. Divya's).
  blog_publish: { cmd: 'node', args: ['scripts/blog_publish_worker.mjs', '--once'] },
  seo_fix: { cmd: 'node', args: ['scripts/seo_fix_worker.mjs', '--once'] },
  deploy: { cmd: 'node', args: ['scripts/deploy_worker.mjs', '--once'] },
  outreach: { cmd: 'node', args: ['scripts/outreach_worker.mjs', '--once'] },
  // Pasted quote requests: journalists' deadlines are short, so these draft by day
  // too (no vault: the day connector can run it).
  quotes: { cmd: 'node', args: ['scripts/outreach_worker.mjs', '--quotes'] },
  // Directory and placement tasks: is each site worth a person's time? (no vault needed)
  site_check: { cmd: 'node', args: ['scripts/site_check_worker.mjs', '--once'] },
  // The sign-up forms of the directories worth doing, filled in for a person to check.
  signup_prep: { cmd: 'node', args: ['scripts/signup_prep_worker.mjs', '--once'] },
  // Plugin versions every sweep (the server says when a status report is due)
  // and the SEO/Ads Monitor's Update & test button.
  plugins: { cmd: 'node', args: ['scripts/plugin_update_worker.mjs', '--once'] },
  // The Script Tracker's "From viral reel", "Improve hooks" and "Shoot plan".
  ig: { cmd: 'node', args: ['scripts/ig_worker.mjs', '--once'] },
  // Video Monitor: cuts a reel to its script, then the final files and the Premiere package (no vault needed).
  video: { cmd: 'node', args: ['scripts/video_worker.mjs', '--once'] },
  // Client Brain and Outbound monitor cards (marketing-skills plugin).
  growth: { cmd: 'node', args: ['scripts/growth_worker.mjs', '--once'] },
  // The night's encrypted copy of the portal's data on the external drive (night only: the day copy can't reach it).
  backup: { cmd: 'node', args: ['scripts/offsite_backup_worker.mjs', '--once'] },
};

// Workers start only inside these IST windows: 00:55-05:30 and 11:00-18:00.
// At night Q (OpenMausBot) starts and stops a full copy (OpenMausBot is open
// only at night: scripts/launchd/openmausbot-night.sh). By day launchd runs a
// limited copy (scripts/launchd/connector-day.sh, options below). A signal
// outside a window waits, and the window
// opening starts everything queued. A worker already running when a window
// closes finishes its pass.
const WINDOWS_IST = [[0 * 60 + 55, 5 * 60 + 30], [11 * 60, 18 * 60]]; // [start, end) minutes after midnight
function inWindow(now = new Date()) {
  const ist = new Date(now.getTime() + 330 * 60000);
  const m = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return WINDOWS_IST.some(([s, e]) => m >= s && m < e);
}

// The day connector (scripts/launchd/connector-day.sh) runs only the workers
// that don't need the Mac Valhalla vault, which launchd can't reach, and exits
// outside its hours so it can never be left running when Q starts the night
// connector at 00:55 (scripts/lib/connectorOptions.mjs). Unset, this copy runs
// everything and never exits by itself.
const ONLY = parseKinds(process.env.MAC_CONNECTOR_KINDS);
const HOURS = parseHours(process.env.MAC_CONNECTOR_HOURS);
if (process.env.MAC_CONNECTOR_HOURS && !HOURS) {
  console.error(`[MAC CONNECTOR] MAC_CONNECTOR_HOURS "${process.env.MAC_CONNECTOR_HOURS}" is not HH:MM-HH:MM; refusing to start.`);
  process.exit(1);
}
if (!withinHours(HOURS)) {
  console.log(`[MAC CONNECTOR] Outside ${process.env.MAC_CONNECTOR_HOURS} IST; not starting.`);
  process.exit(0);
}

function runAll(opts) {
  for (const kind of Object.keys(WORKERS)) runWorker(kind, opts);
}

function runWorker(kind, { sweep = false } = {}) {
  const spec = WORKERS[kind];
  if (!spec) {
    console.error(`[MAC CONNECTOR] Unknown run kind: ${kind}`);
    return;
  }
  if (ONLY && !ONLY.has(kind)) {
    if (!sweep) console.log(`[MAC CONNECTOR] ${kind}: not run by this connector (day: ${[...ONLY].join(', ')}); it runs tonight.`);
    return;
  }
  if (!inWindow()) {
    if (!sweep) console.log(`[MAC CONNECTOR] ${kind}: outside 00:55-05:30 / 11:00-18:00 IST, starts when the next window opens.`);
    return;
  }
  // The blog worker drains the whole queue and can run for hours, so a second
  // signal while it's busy is already covered; starting another would race it
  // for Claude and the Kokoro lock.
  // The same goes for the fix and deploy workers: each drains its whole queue,
  // and two of them at once would fight over the same git worktrees.
  // A sweep never starts a second copy of anything, single-run or not.
  if ((SINGLE_RUN.has(kind) || sweep) && running.get(kind)) {
    if (!sweep) console.log(`[MAC CONNECTOR] ${kind} worker already running; it will pick the new run up.`);
    return;
  }
  console.log(`[MAC CONNECTOR] Running ${kind} worker...`);
  const child = spawn(spec.cmd, spec.args, { cwd: REPO_ROOT, stdio: 'inherit' });
  running.set(kind, (running.get(kind) || 0) + 1);
  child.on('exit', (code) => {
    running.set(kind, running.get(kind) - 1);
    console.log(`[MAC CONNECTOR] ${kind} worker exited with code ${code}.`);
  });
}

// plugins: two updates at once would both rewrite installed_plugins.json.
// ig: it drains the whole queue, so a second click while it runs is already covered.
const SINGLE_RUN = new Set(['blog', 'blog_publish', 'seo_fix', 'deploy', 'outreach', 'quotes', 'site_check', 'signup_prep', 'plugins', 'ig', 'growth', 'video', 'backup']);
const running = new Map(); // kind -> how many are running

let stopping = false;

// Every 10 minutes while connected, start each worker that isn't already
// running. Workers give up after a few 429s, and the connector otherwise only
// starts them on connect or on a portal signal: on 09/11/2026 every worker
// died at 00:55 and nothing ran again until Q stopped the connector at 05:30.
// Each worker only claims what's queued, so an idle sweep is one cheap call
// per worker.
const SWEEP_MS = 10 * 60 * 1000;
let connected = false;
setInterval(() => {
  if (!connected) return;
  runAll({ sweep: true });
}, SWEEP_MS);

// A window opening (00:55, 11:00) is a catch-up, same as connecting.
let wasInWindow = inWindow();
setInterval(() => {
  const now = inWindow();
  if (now && !wasInWindow && connected) {
    console.log('[MAC CONNECTOR] Window open, catching up...');
    runAll({ sweep: true });
  }
  wasInWindow = now;
  // Outside its hours (also right after waking from sleep): exit. Workers
  // already running are separate processes and finish their pass.
  if (!withinHours(HOURS)) {
    console.log(`[MAC CONNECTOR] Outside ${process.env.MAC_CONNECTOR_HOURS} IST, exiting.`);
    stopping = true;
    process.exit(0);
  }
}, 60 * 1000);

// Heartbeat: a socket killed while the laptop slept (or by a server restart)
// never fires 'close' on this side, so ping regularly and terminate on a
// missed pong. A timer-drift check also catches wake-from-sleep right away.
const PING_MS = 20000;
const WAKE_GAP_MS = 45000;

function connect() {
  const socket = new WebSocket(WS_URL);
  let alive = true;
  let lastTick = Date.now();
  let retryScheduled = false;

  const heartbeat = setInterval(() => {
    const now = Date.now();
    const slept = now - lastTick > WAKE_GAP_MS;
    lastTick = now;
    if (socket.readyState !== WebSocket.OPEN) return;
    if (slept || !alive) {
      console.log(`[MAC CONNECTOR] ${slept ? 'Woke from sleep' : 'Missed pong'}, reconnecting...`);
      socket.terminate();
      return;
    }
    alive = false;
    socket.ping();
  }, PING_MS / 4);

  socket.on('pong', () => { alive = true; });

  socket.on('open', () => {
    console.log('[MAC CONNECTOR] Connected to Ops Center.');
    connected = true;
    // Catch up anything queued while we were offline (inside a window only).
    if (inWindow()) runAll();
    else console.log('[MAC CONNECTOR] Outside 00:55-05:30 / 11:00-18:00 IST; workers start when the next window opens.');
  });

  socket.on('message', (data) => {
    try {
      const msg = JSON.parse(data.toString());
      if (msg.type === 'run') runWorker(msg.kind);
    } catch (err) {
      console.error('[MAC CONNECTOR] Bad message:', err.message);
    }
  });

  socket.on('close', () => {
    connected = false;
    clearInterval(heartbeat);
    if (stopping || retryScheduled) return;
    retryScheduled = true;
    console.log('[MAC CONNECTOR] Disconnected, retrying in 5s...');
    setTimeout(connect, 5000);
  });

  socket.on('error', (err) => {
    console.error('[MAC CONNECTOR] Connection error:', err.message);
  });
}

process.on('SIGTERM', () => { stopping = true; process.exit(0); });
process.on('SIGINT', () => { stopping = true; process.exit(0); });

connect();
