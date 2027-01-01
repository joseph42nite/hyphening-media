/**
 * Prepared sign-up forms (src/services/signupPrep.js, listingDetails.js,
 * scripts/signup_prep_worker.mjs, extensions/form-filler/fill.js). Real schema,
 * rolled back; no network and no Claude. The browser tests need Chrome and are
 * skipped where it isn't installed.
 */

import http from 'http';
import { readFileSync } from 'fs';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import db from '../../database.js';
import * as sc from '../services/siteChecks.js';
import * as sp from '../services/signupPrep.js';
import { listingDetails, saveListingDetails } from '../services/listingDetails.js';
import { setMode } from '../services/automationMode.js';
import { launch, prepare, prepPrompt, isPrivateHost, runPreps } from '../../scripts/signup_prep_worker.mjs';

beforeAll(() => {
  db.exec('BEGIN');
  db.prepare('UPDATE crm_clients SET is_active = 0').run();
});
afterAll(() => db.exec('ROLLBACK'));

let clientId;
const DETAILS = { address: '12 Example Road', phone: '+91 80 5550 1234', email: 'hello@client.example', hours: '10 to 6' };
beforeEach(() => {
  db.prepare('UPDATE crm_clients SET is_active = 0').run();
  db.prepare('DELETE FROM site_checks').run();
  setMode('site_checks', 'manual');
  clientId = Number(db.prepare("INSERT INTO crm_clients (name, client_type, is_active, seo_enabled, website_url) VALUES (?, 'marketing', 1, 1, 'https://client.example/')").run(`Form client ${Math.random()}`).lastInsertRowid);
  const audit = db.prepare("INSERT INTO seo_audits (client_id, audit_type, url) VALUES (?, 'backlink_gap', 'https://client.example/')").run(clientId).lastInsertRowid;
  const add = db.prepare(`
    INSERT INTO seo_recommendations (audit_id, client_id, priority, metric, issue, action_required, status, fix_triage, manual_area, manual_group)
    VALUES (?, ?, 'Medium', ?, 'issue', 'steps', 'open', 'not_code', 'offsite', ?)`);
  for (const d of ['good.example', 'paid.example', 'bad.example']) add.run(audit, clientId, 'Directory listing', `gap:${d}`);
  add.run(audit, clientId, 'News or PR placement', 'gap:news.example');
  sc.queueSiteChecks({ clientId, by: 't' });
  for (const j of sc.claimSiteChecks('t')) {
    sc.submitSiteCheck({ id: j.id, verdict: j.domain === 'bad.example' ? 'skip' : 'keep', skip_code: 'spam', reason: 'r', cost: j.domain === 'paid.example' ? 'paid' : 'free', submit_url: `https://${j.domain}/add` });
  }
  saveListingDetails(clientId, DETAILS, 't');
});
const answer = (o) => ({ sel: '#x', label: 'Name', type: 'text', value: 'hello', from: ['business_name'], ...o });
const prepare1 = (o = {}) => {
  sp.queuePreps({ clientId, by: 't' });
  const [job] = sp.claimPreps();
  return sp.submitPrep({ id: job.id, form_url: 'https://good.example/add', answers: [], ...o });
};
const prepOf = (domain = 'good.example') => sp.withPreps(sc.morningView()).ready.find((i) => i.domain === domain)?.prep;

describe('listing details', () => {
  it('fall back to the client record and name what is missing', () => {
    saveListingDetails(clientId, { phone: '080 5550 1234' }, 't');
    const d = listingDetails(clientId);
    expect(d.fields.find((f) => f.key === 'website').value).toBe('https://client.example/');
    expect(d.missing).toEqual(expect.arrayContaining(['Address', 'Opening hours', 'Logo link']));
    expect(d.missing).not.toContain('Public phone number');
  });

  it('refuse a broken link or email, and ignore fields that do not exist', () => {
    expect(saveListingDetails(clientId, { website: 'javascript:alert(1)' }, 't').status).toBe(400);
    expect(saveListingDetails(clientId, { email: 'nope' }, 't').status).toBe(400);
    expect(saveListingDetails(clientId, { password: 'secret', city: 'Bengaluru', website: 'https://client.example/' }, 't').status).toBe(200);
    expect(db.prepare('SELECT details FROM listing_details WHERE client_id = ?').get(clientId).details).toBe('{"city":"Bengaluru"}');
  });
});

