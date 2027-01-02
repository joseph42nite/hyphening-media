import cron from 'node-cron';
import path from 'path';
import { fileURLToPath } from 'url';
import db from '../../database.js';
import { runAutoPublisher } from './autoPublisher.js';
import { runMetricSyncWorker } from './metricSyncWorker.js';
import { runDailyCommentSync } from './dailyCommentSync.js';
import { runDailyAdsWatch, runWeeklyAdsSweep } from './adsScheduler.js';
import { syncAllClients } from './adsSyncWorker.js';
import { runMetaLeadsTick } from './metaLeads.js';
import { getMode } from './automationMode.js';
import { runMonthEnd } from './seoMonthly.js';
import { runMonthlyKeywords } from './keywordPlan.js';
import { runBlogDecay } from './blogDecay.js';
import { runGoogleChecks } from './googleChecks.js';
import { pushRunSignal } from './macConnector.js';
import { checkHandoffPublished } from './blogRuns.js';
import { handleQueueBlogRuns, handleQueueSeoNight, handleQueueSeoFixes, handleQueueSiteChecks, handleQueueSignupPreps, handleQueueVideos } from '../webhooks/agentPipelines.js';
import { draftDue as draftDueInvoices } from './accounts/billing.js';
import { autoSendDue as autoSendInvoices } from './accounts/send.js';
import { sendOverdueAlerts } from './accounts/overdueAlerts.js';
import { makeSalaries } from './accounts/payees.js';
import { queueReplyRuns } from './growth.js';
import { sendAutoReplies } from './outboundReplies.js';
import { sendMeetingEmails } from './outboundMeetingEmails.js';
import { runEnquiryTick } from './enquiryEmails.js';
import { runOutreachSendTick } from './outreachSending.js';
import { runOutboundSendTick, pollOutboundMailboxes } from './outboundTitan.js';

/**
 * The night queues, started by the server (IST). Until Nov 2026 the bots
 * started these from OpenMausBot routines (Leiter, Tanner, Boothroyd), so a
 * closed OpenMausBot meant nothing was queued at all (22-23 Nov). Each job
 * calls the same handler as the bots' webhook, so the fleet switches, budget
 * caps and in-flight checks are unchanged, then wakes the Mac's worker. If
 * the Mac is offline the work waits and the connector's catch-up and sweeps
 * claim it. The bots now only report (seo-runs.mjs status, blog-runs.mjs list).
 * See docs/NIGHT_PIPELINE.md.
 */
export const NIGHT_JOBS = [
  { name: 'blog drafts', cron: '0 1 * * *', run: handleQueueBlogRuns },
  { name: 'SEO audits', cron: '15 1 * * *', run: handleQueueSeoNight },
  { name: 'videos', cron: '0 2 * * *', run: handleQueueVideos },
  { name: 'SEO fixes', cron: '30 3 * * *', run: handleQueueSeoFixes },
  { name: 'site checks', cron: '0 4 * * *', run: handleQueueSiteChecks },
  { name: 'sign-up forms', cron: '30 4 * * *', run: handleQueueSignupPreps },
];

