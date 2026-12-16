/**
 * Accounts: billing our clients and checking what they actually paid.
 * Admins only (admin and super_admin).
 *
 *   GET  /api/accounts/overview                 settings, our bank accounts, client billing, mail status
 *   PUT  /api/accounts/settings                 our details on the invoice, tax %, days to pay
 *   POST /api/accounts/bank-accounts            PUT /api/accounts/bank-accounts/:id
 *   PUT  /api/accounts/clients/:id/billing      price, cycle, auto-draft, who is billed, emails, WhatsApp
 *
 *   GET  /api/accounts/invoices?client_id=&status=
 *   POST /api/accounts/invoices                 a draft (never sent)
 *   PUT  /api/accounts/invoices/:id             edit a draft
 *   POST /api/accounts/invoices/:id/approve     number it, freeze it, email the PDF { message?, due_on? }
 *   POST /api/accounts/invoices/:id/send        send again after a failed send { message? }
 *   POST /api/accounts/invoices/:id/remind      { message? }
 *   POST /api/accounts/invoices/:id/due-date    { due_on }
 *   POST /api/accounts/invoices/:id/mark-paid   { paid_on, note? }
 *   POST /api/accounts/invoices/:id/void
 *   GET  /api/accounts/invoices/:id/pdf         download (?inline=1 to view)
 *   POST /api/accounts/invoices/:id/share-link  signed 7-day link + WhatsApp text
 *   POST /api/accounts/draft-due                run the auto-draft now (drafts only)
 *
 *   POST /api/accounts/statements/import        multipart: file, bank_account_id
 *   GET  /api/accounts/statements/imports
 *   GET  /api/accounts/bank-lines?status=unreconciled|matched
 *   GET  /api/accounts/bank-lines/:id/candidates
 *   POST /api/accounts/bank-lines/:id/match     { invoice_id, resolution }
 *   POST /api/accounts/bank-lines/:id/unmatch
 *   GET  /api/accounts/differences
 *   POST /api/accounts/differences/draft-query  { kind, invoice_id?, bank_line_id? }  (nothing is sent)
 *   GET  /api/accounts/tds
 */

import { Router } from 'express';
import multer from 'multer';
import db from '../../database.js';
import { authenticate, authorize } from '../middleware/auth.js';
import { logAction } from '../services/auditLogger.js';
import { sendMail, mailMode, mailFrom } from '../services/mailer.js';
import * as billing from '../services/accounts/billing.js';
import { invoiceModel, renderInvoicePdf, invoiceFilename } from '../services/accounts/invoicePdf.js';
import { signedPdfPath, LINK_DAYS } from '../services/accounts/links.js';
import { importStatement } from '../services/accounts/statements.js';
import * as recon from '../services/accounts/reconcile.js';
import { AccountsError, money, formatDate } from '../services/accounts/util.js';

const router = Router();
router.use(authenticate);
router.use(authorize('admin'));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });

const id = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new AccountsError('Not a valid id.', 400);
  return n;
};
const log = (req, action, entityType, entityId, diff) =>
  logAction({ actorId: req.user.id, actorEmail: req.user.email, action, entityType, entityId, diff, ip: req.ip });

/** Run a handler; an AccountsError becomes its status and message. */
const handle = (fn) => async (req, res) => {
  try {
    const out = await fn(req, res);
    if (out !== undefined && !res.headersSent) res.json(out);
  } catch (err) {
    if (err instanceof AccountsError) return res.status(err.status).json({ error: err.message });
    if (err.code === 'SQLITE_BUSY') return res.status(503).json({ error: 'The database is busy. Try again in a moment.' });
    console.error('[ACCOUNTS]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Something went wrong. Nothing was changed.' });
  }
};

const shaped = (inv) => billing.shapeInvoice(billing.getInvoice(db, inv.id ?? inv));

// ---------------------------------------------------------------- setup

router.get('/overview', handle(() => ({
  settings: billing.getSettings(db),
  bank_accounts: billing.listBankAccounts(db),
  clients: billing.listClientBilling(db),
  mail: { mode: mailMode(), from: mailFrom() },
})));

router.put('/settings', handle((req) => {
  const s = billing.saveSettings(db, req.body || {});
  log(req, 'accounts_settings_update', 'billing_settings', 1);
  return s;
}));

router.post('/bank-accounts', handle((req) => {
  const a = billing.createBankAccount(db, req.body || {});
  log(req, 'bank_account_create', 'our_bank_account', a.id, { bank: a.bank_name, last_four: a.last_four });
  return a;
}));

