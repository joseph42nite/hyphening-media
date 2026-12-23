/**
 * Recommendations from the Brain and Outbound runs, as work to close.
 *
 * One row, shown where the work happens:
 *   ask_client, by_hand  Outbound tab and Manual tasks (manualTasks.js)
 *   site_change          Outbound tab and the SEO Monitor's Site changes,
 *                        "You do by hand" (siteChanges.js). The night worker
 *                        never takes these.
 *   reply                Outbound tab only
 * Both other pages read this table live and close through closeGrowthTask, so
 * an item done in one place is done everywhere. Their key is 'growth-<id>'.
 */

import db from '../../database.js';

export const REC_KINDS = ['ask_client', 'by_hand', 'site_change', 'reply'];
const PRIORITY = { high: 'High', medium: 'Medium', low: 'Low' };
const CARD_LABEL = {
  brain_build: 'Brain', competitor_research: 'Competitor profiles', outbound_prospects: 'Find prospects', outbound_phones: 'Phone lookup',
  outbound_replies: 'Suggest replies', outbound_retro: 'Outbound weekly review', outbound_deliverability: 'Sending domain check',
};
const norm = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
const cut = (v, n) => String(v || '').trim().slice(0, n) || null;

/** 'growth-12' → 12, or null for any other key. */
export function parseGrowthKey(key) {
  const m = /^growth-(\d+)$/.exec(String(key));
  return m ? Number(m[1]) : null;
}

/**
 * Store a run's recommendations. The same title already open, or turned down
 * before, is not added again. One marked done is: the problem came back.
 */
export function addRecommendations(run, recs, kind = null) {
  const seen = new Set(db.prepare("SELECT title FROM growth_recommendations WHERE client_id = ? AND card_key = ? AND kind != 'reply' AND status IN ('open', 'dismissed')")
    .all(run.client_id, run.card_key).map((r) => norm(r.title)));
  const insert = db.prepare('INSERT INTO growth_recommendations (run_id, client_id, monitor, card_key, title, detail, priority, kind, page_url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
  let n = 0;
  for (const r of (Array.isArray(recs) ? recs : []).slice(0, 30)) {
    const title = cut(r?.title, 200);
    const k = kind || (['ask_client', 'by_hand', 'site_change'].includes(r?.kind) ? r.kind : 'by_hand');
    if (!title || (k !== 'reply' && seen.has(norm(title)))) continue;
    seen.add(norm(title));
    insert.run(run.id, run.client_id, run.monitor, run.card_key, title, cut(r?.detail, 4000),
      PRIORITY[r?.priority] ? r.priority : 'medium', k, /^https?:\/\//.test(r?.page_url || '') ? cut(r.page_url, 500) : null);
    n++;
  }
  return n;
}

/** status: open, done, dismissed, or 'closed' for both of the last two (newest first). */
export function listRecommendations(clientId, { monitor, status = 'open' } = {}) {
  const where = ['client_id = ?'];
  const params = [clientId];
  if (monitor) { where.push('monitor = ?'); params.push(monitor); }
  if (status === 'closed') where.push("status != 'open'");
  else if (status) { where.push('status = ?'); params.push(status); }
  const order = status === 'closed' ? 'COALESCE(closed_at, updated_at) DESC, id DESC'
    : "CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, id DESC";
  return db.prepare(`SELECT * FROM growth_recommendations WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT 200`).all(...params);
}

const get = (id, clientId) => db.prepare('SELECT * FROM growth_recommendations WHERE id = ? AND (? IS NULL OR client_id = ?)').get(id, clientId, clientId);

/** how: 'done', or 'skip' (not doing it: say why). */
export function closeGrowthTask(id, how, { note = '', user, clientId = null } = {}) {
  const rec = get(id, clientId);
  if (!rec) return { status: 404, error: 'Task not found' };
  if (rec.status !== 'open') return { status: 409, error: `This is already ${rec.status === 'done' ? 'done' : 'marked not doing'}` };
  const text = cut(note, 500);
  if (how === 'skip' && !text) return { status: 400, error: 'Say why it is not being done' };
  db.prepare(`UPDATE growth_recommendations SET status = ?, closed_note = ?, closed_by = ?, closed_at = datetime('now'), updated_at = datetime('now') WHERE id = ?`)
    .run(how === 'done' ? 'done' : 'dismissed', text, user?.email || 'admin', rec.id);
  return { status: 200 };
}

export function reopenGrowthTask(id, { clientId = null } = {}) {
  const rec = get(id, clientId);
  if (!rec) return { status: 404, error: 'Task not found' };
  if (rec.status === 'open') return { status: 409, error: 'This is already open' };
  db.prepare("UPDATE growth_recommendations SET status = 'open', closed_note = NULL, closed_by = NULL, closed_at = NULL, updated_at = datetime('now') WHERE id = ?").run(rec.id);
  return { status: 200 };
}

/** Move an item between the lists (a run sorted it wrong). Reply drafts stay replies. */
export function setGrowthTaskKind(id, kind, { clientId = null } = {}) {
  const rec = get(id, clientId);
  if (!rec) return { status: 404, error: 'Task not found' };
  if (rec.kind === 'reply' || kind === 'reply' || !REC_KINDS.includes(kind)) return { status: 400, error: 'Choose ask the client, by hand or website change' };
  db.prepare("UPDATE growth_recommendations SET kind = ?, updated_at = datetime('now') WHERE id = ?").run(kind, rec.id);
  return { status: 200 };
}

export function assignGrowthTask(id, email) {
  if (!get(id, null)) return { status: 404, error: 'Task not found' };
  db.prepare('UPDATE growth_recommendations SET assigned_to = ? WHERE id = ?').run(email || null, id);
  return { status: 200 };
}

/** Open items of the given kinds, in the shape the SEO and ads findings have. */
export function openGrowthTasks(kinds, clientId = null) {
  return db.prepare(`
    SELECT * FROM growth_recommendations
    WHERE status = 'open' AND kind IN (${kinds.map(() => '?').join(',')}) AND (? IS NULL OR client_id = ?)
  `).all(...kinds, clientId, clientId).map((r) => ({
    key: `growth-${r.id}`, id: r.id, client_id: r.client_id, fleet: 'growth', kind: r.kind, card: CARD_LABEL[r.card_key] || r.card_key,
    priority: PRIORITY[r.priority], issue: r.title, action_required: r.detail || '', page_url: r.page_url,
    assigned_to: r.assigned_to, status: r.status, created_at: r.created_at,
  }));
}
