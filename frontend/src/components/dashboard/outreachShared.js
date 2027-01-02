/** Labels, the Gmail compose link and backlink gap lines for the Outreach section (Manual tasks tab) and the SEO Monitor. */

export const KIND_LABEL = {
  broken_link: 'Broken link', competitor_gap: 'Competitor gap', mention: 'Mention',
  quote_request: 'Quote request', article_pitch: 'Article pitch',
};

/** Where a pasted journalist request came from (QUOTE_SOURCES in src/services/outreach.js). */
export const SOURCE_LABEL = {
  qwoted: 'Qwoted', featured: 'Featured.com', sourcebottle: 'SourceBottle', hab2bw: 'Help a B2B Writer',
  journorequest: '#journorequest', email: 'Email', other: 'Other',
};

export const STATUS_LABEL = {
  to_approve: 'To approve', follow_up_to_approve: 'Follow-up to approve', to_send: 'To send', follow_up_to_send: 'Follow-up to send',
  drafting: 'Drafting…', client_review: 'With the client', sent: 'Sent, waiting', replied: 'Replied', won: 'Won', lost: 'Lost', rejected: 'Rejected',
};

/** The views, by status. */
export const VIEWS = [
  { id: 'approve', label: 'To approve', statuses: ['drafting', 'to_approve', 'follow_up_to_approve'] },
  { id: 'client', label: 'With client', statuses: ['client_review'] },
  { id: 'send', label: 'To send', statuses: ['to_send', 'follow_up_to_send'] },
  { id: 'waiting', label: 'Waiting', statuses: ['sent', 'replied'] },
  { id: 'done', label: 'Done', statuses: ['won', 'lost'] },
];

/**
 * A new Gmail message in the signed-in account, with To, subject and body
 * filled in. Nobody is CC'd. Gmail adds the sender's signature; closing it unsent keeps it as
 * a draft. Nothing is sent by the portal.
 */
export function gmailComposeUrl(p) {
  const q = new URLSearchParams({ view: 'cm', fs: '1', to: p.contact_email || '', su: p.email_subject || '', body: p.email_body || '' });
  return `https://mail.google.com/mail/?${q.toString()}`;
}

/** "due 5 Dec" (red when today or past) for a quote request's deadline, or null. */
export function deadlineBadge(deadline) {
  if (!deadline) return null;
  const d = new Date(`${deadline}T23:59:59+05:30`);
  if (Number.isNaN(d.getTime())) return null;
  return { text: `due ${d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`, urgent: d.getTime() - Date.now() < 36 * 3600000 };
}

/** Who sent it by hand, once it is sent. Nobody is picked beforehand. */
export const sentBy = (p) => (p.sent_at && !p.mailbox_id && p.assignee_name) || null;

/** Links only for real pages: a request pasted without a link has a "quote:" id. */
export const isWebUrl = (u) => /^https?:\/\//i.test(u || '');

/** "10 Nov" from a server timestamp (UTC, "YYYY-MM-DD HH:MM:SS"). */
export function gapDay(ts) {
  const d = new Date(`${String(ts).replace(' ', 'T')}Z`);
  return Number.isNaN(d.getTime()) ? String(ts).slice(0, 10) : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

/** One line for a competitor's latest backlink gap report, or null when none has run. */
export function gapSummary(gap) {
  if (!gap) return null;
  const parts = [`Gap checked ${gapDay(gap.checkedAt)}`];
  if (gap.untyped) parts.push(`${gap.untyped} domains not sorted (re-run to sort)`);
  else parts.push(`${gap.directories} directories`, `${gap.news_pr} PR`, `${gap.outreach} for outreach`);
  return parts.join(' · ');
}