router.put('/bank-accounts/:id', handle((req) => {
  const a = billing.updateBankAccount(db, id(req.params.id), req.body || {});
  log(req, 'bank_account_update', 'our_bank_account', a.id);
  return a;
}));

router.put('/clients/:id/billing', handle((req) => {
  const b = billing.saveClientBilling(db, id(req.params.id), req.body || {});
  log(req, 'client_billing_update', 'client', b.client_id);
  return b;
}));

// ---------------------------------------------------------------- invoices

router.get('/invoices', handle((req) => ({
  invoices: billing.listInvoices(db, { clientId: req.query.client_id ? id(req.query.client_id) : null, status: req.query.status || null }),
})));

router.get('/invoices/:id', handle((req) => {
  const inv = billing.getInvoice(db, id(req.params.id));
  const payments = db.prepare(`
    SELECT p.*, l.reference, l.narration FROM invoice_payments p LEFT JOIN bank_lines l ON l.id = p.bank_line_id
    WHERE p.invoice_id = ? ORDER BY p.paid_on, p.id
  `).all(inv.id);
  return { invoice: billing.shapeInvoice(inv), payments, recipients: billing.recipientsFor(db, inv) };
}));

router.post('/invoices', handle((req) => {
  const b = req.body || {};
  const inv = billing.createDraft(db, id(b.client_id), {
    amount: b.amount, description: b.description, periodFrom: b.period_from || null, periodTo: b.period_to || null, userId: req.user.id,
  });
  log(req, 'invoice_draft', 'invoice', inv.id, { client_id: inv.client_id, total_paise: inv.total_paise });
  return shaped(inv);
}));

router.put('/invoices/:id', handle((req) => shaped(billing.updateDraft(db, id(req.params.id), req.body || {}))));

