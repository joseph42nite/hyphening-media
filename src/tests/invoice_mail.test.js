import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const outbox = fs.mkdtempSync(path.join(os.tmpdir(), 'invoice-mail-'));
process.env.MAIL_OUTBOX_DIR = outbox;
process.env.OUTBOUND_MAILBOX_KEY ||= 'b'.repeat(64);
for (const k of ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'MAIL_FROM']) delete process.env[k];

const { default: db } = await import('../../database.js');
const titan = await import('../services/outboundTitan.js');
const { enquiryClientId } = await import('../services/enquiryEmails.js');
const { invoiceMailStatus, sendInvoiceMail } = await import('../services/accounts/invoiceMail.js');

const EMAIL = 'customer.service@hyphening.test';
const message = { to: ['client@client.test'], subject: 'Invoice T-1', text: 'Hello', attachments: [{ filename: 'T-1.pdf', content: Buffer.from('x') }] };
const nodeEnv = process.env.NODE_ENV;
let agency; let send; let close; let used;

beforeAll(() => {
  db.exec('BEGIN');
  if (!enquiryClientId()) db.prepare("INSERT INTO crm_clients (name, client_type, is_active) VALUES ('Hyphening Media', 'marketing', 1)").run();
  agency = enquiryClientId();
});
afterAll(() => { db.exec('ROLLBACK'); process.env.NODE_ENV = nodeEnv; fs.rmSync(outbox, { recursive: true, force: true }); });

beforeEach(() => {
  process.env.NODE_ENV = 'production';
  db.prepare("DELETE FROM outbound_mailboxes WHERE client_id = ? AND purpose = 'enquiry'").run(agency);
  used = [];
  send = vi.fn(async () => ({ messageId: '<1@x>', rejected: [] }));
  close = vi.fn();
  titan._setFactories({ transport: async (b) => { used.push(b.email); return { sendMail: send, close }; } });
});

const addMailbox = (fields = {}) => {
  const r = titan.saveMailbox(agency, { email: EMAIL, from_name: 'Customer Service', password: 'app-password' }, null, { purpose: 'enquiry' });
  expect(r.error).toBeUndefined();
  for (const [k, v] of Object.entries(fields)) db.prepare(`UPDATE outbound_mailboxes SET ${k} = ? WHERE id = ?`).run(v, r.mailbox.id);
};

describe('where invoice emails are sent from', () => {
  it('is the customer service mailbox, under the company name', async () => {
    addMailbox();
    expect(invoiceMailStatus()).toEqual({ mode: 'smtp', from: `Hyphening Media <${EMAIL}>`, problem: null });
    expect(await sendInvoiceMail(message)).toMatchObject({ mode: 'smtp', messageId: '<1@x>' });
    expect(used).toEqual([EMAIL]);
    expect(send).toHaveBeenCalledWith({ ...message, from: { name: 'Hyphening Media', address: EMAIL } });
    expect(close).toHaveBeenCalled();
  });

  it('says so when the last test was refused, and when sending is refused', async () => {
    addMailbox({ last_test_result: 'SMTP failed: Invalid login: 535-5.7.8 Username and Password not accepted.; IMAP failed: Invalid credentials' });
    expect(invoiceMailStatus().problem).toMatch(/did not accept the password for customer\.service@/);
    send.mockRejectedValueOnce(Object.assign(new Error('Invalid login: 535-5.7.8'), { code: 'EAUTH', responseCode: 535 }));
    await expect(sendInvoiceMail(message)).rejects.toThrow(/Save a new app password/);
    expect(close).toHaveBeenCalled();
    send.mockRejectedValueOnce(new Error('connect ETIMEDOUT'));
    await expect(sendInvoiceMail(message)).rejects.toThrow(`${EMAIL}: connect ETIMEDOUT`);
  });

  it('only minds the sending half of the test', () => {
    addMailbox({ last_test_result: 'SMTP ok; IMAP failed: Invalid credentials' });
    expect(invoiceMailStatus().problem).toBeNull();
  });

  it('says what is missing: no mailbox, no password, or switched off', async () => {
    expect(invoiceMailStatus()).toMatchObject({ mode: 'off', problem: expect.stringMatching(/^Add the customer service mailbox/) });
    await expect(sendInvoiceMail(message)).rejects.toThrow(/Add the customer service mailbox/);
    addMailbox({ password_enc: null });
    expect(invoiceMailStatus().problem).toMatch(/^Add the app password/);
    db.prepare("DELETE FROM outbound_mailboxes WHERE client_id = ? AND purpose = 'enquiry'").run(agency);
    addMailbox({ is_active: 0 });
    expect(invoiceMailStatus().problem).toMatch(/switched off/);
    await expect(sendInvoiceMail(message)).rejects.toThrow(/switched off/);
    expect(send).not.toHaveBeenCalled();
  });

  it('never uses the mailbox away from the live server', async () => {
    addMailbox();
    process.env.NODE_ENV = 'development';
    expect(invoiceMailStatus().mode).toBe('outbox');
    expect((await sendInvoiceMail(message)).mode).toBe('outbox');
    expect(send).not.toHaveBeenCalled();
    expect(fs.readdirSync(outbox)).toHaveLength(1);
  });
});
