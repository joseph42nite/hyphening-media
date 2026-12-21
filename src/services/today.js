/**
 * The Today page: what is waiting for the person signed in, by role.
 *
 * Each section is one kind of work, owned by the roles that can act on it and
 * pointing at the dashboard page (the tab id Dashboard.jsx uses) where it gets
 * done. A section reads the same tables as that page, so the two agree.
 *
 * Sections load one at a time and a failing one is left out: one broken query
 * must not blank the whole page.
 */

import db from '../../database.js';
import { outstandingCount } from './tabNotifications.js';
import { money, formatDate } from './accounts/util.js';
import { gstReturns, describeReturn } from './accounts/gst.js';
import { statementsDue } from './accounts/statementsDue.js';

const ADMIN = ['admin', 'super_admin'];
const SMM = 'ops_social_media_manager';
const EDITOR = 'ops_video_editor';
/** Rows shown per section; the count says how many there are in all. */
const ROWS = 5;

/** Today's date on the server, as YYYY-MM-DD (the same rule as lead reminders). */
export const localToday = () => new Date().toLocaleDateString('en-CA');

const clientName = "COALESCE((SELECT name FROM crm_clients WHERE id = x.client_id), 'Unknown client')";

/** A count and the first few rows of a query that selects from alias x. */
function listed(sql, params, toItem) {
  const count = db.prepare(`SELECT COUNT(*) AS n FROM (${sql})`).get(...params).n;
  const items = count ? db.prepare(`${sql} LIMIT ${ROWS}`).all(...params).map(toItem) : [];
  return { count, items };
}

/** What is left to pay on a return, then the GST it comes from when that differs (monthly payments come off a quarter's). */
function gstDetail(r) {
  const gst = `${money(r.gst_paise)} GST on ${r.invoices} invoice${r.invoices === 1 ? '' : 's'}${r.in_progress ? ' so far' : ''}`;
  return r.pays && r.to_pay_paise !== r.gst_paise ? `${money(r.to_pay_paise)} to pay · ${gst}` : gst;
}

const due = (inv) => inv.total_paise - inv.amount_paid_paise - inv.adjusted_paise;

