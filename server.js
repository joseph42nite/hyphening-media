/**
 * Marketing Ops Center — Main Server
 * Express application with full middleware stack, route mounts, and SSE support.
 */

import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import compression from 'compression';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import crypto from 'crypto';

// Validate required environment variables
const REQUIRED_ENV = ['JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET'];
const missing = REQUIRED_ENV.filter(key => !process.env[key]);
if (missing.length > 0) {
  console.error(`[FATAL] Missing required environment variables: ${missing.join(', ')}`);
  console.error('Copy .env.example to .env and fill in the values.');
  process.exit(1);
}

// Import database (runs migrations on import)
import db from './database.js';

// Import middleware
import { globalLimiter } from './src/middleware/rateLimit.js';

// Import routes
import authRoutes from './src/routes/auth.js';
import clientRoutes from './src/routes/clients.js';
import taskRoutes from './src/routes/tasks.js';
import leadRoutes from './src/routes/leads.js';
import publicLeadRoutes from './src/routes/publicLeads.js';
import csvExportRoutes from './src/routes/csvExport.js';
import marketingRoutes from './src/routes/marketing.js';
import portalRoutes from './src/routes/portal.js';
import webhookRoutes from './src/routes/webhooks.js';
import { pageDataScript } from './src/services/publicContent.js';
import blogRoutes from './src/routes/blog.js';
import caseStudiesRoutes from './src/routes/caseStudies.js';
import integrationsRoutes from './src/routes/integrations.js';
import seoRoutes, { queueRouter as seoQueueRoutes } from './src/routes/seo.js';
import adsRoutes, { queueRouter as adsQueueRoutes } from './src/routes/ads.js';
import approvalRoutes from './src/routes/approval.js';
import usageRoutes from './src/routes/usage.js';
import notificationRoutes from './src/routes/notifications.js';
import todayRoutes from './src/routes/today.js';
import sitemapRoutes from './src/routes/sitemap.js';
import statusRoutes from './src/routes/status.js';
import automationRoutes from './src/routes/automation.js';
import blogRunRoutes from './src/routes/blogRuns.js';
import seoNightRoutes from './src/routes/seoNight.js';
import pluginRoutes from './src/routes/plugins.js';
import manualTaskRoutes from './src/routes/manualTasks.js';
import siteLoginRoutes from './src/routes/siteLogins.js';
import outreachRoutes from './src/routes/outreach.js';
import reelLabRoutes from './src/routes/reelLab.js';
import videoEditRoutes from './src/routes/videoEdits.js';
import shootPlanRoutes from './src/routes/shootPlans.js';
import growthRoutes from './src/routes/growth.js';
import outboundEventRoutes from './src/routes/outboundEvents.js';
import macConnectorRoutes from './src/routes/macConnector.js';
import accountsRoutes from './src/routes/accounts.js';
import museingRoutes from './src/routes/museing.js';
import publicInvoiceRoutes from './src/routes/publicInvoices.js';
import { DUPLICATE_POST_REDIRECTS } from './src/data/blogDuplicateRedirects.js';

// Import services
import { broadcastEvent, staffEvents } from './src/services/eventStream.js';
import { initScheduler } from './src/services/scheduler.js';
import { attachMacConnector } from './src/services/macConnector.js';
import { PILLARS_BY_SLUG } from './frontend/src/data/pillarsData.js';
import { prerenderPath, isKnownPath, NOT_FOUND_HTML, articleJsonLd, injectSocialMeta, videoJsonLd } from './src/services/prerender.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.set('trust proxy', 1);
app.set('broadcastEvent', broadcastEvent);
const PORT = process.env.PORT || 3000;
const FRONTEND_ORIGIN = process.env.FRONTEND_ORIGIN || 'http://localhost:5173';
const IS_PROD = process.env.NODE_ENV === 'production';
// Internal-tool host (CRM login/dashboard). Unset = single-host behaviour (dev).
const ADMIN_HOST = (process.env.ADMIN_HOST || '').toLowerCase();
const PUBLIC_HOST = (process.env.PUBLIC_HOST || 'hypheningmedia.com').toLowerCase();
const ADMIN_ORIGIN = ADMIN_HOST ? `https://${ADMIN_HOST}` : null;

// ============================================================
// MIDDLEWARE STACK (ordered as per spec)
// ============================================================

// 0. Compression — gzip/brotli every text response.
//
// The landing page ships ~900 KB of text (HTML + three.js + a base64 font
// sheet). Uncompressed that is what stalled the preloader on mobile links;
// compressed it is roughly a quarter of that. Runs first so it wraps
// express.static and the SPA fallback alike.
app.use(compression({ threshold: 1024 }));

// script-src without 'unsafe-inline' (rec 2349): every executable inline
// <script> in the built HTML (the GA tag in index.html and the landing pages)
// is allowed by its SHA-256 hash instead. Read once at boot from the files
// actually served, so a rebuild of frontend/dist needs a restart to pick up
// changed inline scripts. JSON-LD blocks are data, not script, and need none.
function inlineScriptHashes(dir) {
  const hashes = new Set();
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!e.name.endsWith('.html')) continue;
      const html = fs.readFileSync(p, 'utf8');
      for (const m of html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi)) {
        if (/type\s*=\s*["']?application\/(ld\+)?json/i.test(m[1]) || !m[2].trim()) continue;
        hashes.add(`'sha256-${crypto.createHash('sha256').update(m[2], 'utf8').digest('base64')}'`);
      }
    }
  };
  try {
    walk(dir);
  } catch (e) {
    console.error('[CSP] could not hash inline scripts:', e.message);
  }
  return [...hashes];
}
const INLINE_SCRIPT_HASHES = IS_PROD ? inlineScriptHashes(path.join(__dirname, 'frontend', 'dist')) : [];