export function runNightJob(job) {
  try {
    const res = job.run({ by: 'server' });
    console.log(`[SCHEDULER] Night ${job.name}: ${res.summary}`);
    return res;
  } catch (err) {
    console.error(`[SCHEDULER] Night ${job.name} failed:`, err.message);
    return null;
  }
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Initialize all scheduled jobs.
 */
export function initScheduler() {
  console.log('[SCHEDULER] Initializing cron jobs...');

  // Auto-Publisher worker — runs every minute
  cron.schedule('* * * * *', () => {
    runAutoPublisher();
  });

  // Daily comment ingestion cron — 2 AM daily
  cron.schedule('0 2 * * *', () => {
    console.log('[SCHEDULER] Running daily comment sync...');
    runDailyCommentSync();
  });

  // Daily metric refresh worker for content tracker (Composio / Meta Graph API) — 3:00 AM daily
  // Configured to run ONCE a day to keep monthly API calls under Composio free tier limit (20,000 tool calls/mo)
  cron.schedule('0 3 * * *', () => {
    console.log('[SCHEDULER] Running daily automated metric refresh worker (Composio Free Tier Safe)...');
    runMetricSyncWorker();
  });

  // Google Ads data sync — 6:00 AM daily, half an hour before the monitor runs,
  // so the agents analyse the night's finished numbers rather than yesterday's.
  // Three months back each time: platforms restate conversions for weeks, so a
  // sync that only fetched the current month would leave the restatements out.
  //
  // Auto only, like everything else in the fleet: on Manual the Ads Monitor says
  // "runs only when clicked", and that includes the numbers.
  cron.schedule('0 6 * * *', () => {
    if (getMode('ads') !== 'auto') return;
    console.log('[SCHEDULER] Running daily Google and Meta ads sync...');
    syncAllClients({ monthsBack: 3 }).catch(err => console.error('[SCHEDULER] Ads sync failed:', err.message));
  });

  // Leads from Meta's own ad forms, every 10 minutes, only for clients whose own
  // switch is on. Not tied to Ads Auto, which would also start paid AI runs.
  cron.schedule('*/10 * * * *', () => {
    if (process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') return;
    runMetaLeadsTick().catch(err => console.error('[SCHEDULER] Meta leads failed:', err.message));
  });

  // Ads anomaly watch — 6:30 AM daily, so a break that happened overnight is
  // already analysed by the time anyone opens the dashboard. Only clients with
  // more than one month of spend are queued; the rest have nothing to compare.
  cron.schedule('30 6 * * *', () => {
    if (getMode('ads') !== 'auto') return;
    console.log('[SCHEDULER] Running daily ads anomaly watch...');
    runDailyAdsWatch();
  });

  // Weekly sweep of stale ads agents — Monday 7 AM, capped per client so a
  // neglected account catches up over a month rather than in one expensive
  // night. Everything else in the fleet stays manual.
  cron.schedule('0 7 * * 1', () => {
    if (getMode('ads') !== 'auto') return;
    console.log('[SCHEDULER] Running weekly ads sweep...');
    runWeeklyAdsSweep();
  });

  // Night queues: blog drafts, SEO audits, videos, SEO fixes, site checks, sign-up forms (NIGHT_JOBS below).
  for (const job of NIGHT_JOBS) {
    cron.schedule(job.cron, () => {
      if (process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') return;
      runNightJob(job);
    }, { timezone: 'Asia/Kolkata' });
  }

  // Google checks — 05:00 IST, after the night's deploys and sort: rechecks the
  // Search Console and GA4 tasks, and whether changed pages were picked up. Only
  // on Auto. Plain API calls, no AI, and nothing for the Mac to do.
  cron.schedule('0 5 * * *', () => {
    if (process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') return;
    runGoogleChecks().then(({ skipped, results }) => {
      if (skipped) console.log(`[SCHEDULER] ${skipped}`);
      for (const r of results) console.log(`[SCHEDULER] Google checks, ${r.client_name}: ${r.error || `${r.tasks_closed} of ${r.tasks_checked} task(s) closed, ${r.pages_to_ask} page(s) to ask Google about`}`);
    }).catch(err => console.error('[SCHEDULER] Google checks failed:', err.message));
  }, { timezone: 'Asia/Kolkata' });

  // Month-end SEO report — 06:00 IST on the 3rd, for the month before. Not the
  // 1st: Search Console's final numbers lag 2-3 days. Plain API calls, no AI.
  // Rows are left as drafts for someone to publish to the portal. Only the
  // first pm2 instance runs it, so cluster mode does not repeat the API calls.
  cron.schedule('0 6 3 * *', () => {
    if (process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') return;
    console.log('[SCHEDULER] Running month-end SEO report fill...');
    runMonthEnd().catch(err => console.error('[SCHEDULER] SEO monthly fill failed:', err.message));
  }, { timezone: 'Asia/Kolkata' });

  // Monthly keyword check — 07:00 IST on the 4th, the day after the report, so
  // positions use the same finished month. Scores candidates for every
  // marketing client; 007 approves them in the Blog Monitor.
  cron.schedule('0 7 4 * *', () => {
    if (process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') return;
    console.log('[SCHEDULER] Running monthly keyword check...');
    runMonthlyKeywords().catch(err => console.error('[SCHEDULER] Keyword check failed:', err.message));
  }, { timezone: 'Asia/Kolkata' });

  // Blog pages losing Google traffic: 07:00 IST on the 5th, after the report
  // and the keyword check. Fills the Blog Monitor's "Losing traffic" list.
  cron.schedule('0 7 5 * *', () => {
    if (process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') return;
    console.log('[SCHEDULER] Running monthly blog traffic check...');
    runBlogDecay().then((results) => {
      for (const r of results) console.log(`[SCHEDULER] Blog traffic, ${r.client_name}: ${r.error || `${r.checked} pages, ${r.flagged} losing traffic`}`);
    }).catch(err => console.error('[SCHEDULER] Blog traffic check failed:', err.message));
  }, { timezone: 'Asia/Kolkata' });

  // Night deploys — 00:30 IST. Deploy in the SEO Monitor only queues a batch;
  // this wakes the Mac's deploy worker for every client's queued batch at once.
  // claimSeoDeploys() refuses outside 00:30-03:00 IST, and the connector's
  // 10-minute sweep catches up inside the window if the Mac was asleep at 00:30.
  cron.schedule('30 0 * * *', () => {
    if (process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') return;
    console.log('[SCHEDULER] Starting night deploys...');
    pushRunSignal('deploy');
  }, { timezone: 'Asia/Kolkata' });

  // Handoff blog posts (sent to the client by hand) — every 4 hours, mark
  // the ones that now appear in the client's sitemap as sent.
  cron.schedule('15 */4 * * *', async () => {
    if (process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') return;
    try {
      const { marked, problems } = await checkHandoffPublished();
      if (marked.length) console.log(`[SCHEDULER] Handoff posts now live: ${marked.map((m) => `#${m.run_id}`).join(', ')}`);
      for (const p of problems) console.warn(`[SCHEDULER] Handoff check, client ${p.client_id}: ${p.error}`);
    } catch (err) {
      console.error('[SCHEDULER] Handoff check failed:', err.message);
    }
  }, { timezone: 'Asia/Kolkata' });

  // Each month's staff salaries, then invoice drafts — 06:15 IST daily, for clients set to auto-draft whose next
  // cycle has started. One invoice per client per period, so a repeat run
  // drafts nothing. A draft waits for staff to approve it in Accounts, unless
  // the client is switched to "Send automatically": then it is approved and
  // emailed here (only this cycle's; an old backlog stays as drafts).
  cron.schedule('15 6 * * *', async () => {
    if (process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') return;
    try {
      const salaries = makeSalaries(db);
      if (salaries) console.log(`[SCHEDULER] Salaries added: ${salaries}`);
    } catch (err) {
      console.error('[SCHEDULER] Adding salaries failed:', err.message);
    }
    try {
      const made = draftDueInvoices(db);
      if (made) console.log(`[SCHEDULER] Invoice drafts made: ${made}`);
    } catch (err) {
      console.error('[SCHEDULER] Invoice drafts failed:', err.message);
    }
    try {
      const { sent, failed } = await autoSendInvoices(db);
      if (sent.length) console.log(`[SCHEDULER] Invoices sent automatically: ${sent.join(', ')}`);
      for (const f of failed) console.warn(`[SCHEDULER] Invoice ${f.invoice_no || `draft #${f.id}`} not sent automatically: ${f.error}`);
    } catch (err) {
      console.error('[SCHEDULER] Automatic invoice sending failed:', err.message);
    }
  }, { timezone: 'Asia/Kolkata' });

  // Overdue invoices: email the team the day after the due date, then weekly
  // (accounts/overdueAlerts.js). Hourly 10:00-18:00 IST only so that a failed
  // email is tried again; each invoice is reported once a week.
  cron.schedule('0 10-18 * * *', async () => {
    if (process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') return;
    try {
      const n = await sendOverdueAlerts(db);
      if (n) console.log(`[SCHEDULER] Overdue invoices reported to the team: ${n}`);
    } catch (err) {
      console.error('[SCHEDULER] Overdue invoice alert failed:', err.message);
    }
  }, { timezone: 'Asia/Kolkata' });

  // Outbound, sending tool "Titan (automatic)" (outboundTitan.js): every
  // minute, send what is due; the service keeps to Mon-Fri 10:00-18:00 IST,
  // approved leads, the do-not-contact list, warm-up caps, random gaps, the
  // pause switch and dry run (on by default). Every 5 minutes, read the
  // mailboxes' inboxes read-only for replies and bounces (also while paused),
  // and email the team about new replies (outboundAlerts.js). First pm2 instance
  // only, so cluster mode never sends twice.
  cron.schedule('* * * * *', () => {
    if (process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') return;
    // Approved backlink emails first, for clients with that on (outreachSending.js): they share the mailboxes' limits and gaps.
    runOutreachSendTick().catch(err => console.error('[SCHEDULER] Outreach send failed:', err.message))
      .then(() => runOutboundSendTick()).catch(err => console.error('[SCHEDULER] Outbound Titan send failed:', err.message));
    // Website enquiries: tell the team, then the automatic emails (enquiryEmails.js). Off until turned on.
    runEnquiryTick().catch(err => console.error('[SCHEDULER] Enquiry emails failed:', err.message));
    // Answers Claude may send without approval, for clients with that on.
    sendAutoReplies().catch(err => console.error('[SCHEDULER] Outbound automatic answers failed:', err.message));
    // "That's confirmed" once they accept the invite, and the reminder on the morning of the call.
    sendMeetingEmails().catch(err => console.error('[SCHEDULER] Outbound meeting emails failed:', err.message));
  });
  cron.schedule('*/5 * * * *', () => {
    if (process.env.NODE_APP_INSTANCE && process.env.NODE_APP_INSTANCE !== '0') return;
    // Then Claude drafts answers to new replies, for clients with that on.
    pollOutboundMailboxes().then(() => { if (queueReplyRuns()) pushRunSignal('growth'); }).catch(err => console.error('[SCHEDULER] Outbound Titan inbox check failed:', err.message));
  });

  // Clean expired sessions — daily at 3 AM
  cron.schedule('0 3 * * *', () => {
    console.log('[SCHEDULER] Cleaning expired sessions...');
    cleanExpiredSessions();
  });

  console.log('[SCHEDULER] ✓ All cron jobs registered.');
}


/**
 * Clean up expired sessions.
 */
function cleanExpiredSessions() {
  try {
    const result = db.prepare("DELETE FROM sessions WHERE expires_at < datetime('now') OR revoked = 1").run();
    console.log(`[SESSIONS] Cleaned ${result.changes} expired sessions`);
  } catch (err) {
    console.error('[SESSIONS] Cleanup error:', err);
  }
}