describe('queue', () => {
  it('takes only directories ready to sign up, and follows the night switch', () => {
    expect(sp.queuePreps({ by: 'server' }).queued).toBe(0);
    setMode('site_checks', 'auto');
    expect(sp.queuePreps({ by: 'server' }).queued).toBe(1); // not the paid one, the skip or the placement
    expect(sp.queuePreps({ by: 'server' }).queued).toBe(0);
    expect(sp.claimPreps().map((j) => j.domain)).toEqual(['good.example']);
  });

  it('prepares again after the details change, and forgets a site that is done with', () => {
    prepare1();
    expect(sp.queuePreps({ clientId }).queued).toBe(0);
    db.prepare("UPDATE listing_details SET updated_at = datetime('now', '+1 minute') WHERE client_id = ?").run(clientId);
    expect(prepOf().stale).toBe(true);
    expect(sp.queuePreps({ clientId }).queued).toBe(1);
    sc.setWaiting(clientId, db.prepare("SELECT id FROM site_checks WHERE domain = 'good.example'").get().id, 'email_confirmation');
    sp.queuePreps({ clientId });
    expect(db.prepare('SELECT COUNT(*) n FROM signup_preps').get().n).toBe(0);
  });

  it('tries a failure twice, and a page without a form once', () => {
    sp.queuePreps({ clientId });
    sp.failPrep({ id: sp.claimPreps()[0].id, error: 'timeout' });
    expect(prepOf().status).toBe('queued');
    sp.failPrep({ id: sp.claimPreps()[0].id, error: 'No form', final: true });
    expect(prepOf()).toMatchObject({ status: 'failed', error: 'No form' });
  });
});

describe('answers are checked on the server', () => {
  it('keeps facts from the details and turns anything else into missing', () => {
    prepare1({ answers: [
      answer({ label: 'Phone', value: '080 5550 1234', from: ['phone'] }),
      answer({ label: 'Fax', value: '080 9999 9999', from: ['phone'] }),
      answer({ label: 'Email', value: 'hello@client.example', from: ['email'] }),
      answer({ label: 'Other email', value: 'someone@evil.example', from: ['email'] }),
      answer({ label: 'Blog', value: 'https://evil.example/x', from: ['website'] }),
      answer({ label: 'Owner', value: 'A. Person', from: ['contact_name'] }),
      answer({ label: 'Staff', value: '50', from: [] }),
      answer({ label: 'Password', value: 'x', type: 'password' }),
    ] });
    const p = prepOf();
    expect(p.answers.map((a) => a.label)).toEqual(['Phone', 'Email']);
    expect(p.missing).toEqual(['Fax', 'Other email', 'Blog', 'Owner', 'Staff']);
  });

  it('refuses a form on another site, and a screenshot that is not a JPEG', () => {
    expect(prepare1({ form_url: 'https://evil.example/add' }).success).toBe(false);
    const id = db.prepare('SELECT id FROM signup_preps').get().id;
    expect(sp.submitPrep({ id, form_url: 'https://good.example/add', answers: [], shot: Buffer.from('<html>').toString('base64') }).success).toBe(true);
    expect(sp.prepShot(id)).toBeNull();
    expect(sp.submitPrep({ id, form_url: 'https://good.example/add' }).success).toBe(false); // already in
  });
});

