import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';

// auth.js reads the secret when it loads; tests don't load .env.
process.env.JWT_ACCESS_SECRET ||= 'today-test-secret';

const { default: db } = await import('../../database.js');
const { todayFor, sectionsFor } = await import('../services/today.js');
const { listBankLines } = await import('../services/accounts/reconcile.js');
const { default: todayRouter } = await import('../routes/today.js');

// One transaction rolled back at the end, so the local database is left as it was.
beforeAll(() => db.exec('BEGIN'));
afterAll(() => db.exec('ROLLBACK'));

const TODAY = '2026-12-16';
const keys = (out) => out.sections.map(s => s.key);
const section = (out, key) => out.sections.find(s => s.key === key);

function makeUser(role) {
  const id = db.prepare("INSERT INTO users (email, password_hash, name, role, is_active) VALUES (?, 'x', ?, ?, 1)")
    .run(`today-${role}-${Math.random()}@test.localhost`, `Today ${role}`, role).lastInsertRowid;
  return { id: Number(id), role };
}
function makeClient() {
  return Number(db.prepare("INSERT INTO crm_clients (name, client_type, is_active) VALUES (?, 'marketing', 1)")
    .run(`Today client ${Math.random()}`).lastInsertRowid);
}

describe('who sees which sections', () => {
  it('gives money work to admins only', () => {
    const money = ['overdue_invoices', 'invoices_due_today', 'unmatched_credits', 'draft_invoices'];
    for (const role of ['admin', 'super_admin']) expect(sectionsFor(role)).toEqual(expect.arrayContaining(money));
    for (const role of ['ops_social_media_manager', 'ops_video_editor', 'cinematographer', 'api_readonly', 'accounts']) {
      for (const key of money) expect(sectionsFor(role)).not.toContain(key);
    }
  });

  it('gives the social media manager no money and no admin-only work', () => {
    const smm = sectionsFor('ops_social_media_manager');
    expect(smm).toContain('lead_followups');
    expect(smm).toContain('failed_fixes');
    expect(smm).toContain('posts_due');
    expect(smm).not.toContain('overdue_invoices');
    expect(smm).not.toContain('site_changes_ok');
    expect(smm).not.toContain('blog_waiting');
  });

  it('gives the video editor posts, tasks and scripts only, no lead follow-ups', () => {
    expect(sectionsFor('ops_video_editor')).toEqual(['posts_due', 'overdue_tasks', 'script_replies']);
  });

  it('gives admins every section and API-only logins none', () => {
    expect(sectionsFor('admin')).toContain('overdue_invoices');
    expect(sectionsFor('super_admin')).toContain('site_changes_ok');
    expect(sectionsFor('api_readonly')).toEqual([]);
    expect(sectionsFor('cinematographer')).toEqual([]);
  });
});

