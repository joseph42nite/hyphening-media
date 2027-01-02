/**
 * Accounts: billing our clients and checking what they actually paid.
 * Admins only (admin and super_admin).
 *
 *   GET  /api/accounts/overview                 settings, our bank accounts, client billing, mail status
 *   PUT  /api/accounts/settings                 our details on the invoice, tax %, days to pay, number format
 *   PUT  /api/accounts/settings/numbering       { last_no }: carry numbering on from invoices made elsewhere (only forward)
 *   POST /api/accounts/bank-accounts            PUT /api/accounts/bank-accounts/:id   (full details; on_invoice prints it)
 *   PUT  /api/accounts/bank-accounts/:id/fedcorp  FedCorp API keys, encrypted { env, corporate_id, client_id, client_secret?, api_key? } or { clear: true }
 *   GET  /api/accounts/summary                  revenue, received, owed, GST by month with return dates, what is missing
 *   PUT  /api/accounts/gst-plan                 { gst_filing: monthly|quarterly|'', gst_remind_days, gstr1_day?, gstr3b_day?, pmt06_day? }
 *   POST /api/accounts/gst-returns/filed        { return_type, period_key, filed_on?, note? }   (and /unfiled)
 *   POST /api/accounts/gst-returns/paid-up-to   { month: 'YYYY-MM', note? }   every tracked return up to that month
 *   POST /api/accounts/services                 PUT /api/accounts/services/:id   (what we sell: name, HSN/SAC, price, GST %)
 *   GET  /api/accounts/clients/:id/billing
 *   PUT  /api/accounts/clients/:id/billing      only the fields sent change: price, cycle, auto-draft, auto-send,
 *                                               who is billed, GSTIN, state, TDS %, discount % or fixed discount, emails, WhatsApp
 *   PUT  /api/accounts/clients/:id/lines        { lines }: the monthly services each cycle's invoice repeats
 *
 *   GET  /api/accounts/invoices?client_id=&status=
 *   POST /api/accounts/invoices                 a draft (never sent) { client_id, kind?, lines?, amount?, period_*, discount_percent? or discount_fixed?, tds_percent? } (left out: the client's own)
 *   PUT  /api/accounts/invoices/:id             edit a draft
 *   POST /api/accounts/invoices/:id/approve     number it, freeze it, email the PDF { message?, due_on?, send? } (send: false = no email)
 *   POST /api/accounts/invoices/:id/unapprove   back to a draft, keeping its number; not once emailed or paid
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
 *   POST /api/accounts/statements/empty-months  { bank_account_id, from: 'YYYY-MM', to: 'YYYY-MM' }: no transactions then, stop asking (and /undo)
 *   GET  /api/accounts/bank-lines?status=unreconciled|matched
 *   GET  /api/accounts/bank-lines/:id/candidates
 *   POST /api/accounts/bank-lines/:id/match     { invoice_id, resolution }   (an open invoice, or one marked paid by hand)
 *   POST /api/accounts/bank-lines/:id/unmatch
 *   POST /api/accounts/bank-lines/:id/split     { parts: ['80000', '5000'] }, adding up to the payment (and /unsplit)
 *   GET  /api/accounts/differences
 *   POST /api/accounts/differences/draft-query  { kind, invoice_id?, bank_line_id? }  (nothing is sent)
 *   GET  /api/accounts/tds
 *
 *   GET  /api/accounts/people?status=&payee_id=   staff and freelancers, their payments, what is due (adds started salary months)
 *   POST /api/accounts/people                     PUT /api/accounts/people/:id   { name, kind, role, monthly_pay, pay_day, pay_from, tds_percent, payment_details, is_active }
 *   POST /api/accounts/people-payments            { payee_id, description, amount, due_on, month?, client_id?, tds_percent? }
 *   PUT  /api/accounts/people-payments/:id        change one not yet paid
 *   POST /api/accounts/people-payments/:id/delete | /mark-paid { paid_on, note? } | /mark-unpaid
 *
 *   GET  /api/accounts/books/lines?view=out|in|sorted&from=&to=&older=1   bank lines to sort, each with a suggestion (older: before the books start too)
 *   POST /api/accounts/books/lines/sort           { items: [{ id, category, gst_percent?, tds_percent?, note? }] }   all or none (and /lines/:id/unsort)
 *   GET  /api/accounts/books/openings             PUT { books_start_on?, amounts: { account: '861.85' } }
 *   GET  /api/accounts/books/balance-sheet?date=  what we own, owe and the partners' share, with what is missing
 *   GET  /api/accounts/books/profit-loss?from=&to=
 *   GET  /api/accounts/books/month-end?month=     PUT /api/accounts/books/month-balance { bank_account_id, month, balance }
 *   GET  /api/accounts/books/export/:what?format=pdf|csv   balance-sheet, profit-loss, transactions (CSV only)
 */