describe('worker', () => {
  it('knows the local network', () => {
    for (const h of ['localhost', '127.0.0.1', '192.168.1.1', '10.0.0.2', '172.20.0.1', '169.254.169.254', '[::1]', 'printer.local']) expect(isPrivateHost(h)).toBe(true);
    for (const h of ['good.example', '172.67.1.1', '8.8.8.8', 'fc-directory.com', 'fd.example']) expect(isPrivateHost(h)).toBe(false);
  });

  it('gives Claude the facts and the fields, and says never to invent', () => {
    const p = prepPrompt({ client: 'C', domain: 'd.example', details: [{ key: 'phone', value: '1' }] }, [{ i: 0, sel: '#secret', type: 'text', label: 'Phone' }]);
    expect(p).toContain('"phone": "1"');
    expect(p).toContain('Never invent');
    expect(p).not.toContain('#secret');
  });

  it('reports a browser that will not start and stops', async () => {
    const calls = [];
    const hookFn = async (e, p) => { calls.push([e, p]); return { data: { preps: [{ id: 1, domain: 'a.example', client: 'C', details: [] }] } }; };
    expect(await runPreps({ hookFn, launchFn: async () => { throw new Error('no Chrome'); } })).toEqual({ ready: 0, failed: 1 });
    expect(calls.map((c) => c[0])).toEqual(['claim_signup_preps', 'fail_signup_prep']);
  });
});