/** The invoice's mail: the staff member's own words first, then the figures. The PDF is attached. */
async function mailInvoice(inv, { reminder = false, message = null } = {}) {
  const to = billing.recipientsFor(db, inv);
  if (!to.length) throw new AccountsError("This client has no billing email address. Add one in Setup, or download the PDF and send it yourself.");
  const pdf = await renderInvoicePdf(invoiceModel(db, inv));
  const s = JSON.parse(inv.supplier || '{}');
  const balance = billing.balanceOf(inv);
  const amount = money(reminder ? balance : inv.total_paise, inv.currency);
  const own = (message ?? (reminder ? null : inv.message) ?? '').trim();
  const overdue = billing.isOverdue(inv);
  const subject = reminder
    ? `Reminder: invoice ${inv.invoice_no} for ${amount}${overdue ? ` was due on ${formatDate(inv.due_on)}` : ` is due on ${formatDate(inv.due_on)}`}`
    : `Invoice ${inv.invoice_no} from ${s.name || 'Hyphening Media'}: ${amount}, due ${formatDate(inv.due_on)}`;
  const text = [
    own || null,
    own ? '' : null,
    reminder
      ? `This is a reminder that invoice ${inv.invoice_no} for ${amount} ${overdue ? `was due on ${formatDate(inv.due_on)} and is still unpaid` : `is due on ${formatDate(inv.due_on)}`}.`
      : `Please find attached invoice ${inv.invoice_no} for ${amount}, for ${inv.description}. It is due on ${formatDate(inv.due_on)}.`,
    s.payment_details ? `\nHow to pay:\n${s.payment_details}` : null,
    reminder ? '\nIf you have already paid, thank you, and please ignore this reminder.' : null,
    `\n${s.name || 'Hyphening Media'}`,
  ].filter(l => l !== null).join('\n');
  const esc = (t) => String(t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#111">${esc(text).replace(/\n/g, '<br>')}</div>`;
  const result = await sendMail({
    to, subject, text, html,
    attachments: [{ filename: invoiceFilename(inv, inv.client_name), content: pdf, contentType: 'application/pdf' }],
  });
  return { to, ...result };
}

/** Approve, then send. A failed send leaves the invoice approved and says why, so it can be sent again or shared by hand. */
router.post('/invoices/:id/approve', handle(async (req) => {
  const b = req.body || {};
  const inv = billing.approveInvoice(db, id(req.params.id), { userId: req.user.id, message: b.message, dueOn: b.due_on || null });
  log(req, 'invoice_approve', 'invoice', inv.id, { invoice_no: inv.invoice_no, total_paise: inv.total_paise });
  let mail;
  try {
    mail = await mailInvoice(inv);
    billing.recordSent(db, inv.id, { to: mail.to });
    log(req, 'invoice_send', 'invoice', inv.id, { to: mail.to, mode: mail.mode });
  } catch (err) {
    billing.recordSent(db, inv.id, { error: err.message });
    return { invoice: shaped(inv), sent: false, send_error: err.message };
  }
  return { invoice: shaped(inv), sent: true, sent_to: mail.to, mail_mode: mail.mode };
}));

router.post('/invoices/:id/send', handle(async (req) => {
  const inv = billing.getInvoice(db, id(req.params.id));
  if (!billing.OPEN_STATUSES.includes(inv.status)) throw new AccountsError('Only an approved, unpaid invoice can be sent.', 409);
  try {
    const mail = await mailInvoice(inv, { message: req.body?.message ?? null });
    billing.recordSent(db, inv.id, { to: mail.to });
    log(req, 'invoice_send', 'invoice', inv.id, { to: mail.to, mode: mail.mode });
    return { invoice: shaped(inv), sent: true, sent_to: mail.to, mail_mode: mail.mode };
  } catch (err) {
    if (err instanceof AccountsError) throw err;
    billing.recordSent(db, inv.id, { error: err.message });
    throw new AccountsError(`Not sent: ${err.message}`, 502);
  }
}));

router.post('/invoices/:id/remind', handle(async (req) => {
  const inv = billing.getInvoice(db, id(req.params.id));
  if (!billing.OPEN_STATUSES.includes(inv.status)) throw new AccountsError('Only an approved, unpaid invoice can be chased.', 409);
  try {
    const mail = await mailInvoice(inv, { reminder: true, message: req.body?.message ?? null });
    billing.recordSent(db, inv.id, { to: mail.to, reminder: true });
    log(req, 'invoice_remind', 'invoice', inv.id, { to: mail.to, mode: mail.mode });
    return { invoice: shaped(inv), sent: true, sent_to: mail.to, mail_mode: mail.mode };
  } catch (err) {
    if (err instanceof AccountsError) throw err;
    throw new AccountsError(`Reminder not sent: ${err.message}`, 502);
  }
}));

router.post('/invoices/:id/due-date', handle((req) => {
  const inv = billing.changeDueDate(db, id(req.params.id), req.body?.due_on);
  log(req, 'invoice_due_date', 'invoice', inv.id, { due_on: inv.due_on });
  return shaped(inv);
}));

router.post('/invoices/:id/mark-paid', handle((req) => {
  const inv = billing.markPaid(db, id(req.params.id), { paidOn: req.body?.paid_on, note: req.body?.note, userId: req.user.id });
  log(req, 'invoice_mark_paid', 'invoice', inv.id, { paid_on: inv.paid_at, note: inv.paid_note });
  return shaped(inv);
}));

router.post('/invoices/:id/void', handle((req) => {
  const before = billing.getInvoice(db, id(req.params.id));
  const inv = billing.voidInvoice(db, before.id);
  log(req, inv ? 'invoice_void' : 'invoice_draft_delete', 'invoice', before.id, { invoice_no: before.invoice_no });
  return inv ? shaped(inv) : { deleted: true };
}));

router.get('/invoices/:id/pdf', handle(async (req, res) => {
  const inv = billing.getInvoice(db, id(req.params.id));
  const pdf = await renderInvoicePdf(invoiceModel(db, inv));
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${req.query.inline ? 'inline' : 'attachment'}; filename="${invoiceFilename(inv, inv.client_name)}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.end(pdf);
}));

/**
 * For "Share on WhatsApp" where the phone cannot attach the PDF: a signed link
 * that dies in LINK_DAYS days, and the message with it. Drafts are never shared.
 */
router.post('/invoices/:id/share-link', handle((req) => {
  const inv = billing.getInvoice(db, id(req.params.id));
  if (inv.status === 'draft' || inv.status === 'void') throw new AccountsError('Only an approved invoice can be shared.', 409);
  const origin = process.env.PUBLIC_APP_ORIGIN || `${req.protocol}://${req.get('host')}`;
  const link = signedPdfPath(inv);
  const url = `${origin}${link.path}`;
  const acc = billing.getClientBilling(db, inv.client_id);
  const balance = billing.balanceOf(inv);
  const amount = money(balance > 0 ? balance : inv.total_paise, inv.currency);
  const text = inv.status === 'paid'
    ? `Invoice ${inv.invoice_no} for ${money(inv.total_paise, inv.currency)} (paid). PDF: ${url}`
    : `Invoice ${inv.invoice_no}: ${amount}, due ${formatDate(inv.due_on)}. PDF (link valid ${LINK_DAYS} days): ${url}`;
  log(req, 'invoice_share_link', 'invoice', inv.id, { expires_at: link.expires_at });
  return {
    url, expires_at: link.expires_at, text,
    // Text for a share sheet that attaches the file itself: no link needed.
    file_text: `Invoice ${inv.invoice_no}: ${amount}${inv.status === 'paid' ? ' (paid)' : `, due ${formatDate(inv.due_on)}`}.`,
    filename: invoiceFilename(inv, inv.client_name),
    whatsapp: acc.whatsapp,
    wa_url: `https://wa.me/${acc.whatsapp || ''}?text=${encodeURIComponent(text)}`,
  };
}));

router.post('/draft-due', handle((req) => {
  const made = billing.draftDue(db);
  log(req, 'invoice_draft_due', 'invoice', null, { made });
  return { made };
}));

// ---------------------------------------------------------------- bank statements

router.post('/statements/import', upload.single('file'), handle((req) => {
  if (!req.file) throw new AccountsError('Choose a statement file to upload.', 400);
  const text = req.file.buffer.toString('utf8');
  const result = importStatement(db, id(req.body?.bank_account_id), text, { filename: req.file.originalname, userId: req.user.id });
  log(req, 'statement_import', 'statement_import', result.import_id, { ...result, filename: req.file.originalname });
  return result;
}));

router.get('/statements/imports', handle(() => ({
  imports: db.prepare(`
    SELECT s.*, a.bank_name, a.last_four, u.name AS by_name FROM statement_imports s
    JOIN our_bank_accounts a ON a.id = s.bank_account_id LEFT JOIN users u ON u.id = s.created_by
    ORDER BY s.id DESC LIMIT 50
  `).all(),
})));

router.get('/bank-lines', handle((req) => ({
  lines: recon.listBankLines(db, {
    status: ['unreconciled', 'matched'].includes(req.query.status) ? req.query.status : 'unreconciled',
    bankAccountId: req.query.bank_account_id ? id(req.query.bank_account_id) : null,
  }),
})));

router.get('/bank-lines/:id/candidates', handle((req) => {
  const line = recon.getBankLine(db, id(req.params.id));
  return {
    line: { ...line, amount_text: money(line.amount_paise, line.currency) },
    candidates: recon.candidates(db, line),
    // Every other open invoice, for a payment none of the suggestions fits.
    open_invoices: billing.listInvoices(db, { status: 'open' }).filter(i => i.currency === line.currency)
      .map(i => ({ id: i.id, invoice_no: i.invoice_no, client_name: i.client_name, balance_paise: i.balance_paise, balance_text: i.balance_text, due_on: i.due_on })),
    resolutions: recon.RESOLUTIONS.map(r => ({ value: r, label: recon.RESOLUTION_LABEL[r] })),
  };
}));

router.post('/bank-lines/:id/match', handle((req) => {
  const lineId = id(req.params.id);
  const result = recon.matchLine(db, lineId, id(req.body?.invoice_id), { resolution: req.body?.resolution || 'short_paid', userId: req.user.id });
  log(req, 'bank_line_match', 'bank_line', lineId, {
    invoice_id: result.invoice.id, invoice_no: result.invoice.invoice_no, received_paise: result.received_paise,
    shortfall_paise: result.shortfall_paise, resolution: result.adjustment_kind,
  });
  return { ...result, invoice: shaped(result.invoice) };
}));

router.post('/bank-lines/:id/unmatch', handle((req) => {
  const lineId = id(req.params.id);
  const result = recon.unmatchLine(db, lineId);
  log(req, 'bank_line_unmatch', 'bank_line', lineId, { invoice_id: result.invoice.id });
  return { ...result, invoice: shaped(result.invoice) };
}));

router.get('/differences', handle(() => ({ differences: recon.differences(db) })));

router.post('/differences/draft-query', handle((req) => {
  const b = req.body || {};
  if (!['short', 'over', 'unidentified'].includes(b.kind)) throw new AccountsError('kind is short, over or unidentified.', 400);
  return recon.draftQuery(db, {
    kind: b.kind,
    invoiceId: b.kind === 'unidentified' ? null : id(b.invoice_id),
    bankLineId: b.kind === 'unidentified' ? id(b.bank_line_id) : null,
    settings: billing.getSettings(db),
  });
}));

router.get('/tds', handle(() => recon.tdsReceivable(db)));

export default router;