// 1. Helmet — security headers
app.use(helmet({
  contentSecurityPolicy: IS_PROD ? {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", ...INLINE_SCRIPT_HASHES, "https://www.googletagmanager.com", "https://connect.facebook.net"],
      // style-src keeps 'unsafe-inline': the landing pages and React views use
      // style="" attributes throughout, which nonces and hashes cannot cover.
      styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
      // The landing page's font sheet inlines its woff2 files as base64
      // data: URIs, so data: has to be allowed or every face is blocked.
      fontSrc: ["'self'", "data:", "https://fonts.gstatic.com"],
      imgSrc: ["'self'", "data:", "https:"],
      // Meta Pixel (Web Development page only; frontend/src/lib/metaPixel.js) loads from connect.facebook.net and reports to www.facebook.com.
      connectSrc: ["'self'", "https://*.google-analytics.com", "https://*.analytics.google.com", "https://*.googletagmanager.com", "https://www.facebook.com", "https://connect.facebook.net"],
      frameSrc: [
        "'self'",
        "https://www.youtube.com",
        "https://www.youtube-nocookie.com",
        "https://player.vimeo.com",
        "https://www.loom.com",
      ],
    },
  } : false,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  hsts: IS_PROD ? { maxAge: 31536000, includeSubDomains: true } : false,
}));

// Helmet 8 dropped its Permissions-Policy helper (the feature list kept
// changing upstream), so the header is set directly. Nothing on this site
// uses camera/mic/geolocation/payment/usb, and interest-cohort=() opts out
// of FLoC-style tracking.
app.use((req, res, next) => {
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()'
  );
  next();
});

// 1b. Host split — ops host is the internal tool and is never indexed;
// the public host serves marketing pages only (internal pages redirect to ops).
// /api/* and /ws/* stay reachable on both (client portal + Mac connector).
if (ADMIN_HOST) {
  app.use((req, res, next) => {
    const host = (req.hostname || '').toLowerCase();
    if (host === ADMIN_HOST) {
      res.setHeader('X-Robots-Tag', 'noindex, nofollow');
      if (req.path === '/robots.txt') {
        return res.type('text/plain').send('User-agent: *\nDisallow: /\n');
      }
      if (req.path === '/sitemap.xml') return res.status(404).end();
      if (req.path === '/') return res.redirect(302, '/login');
      return next();
    }
    if (host === PUBLIC_HOST || host === `www.${PUBLIC_HOST}`) {
      // www and apex were both serving (and both indexable), splitting signals
      // across two URLs. /api and /ws stay reachable on either host so the
      // portal and Mac connector don't break; everything else collapses to apex.
      if (host === `www.${PUBLIC_HOST}` && !/^\/(api|ws)(\/|$)/.test(req.path)) {
        return res.redirect(301, `https://${PUBLIC_HOST}${req.originalUrl}`);
      }
      // /login and /dashboard are not acknowledged on the public host at all.
      if (/^\/(login|dashboard)(\/|$)/.test(req.path)) return res.status(404).type('text/plain').send('Not found');
      // Superseded duplicate blog posts (rec 1961) 301 to their canonical
      // slug on the public host only — the ops host serves raw content for
      // editing and shouldn't redirect out from under an editor.
      const blogSlugMatch = req.path.match(/^\/blog\/([^/]+)\/?$/);
      if (blogSlugMatch && DUPLICATE_POST_REDIRECTS[blogSlugMatch[1]]) {
        return res.redirect(301, `/blog/${DUPLICATE_POST_REDIRECTS[blogSlugMatch[1]]}`);
      }
      // Existing client portal links keep working via redirect to ops.
      if (/^\/portal(\/|$)/.test(req.path)) {
        return res.redirect(301, `${ADMIN_ORIGIN}${req.originalUrl}`);
      }
    }
    next();
  });
}

// 2. CORS — allow frontend origin
const CAPACITOR_ORIGINS = ['http://localhost', 'capacitor://localhost'];
app.use(cors({
  origin: IS_PROD 
    ? [FRONTEND_ORIGIN, ...(ADMIN_ORIGIN ? [ADMIN_ORIGIN] : []), ...CAPACITOR_ORIGINS] 
    : [FRONTEND_ORIGIN, 'http://localhost:3000', 'http://localhost:5173', ...CAPACITOR_ORIGINS],
  credentials: true,
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));

// 3. Cookie parser
app.use(cookieParser());

// 4. JSON body parser
//
// The verify hook keeps the raw bytes on the request so HMAC verification can
// hash exactly what was sent. Without it the webhook had to hash a
// re-serialisation of the parsed body, which made the signature depend on
// matching Node's JSON formatting — a sender emitting 0.0 rather than 0 failed
// with an unexplained 401. See verifySignature in src/routes/webhooks.js.
app.use(express.json({
  limit: '5mb',
  verify: (req, res, buf) => { req.rawBody = buf; },
}));

// 5. Disable caching for all API responses.
//
// Without this, browsers (especially mobile Safari and Chromium) silently
// serve stale 200s from their HTTP cache for GET /api/* requests. That made
// script edits appear not to save until a hard refresh, and portal logins
// showed outdated content. `no-store` tells the browser to never cache, and
// disabling ETag prevents Express from returning 304 Not Modified on JSON
// responses whose bytes haven't changed between two rapid fetches.
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  res.set('Surrogate-Control', 'no-store');
  // Disable ETag for API responses so Express never sends 304.
  req.app.set('etag', false);
  res.removeHeader('ETag');
  next();
});

