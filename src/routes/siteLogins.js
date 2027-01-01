/**
 * Saved directory logins (src/services/siteLogins.js) and the emailed code
 * that unlocks them on a laptop (src/services/loginAccess.js).
 *
 *   GET  /api/site-logins                 { configured, allowed, trusted, logins }: never a password
 *   POST /api/site-logins/code            email a code to the person who approves laptops
 *   POST /api/site-logins/code/verify     { challenge, code }
 *   POST /api/site-logins/code/backup     { code }
 *
 * From a trusted laptop:
 *   POST /api/site-logins/start           { client_id, domain, username }  for a sign-up; makes the password
 *   POST /api/site-logins/add             { client_id, domain, username, password, login_url? }
 *   POST /api/site-logins/:id/use         { how: 'signin' | 'copy' }
 *   POST /api/site-logins/:id/change      { username?, password?, login_url? }
 *   POST /api/site-logins/:id/restore     back to the password before
 *   GET  /api/site-logins/:id/history
 *
 * An admin's, from a trusted laptop:
 *   POST /api/site-logins/:id/remove
 *   GET  /api/site-logins/access
 *   POST /api/site-logins/access/person   { user_id, allowed }
 *   POST /api/site-logins/access/device   { id }  remove a laptop
 *   POST /api/site-logins/access/backup-codes
 *
 * Passwords go out only in the reply to a POST, and never into the audit log.
 */

import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { authenticate, authorize } from '../middleware/auth.js';
import { logAction } from '../services/auditLogger.js';
import { isAdminRole, LEAD_ROLES } from '../services/siteChecks.js';
import {
  loginsKey, mayUseLogins, trustedDevice, requestCode, verifyCode, useBackupCode, newBackupCodes, accessOverview, setAccess, removeDevice, codeRecipient, TRUST_DAYS,
} from '../services/loginAccess.js';
import { listLogins, addLogin, startLogin, useLogin, changeLogin, restoreLogin, removeLogin, loginHistory } from '../services/siteLogins.js';

const COOKIE = 'login_device';
const router = Router();
router.use(authenticate, authorize(...LEAD_ROLES));

const codeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `login-code:${req.user.id}`,
  message: { error: 'Too many tries. Please wait 15 minutes.' },
});

const allowed = (req, res, next) => (mayUseLogins(req.user) ? next() : res.status(403).json({ error: 'An admin has to let you use the saved logins first' }));
function trusted(req, res, next) {
  if (!loginsKey()) return res.status(503).json({ error: 'Saved logins are not set up on this server yet' });
  if (!trustedDevice(req.user, req.cookies?.[COOKIE])) return res.status(403).json({ error: 'This laptop needs a code first', code: 'LAPTOP_NOT_TRUSTED' });
  next();
}
const admin = authorize('admin');

/** Run one action, log that it happened (never its content) and answer. */
function act(action, fn, diff = () => undefined) {
  return async (req, res) => {
    try {
      const { status, error, ...data } = await fn(req, res);
      if (status !== 200) return res.status(status).json({ error });
      if (action) logAction({ actorId: req.user.id, actorEmail: req.user.email, action: `site_login_${action}`, entityType: 'site_login', entityId: Number(req.params.id) || data.id || null, diff: diff(req), ip: req.ip });
      res.json({ ok: true, ...data });
    } catch (err) {
      console.error(`[SITE LOGINS] ${action || req.path} failed:`, err.message);
      res.status(500).json({ error: 'Something went wrong. Nothing was changed.' });
    }
  };
}

router.get('/', (req, res) => {
  const may = mayUseLogins(req.user);
  const configured = !!loginsKey();
  const ok = may && !!trustedDevice(req.user, req.cookies?.[COOKIE]);
  res.json({ configured, allowed: may, trusted: ok, is_admin: isAdminRole(req.user.role), code_to: may ? codeRecipient() : null, logins: may && configured ? listLogins() : [] });
});

/** A right code: the cookie goes to the browser only, never into the reply. */
const letIn = (fn) => (req, res) => {
  const { token, ...result } = fn(req);
  if (token) {
    res.cookie(COOKIE, token, { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'strict', maxAge: TRUST_DAYS * 24 * 60 * 60 * 1000, path: '/api/site-logins' });
  }
  return result;
};
const ua = (req) => req.get('user-agent');
router.post('/code', allowed, codeLimiter, act('code_sent', (req) => requestCode(req.user, ua(req))));
router.post('/code/verify', allowed, codeLimiter, act('laptop_trusted', letIn((req) => verifyCode(req.user, req.body, ua(req)))));
router.post('/code/backup', allowed, codeLimiter, act('backup_code_used', letIn((req) => useBackupCode(req.user, req.body?.code, ua(req)))));

router.use(allowed, trusted);
const site = (req) => ({ client_id: req.body?.client_id, domain: req.body?.domain });
const by = (req) => req.user.email;
router.get('/access', admin, act(null, () => ({ status: 200, ...accessOverview() })));
router.post('/access/person', admin, act('access', (req) => setAccess(req.body?.user_id, req.body?.allowed === true, by(req)), (req) => ({ user_id: req.body.user_id, allowed: req.body.allowed === true })));
router.post('/access/device', admin, act('laptop_removed', (req) => removeDevice(req.body?.id), (req) => ({ device: req.body.id })));
router.post('/access/backup-codes', admin, act('backup_codes_made', (req) => newBackupCodes(by(req))));

router.post('/start', act('start', (req) => startLogin({ clientId: req.body?.client_id, domain: req.body?.domain, username: req.body?.username }, by(req)), site));
router.post('/add', act('add', (req) => addLogin({ clientId: req.body?.client_id, domain: req.body?.domain, username: req.body?.username, password: req.body?.password, url: req.body?.login_url }, by(req)), site));
router.post('/:id/use', act('use', (req) => useLogin(req.params.id, req.body?.how, by(req)), (req) => ({ how: req.body.how })));
router.post('/:id/change', act('change', (req) => changeLogin(req.params.id, req.body, by(req))));
router.post('/:id/restore', act('restore', (req) => restoreLogin(req.params.id, by(req))));
router.post('/:id/remove', admin, act('remove', (req) => removeLogin(req.params.id, by(req))));
router.get('/:id/history', act(null, (req) => loginHistory(req.params.id)));

export default router;