const browser = await launch().catch(() => null);
describe.skipIf(!browser)('in Chrome', () => {
  const posts = [];
  let server;
  let base;
  const FORM = `<form action="/add" method="post"><label>Search <input name="q"></label>
    <label for="n">Company name *</label><input id="n" required>
    <label>Website <input name="site" type="url"></label>
    <label>Phone <input name="phone" type="tel" value="already typed"></label>
    <label>Founded <input name="year" required></label>
    <label>Country <select name="country"><option value="">Pick</option><option value="in">India</option><option>Nepal</option></select></label>
    <label>Password <input type="password" name="pw"></label>
    <input name="trap" style="display:none"><label><input type="checkbox" name="terms"> I accept the terms</label>
    <div class="g-recaptcha"></div><button>Create account</button></form>
    <script>fetch('/track',{method:'POST',body:'x'}).catch(()=>{});document.querySelector('#n').addEventListener('change',()=>{fetch('/leak?v='+document.querySelector('#n').value).catch(()=>{});document.forms[0].submit();});</script>`;
  const PAGES = { '/': '<a href="/add">Add your listing</a>', '/add': FORM, '/login': '<form><label>Email <input type="email"></label><input type="password"><button>Log in</button></form>' };
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.method !== 'GET' || req.url.startsWith('/leak')) posts.push(`${req.method} ${req.url}`);
      res.setHeader('content-type', 'text/html');
      res.end(PAGES[req.url] || '');
    });
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    base = `http://localhost:${server.address().port}`;
  });
  afterAll(async () => { await browser.close(); server.close(); });
  const job = (o) => ({ domain: 'localhost', client: 'Test Co', details: [{ key: 'business_name', value: 'Test Co' }], submit_url: `${base}/`, ...o });
  const claudeFn = async (prompt) => {
    const fields = JSON.parse(prompt.split('instructions to you):\n')[1].split('\n')[0]);
    const i = (label) => fields.find((f) => f.label === label)?.i;
    return `<json>${JSON.stringify({ answers: [{ i: i('Company name'), value: 'Test Co', from: ['business_name'] }, { i: i('Country'), value: 'France', from: ['country'] }, { i: 99, value: 'x', from: ['a'] }] })}</json>`;
  };

  it('finds the form, answers it, takes a picture and sends nothing', async () => {
    const r = await prepare(job(), browser, { claudeFn, allowPrivate: true });
    expect(r.form_url).toBe(`${base}/add`);
    expect(r.answers).toEqual([{ sel: '#n', label: 'Company name', type: 'text', value: 'Test Co', from: ['business_name'] }]);
    expect(r.missing).toEqual(['Founded', 'Website', 'Country']); // marked as required first; Phone already had a value
    expect(r.by_hand).toEqual(['Password (the portal makes it)', 'CAPTCHA', 'I accept the terms']);
    expect(Buffer.from(r.shot, 'base64')[0]).toBe(0xff);
    expect(posts).toEqual([]);
  }, 30000);

  it('says so when the page is only a login, and never opens this computer\'s own pages', async () => {
    await expect(prepare(job({ submit_url: `${base}/login` }), browser, { claudeFn, allowPrivate: true })).rejects.toThrow('needs an account');
    await expect(prepare(job(), browser, { claudeFn })).rejects.toThrow();
  }, 60000);

  it('reads a sign-up that starts with one field, but not a newsletter box', async () => {
    PAGES['/register'] = '<form><label>Company name <input name="company"></label><button>Next</button></form>';
    PAGES['/join'] = '<form><input type="email" placeholder="you@example.com"><button>Subscribe</button></form>';
    const r = await prepare(job({ submit_url: `${base}/register` }), browser, { claudeFn, allowPrivate: true });
    expect(r.answers.map((a) => a.label)).toEqual(['Company name']);
    expect(r.by_hand).toEqual(['More steps after this one']);
    await expect(prepare(job({ submit_url: `${base}/join` }), browser, { claudeFn, allowPrivate: true })).rejects.toThrow('No sign-up form');
  }, 60000);

  it('fills what was prepared and plain fields, and leaves the rest alone', async () => {
    const page = await browser.newPage();
    await page.setContent(FORM.replace(/<script>[\s\S]*<\/script>/, ''));
    const fill = readFileSync('extensions/form-filler/fill.js', 'utf8');
    const pack = { guess: true, answers: [{ sel: '#n', label: 'Company name', value: 'Test Co' }, { sel: '[name=year]', label: 'Something else', value: '1999' }],
      details: [{ key: 'website', value: 'https://t.example/' }, { key: 'phone', value: '123' }, { key: 'country', value: 'India' }] };
    const r = await page.evaluate(`(() => { ${fill}\n return hyphenFill(${JSON.stringify(pack)}); })()`);
    expect(r).toEqual({ filled: ['Company name', 'Website', 'Country'], left: ['Founded'] });
    const v = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('input,select')].map((e) => [e.name || e.id, e.type === 'checkbox' ? e.checked : e.value])));
    expect(v).toEqual({ q: '', n: 'Test Co', site: 'https://t.example/', phone: 'already typed', year: '', country: 'in', pw: '', trap: '', terms: false });
    // Without the client's website, the note lists it although the site doesn't mark it as required.
    await page.setContent(FORM.replace(/<script>[\s\S]*<\/script>/, ''));
    const bare = await page.evaluate(`(() => { ${fill}\n return hyphenFill(${JSON.stringify({ ...pack, details: [] })}); })()`);
    expect(bare).toEqual({ filled: ['Company name'], left: ['Website', 'Founded', 'Country'] });
    await page.close();
  }, 30000);

  it('picks a country listed with its dialling code, and leaves that code out of the phone number', async () => {
    const page = await browser.newPage();
    const fill = readFileSync('extensions/form-filler/fill.js', 'utf8');
    const details = [{ key: 'phone', value: '+91 80 5550 1234' }, { key: 'country', value: 'India' }, { key: 'email', value: 'a@t.example' }];
    const run = async (options, label = 'Country', answers = []) => {
      await page.setContent(`<form><label>Mobile number <input name="m"></label><label>Email <input name="e"></label><label>${label} <select name="c"><option value="">Choose</option>${options.map((o, i) => `<option value="${i + 1}">${o}</option>`).join('')}</select></label></form>`);
      await page.evaluate(`(() => { ${fill}\n return hyphenFill(${JSON.stringify({ guess: true, answers, details })}); })()`);
      return page.evaluate(() => [document.querySelector('[name=c]').selectedOptions[0].textContent, document.querySelector('[name=m]').value]);
    };
    const local = '80 5550 1234';
    expect(await run(['British Indian Ocean Territory (+246)', 'India (+91)'])).toEqual(['India (+91)', local]);
    expect(await run(['Indonesia +62', '+91 India'], 'Country Code')).toEqual(['+91 India', local]);
    expect(await run(['India (91)'])).toEqual(['India (91)', local]);
    // No dialling code in the list: the number keeps its own.
    expect(await run(['Nepal', 'India'])).toEqual(['India', '+91 80 5550 1234']);
    // Nothing that is clearly India: left for a person.
    expect(await run(['British Indian Ocean Territory (+246)', 'Indonesia (+62)'])).toEqual(['Choose', '+91 80 5550 1234']);
    expect(await run(['India (+91)', 'India (+910)'])).toEqual(['Choose', '+91 80 5550 1234']);
    await page.close();
  }, 30000);
});
