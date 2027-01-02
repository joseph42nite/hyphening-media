/**
 * Outbound mail, over SMTP from our own address. On the live server, invoices
 * and reminders go from the customer service mailbox instead when it is set up
 * (accounts/invoiceMail.js).
 * Configured entirely from .env: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS,
 * MAIL_FROM (e.g. "Hyphening Media Accounts <accounts@hypheningmedia.com>").
 *
 * Without SMTP settings:
 *   - in production, mail is OFF: sending fails with a clear message and the
 *     invoice records that it was not sent;
 *   - in development, each message is written to data/outbox/*.eml instead,
 *     so the flow can be tried without mailing anybody.
 */

import fs from 'fs';
import path from 'path';
import nodemailer from 'nodemailer';

let transporter = null;

export function mailMode() {
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) return 'smtp';
  if (process.env.NODE_ENV !== 'production') return 'outbox';
  return 'off';
}

export function mailFrom() {
  return process.env.MAIL_FROM || process.env.SMTP_USER || 'Hyphening Media <accounts@localhost>';
}

function getTransporter() {
  if (!transporter) {
    const port = Number(process.env.SMTP_PORT) || 465;
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port,
      secure: port === 465, // 465 = implicit TLS; 587 upgrades with STARTTLS
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
    });
  }
  return transporter;
}

const OUTBOX = () => process.env.MAIL_OUTBOX_DIR || path.join(path.dirname(process.env.DB_PATH || './data/ops_dashboard.db'), 'outbox');

/**
 * Send one message. Resolves with { mode, messageId, file? }; rejects when
 * mail is off or the server refuses it.
 */
export async function sendMail({ to, subject, text, html, attachments = [], replyTo }) {
  const mode = mailMode();
  if (!to?.length) throw new Error('No email address to send to.');
  const message = { from: mailFrom(), to, subject, text, html, attachments, replyTo };

  if (mode === 'off') throw new Error('Mail is not set up on this server (SMTP_HOST, SMTP_USER, SMTP_PASS).');

  if (mode === 'outbox') {
    const t = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: 'unix' });
    const info = await t.sendMail(message);
    fs.mkdirSync(OUTBOX(), { recursive: true });
    const file = path.join(OUTBOX(), `${new Date().toISOString().replace(/[:.]/g, '-')}-${subject.replace(/[^A-Za-z0-9-]+/g, '_').slice(0, 60)}.eml`);
    fs.writeFileSync(file, info.message);
    return { mode, messageId: info.messageId, file };
  }

  const info = await getTransporter().sendMail(message);
  return { mode, messageId: info.messageId, rejected: info.rejected || [] };
}