describe('what each section finds', () => {
  let clientId;
  let editor;
  beforeAll(() => {
    clientId = makeClient();
    editor = makeUser('ops_video_editor');
  });

  it('counts overdue and due-today invoices from the due date, and drafts', () => {
    const ins = db.prepare(`INSERT INTO invoices (client_id, invoice_no, status, period_from, description, subtotal_paise, total_paise, amount_paid_paise, due_on)
      VALUES (?, ?, ?, ?, 'Retainer', 100000, 118000, ?, ?)`);
    const before = todayFor({ id: 0, role: 'admin' }, { today: TODAY });
    ins.run(clientId, `T-${Math.random()}`, 'sent', '2026-10-01', 0, '2026-12-10');
    ins.run(clientId, `T-${Math.random()}`, 'partially_paid', '2026-11-01', 18000, TODAY);
    ins.run(clientId, `T-${Math.random()}`, 'paid', '2026-09-01', 118000, '2026-12-01');
    db.prepare(`INSERT INTO invoices (client_id, status, period_from, description, subtotal_paise, total_paise)
      VALUES (?, 'draft', '2026-12-01', 'December', 100000, 118000)`).run(clientId);
    const after = todayFor({ id: 0, role: 'admin' }, { today: TODAY });

    expect(section(after, 'overdue_invoices').count - section(before, 'overdue_invoices').count).toBe(1);
    expect(section(after, 'invoices_due_today').count - section(before, 'invoices_due_today').count).toBe(1);
    expect(section(after, 'draft_invoices').count - section(before, 'draft_invoices').count).toBe(1);
    const dueToday = section(after, 'invoices_due_today').items.find(i => i.detail === 'INR 1,000.00 due');
    expect(dueToday).toBeTruthy();
    expect(section(after, 'overdue_invoices').page).toBe('accounts');
  });

  it('counts only the bank credits Money in lists: not sorted ones, nor those from before the books start', () => {
    const credits = () => section(todayFor({ id: 0, role: 'admin' }, { today: TODAY }), 'unmatched_credits').count;
    const before = credits();
    const bank = db.prepare("INSERT INTO our_bank_accounts (bank_name, last_four) VALUES ('Today Bank', '4321')").run().lastInsertRowid;
    const ins = db.prepare(`INSERT INTO bank_lines (bank_account_id, reference, value_date, amount_paise, direction, category)
      VALUES (?, ?, ?, 100000, ?, ?)`);
    ins.run(bank, 'TODAY-OLD', '2000-01-01', 'credit', null);
    ins.run(bank, 'TODAY-SORTED', '2026-12-10', 'credit', 'other_income');
    ins.run(bank, 'TODAY-OUT', '2026-12-10', 'debit', null);
    expect(credits()).toBe(before);
    ins.run(bank, 'TODAY-WAITING', '2026-12-10', 'credit', null);
    expect(credits() - before).toBe(1);
    expect(credits()).toBe(listBankLines(db).length);
  });

  it('lists lead follow-ups due on or before today, not converted or lost ones', () => {
    const before = section(todayFor({ id: 0, role: 'admin' }, { today: TODAY }), 'lead_followups').count;
    const ins = db.prepare("INSERT INTO leads (client_name, follow_up_date, status) VALUES (?, ?, ?)");
    ins.run('Due lead', '2026-12-15', 'Follow Up');
    ins.run('Today lead', TODAY, 'New');
    ins.run('Later lead', '2026-12-20', 'New');
    ins.run('Lost lead', '2026-12-01', 'Lost');
    expect(section(todayFor({ id: 0, role: 'admin' }, { today: TODAY }), 'lead_followups').count - before).toBe(2);
  });

  it('shows the video editor only the overdue tasks given to them', () => {
    const other = makeUser('ops_social_media_manager');
    const ins = db.prepare("INSERT INTO kanban_tasks (client_id, title, status, assigned_to, due_date) VALUES (?, ?, ?, ?, ?)");
    const editorBefore = section(todayFor(editor, { today: TODAY }), 'overdue_tasks').count;
    const smmBefore = section(todayFor(other, { today: TODAY }), 'overdue_tasks').count;
    ins.run(clientId, 'Mine, late', 'in_progress', editor.id, '2026-12-14');
    ins.run(clientId, 'Theirs, late', 'todo', other.id, '2026-12-14');
    ins.run(clientId, 'Mine, delivered', 'delivered', editor.id, '2026-12-14');
    ins.run(clientId, 'Mine, due today', 'todo', editor.id, TODAY);
    expect(section(todayFor(editor, { today: TODAY }), 'overdue_tasks').count - editorBefore).toBe(1);
    expect(section(todayFor(other, { today: TODAY }), 'overdue_tasks').count - smmBefore).toBe(2);
  });

  it('caps the rows but not the count', () => {
    const ins = db.prepare("INSERT INTO leads (client_name, follow_up_date, status) VALUES (?, '2026-12-01', 'New')");
    for (let i = 0; i < 7; i++) ins.run(`Bulk lead ${i}`);
    const s = section(todayFor({ id: 0, role: 'admin' }, { today: TODAY }), 'lead_followups');
    expect(s.count).toBeGreaterThanOrEqual(7);
    expect(s.items.length).toBe(5);
  });

  it('adds every section count into the total', () => {
    const out = todayFor({ id: 0, role: 'admin' }, { today: TODAY });
    expect(out.total).toBe(out.sections.reduce((n, s) => n + s.count, 0));
    expect(out.date).toBe(TODAY);
    expect(keys(out)).toContain('blog_waiting');
  });
});

