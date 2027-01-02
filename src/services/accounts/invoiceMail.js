/**
 * Accounts — where invoice emails are sent from: the customer service mailbox
 * saved in Outbound → Settings → Website enquiries, so its app password is
 * kept in one place. Without one, mailer.js and its SMTP settings are used.
 *
 * Only the live server uses the mailbox. In development and tests, messages go
 * through mailer.js (data/outbox), so a copy of the live database never emails
 * a client.
 */

import { sendMail, mailMode, mailFrom } from '../mailer.js';
import { enquiryClientId, mailboxOf } from '../enquiryEmails.js';
import { mailError, openTransport } from '../outboundTitan.js';

const FROM_NAME = 'Hyphening Media';
const WHERE = 'Outbound → Settings → Website enquiries';

function mailbox() {
  if (process.env.NODE_ENV !== 'production') return null;
  const clientId = enquiryClientId();
  return (clientId && mailboxOf(clientId)) || null;
}

const usable = (box) => Boolean(box?.password_enc && box.is_active);
const wrongPassword = (email) => `The mail server did not accept the password for ${email}. Save a new app password in ${WHERE} and press Test.`;

/**
 * For the Accounts screen: { mode, from, problem }. `problem` says in plain
 * words why invoices can't be emailed, or probably can't (the last test failed).
 */
export function invoiceMailStatus() {
  const box = mailbox();
  if (usable(box)) {
    const failed = /SMTP failed: ([^;]*)/.exec(box.last_test_result || '')?.[1];
    const problem = !failed ? null
      : /\b535\b|login|password|credential/i.test(failed) ? wrongPassword(box.email)
        : `The last test of ${box.email} failed. Press Test in ${WHERE} to see why.`;
    return { mode: 'smtp', from: `${FROM_NAME} <${box.email}>`, problem };
  }
  const mode = mailMode();
  if (mode !== 'off') return { mode, from: mailFrom(), problem: null };
  const problem = !box ? `Add the customer service mailbox in ${WHERE}.`
    : !box.password_enc ? `Add the app password for ${box.email} in ${WHERE}.`
      : `${box.email} is switched off in ${WHERE}.`;
  return { mode, from: box?.email || null, problem };
}

/** Send one message to a client. Rejects with a reason staff can act on. */
export async function sendInvoiceMail(message) {
  const box = mailbox();
  if (!usable(box)) {
    const { mode, problem } = invoiceMailStatus();
    if (mode === 'off') throw new Error(problem);
    return sendMail(message);
  }
  let t;
  try {
    t = await openTransport(box);
    const info = await t.sendMail({ ...message, from: { name: FROM_NAME, address: box.email } });
    return { mode: 'smtp', messageId: info.messageId, rejected: info.rejected || [] };
  } catch (err) {
    throw new Error(err.code === 'EAUTH' || err.responseCode === 535 ? wrongPassword(box.email) : `${box.email}: ${mailError(err)}`);
  } finally { t?.close?.(); }
}
