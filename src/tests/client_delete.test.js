/**
 * Deleting a client. Invoices are billing and GST records, so a client that has
 * any is refused with a message the portal can act on (it used to fail with
 * "Internal server error"); it becomes a past client instead.
 */

import { describe, it, expect } from 'vitest';
import db from '../../database.js';
import router from '../routes/clients.js';

const handler = (method, path) => {
  const layer = router.stack.find(l => l.route?.path === path && l.route.methods[method]);
  return layer.route.stack[layer.route.stack.length - 1].handle;
};

async function call(method, path, { params = {}, body = {} } = {}) {
  const res = { statusCode: 200, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } };
  const userId = db.prepare('SELECT id FROM users LIMIT 1').get()?.id ?? null;
  await handler(method, path)({ params, body, query: {}, ip: '127.0.0.1', user: { id: userId, email: 'test@example.com', role: 'admin' } }, res);
  return res;
}

const addClient = (name) => Number(db.prepare('INSERT INTO crm_clients (name) VALUES (?)').run(name).lastInsertRowid);
const exists = (id) => !!db.prepare('SELECT 1 FROM crm_clients WHERE id = ?').get(id);

describe('deleting a client', () => {
  it('deletes one without invoices', async () => {
    const id = addClient('Delete me');
    const res = await call('delete', '/:id', { params: { id: String(id) } });
    expect(res.statusCode).toBe(200);
    expect(exists(id)).toBe(false);
  });

  it('refuses one with invoices, says why, and keeps the invoice', async () => {
    const id = addClient('Invoiced client');
    const inv = Number(db.prepare("INSERT INTO invoices (client_id, status, description, subtotal_paise, total_paise) VALUES (?, 'paid', 'old', 100, 100)").run(id).lastInsertRowid);
    try {
      const res = await call('delete', '/:id', { params: { id: String(id) } });
      expect(res.statusCode).toBe(409);
      expect(res.body).toMatchObject({ code: 'HAS_INVOICES', invoice_count: 1 });
      expect(res.body.error).toContain('1 invoice in Accounts');
      expect(exists(id)).toBe(true);
      expect(db.prepare('SELECT 1 FROM invoices WHERE id = ?').get(inv)).toBeTruthy();

      await call('patch', '/:id', { params: { id: String(id) }, body: { is_active: false } });
      expect(db.prepare('SELECT is_active FROM crm_clients WHERE id = ?').get(id).is_active).toBe(0);
    } finally {
      db.prepare('DELETE FROM invoices WHERE id = ?').run(inv);
      db.prepare('DELETE FROM crm_clients WHERE id = ?').run(id);
    }
  });
});

describe('artist curation', () => {
  it('has no curation clients left and takes no new ones', async () => {
    expect(db.prepare("SELECT COUNT(*) AS n FROM crm_clients WHERE client_type <> 'marketing'").get().n).toBe(0);
    const res = await call('post', '/', { body: { name: 'A venue', client_type: 'artist_curation' } });
    expect(res.statusCode).toBe(400);
  });
});