describe('GET /api/today', () => {
  let server;
  let base;
  const tokens = {};
  beforeAll(async () => {
    const app = express();
    app.use(cookieParser());
    app.use('/api/today', todayRouter);
    await new Promise(r => { server = app.listen(0, '127.0.0.1', r); });
    base = `http://127.0.0.1:${server.address().port}`;
    for (const role of ['admin', 'ops_video_editor']) {
      tokens[role] = jwt.sign({ userId: makeUser(role).id }, process.env.JWT_ACCESS_SECRET, { expiresIn: '5m' });
    }
  });
  afterAll(() => server?.close());

  const as = (role) => fetch(`${base}/api/today`, { headers: role ? { Cookie: `access_token=${tokens[role]}` } : {} });

  it('needs a login', async () => {
    expect((await as(null)).status).toBe(401);
  });

  it('answers each role with its own sections', async () => {
    const admin = await (await as('admin')).json();
    expect(admin.role).toBe('admin');
    expect(keys(admin)).toContain('overdue_invoices');
    const editor = await (await as('ops_video_editor')).json();
    expect(keys(editor)).toEqual(sectionsFor('ops_video_editor'));
    expect(keys(editor)).not.toContain('overdue_invoices');
  });
});

describe('where a row opens', () => {
  it('names the client and item, and sends site work to the Site changes page', () => {
    const id = makeClient();
    db.prepare('UPDATE crm_clients SET seo_enabled = 1 WHERE id = ?').run(id);
    const audit = db.prepare("INSERT INTO seo_audits (client_id, audit_type, url) VALUES (?, 'schema', 'https://x.test/')").run(id).lastInsertRowid;
    const add = (status, created, superseded = null) => Number(db.prepare(`
      INSERT INTO seo_recommendations (audit_id, client_id, priority, metric, issue, action_required, status, fix_error, created_at, superseded_by_audit_id)
      VALUES (?, ?, 'High', 'm', 'i', 's', ?, 'Deploy rolled back: x', ?, ?)`).run(audit, id, status, created, superseded).lastInsertRowid);
    const admin = { id: 0, role: 'admin' };
    const before = section(todayFor(admin, { today: TODAY }), 'site_changes_ok').count;
    const ok = add('needs_007', '2000-01-01 00:00:00');
    add('needs_007', '2000-01-01 00:00:00', audit); // a newer audit replaced it
    const failed = add('fix_failed', '2999-01-01 00:00:00');

    const out = todayFor(admin, { today: TODAY });
    const waiting = section(out, 'site_changes_ok');
    expect(waiting.count).toBe(before + 1);
    expect(waiting).toMatchObject({ page: 'sitechanges', go: { bucket: 'needs_ok' } });
    expect(waiting.items[0].go).toEqual({ client_id: id, bucket: 'needs_ok', item: `site-${ok}` });
    expect(section(out, 'failed_fixes').items[0].go).toEqual({ client_id: id, bucket: 'retry', item: `site-${failed}` });
    expect(section(out, 'failed_fixes').page).toBe('sitechanges');
    // That page is admin only.
    expect(section(todayFor({ id: 0, role: 'ops_social_media_manager' }, { today: TODAY }), 'failed_fixes').page).toBe('seo');
  });
});