const SECTIONS = [
  // ---------------------------------------------------------------- accounts
  {
    // GST returns coming due, from the filing set in Accounts → Setup. Each stays until it is marked filed.
    key: 'gst_due', title: 'GST returns due', page: 'accounts', tone: 'warning',
    roles: [], // admin only
    build: ({ today }) => {
      const settings = db.prepare('SELECT * FROM billing_settings WHERE id = 1').get();
      if (!settings) return { count: 0, items: [] };
      const { returns } = gstReturns(db, settings, { today, window: 'today' });
      return {
        count: returns.length,
        tone: returns.some(r => r.overdue) ? 'danger' : 'warning',
        items: returns.slice(0, ROWS).map(r => {
          const d = describeReturn(r);
          return { id: r.key, label: d.label, detail: gstDetail(r), when: d.when };
        }),
      };
    },
  },
  {
    // Finished months with no statement in yet, per bank account. A row clears once its statement is imported.
    key: 'bank_statements', title: 'Bank statements to upload', page: 'accounts', tone: 'warning',
    roles: [], // admin only
    build: ({ today }) => {
      const runs = statementsDue(db, { today });
      return {
        count: runs.length,
        items: runs.slice(0, ROWS).map(r => ({
          id: `${r.bank_account_id}:${r.from}`,
          label: `${r.bank_name}${r.last_four ? ` ••${r.last_four}` : ''}`,
          detail: `${formatDate(r.from)} to ${formatDate(r.to)}`,
          when: `${r.months} month${r.months === 1 ? '' : 's'}`,
          empty_months: { bank_account_id: r.bank_account_id, from: r.from.slice(0, 7), to: r.to.slice(0, 7) },
        })),
      };
    },
  },
  {
    key: 'overdue_invoices', title: 'Overdue invoices', page: 'accounts', tone: 'danger',
    roles: [], // admin only
    build: ({ today }) => listed(
      `SELECT x.*, ${clientName} AS client FROM invoices x
       WHERE x.status IN ('sent', 'partially_paid') AND x.due_on IS NOT NULL AND x.due_on < ?
       ORDER BY x.due_on ASC, x.id ASC`,
      [today],
      (r) => ({ id: r.id, label: `${r.client} · ${r.invoice_no || 'Invoice'}`, detail: `${money(due(r), r.currency)} due`, when: `due ${formatDate(r.due_on)}` }),
    ),
  },
  {
    key: 'invoices_due_today', title: 'Invoices due today', page: 'accounts', tone: 'warning',
    roles: [], // admin only
    build: ({ today }) => listed(
      `SELECT x.*, ${clientName} AS client FROM invoices x
       WHERE x.status IN ('sent', 'partially_paid') AND x.due_on = ?
       ORDER BY x.id ASC`,
      [today],
      (r) => ({ id: r.id, label: `${r.client} · ${r.invoice_no || 'Invoice'}`, detail: `${money(due(r), r.currency)} due` }),
    ),
  },
  {
    key: 'unmatched_credits', title: 'Unmatched bank credits', page: 'accounts', tone: 'warning',
    roles: [], // admin only
    build: () => listed(
      `SELECT x.* FROM bank_lines x WHERE x.direction = 'credit' AND x.status = 'unreconciled'
       ORDER BY x.value_date ASC, x.id ASC`,
      [],
      (r) => ({ id: r.id, label: r.counterparty || r.narration || r.reference, detail: money(r.amount_paise, r.currency), when: formatDate(r.value_date) || r.value_date }),
    ),
  },
  {
    key: 'draft_invoices', title: 'Draft invoices to approve', page: 'accounts', tone: 'info',
    roles: [], // admin only
    build: () => listed(
      `SELECT x.*, ${clientName} AS client FROM invoices x WHERE x.status = 'draft' ORDER BY x.created_at ASC, x.id ASC`,
      [],
      (r) => ({ id: r.id, label: r.client, detail: `${money(r.total_paise, r.currency)} · ${r.description}` }),
    ),
  },

  // ---------------------------------------------------------------- the ops team
  {
    key: 'lead_followups', title: 'Lead follow-ups', page: 'leads', tone: 'warning',
    roles: [SMM], // not the video editor
    build: ({ today }) => listed(
      `SELECT x.* FROM leads x
       WHERE x.follow_up_date IS NOT NULL AND x.follow_up_date <= ? AND x.status NOT IN ('Converted', 'Lost')
       ORDER BY x.follow_up_date ASC, x.id ASC`,
      [today],
      (r) => ({ id: r.id, label: [r.client_name, r.company_name].filter(Boolean).join(' · '), detail: r.status, when: r.follow_up_date < today ? `due ${formatDate(r.follow_up_date)}` : 'today' }),
    ),
  },
  {
    key: 'posts_due', title: 'Posts due today', page: 'calendar', tone: 'info',
    roles: [SMM, EDITOR],
    build: ({ today }) => listed(
      `SELECT x.*, ${clientName} AS client FROM marketing_content_tracker x
       WHERE date(x.date) = ? AND COALESCE(x.status, 'Draft') != 'Posted'
       ORDER BY x.id ASC`,
      [today],
      (r) => ({ id: r.id, label: `${r.client} · ${r.title || r.post_type || 'Post'}`, detail: [r.platform, r.status].filter(Boolean).join(' · ') }),
    ),
  },
  {
    key: 'overdue_tasks', title: 'Overdue tasks', page: 'calendar', tone: 'danger',
    roles: [SMM, EDITOR],
    // The video editor sees the tasks given to them; everyone else sees all of them.
    build: ({ today, user }) => {
      const mine = user.role === EDITOR;
      return listed(
        `SELECT x.*, ${clientName} AS client FROM kanban_tasks x
         WHERE x.status NOT IN ('delivered', 'cancelled') AND x.due_date IS NOT NULL AND date(x.due_date) < ?
           ${mine ? 'AND x.assigned_to = ?' : ''}
         ORDER BY x.due_date ASC, x.id ASC`,
        mine ? [today, user.id] : [today],
        (r) => ({ id: r.id, label: `${r.client} · ${r.title}`, detail: r.status.replace('_', ' '), when: `due ${formatDate(r.due_date)}` }),
      );
    },
  },
  {
    key: 'failed_fixes', title: 'Failed night fixes', page: 'seo', tone: 'danger',
    roles: [SMM],
    build: () => listed(
      `SELECT x.*, ${clientName} AS client FROM (
         SELECT id, client_id, issue, page_url, created_at FROM seo_recommendations WHERE status = 'fix_failed'
         UNION ALL
         SELECT id, client_id, issue, NULL AS page_url, created_at FROM ads_recommendations WHERE status = 'fix_failed'
       ) x ORDER BY x.created_at DESC`,
      [],
      (r) => ({ id: `${r.client_id}-${r.id}`, label: r.client, detail: [r.page_url, r.issue].filter(Boolean).join(' · ') }),
    ),
  },
  {
    key: 'site_changes_ok', title: 'Site changes waiting for your OK', page: 'seo', tone: 'warning',
    roles: [], // admin only
    build: () => listed(
      `SELECT x.*, ${clientName} AS client FROM (
         SELECT id, client_id, issue, page_url, created_at FROM seo_recommendations WHERE status = 'needs_007'
         UNION ALL
         SELECT id, client_id, issue, NULL AS page_url, created_at FROM ads_recommendations WHERE status = 'needs_007'
       ) x ORDER BY x.created_at ASC`,
      [],
      (r) => ({ id: `${r.client_id}-${r.id}`, label: r.client, detail: [r.page_url, r.issue].filter(Boolean).join(' · ') }),
    ),
  },
  {
    key: 'ads_actions', title: 'Ads actions open', page: 'ads', tone: 'info',
    roles: [SMM],
    build: () => listed(
      `SELECT x.*, ${clientName} AS client FROM ads_recommendations x WHERE x.status = 'open' ORDER BY x.created_at DESC`,
      [],
      (r) => ({ id: r.id, label: r.client, detail: r.issue }),
    ),
  },
  {
    key: 'script_replies', title: 'Script replies from clients', page: 'scripts', tone: 'info',
    roles: [SMM, EDITOR],
    build: () => listed(
      `SELECT x.*, ${clientName} AS client FROM marketing_scripts x
       WHERE x.has_unseen_changes = 1 AND x.last_changed_by = 'client' ORDER BY x.updated_at DESC`,
      [],
      (r) => ({ id: r.id, label: `${r.client} · ${r.title}` }),
    ),
  },
  { key: 'audits_due', title: 'SEO audits due', page: 'seo', tone: 'info', roles: [SMM], build: () => ({ count: outstandingCount('seo'), items: [] }) },
  { key: 'manual_tasks', title: 'Manual tasks open', page: 'manual', tone: 'info', roles: [SMM], build: () => ({ count: outstandingCount('manual'), items: [] }) },
  {
    key: 'blog_waiting', title: 'Blog posts waiting for you', page: 'blogmonitor', tone: 'warning',
    roles: [], // admin only
    build: () => listed(
      `SELECT x.*, ${clientName} AS client FROM blog_agent_runs x
       WHERE x.status = 'ready' OR (x.status = 'approved' AND x.error IS NOT NULL)
       ORDER BY COALESCE(x.finished_at, x.updated_at) ASC`,
      [],
      (r) => ({ id: r.id, label: `${r.client} · ${r.title || 'Untitled draft'}`, detail: r.status === 'ready' ? 'ready to approve' : 'failed to publish' }),
    ),
  },
];

/** Section keys a role sees, in page order. Admins see every section. */
export function sectionsFor(role) {
  if (ADMIN.includes(role)) return SECTIONS.map(s => s.key);
  return SECTIONS.filter(s => s.roles.includes(role)).map(s => s.key);
}

/**
 * The Today page for one user: { date, role, total, sections: [{ key, title,
 * page, tone, count, items: [{ id, label, detail?, when?, empty_months? }] }] }.
 * empty_months is what the "No transactions" button on a bank statement row sends.
 */
export function todayFor(user, { today = localToday() } = {}) {
  const keys = new Set(sectionsFor(user.role));
  const sections = [];
  for (const s of SECTIONS) {
    if (!keys.has(s.key)) continue;
    try {
      const { count, items, tone } = s.build({ today, user });
      sections.push({ key: s.key, title: s.title, page: s.page, tone: tone || s.tone, count, items });
    } catch (err) {
      console.error(`[TODAY] ${s.key} failed:`, err.message);
    }
  }
  return { date: today, role: user.role, total: sections.reduce((n, s) => n + s.count, 0), sections };
}