// 6. Global rate limiter (only applied to API endpoints)
app.use('/api', globalLimiter);

// 6. Request logging (dev only)
if (!IS_PROD) {
  app.use((req, res, next) => {
    const start = Date.now();
    res.on('finish', () => {
      const ms = Date.now() - start;
      if (!req.path.includes('/health')) {
        console.log(`${req.method} ${req.path} ${res.statusCode} ${ms}ms`);
      }
    });
    next();
  });
}

// ============================================================
// SSE SUPPORT — Server-Sent Events for live dashboard updates
// ============================================================

// Who may see what: src/services/eventStream.js. Routes and services import
// broadcastEvent from here.
app.get('/api/events', ...staffEvents);
export { broadcastEvent };

// ============================================================
// ROUTE MOUNTS
// ============================================================

// Health check
app.get('/api/health', (req, res) => {
  try {
    db.prepare('SELECT 1').get();
    res.json({
      status: 'ok',
      db: 'connected',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
      env: IS_PROD ? 'production' : 'development',
    });
  } catch (err) {
    res.status(500).json({ status: 'error', db: 'disconnected' });
  }
});

// Auth
app.use('/api/auth', authRoutes);

// Core data
app.use('/api/clients', clientRoutes);
app.use('/api/status', statusRoutes);
app.use('/api/clients', csvExportRoutes);
app.use('/api/clients', marketingRoutes);
app.use('/api/tasks', taskRoutes);
app.use('/api/leads', leadRoutes);

// Portal (no auth middleware — uses token-based auth)
app.use('/api/portal', portalRoutes);

// Public website enquiry forms (no auth; bot-checked + rate limited)
app.use('/api/public/leads', publicLeadRoutes);

// Invoice PDFs behind a signed, expiring link (the WhatsApp share fallback)
app.use('/api/public/invoices', publicInvoiceRoutes);

// Accounts: invoices, bank statements, matching (admins only)
app.use('/api/accounts', accountsRoutes);

// Muse-ing's server registers the invoices it raised for Hyphening (shared key)
app.use('/api/integrations/museing', museingRoutes);

// Signed webhook for automation clients and agent workers
app.use('/api/webhooks', webhookRoutes);
app.use('/api/openclaw', webhookRoutes); // Old path; remove once no worker calls it

// SEO & Audit integration routes
app.use('/api/clients', seoRoutes);
app.use('/api/seo', seoQueueRoutes);