import { Router } from 'express';
import multer from 'multer';
import db from '../../database.js';
import { authenticate, authorize } from '../middleware/auth.js';
import { logAction } from '../services/auditLogger.js';
import { invoiceMailStatus } from '../services/accounts/invoiceMail.js';
import { isMailing, mailInvoice } from '../services/accounts/send.js';
import * as billing from '../services/accounts/billing.js';
import { invoiceFilename } from '../services/accounts/invoicePdf.js';
import { invoicePdf } from '../services/accounts/museing.js';
import { signedPdfPath, LINK_DAYS } from '../services/accounts/links.js';
import { importStatement } from '../services/accounts/statements.js';
import { markEmptyMonths, unmarkEmptyMonths } from '../services/accounts/statementsDue.js';
import * as recon from '../services/accounts/reconcile.js';
import { AccountsError, money, formatDate, parseIsoDate, booksStart } from '../services/accounts/util.js';
import { summary } from '../services/accounts/summary.js';
import * as gst from '../services/accounts/gst.js';
import { encrypt, decrypt } from '../services/encryption.js';
import * as people from '../services/accounts/payees.js';
import * as sorting from '../services/accounts/categories.js';
import * as books from '../services/accounts/books.js';
import { splitLine, unsplitLine } from '../services/accounts/splits.js';
import * as files from '../services/accounts/booksExport.js';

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
  services: billing.listServices(db),
  mail: invoiceMailStatus(),
  can_store_keys: Boolean(process.env.CLIENT_CREDENTIALS_KEY),
})));

router.put('/settings', handle((req) => {
  const s = billing.saveSettings(db, req.body || {});
  log(req, 'accounts_settings_update', 'billing_settings', 1);
  return s;
}));

router.put('/settings/numbering', handle((req) => {
  const s = billing.setLastInvoiceNumber(db, req.body?.last_no);
  log(req, 'invoice_numbering_set', 'billing_settings', 1, { year: s.numbering.year, last_no: s.numbering.last_no });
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

/** FedCorp (Federal Bank) API keys. Stored encrypted; nothing pulls from the bank yet. */
router.put('/bank-accounts/:id/fedcorp', handle((req) => {
  const key = process.env.CLIENT_CREDENTIALS_KEY;
  if (!req.body?.clear && !key) throw new AccountsError('CLIENT_CREDENTIALS_KEY is not set on this server, so the keys cannot be stored safely. Add it to the server settings first.', 400);
  const a = billing.saveFedcorp(db, id(req.params.id), req.body || {}, (v) => encrypt(v, key));
  log(req, req.body?.clear ? 'fedcorp_keys_remove' : 'fedcorp_keys_save', 'our_bank_account', a.id, { env: a.fedcorp.env });
  return a;
}));

router.get('/summary', handle(() => summary(db)));

router.put('/gst-plan', handle((req) => {
  gst.saveGstPlan(db, req.body || {});
  log(req, 'gst_plan_update', 'billing_settings', 1, { gst_filing: req.body?.gst_filing || null });
  return summary(db);
}));

router.post('/gst-returns/filed', handle((req) => {
  const r = gst.markFiled(db, { ...(req.body || {}), userId: req.user.id });
  log(req, 'gst_return_filed', 'gst_filing', null, { return_type: r.return_type, period_key: r.period_key, filed_on: r.filed_on });
  return summary(db);
}));

router.post('/gst-returns/paid-up-to', handle((req) => {
  const marked = gst.markPaidUpTo(db, { month: req.body?.month, note: req.body?.note, userId: req.user.id });
  log(req, 'gst_returns_paid_up_to', 'gst_filing', null, { month: req.body?.month, marked });
  return { ...summary(db), marked };
}));

router.post('/gst-returns/unfiled', handle((req) => {
  gst.unmarkFiled(db, req.body || {});
  log(req, 'gst_return_unfiled', 'gst_filing', null, { return_type: req.body?.return_type, period_key: req.body?.period_key });
  return summary(db);
}));

router.post('/services', handle((req) => {
  const s = billing.createService(db, req.body || {});
  log(req, 'billing_service_create', 'billing_service', s.id, { name: s.name });
  return s;
}));

router.put('/services/:id', handle((req) => {
  const s = billing.updateService(db, id(req.params.id), req.body || {});
  log(req, 'billing_service_update', 'billing_service', s.id);
  return s;
}));

router.get('/clients/:id/billing', handle((req) => billing.getClientBilling(db, id(req.params.id))));

router.put('/clients/:id/lines', handle((req) => {
  const b = billing.saveClientLines(db, id(req.params.id), req.body?.lines ?? []);
  log(req, 'client_billing_lines_update', 'client', b.client_id, { lines: b.lines.length });
  return b;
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
  return { invoice: billing.shapeInvoice(inv, undefined, billing.invoiceLines(db, inv.id)), payments, recipients: billing.recipientsFor(db, inv) };
}));

router.post('/invoices', handle((req) => {
  const b = req.body || {};
  const inv = billing.createDraft(db, id(b.client_id), {
    lines: Array.isArray(b.lines) ? b.lines : null, amount: b.amount, description: b.description, kind: b.kind || null,
    periodFrom: b.period_from || null, periodTo: b.period_to || null,
    discountPercent: b.discount_percent === undefined ? undefined : b.discount_percent,
    discountFixed: b.discount_fixed === undefined ? undefined : b.discount_fixed, tdsPercent: b.tds_percent === undefined ? undefined : b.tds_percent, userId: req.user.id,
  });
  log(req, 'invoice_draft', 'invoice', inv.id, { client_id: inv.client_id, total_paise: inv.total_paise });
  return shaped(inv);
}));

router.put('/invoices/:id', handle((req) => {
  const inv = billing.updateDraft(db, id(req.params.id), req.body || {});
  if (req.body?.save_as_monthly) log(req, 'client_billing_lines_update', 'client', inv.client_id, { from_invoice: inv.id });
  return shaped(inv);
}));

/** Approve, then send, unless { send: false }. A failed send leaves the invoice approved and says why, so it can be sent again or shared by hand. */
router.post('/invoices/:id/approve', handle(async (req) => {
  const b = req.body || {};
  const inv = billing.approveInvoice(db, id(req.params.id), { userId: req.user.id, message: b.message, dueOn: b.due_on || null });
  log(req, 'invoice_approve', 'invoice', inv.id, { invoice_no: inv.invoice_no, total_paise: inv.total_paise });
  if (b.send === false) return { invoice: shaped(inv) };
  let mail;
  try {
    mail = await mailInvoice(db, inv);
    billing.recordSent(db, inv.id, { to: mail.to });
    log(req, 'invoice_send', 'invoice', inv.id, { to: mail.to, mode: mail.mode });
  } catch (err) {
    billing.recordSent(db, inv.id, { error: err.message });
    return { invoice: shaped(inv), sent: false, send_error: err.message };
  }
  return { invoice: shaped(inv), sent: true, sent_to: mail.to, mail_mode: mail.mode };
}));

router.post('/invoices/:id/unapprove', handle((req) => {
  const before = billing.getInvoice(db, id(req.params.id));
  if (isMailing(before.id)) throw new AccountsError('This invoice is being emailed right now. Refresh in a minute.', 409);
  const inv = billing.unapproveInvoice(db, before.id);
  log(req, 'invoice_unapprove', 'invoice', inv.id, { invoice_no: inv.invoice_no });
  return { invoice: shaped(inv) };
}));

router.post('/invoices/:id/send', handle(async (req) => {
  const inv = billing.getInvoice(db, id(req.params.id));
  if (!billing.OPEN_STATUSES.includes(inv.status)) throw new AccountsError('Only an approved, unpaid invoice can be sent.', 409);
  try {
    const mail = await mailInvoice(db, inv, { message: req.body?.message ?? null });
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
    const mail = await mailInvoice(db, inv, { reminder: true, message: req.body?.message ?? null });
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
  const pdf = await invoicePdf(db, inv);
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

router.post('/statements/empty-months', handle((req) => {
  const months = markEmptyMonths(db, req.body || {}, { userId: req.user.id });
  log(req, 'statement_empty_months', 'bank_account', Number(req.body.bank_account_id), { months });
  return { months };
}));

router.post('/statements/empty-months/undo', handle((req) => {
  const months = unmarkEmptyMonths(db, req.body || {});
  log(req, 'statement_empty_months_undo', 'bank_account', Number(req.body.bank_account_id), { months });
  return { months };
}));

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
    // Invoices marked paid by hand, with no bank payment behind them yet.
    paid_invoices: recon.unprovenInvoices(db).filter(i => i.currency === line.currency)
      .map(i => ({ id: i.id, invoice_no: i.invoice_no, client_name: i.client_name, balance_paise: i.unproven_paise, balance_text: money(i.unproven_paise, i.currency), issued_on: i.issued_on, marked_paid: true })),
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

router.post('/bank-lines/:id/split', handle((req) => {
  const lineId = id(req.params.id);
  const ids = splitLine(db, lineId, req.body?.parts);
  log(req, 'bank_line_split', 'bank_line', lineId, { parts: req.body.parts, ids });
  return { ids };
}));

router.post('/bank-lines/:id/unsplit', handle((req) => {
  const result = unsplitLine(db, id(req.params.id));
  log(req, 'bank_line_unsplit', 'bank_line', result.id, result);
  return result;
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

// ---------------------------------------------------------------- the books

const dateParam = (v) => {
  if (!v) return null;
  const d = parseIsoDate(v);
  if (!d) throw new AccountsError('That is not a date.', 400);
  return d;
};

router.get('/books/lines', handle((req) => ({
  lines: sorting.listLines(db, { view: req.query.view || 'out', from: dateParam(req.query.from), to: dateParam(req.query.to), older: req.query.older === '1' }),
  books_start_on: booksStart(db),
  counts: sorting.countLines(db),
  categories: sorting.CATEGORIES,
})));

router.post('/books/lines/sort', handle((req) => {
  const sorted = sorting.sortLines(db, req.body?.items, { userId: req.user.id });
  log(req, 'bank_lines_sort', 'bank_line', null, { count: sorted, items: req.body.items.slice(0, 200).map(i => ({ id: i.id, category: i.category })) });
  return { sorted };
}));

router.post('/books/lines/:id/unsort', handle((req) => {
  const lineId = id(req.params.id);
  sorting.unsortLine(db, lineId);
  log(req, 'bank_line_unsort', 'bank_line', lineId, {});
  return { ok: true };
}));

router.get('/books/openings', handle(() => books.openings(db)));

router.put('/books/openings', handle((req) => {
  const before = books.openings(db);
  const after = books.saveOpenings(db, req.body || {}, { userId: req.user.id });
  const figures = (o) => Object.fromEntries(o.fields.filter(f => f.amount_paise !== null).map(f => [f.account, f.amount_paise]));
  log(req, 'book_openings_save', 'book_openings', null, { from: { start: before.books_start_on, ...figures(before) }, to: { start: after.books_start_on, ...figures(after) } });
  return after;
}));

router.get('/books/balance-sheet', handle((req) => books.balanceSheet(db, dateParam(req.query.date))));
router.get('/books/profit-loss', handle((req) => books.profitLoss(db, req.query.from, req.query.to)));
router.get('/books/month-end', handle((req) => books.monthEndChecks(db, req.query.month || null)));

router.put('/books/month-balance', handle((req) => {
  books.saveMonthBalance(db, req.body || {}, { userId: req.user.id });
  log(req, 'bank_month_balance', 'bank_account', Number(req.body.bank_account_id), { month: req.body.month, balance: req.body.balance });
  return books.monthEndChecks(db, req.body.month);
}));

router.get('/books/export/:what', handle(async (req, res) => {
  const { what } = req.params;
  const pdf = req.query.format !== 'csv';
  const name = billing.getSettings(db).supplier_name;
  let body;
  let period;
  if (what === 'balance-sheet') {
    const b = books.balanceSheet(db, dateParam(req.query.date));
    period = b.as_of;
    body = pdf ? await files.renderStatementPdf(files.balanceSheetModel(b, name)) : files.balanceSheetCsv(b, name);
  } else if (what === 'profit-loss') {
    const p = books.profitLoss(db, req.query.from, req.query.to);
    period = `${p.from}-to-${p.to}`;
    body = pdf ? await files.renderStatementPdf(files.profitLossModel(p, name)) : files.profitLossCsv(p, name);
  } else if (what === 'transactions' && !pdf) {
    const from = dateParam(req.query.from);
    const to = dateParam(req.query.to);
    if (!from || !to) throw new AccountsError('Choose the dates.', 400);
    period = `${from}-to-${to}`;
    body = files.transactionsCsv(db, from, to);
  } else throw new AccountsError('No such file.', 404);
  res.setHeader('Content-Type', pdf ? 'application/pdf' : 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${what}-${period}.${pdf ? 'pdf' : 'csv'}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.end(body);
}));

// ---------------------------------------------------------------- people we pay

const cryptFns = () => {
  const key = process.env.CLIENT_CREDENTIALS_KEY;
  return key ? { encryptFn: (t) => encrypt(t, key), decryptFn: (t) => decrypt(t, key) } : {};
};

/** Everyone we pay and their payments. Adds any salary month that has started first. */
router.get('/people', handle((req) => {
  people.makeSalaries(db);
  return {
    people: people.listPayees(db, { decryptFn: cryptFns().decryptFn }),
    payments: people.listPayments(db, { status: req.query.status || null, payeeId: req.query.payee_id ? id(req.query.payee_id) : null }),
    due: people.peopleDue(db),
    can_store_details: Boolean(process.env.CLIENT_CREDENTIALS_KEY),
  };
}));

router.post('/people', handle((req) => {
  const pid = people.savePayee(db, null, req.body || {}, cryptFns());
  people.makeSalaries(db);
  log(req, 'payee_create', 'payee', pid);
  return people.getPayee(db, pid, cryptFns());
}));

router.put('/people/:id', handle((req) => {
  const pid = people.savePayee(db, id(req.params.id), req.body || {}, cryptFns());
  people.makeSalaries(db);
  log(req, 'payee_update', 'payee', pid);
  return people.getPayee(db, pid, cryptFns());
}));

router.post('/people-payments', handle((req) => {
  const p = people.addPayment(db, req.body || {}, { userId: req.user.id });
  log(req, 'payee_payment_add', 'payee_payment', p.id, { payee_id: p.payee_id, amount_paise: p.amount_paise });
  return p;
}));

router.put('/people-payments/:id', handle((req) => {
  const p = people.updatePayment(db, id(req.params.id), req.body || {});
  log(req, 'payee_payment_update', 'payee_payment', p.id, { amount_paise: p.amount_paise });
  return p;
}));

router.post('/people-payments/:id/delete', handle((req) => {
  people.deletePayment(db, id(req.params.id));
  log(req, 'payee_payment_delete', 'payee_payment', id(req.params.id));
  return { deleted: true };
}));

router.post('/people-payments/:id/mark-paid', handle((req) => {
  const p = people.markPaymentPaid(db, id(req.params.id), { paidOn: req.body?.paid_on, note: req.body?.note });
  log(req, 'payee_payment_paid', 'payee_payment', p.id, { paid_on: p.paid_on, amount_paise: p.amount_paise });
  return p;
}));

router.post('/people-payments/:id/mark-unpaid', handle((req) => {
  const p = people.markPaymentUnpaid(db, id(req.params.id));
  log(req, 'payee_payment_unpaid', 'payee_payment', p.id);
  return p;
}));

export default router;