// Ads Monitor — the paid-media fleet. Same two mount points as SEO: the
// per-client routes hang off /api/clients, the queue is client-agnostic.
app.use('/api/clients', adsRoutes);
app.use('/api/ads', adsQueueRoutes);
app.use('/api/automation', automationRoutes);
app.use('/api/blog-runs', blogRunRoutes);
app.use('/api/seo-night', seoNightRoutes);
app.use('/api/plugins', pluginRoutes);
app.use('/api/manual-tasks', manualTaskRoutes);
app.use('/api/site-logins', siteLoginRoutes); // saved directory logins, behind an emailed code
app.use('/api/outreach', outreachRoutes);
app.use('/api/reel-lab', reelLabRoutes);
app.use('/api/video-edits', videoEditRoutes); // Video Monitor
app.use('/api/shoot-plans', shootPlanRoutes);
app.use('/api/clients', growthRoutes);      // Client Brain, cold outbound, monitor cards
app.use('/api/outbound', outboundEventRoutes); // sending and booking tools post events (x-outbound-key)
app.use('/api/mac-connector', macConnectorRoutes); // the Mac's night job reports why the connector didn't start
app.use('/api/approval', approvalRoutes);
app.use('/api/usage', usageRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/today', todayRoutes); // the Today page, by role

// Blog (public + admin)
app.use('/api/blog', blogRoutes);
app.use('/api/case-studies', caseStudiesRoutes);

// Composio Social Integrations
app.use('/api', integrationsRoutes);

// Sitemap & Robots.txt routes
app.use('/', sitemapRoutes);

// Audit logs (admin only)
app.get('/api/audit-logs', (req, res) => {
  const token = req.cookies?.access_token;
  if (!token) return res.status(401).json({ error: 'Authentication required' });

  try {
    const decoded = jwt.verify(token, process.env.JWT_ACCESS_SECRET);
    const user = db.prepare('SELECT role FROM users WHERE id = ?').get(decoded.userId);
    
    if (!user || !['admin', 'super_admin'].includes(user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }

    const { entity_type, entity_id, limit = 50, offset = 0 } = req.query;
    
    // Construct base query and params for count & select
    let filterQuery = ' FROM audit_logs WHERE 1=1';
    const params = [];

    if (entity_type) { 
      filterQuery += ' AND entity_type = ?'; 
      params.push(entity_type); 
    }
    if (entity_id) { 
      filterQuery += ' AND entity_id = ?'; 
      params.push(parseInt(entity_id)); 
    }

    // Get total matching logs count
    const countQuery = `SELECT COUNT(*) as total${filterQuery}`;
    const total = db.prepare(countQuery).get(...params).total;

    // Get paginated logs
    const selectQuery = `SELECT *${filterQuery} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`;
    const logsParams = [...params, parseInt(limit), parseInt(offset)];
    const logs = db.prepare(selectQuery).all(...logsParams);

    res.json({ 
      logs, 
      total, 
      limit: parseInt(limit), 
      offset: parseInt(offset) 
    });
  } catch (err) {
    console.error('[AUDIT_API] Error:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ============================================================
// STATIC FILES — blog narration audio
// ============================================================
// Lives outside frontend/dist so `npm run build` (which wipes dist) never
// takes it out. Referenced by blog_posts.audio_url, e.g. /audio/<file>.mp3.
// AUDIO_DIR (outside the repo, e.g. /home/ubuntu/hyphening-audio) is checked
// first so new mp3s can be scp'd in without a git push or pm2 restart; the
// in-repo public/audio stays as a fallback for files already committed.
const audioStaticOpts = {
  setHeaders: (res) => res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'),
};
if (process.env.AUDIO_DIR) {
  app.use('/audio', express.static(process.env.AUDIO_DIR, audioStaticOpts));
}
app.use('/audio', express.static(path.join(__dirname, 'public', 'audio'), audioStaticOpts));
// Blog covers the night worker generated (attach_blog_cover). BLOG_COVER_DIR
// (outside the repo) first, same as AUDIO_DIR; public/blog-covers as fallback.
if (process.env.BLOG_COVER_DIR) {
  app.use('/blog-covers', express.static(process.env.BLOG_COVER_DIR, audioStaticOpts));
}
app.use('/blog-covers', express.static(path.join(__dirname, 'public', 'blog-covers'), audioStaticOpts));

// ============================================================
// STATIC FILES — admin-uploaded cover images (case studies, etc.)
// ============================================================
// Same rationale as /audio above: lives outside frontend/dist so a rebuild
// never wipes it. Filenames are content-hashed on upload, so immutable
// caching is safe.
app.use('/uploads', express.static(path.join(__dirname, 'public', 'uploads'), {
  setHeaders: (res) => res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'),
}));

// ============================================================
// STATIC FILES (Production — serve frontend build)
// ============================================================

const frontendPath = path.join(__dirname, 'frontend', 'dist');
if (IS_PROD || fs.existsSync(frontendPath)) {
  // Static assets.
  //
  // A year is only safe for files whose name changes when their contents do:
  // Vite's content-hashed bundles, binary media, and the pinned three.js
  // build. The landing page's own hand-written HTML/CSS/JS carry stable
  // names, so they revalidate instead — an ETag 304 costs one small round
  // trip and guarantees a deploy is never half-applied in someone's cache.
  // Crawlers/browsers request /favicon.ico by default; answer with the PNG icon instead of the SPA 404 shell.
  app.get('/favicon.ico', (req, res) => {
    res.type('image/png').set('Cache-Control', 'public, max-age=86400').sendFile(path.join(frontendPath, 'favicon.png'));
  });
  const IMMUTABLE = /\.(webp|avif|png|jpe?g|gif|svg|ico|woff2?|mp4|webm)$/i;
  const VENDOR = /three\.min\.js$/i;
  // Landing pages: extensionless URL is canonical; the .html form 301s to it.
  const LANDING_SLUGS = [
    'digital-marketing-agency-bengaluru',
    'd2c-marketing-agency-bengaluru',
    'dental-marketing-agency-bengaluru',
    'physiotherapy-marketing-agency-bengaluru',
    'dermatology-marketing-agency-bengaluru',
    'fertility-clinic-marketing-agency-bengaluru',
    'eye-clinic-marketing-agency-bengaluru',
  ];
  app.get('/landing-pages/:slug.html', (req, res, next) => {
    if (!LANDING_SLUGS.includes(req.params.slug)) return next();
    const query = req.url.slice(req.path.length);
    res.redirect(301, `/landing-pages/${req.params.slug}${query}`);
  });
  app.get('/landing-pages/:slug', (req, res, next) => {
    if (!LANDING_SLUGS.includes(req.params.slug)) return next();
    // Express also matches a trailing slash here; send it to the clean URL.
    if (req.path.endsWith('/')) {
      return res.redirect(301, `/landing-pages/${req.params.slug}${req.url.slice(req.path.length)}`);
    }
    res.set('Cache-Control', 'no-cache').sendFile(path.join(frontendPath, 'landing-pages', `${req.params.slug}.html`));
  });
  // Replaced by .webp copies a tenth of the size; keep the old addresses working.
  app.get(['/capabilities/campaign-management.png', '/capabilities/video-production.png'], (req, res) => {
    res.redirect(301, req.path.replace(/\.png$/, '.webp'));
  });
  app.use(express.static(frontendPath, {
    // "/" must not be answered with dist/index.html straight off disk: that
    // short-circuits the SPA fallback below, and with it the canonical tag it
    // injects, so the homepage — the one page that most needs one — shipped
    // without any. Letting "/" fall through gives every route the same tag.
    index: false,
    redirect: false,
    setHeaders: (res, filePath) => {
      const hashed = filePath.includes(`${path.sep}assets${path.sep}`);
      if (hashed || VENDOR.test(filePath) || IMMUTABLE.test(filePath)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      } else {
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  }));
  
  // Escapes text pulled from the DB (blog titles) before it goes into the
  // server-rendered homepage HTML below.
  const escapeHtml = (str) => String(str).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));

  // Service copy for the H2 sections below. Sourced from Vesper's verified
  // copy pack (seo-audit-304-homepage-copy.md) — no invented facts or stats.
  const SERVICES = [
    ['Content Strategy and Creation', 'Most brands have a content calendar. Few have a content engine. A calendar says what posts when. An engine documents what works, turns it into scripts and hooks, and feeds the result back into the next month. We build monthly plans with scripts, hooks and posting schedules, then produce short-form and long-form video from script to final edit. The research behind each plan is what we call Audience Forensics and Niche Arbitrage: reading audience comments, search queries and competitor gaps to find the questions your ideal clients ask, then planning around topics competitors have left untouched.', [['content strategy services', '/capabilities/content-strategy'], ['video production services', '/capabilities/video-production']]],
    ['Healthcare Marketing', "Clinics, dental practices and wellness brands can't say what other advertisers say. Outcome claims, testimonials, before-and-after images and superlatives are restricted for doctors and dentists in India. We write educational, factual content, source every claim, and keep qualifications on the page only when a real registration number is supplied. The goal is a patient who understands the treatment, not one who was promised a result."],
    ['Lead Generation and Campaign Management', 'Reach is not revenue. We run organic and paid campaigns with audience targeting, A/B testing and conversion-focused funnels, and we measure them against enquiries, bookings and cost per acquisition. If a campaign produces views and no leads, the report says so.', [['campaign management services', '/capabilities/campaign-management']]],
    ['Social Media Operations', 'Daily management across Instagram, YouTube and LinkedIn: posting, engagement, creator and influencer collaborations, and a weekly view of what is moving. Brands that need a single owner for the channel get one.', [['social media operations services', '/capabilities/social-media-ops']]],
    ['Web and App Development', "A booking page that loads fast and converts is worth more than another post. We build custom websites and web apps, and mobile apps, for brands whose Instagram traffic has nowhere useful to land.", [['web development services', '/capabilities/web-development'], ['app development services', '/capabilities/app-development']]],
    ['Performance Analytics and Client Portal', "Clients get a private portal to review scripts, see upcoming posts, track leads and bookings, and check Instagram and YouTube results, updated daily. Monthly PDFs arrive too late to change a campaign. Daily results don't.", [['performance analytics and client portal', '/capabilities/performance-analytics']]],
    ['Brand Development and PR', 'Visual identity systems, positioning and tone-of-voice guides, plus news-media placements that build authority. A brand identity is a system for making decisions, not a logo.', [['brand development services', '/capabilities/brand-development'], ['news media coverage and PR', '/capabilities/news-media-pr']]],
  ];

  // Shown to JS visitors too, word for word, in the FAQ section of
  // frontend/public/landing-pages/kage.html: change both together.
  const FAQS = [
    ['What does a creative operations agency like Hyphening Media do?', 'A creative operations agency runs the whole content process, not just one piece of it. Hyphening Media scripts, shoots, produces and measures the work itself, covering content strategy, video production, social media operations, web and app development, campaign management and performance analytics, so a campaign and its numbers sit under one roof.'],
    ['Which industries does Hyphening Media serve?', 'Hyphening Media works with D2C, B2B, F&B and healthcare brands. For clinics and dental practices we publish educational content only: no testimonials, no before-and-after images, no outcome promises, and no superlatives. Every claim is tied to a source, and qualifications appear only with a real registration number.'],
    ['What does a typical engagement include?', "Every engagement starts with the number you want to move. We document the brand's audience and voice once, plan the month's scripts and hooks, produce the content, and review the results with you in a private client portal. What performed gets repeated, and what did not gets dropped."],
    ['How does Hyphening Media measure performance?', 'We report click-through rate, conversions, organic reach and cost per acquisition, and we leave out numbers that only look good. Clients get a private portal with results by platform, updated daily, so the numbers can change a campaign while it is running rather than arriving in a monthly PDF.'],
    ['What is included in the client portal?', 'Clients get a private online portal, with an optional PIN. In it you can review and approve scripts or send them back with comments, see the upcoming posting calendar, and check Instagram and YouTube results for each post. You can also track leads, bookings and the campaign they came from, read monthly SEO reports, reply to Instagram and YouTube comments, update your brand and voice details, and download invoices. What you see depends on the services you take and the accounts you connect. Custom BI dashboards are a separate service.'],
    ['How is a content engine different from a content calendar?', "A calendar lists what will be posted and when. A content engine documents what performs, converts it into scripts and hooks, and uses each month's results to plan the next. Hyphening Media, a Bengaluru creative operations agency, builds the second one for brands that want content to produce customers, not just views."],
    ['How much does a content and video agency in Bengaluru cost?', "There is no single price: what a content and video agency in Bengaluru costs depends on how much content you need, how many shoot days it takes, which channels are run and whether paid campaigns are included. Hyphening Media doesn't publish a fixed price list. Tell us your goals and we'll reply within 24 hours."],
    ['Do you work with D2C brands outside Bengaluru?', "Yes. Hyphening Media is based in Bengaluru and works with D2C brands in the city, across Karnataka and in the rest of India. Scripts, approvals, the posting calendar and results are all shared in a private online client portal, so your team can review the work from wherever they are."],
    ['What do Audience Forensics and Niche Arbitrage mean in plain terms?', 'Audience Forensics and Niche Arbitrage is the research step in Hyphening Media\'s content strategy. It means reading audience comments, search queries and competitor gaps to find the exact questions your ideal clients are asking, then planning scripts and hooks around topics competitors have left untouched, so the content answers real demand instead of guesses.'],
  ];

  // Server-rendered homepage content for non-JS clients and crawlers. The 3D
  // "Kage" experience (frontend/public/landing-pages/kage.html) carries this
  // same copy for JS users; wrapping it in <noscript> means it never shows to
  // a browser that already ran the experience, only to a crawler or non-JS
  // client reading the raw HTML — same facts, same wording as the live site.
  function buildHomepageNoscript() {
    let blogLinks = [];
    try {
      blogLinks = db.prepare(
        `SELECT slug, title FROM blog_posts WHERE status = 'published' ORDER BY published_at DESC LIMIT 5`
      ).all();
    } catch (e) {
      console.error('[SSR noscript] blog_posts query failed:', e.message);
    }
    const blogLinksHtml = blogLinks.length
      ? blogLinks.map(p => `<li><a href="/blog/${encodeURIComponent(p.slug)}">${escapeHtml(p.title)}</a></li>`).join('\n          ')
      : '';

    let caseStudyLinks = [];
    try {
      caseStudyLinks = db.prepare(
        `SELECT slug, title FROM case_studies WHERE status = 'published' ORDER BY published_at DESC LIMIT 3`
      ).all();
    } catch (e) {
      console.error('[SSR noscript] case_studies query failed:', e.message);
    }
    const caseStudyLinksHtml = caseStudyLinks
      .map(c => `<li><a href="/case-studies/${encodeURIComponent(c.slug)}">${escapeHtml(c.title)}</a></li>`)
      .join('\n          ');

    const servicesHtml = SERVICES.map(([name, desc, links = []]) =>
      `<h2>${escapeHtml(name)}</h2>\n          <p>${escapeHtml(desc)}</p>` +
      (links.length
        ? `\n          <p>Explore our ${links.map(([text, href]) => `<a href="${href}">${escapeHtml(text)}</a>`).join(' and ')}.</p>`
        : '')
    ).join('\n          ');

    const faqItemsHtml = FAQS.map(([q, a]) =>
      `<div itemscope itemprop="mainEntity" itemtype="https://schema.org/Question">
            <h3 itemprop="name">${escapeHtml(q)}</h3>
            <div itemscope itemprop="acceptedAnswer" itemtype="https://schema.org/Answer">
              <p itemprop="text">${escapeHtml(a)}</p>
            </div>
          </div>`
    ).join('\n          ');

    return `<main>
        <h1>Hyphening Media, Bengaluru: Creative Operations and Marketing Performance for D2C, B2B, F&amp;B and Healthcare Brands</h1>
        <p>A content marketing agency in Bengaluru for D2C, B2B, F&amp;B and healthcare brands.</p>
        <p class="lead">Hyphening Media is a Bengaluru-based creative operations agency for ambitious D2C, B2B, F&B, and healthcare brands that want content to produce customers, not just views. We script, shoot, produce and measure the work ourselves, so a campaign and its numbers sit under one roof. For healthcare brands, every piece is built inside advertising rules, not around them.</p>
        <h2>About Hyphening Media</h2>
        <p>Hyphening Media, sometimes shortened to Hyphening or written as Hyphen Media, is a creative operations and marketing agency in Bengaluru, founded by Joseph George. One team handles content strategy, video production, social media, websites and apps, paid campaigns, analytics, branding and PR.</p>
        <p>A follower count and a bank balance have one thing in common: neither tells you why it changed. We report CTR, conversions and organic reach, and we leave out the numbers that only look good.</p>
        <img src="/media/japenese-image.webp" srcset="/media/japenese-image-1024.webp 1024w, /media/japenese-image.webp 1402w" sizes="(min-width:1532px) 1330px, 88vw" alt="Manga-style illustration of the Hyphening Media philosophy of discipline and craft" width="1402" height="1122" loading="lazy" decoding="async" />
        <img src="/media/sakura-lady.webp" srcset="/media/sakura-lady-640.webp 640w, /media/sakura-lady-1024.webp 1024w, /media/sakura-lady-1600.webp 1600w, /media/sakura-lady.webp 2172w" sizes="(max-width:820px) 100vw, 94vw" alt="Illustrated woman beneath sakura branches, Hyphening Media brand artwork" width="2172" height="724" loading="lazy" decoding="async" />

        ${servicesHtml}

        <h2>D2C, B2B and Healthcare Marketing in Bengaluru</h2>
        <h3>D2C</h3>
        <p>As a D2C content agency in Bangalore, we build monthly content plans and campaigns measured against enquiries, bookings and cost per acquisition. We are also a D2C branding agency in Bangalore, covering visual identity, positioning and tone of voice. Read more on our <a href="/landing-pages/d2c-marketing-agency-bengaluru">D2C marketing agency in Bengaluru</a> page.</p>
        <h3>B2B</h3>
        <p>For B2B brands we plan, script and publish content, and run social media and campaigns, with reporting in a private client portal. See how it fits together on our <a href="/landing-pages/digital-marketing-agency-bengaluru">digital marketing agency in Bengaluru</a> page.</p>
        <h3>Healthcare</h3>
        <p>For clinics and healthcare brands, every piece is built inside advertising rules, with clear plans, honest reporting and one accountable team. Dental practices can start with our <a href="/landing-pages/dental-marketing-agency-bengaluru">dental marketing agency in Bengaluru</a> page.</p>

        <h2>Our Capabilities</h2>
        <p>Hyphening Media offers nine capabilities, each with its own page covering what we do and how we work. Explore them below, from content strategy and video production to analytics, campaigns, brand development and news media PR, or see our <a href="/case-studies">case studies</a> and <a href="/blog">blog</a> for examples of the work.</p>
        <p>Based in Bengaluru (Bangalore)? See our <a href="/landing-pages/digital-marketing-agency-bengaluru">digital marketing and social media agency in Bengaluru</a> page, or our <a href="/landing-pages/d2c-marketing-agency-bengaluru">D2C marketing agency in Bengaluru</a> page. For clinics, see our <a href="/landing-pages/dental-marketing-agency-bengaluru">dental marketing agency in Bangalore</a> page, and our pages for <a href="/landing-pages/physiotherapy-marketing-agency-bengaluru">physiotherapy</a>, <a href="/landing-pages/dermatology-marketing-agency-bengaluru">dermatology</a>, <a href="/landing-pages/fertility-clinic-marketing-agency-bengaluru">fertility</a> and <a href="/landing-pages/eye-clinic-marketing-agency-bengaluru">eye clinics</a>.</p>
        <ul>
          <li><a href="/capabilities/content-strategy">Content Strategy</a></li>
          <li><a href="/capabilities/video-production">Video Production</a></li>
          <li><a href="/capabilities/social-media-ops">Social Media Ops</a></li>
          <li><a href="/capabilities/web-development">Web Development</a></li>
          <li><a href="/capabilities/app-development">App Development</a></li>
          <li><a href="/capabilities/performance-analytics">Performance Analytics</a></li>
          <li><a href="/capabilities/campaign-management">Campaign Management</a></li>
          <li><a href="/capabilities/brand-development">Brand Development</a></li>
          <li><a href="/capabilities/news-media-pr">News Media Coverage &amp; PR</a></li>
        </ul>

        <h2>How We Work</h2>
        <p>Every engagement starts with the number you want to move, not the platform you want to post on. We document the brand's audience and voice once, plan the month's scripts and hooks, produce the content, and review the results with you in the portal. What performed gets repeated. What did not gets dropped. There are no surprise invoices for vanity reach, because the report leads with the metrics tied to your business.</p>

        <h2>Leadership</h2>
        <p><strong>Joseph George, CEO.</strong> Joseph founded Hyphening Media and leads its strategy, client partnerships and technology. He runs the agency's content, healthcare marketing and lead generation work, with a background in artist curation.</p>
        <p><strong>Deepanjan Sarkar, COO.</strong> Deepanjan is a computer engineer with an MBA in marketing and finance from IIM. He runs day-to-day operations and client delivery, bringing an engineer's process discipline and a finance-minded view of campaign returns.</p>

        <h2>Trusted By</h2>
        <p>Client partners including Dr. Divya Sharma Skin and Hair Solutions, DentAlchemy Dental Clinic, TBC HSR Layout, TBC Kadubesanahalli, Zaffran Fine Dine, Jango Cafe and Brewery, F16s E-Freight Solutions, Ventura Capitals, Muse-ing, and Skin Shop 24/7.</p>

        <h2>From the Blog</h2>
        <ul>
          ${blogLinksHtml}
          <li><a href="/blog">All articles</a></li>
        </ul>
        <h3>D2C playbooks</h3>
        <ul>
          <li><a href="/blog/whatsapp-marketing-for-d2c-brands">WhatsApp marketing for D2C brands</a></li>
          <li><a href="/blog/meta-ads-creative-testing-framework-d2c-brands">Meta Ads creative testing framework for D2C brands</a></li>
          <li><a href="/blog/social-media-marketing-services">Social media marketing services</a></li>
        </ul>
        <ul>
          ${caseStudyLinksHtml}
          <li><a href="/case-studies">Case studies</a></li>
        </ul>

        <h2>Frequently Asked Questions</h2>
        <div itemscope itemtype="https://schema.org/FAQPage">
          ${faqItemsHtml}
        </div>

        <h2>D2C Content Operations</h2>
        <p><strong>Why do D2C brands need a content engine, not a content calendar?</strong> Because a calendar schedules output and an engine learns from it. A brand posting on a calendar repeats what it planned. A brand running an engine repeats what worked, and drops what did not. The difference shows up in cost per acquisition, not in post counts.</p>
        <p><strong>What should D2C founders track instead of likes?</strong> Track the metrics that sit next to revenue: click-through rate, conversion rate, cost per acquisition and repeat purchase. Likes and views describe attention. They do not say whether attention turned into a customer, which is why we report both and lead with the second set.</p>
        <p><strong>Why does retention matter more than acquisition spend?</strong> Keeping a customer you already paid to win usually costs less than winning a new one, so brands that only fund acquisition keep re-buying the same customers. See our <a href="/blog/retention-economics-why-d2c-brands-keep-paying-to-re-acquire-customers-they-already-have">retention economics breakdown</a> for the sourced numbers.</p>

        <h2>Start a Conversation</h2>
        <p>Tell us the brand, the channel that is underperforming, and the number you want to move.</p>
        <address>
          Nikoo, Bharatiya City, Bengaluru 560064<br>
          <a href="mailto:deepanjan@hypheningmedia.com">deepanjan@hypheningmedia.com</a><br>
          <a href="tel:+917278178402">+91 72781 78402</a><br>
          <a href="https://www.instagram.com/hypheningmedia/">Instagram</a> ·
          <a href="https://www.linkedin.com/company/hyphening-media/">LinkedIn</a>
        </address>
      </main>`;
  }

  // Service + BreadcrumbList JSON-LD for each /capabilities/:slug page (rec 2013).
  const capabilityJsonLd = (cleanPath, canonicalUrl) => {
    const m = cleanPath.match(/^\/capabilities\/([^/]+)$/);
    const p = m && Object.prototype.hasOwnProperty.call(PILLARS_BY_SLUG, m[1]) ? PILLARS_BY_SLUG[m[1]] : null;
    if (!p) return '';
    const site = 'https://hypheningmedia.com';
    const graph = {
      '@context': 'https://schema.org',
      '@graph': [
        {
          '@type': 'Service',
          '@id': `${canonicalUrl}#service`,
          name: p.title,
          url: canonicalUrl,
          description: p.summary,
          serviceType: p.title,
          provider: { '@id': `${site}/#organization` },
          areaServed: { '@type': 'City', name: 'Bengaluru' },
        },
        {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: `${site}/` },
            { '@type': 'ListItem', position: 2, name: 'Capabilities', item: `${site}/capabilities` },
            { '@type': 'ListItem', position: 3, name: p.title, item: canonicalUrl },
          ],
        },
      ],
    };
    return `<script type="application/ld+json" id="capability-jsonld">${JSON.stringify(graph).replace(/</g, '\\u003c')}</script>`;
  };

  // SPA fallback — serve index.html for all non-API routes with dynamic canonical injection & 301 trailing slash normalization
  app.get('*', (req, res) => {
    if (req.path.startsWith('/api/')) {
      return res.status(404).json({ error: 'Not found', path: req.path });
    }

    // /services, /about, /contact were never built as pages (rec 1962) — only
    // in-page anchors (/#services, /#contact) on the homepage exist. Falling
    // through to the SPA shell below would 200 them with a self-referencing
    // canonical, inviting crawlers to index thin duplicate-of-homepage content.
    if (/^\/(services|about|contact)(\/|$)/.test(req.path)) {
      return res.status(404).type('text/plain').send('Not found');
    }

    // 301 Redirect trailing slashes on non-root paths (prevents "Page with redirect" & duplicate URL issues)
    if (req.path.length > 1 && req.path.endsWith('/')) {
      const query = req.url.slice(req.path.length);
      const cleanPath = req.path.slice(0, -1) + query;
      return res.redirect(301, cleanPath);
    }

    const indexPath = path.join(frontendPath, 'index.html');
    if (!fs.existsSync(indexPath)) {
      return res.status(404).send('Index file not found');
    }

    // Dynamically inject exact single canonical tag for requested path
    const cleanPath = req.path === '/' ? '/' : req.path.replace(/\/$/, '');
    const onAdminHost = ADMIN_HOST && (req.hostname || '').toLowerCase() === ADMIN_HOST;

    // Unknown paths and unpublished slugs get a real 404 on the public host
    // instead of the SPA shell with a 200 (rec 1972).
    if (!onAdminHost && !isKnownPath(cleanPath)) {
      return res.status(404).type('html').send(NOT_FOUND_HTML);
    }
    const canonicalUrl = `https://${PUBLIC_HOST}${cleanPath}`;

    fs.readFile(indexPath, 'utf8', (err, html) => {
      if (err) {
        return res.sendFile(indexPath);
      }
      const canonicalTag = onAdminHost ? '' : `<link rel="canonical" href="${canonicalUrl}" />`;
      let updatedHtml = html.replace('</head>', `  ${canonicalTag}\n</head>`);
      if (cleanPath === '/') {
        // Inside #root (not <noscript>): the raw HTML carries the full copy and
        // FAQ, and createRoot() replaces it once the app mounts.
        const homepageHtml = buildHomepageNoscript();
        updatedHtml = updatedHtml.replace(/<div id="root">[\s\S]*?<\/main>/, () => `<div id="root">\n      ${homepageHtml}`);
      } else if (!onAdminHost) {
        // Blog, case study and capability bodies for non-JS crawlers (rec 1968).
        // Their own <title>/description, and their body in place of the
        // shell's homepage <main>, so the raw HTML has one <h1>, this page's.
        updatedHtml = injectSocialMeta(updatedHtml, cleanPath, canonicalUrl);
        const crawlerHtml = prerenderPath(cleanPath);
        if (crawlerHtml) updatedHtml = updatedHtml.replace(/<div id="root">[\s\S]*?<\/main>/, () => `<div id="root">\n      ${crawlerHtml}`);
        const capabilityLd = capabilityJsonLd(cleanPath, canonicalUrl);
        if (capabilityLd) updatedHtml = updatedHtml.replace('</head>', `  ${capabilityLd}\n</head>`);
        // Article/Person JSON-LD for blog posts and case studies (recs 1970, 1971).
        const articleLd = articleJsonLd(cleanPath);
        if (articleLd) updatedHtml = updatedHtml.replace('</head>', () => `  ${articleLd}\n</head>`);
        // The article itself, so the page needs no API call to render.
        const pageData = pageDataScript(cleanPath);
        if (pageData) updatedHtml = updatedHtml.replace('</body>', () => `  ${pageData}\n</body>`);
      }
      const videoLd = onAdminHost ? '' : videoJsonLd(cleanPath);
      if (videoLd) updatedHtml = updatedHtml.replace('</head>', () => `  ${videoLd}\n</head>`);
      res.header('Content-Type', 'text/html');
      res.send(updatedHtml);
    });
  });
}

// ============================================================
// ERROR HANDLING
// ============================================================

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Not found', path: req.path });
});

// Global error handler
app.use((err, req, res, next) => {
  console.error('[ERROR]', err.stack);
  res.status(err.status || 500).json({
    error: IS_PROD ? 'Internal server error' : err.message,
    ...(IS_PROD ? {} : { stack: err.stack }),
  });
});

// ============================================================
// START SERVER
// ============================================================

const httpServer = app.listen(PORT, () => {
  console.log('');
  console.log('╔══════════════════════════════════════════════╗');
  console.log('║   Marketing Ops Center — Server Running      ║');
  console.log(`║   Port: ${PORT}                                  ║`);
  console.log(`║   Mode: ${IS_PROD ? 'PRODUCTION' : 'DEVELOPMENT'}                        ║`);
  console.log('║   Health: /api/health                        ║');
  console.log('╚══════════════════════════════════════════════╝');
  console.log('');

  // Initialize cron scheduler
  initScheduler();

  // Audit-timeout timers live in memory, so a restart would strand every
  // in-flight SEO run as permanently "running" — and a stranded run holds the
  // dedupe slot, blocking that agent from ever being triggered again.
  import('./src/services/agentRuns.js')
    .then(({ recoverInFlightRuns }) => recoverInFlightRuns())
    .catch(err => console.error('[SERVER] SEO run recovery failed:', err));

  // Same hazard, same fix, separate table.
  import('./src/services/adsRuns.js')
    .then(({ recoverInFlightRuns }) => recoverInFlightRuns())
    .catch(err => console.error('[SERVER] Ads run recovery failed:', err));
});

// Push channel to the Mac connector — see src/services/macConnector.js.
attachMacConnector(httpServer);

export default app;
