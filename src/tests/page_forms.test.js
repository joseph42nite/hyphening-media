/**
 * Forms behind a directory's sign-in (src/services/pageForms.js), details found
 * on a client's own website (src/services/listingDrafts.js), and the extension
 * that reads and fills those pages. Real schema, rolled back; no network and no
 * Claude. The browser tests need Chrome and are skipped where it isn't installed.
 */

import http from 'http';
import { readFileSync } from 'fs';
import vm from 'vm';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import db from '../../database.js';
import * as pf from '../services/pageForms.js';
import * as ld from '../services/listingDrafts.js';
import { saveListingDetails, listingDetails, saveLogo, removeLogo } from '../services/listingDetails.js';
import { setMode } from '../services/automationMode.js';
import { _setIo } from '../services/outsideFetch.js';
import { launch, runPages, runDrafts, foundOnPages, pagePrompt } from '../../scripts/signup_prep_worker.mjs';

beforeAll(() => db.exec('BEGIN'));
afterAll(() => { _setIo(null); db.exec('ROLLBACK'); });

const DETAILS = { phone: '+91 80 5550 1234', services: 'SEO, Web design', team_size: '12', founded_year: '2019', logo_url: 'https://client.example/logo.png' };
let clientId;
const addClient = (domain = 'good.example', o = {}) => {
  const id = Number(db.prepare("INSERT INTO crm_clients (name, client_type, is_active, website_url) VALUES (?, 'marketing', 1, 'https://client.example/')").run(`Page client ${Math.random()}`).lastInsertRowid);
  db.prepare("INSERT INTO site_checks (client_id, domain, kind, status, verdict, cost, decision) VALUES (?, ?, 'directory', 'done', 'keep', ?, ?)").run(id, domain, o.cost || 'free', o.decision || null);
  const audit = db.prepare("INSERT INTO seo_audits (client_id, audit_type, url) VALUES (?, 'backlink_gap', 'https://client.example/')").run(id).lastInsertRowid;
  db.prepare(`INSERT INTO seo_recommendations (audit_id, client_id, priority, metric, issue, action_required, status, fix_triage, manual_area, manual_group)
    VALUES (?, ?, 'Medium', 'Directory listing', 'i', 's', 'open', 'not_code', 'offsite', ?)`).run(audit, id, `gap:${domain}`);
  saveListingDetails(id, DETAILS, 't');
  return id;
};
beforeEach(() => {
  db.prepare('UPDATE crm_clients SET is_active = 0').run();
  for (const t of ['page_forms', 'listing_drafts', 'site_checks']) db.prepare(`DELETE FROM ${t}`).run();
  clientId = addClient();
});

const FIELDS = [
  { i: 0, type: 'text', label: 'Founded' }, { i: 1, type: 'many', label: 'Services', options: ['SEO', 'Print'] },
  { i: 2, type: 'select', label: 'Team', options: ['1-9', '10-49'] }, { i: 3, type: 'text', label: 'Hourly rate' },
  { i: 4, type: 'select', label: 'Typical job', options: ['$1,000+', '$5,000+'] }, { i: 5, type: 'text', label: 'Awards' },
];
const ask = (fields = FIELDS, o = {}) => pf.askPage(o.clientId || clientId, { domain: o.domain || 'good.example', fields }, 't', { lead: o.lead !== false });

describe('asking about a page', () => {
  it('queues new questions once, then hands back the kept answers', () => {
    const first = ask();
    expect(first).toMatchObject({ status: 200, has_logo: true, queued: true, form: { status: 'queued', answers: [] } });
    expect(first.details.find((d) => d.key === 'services').value).toBe('SEO, Web design');
    expect(ask().form.id).toBe(first.form.id);
    const [job] = pf.claimPages();
    expect(job.fields.map((f) => f.label)).toEqual(['Founded', 'Services', 'Team', 'Awards']); // no price questions
    pf.submitPage({ id: job.id, answers: [{ i: 0, value: '2019', from: ['founded_year'] }] });
    expect(ask()).toMatchObject({ queued: false, form: { status: 'ready', answers: [{ i: 0, value: '2019' }], missing: ['Services', 'Team', 'Hourly rate', 'Typical job', 'Awards'] } });
    db.prepare("UPDATE listing_details SET updated_at = datetime('now', '+1 minute') WHERE client_id = ?").run(clientId);
    expect(ask()).toMatchObject({ queued: true, form: { status: 'queued' } });
  });

  it('keeps nothing but the questions', () => {
    ask([{ i: 0, type: 'text', label: 'Name', value: 'typed', sel: '#x' }, { i: 1, type: 'password', label: 'Password' }, { i: 2, type: 'many', label: 'Empty', options: [] }]);
    expect(JSON.parse(db.prepare('SELECT fields FROM page_forms').get().fields)).toEqual([{ i: 0, type: 'text', label: 'Name', required: false, max: null }]);
  });

  it('only for this client\'s own directories, and paid ones only after an admin\'s yes', () => {
    expect(ask(FIELDS, { domain: 'other.example' }).status).toBe(404);
    expect(ask(FIELDS, { clientId: addClient('paid.example', { cost: 'paid' }), domain: 'paid.example' }).status).toBe(403);
    expect(ask(FIELDS, { clientId: addClient('paid.example', { cost: 'paid' }), domain: 'paid.example', lead: false }).status).toBe(200);
    expect(ask(FIELDS, { clientId: addClient('paid.example', { cost: 'paid', decision: 'keep' }), domain: 'paid.example' }).status).toBe(200);
    expect(ask(FIELDS, { clientId: addClient('no.example', { decision: 'skip' }), domain: 'no.example' }).status).toBe(403);
    expect(pf.pageForm(ask().form.id, clientId + 1).status).toBe(404);
  });

  it('tries a failure twice, and again when a person asks', () => {
    const { id } = ask().form;
    for (let i = 0; i < 2; i++) { pf.claimPages(); pf.failPage({ id, error: 'x' }); }
    expect(pf.pageForm(id, clientId).form).toMatchObject({ status: 'failed', error: 'x' });
    expect(pf.claimPages()).toEqual([]);
    expect(ask().queued).toBe(true);
  });
});

describe('answers', () => {
  const details = Object.entries(DETAILS).map(([key, value]) => ({ key, value }));
  const check = (f, a) => pf.checkAnswer({ i: 0, type: 'text', label: 'X', ...f }, a, details);
  it('need a detail behind them, and no number the details lack', () => {
    expect(check({}, { value: 'Since 2019', from: ['founded_year'] })).toEqual({ i: 0, value: 'Since 2019' });
    for (const a of [{ value: 'Since 2015', from: ['founded_year'] }, { value: '50 people', from: ['team_size'] }, { value: 'hello', from: [] }, { value: 'hello', from: ['made_up'] },
      { value: 'see https://evil.example', from: ['services'] }]) expect(check({}, a)).toBe(null);
    expect(check({ type: 'tel' }, { value: '080 5550 1234', from: ['phone'] })).toBe(null); // 080 is not how it was given
    expect(check({ type: 'number' }, { value: '12 people', from: ['team_size'] })).toBe(null);
    expect(check({ max: 3 }, { value: 'SEO, Web', from: ['services'] })).toBe(null);
  });
  it('pick only from the form\'s options', () => {
    const many = { type: 'many', options: ['SEO', 'Print'] };
    expect(check(many, { values: ['SEO', 'Hacking', 'SEO'], from: ['services'] })).toEqual({ i: 0, values: ['SEO'] });
    expect(check(many, { values: ['Hacking'], from: ['services'] })).toBe(null);
    expect(check({ type: 'select', options: ['10-49'] }, { value: '10-49', from: ['team_size'] })).toEqual({ i: 0, value: '10-49' });
    expect(check({ type: 'select', options: ['10-49'] }, { value: '50+', from: ['team_size'] })).toBe(null);
  });
  it('never agree to anything or name a price nobody gave', () => {
    expect(check({ type: 'one', label: 'Do you accept the terms?', options: ['Yes', 'No'] }, { value: 'Yes', from: ['services'] })).toBe(null);
    expect(check({ label: 'Hourly rate' }, { value: '12', from: ['team_size'] })).toBe(null);
    expect(check({ type: 'select', label: 'Job size', options: ['$1,000+'] }, { value: '$1,000+', from: ['services'] })).toBe(null);
    expect(check({ label: 'Corporate name' }, { value: 'SEO', from: ['services'] })).not.toBe(null);
    const priced = [...details, { key: 'hourly_rate', value: '$40' }];
    expect(pf.checkAnswer({ i: 0, type: 'text', label: 'Hourly rate' }, { value: '$40', from: ['hourly_rate'] }, priced)).toEqual({ i: 0, value: '$40' });
  });
});

describe('at night', () => {
  it('prepares a form seen for one client for the others there, on Auto only', () => {
    ask();
    const other = addClient();
    addClient('else.example');
    setMode('site_checks', 'manual');
    expect(pf.queueKnownForms()).toEqual({ forms: 0, drafts: 0 });
    setMode('site_checks', 'auto');
    expect(pf.queueKnownForms()).toEqual({ forms: 1, drafts: 3 });
    expect(db.prepare('SELECT COUNT(*) n FROM page_forms WHERE client_id = ?').get(other).n).toBe(1);
    expect(pf.queueKnownForms()).toEqual({ forms: 0, drafts: 0 });
  });
});

describe('the logo', () => {
  const png = Buffer.from('89504e470d0a1a0a00', 'hex');
  const from = (address, body, init) => _setIo({ lookup: async () => [{ address, family: 4 }], fetch: async () => new Response(body, init) });
  it('comes from a public address and must be a picture', async () => {
    from('93.184.216.34', png);
    expect(await pf.logoFile(clientId)).toMatchObject({ status: 200, type: 'image/png', data: png });
    from('93.184.216.34', '<svg onload=alert(1)>');
    expect((await pf.logoFile(clientId)).status).toBe(502);
    from('93.184.216.34', Buffer.concat([png, Buffer.alloc(3_000_001)]));
    expect((await pf.logoFile(clientId)).status).toBe(502);
    from('169.254.169.254', png);
    expect((await pf.logoFile(clientId)).status).toBe(502);
  });
});

describe('an uploaded logo', () => {
  const webp = Buffer.from('RIFF0000WEBPVP8 ', 'latin1');
  it('is used before the link, and counts as the logo', async () => {
    _setIo({ lookup: async () => { throw new Error('the link must not be opened'); } });
    saveListingDetails(clientId, {}, 't');
    expect(listingDetails(clientId).missing).toContain('Logo');
    expect(ask().has_logo).toBe(false);
    for (const data of [undefined, Buffer.from('<svg/>'), Buffer.concat([webp, Buffer.alloc(3_000_001)])]) expect(saveLogo(clientId, data, 't').status).toBe(400);
    expect(saveLogo(clientId, webp, 't').status).toBe(200);
    expect(listingDetails(clientId).missing).not.toContain('Logo');
    expect(ask().has_logo).toBe(true);
    expect(await pf.logoFile(clientId)).toMatchObject({ status: 200, type: 'image/webp', data: webp });
    removeLogo(clientId);
    expect((await pf.logoFile(clientId)).status).toBe(404);
  });
});

describe('details from the client\'s website', () => {
  const pages = [{ url: 'https://client.example/', text: 'Services We do SEO & Web Design. Founded in 2019. A team of 12 people. © 2026', links: ['https://client.example/work/a'] }];
  it('are only what the pages say', () => {
    expect(foundOnPages({
      services: { value: ['SEO', 'Services', 'Web design', 'Printing'] }, founded_year: { value: '2019', quote: 'Founded in 2019' },
      team_size: { value: '50', quote: 'A team of 12 people' }, portfolio: { value: ['https://client.example/work/a', 'https://evil.example/'] },
    }, pages)).toEqual([
      { key: 'services', value: 'SEO, Web design', page: pages[0].url }, { key: 'founded_year', value: '2019', page: pages[0].url },
      { key: 'portfolio', value: 'https://client.example/work/a', page: pages[0].url },
    ]);
  });
  it('wait for a person, and never include a price', () => {
    expect(ld.queueDraft(clientId, 't').queued).toBe(1);
    expect(ld.queueDraft(clientId, 't').queued).toBe(0);
    expect(ld.claimDrafts()[0]).toMatchObject({ client_id: clientId, website: 'https://client.example/' });
    ld.submitDraft({ client_id: clientId, found: [{ key: 'languages', value: 'English' }, { key: 'hourly_rate', value: '$5' }, { key: 'team_size', value: '12' }] });
    expect(ld.draftFor(clientId).found.map((f) => f.key)).toEqual(['languages']); // 12 is already saved
    expect(ask().details.some((d) => d.key === 'languages')).toBe(false);
  });
});

describe('filling from the website', () => {
  const text = `Smile Dental Clinic. 12 Example Road, Indiranagar Bengaluru 560038. Call +91 80 5550 1234 or hello@smile.example. Open Mon to Sat 10 am to 7 pm.`;
  const pages = [{ url: 'https://smile.example/', text, links: [], social: ['https://www.facebook.com/sharer/sharer.php', 'https://www.instagram.com/p/abc/', 'https://www.instagram.com/smile/?hl=en', 'https://www.linkedin.com/in/someone'] }];
  const v = (value, o) => ({ value, ...o });
  const keep = (reply) => Object.fromEntries(foundOnPages(reply, pages).map((f) => [f.key, f.value]));
  it('keeps contact details the pages give, and the client\'s own social pages', () => {
    expect(keep({
      description: v('A dental clinic in Indiranagar.'), category: v('Dental clinic'), address: v('12 Example Road, Indiranagar, Bengaluru, 560038'), city: v('Bengaluru'), postcode: v('560038'),
      state: v('Karnataka'), country: v('India'), phone: v('080 5550 1234'), email: v('hello@smile.example'), hours: v('Mon-Sat 10:00-7:00', { quote: 'Open Mon to Sat 10 am to 7 pm' }),
    })).toEqual({
      description: 'A dental clinic in Indiranagar.', category: 'Dental clinic', address: '12 Example Road, Indiranagar, Bengaluru, 560038', city: 'Bengaluru', postcode: '560038',
      state: 'Karnataka', country: 'India', phone: '080 5550 1234', email: 'hello@smile.example', hours: 'Mon-Sat 10:00-7:00', instagram: 'https://www.instagram.com/smile/',
    });
  });
  it('drops anything else', () => {
    expect(Object.keys(keep({
      description: v('Trusted by 5000 patients.'), address: v('99 Other Road'), state: v('Karnataka'), phone: v('+91 99999 99999'), email: v('lo@smile.example'), hours: v('Mon-Sun 9:00-7:00', { quote: 'Open Mon to Sat 10 am to 7 pm' }),
    }))).toEqual(['instagram']);
  });
  it('saves the logo with the details, and then stops offering', () => {
    const png = Buffer.from('89504e470d0a1a0a00', 'hex');
    const draft = (logo) => { ld.queueDraft(clientId, 't'); ld.claimDrafts(); ld.submitDraft({ client_id: clientId, found: [{ key: 'city', value: 'Bengaluru' }, { key: 'email', value: 'not an email' }], logo: logo.toString('base64') }); return ld.draftFor(clientId); };
    expect(draft(Buffer.from('<svg/>')).has_logo).toBe(false);
    const d = draft(png);
    expect(d).toMatchObject({ status: 'ready', has_logo: true, found: [{ key: 'city' }] });
    ld.acceptDraft(clientId, { at: 'another time', logo: true }, 't');
    expect(ld.draftFor(clientId)).not.toBe(null);
    ld.acceptDraft(clientId, { at: d.at, logo: true }, 't');
    expect(ld.draftFor(clientId)).toBe(null);
    expect(listingDetails(clientId).logo).toBeTruthy();
  });
});

describe('worker', () => {
  it('answers the waiting forms and reports one it could not', async () => {
    const calls = [];
    const batches = [[{ id: 1, domain: 'd.example', client: 'C', details: [], fields: FIELDS }, { id: 2, domain: 'e.example', client: 'C', details: [], fields: FIELDS }]];
    const hookFn = async (e, p) => { calls.push([e, p.id]); return { data: { forms: batches.shift() || [] } }; };
    const r = await runPages({ hookFn, claudeFn: async (p) => (p.includes('d.example') ? '<json>{"answers":[]}</json>' : 'sorry') });
    expect(r).toEqual({ ready: 1, failed: 1 });
    expect(calls).toEqual(expect.arrayContaining([['submit_page_form', 1], ['fail_page_form', 2]]));
    expect(pagePrompt({ client: 'C', domain: 'd', details: [], fields: FIELDS })).toContain('Never invent');
  });
});

describe('the extension carries on', () => {
  const load = () => {
    const store = {}; const ran = []; const sent = []; const on = {};
    const listen = (name) => ({ addListener: (f) => { on[name] = f; } });
    const chrome = {
      runtime: { id: 'me', onMessage: listen('message') }, action: { onClicked: listen('click') }, alarms: { create: () => {}, onAlarm: listen('alarm') },
      tabs: { onUpdated: listen('updated'), onRemoved: listen('removed'), sendMessage: async (tab, msg) => { sent.push([tab, msg]); return { ok: true }; } },
      storage: { session: { get: async () => structuredClone(store), set: async (v) => { Object.assign(store, structuredClone(v)); } } },
      scripting: { executeScript: async (o) => { if (o.args) ran.push(o.args); } },
    };
    const clock = { now: 1e12 };
    vm.runInNewContext(readFileSync('extensions/form-filler/background.js', 'utf8'), { chrome, URL, Date: { now: () => clock.now }, structuredClone });
    const message = (msg, sender) => new Promise((r) => { if (!on.message(msg, { id: 'me', ...sender }, r)) setTimeout(r, 10); });
    return { ran, sent, clock, on, message, go: (id, url) => on.updated(id, { status: 'complete' }, { id, url }) };
  };
  it('only in the tab and site it was pressed on, and decides the client itself', async () => {
    const x = load();
    await x.message({ type: 'pack', pack: { domain: 'good.example', client: 'C', client_id: 5 } }, { tab: { id: 1 } });
    await x.go(2, 'https://good.example/a');
    expect(x.ran).toEqual([]); // not pressed yet
    await x.on.click({ id: 2, url: 'https://good.example/a' });
    await x.go(2, 'https://good.example/b');
    expect(x.ran.map((a) => a[1])).toEqual([false, true]);
    for (const [id, url] of [[2, 'https://evil.example/'], [2, undefined], [3, 'https://good.example/']]) await x.go(id, url);
    expect(x.ran.length).toBe(2);
    await x.message({ type: 'ask', fields: [1], client_id: 99, domain: 'evil.example' }, { tab: { id: 2 }, url: 'https://good.example/b' });
    expect(x.sent).toEqual([[1, { type: 'ask', client_id: 5, domain: 'good.example', fields: [1], id: undefined }]]);
    for (const sender of [{ tab: { id: 3 }, url: 'https://good.example/' }, { tab: { id: 2 }, url: 'https://evil.example/' }]) expect((await x.message({ type: 'ask' }, sender)).error).toBeTruthy();
    x.clock.now += 3 * 60 * 60 * 1000;
    await x.go(2, 'https://good.example/c');
    expect(x.ran.length).toBe(2);
  });
});

const browser = await launch().catch(() => null);
afterAll(() => browser?.close());
describe.skipIf(!browser)('reading and filling a profile page', { timeout: 20000 }, () => {
  const fill = readFileSync('extensions/form-filler/fill.js', 'utf8');
  const on = async (html, code) => {
    const page = await browser.newPage();
    try {
      await page.setContent(html);
      return await page.evaluate(`(() => { ${fill}\n ${code} })()`);
    } finally { await page.close(); }
  };
  const boxes = (names, extra = '') => names.map((n, i) => `<label><input type=checkbox name="s[${i}]" ${extra}> ${n}</label>`).join('');

  it('reads lists, but not agreements, other forms or what was typed', async () => {
    const r = await on(`<form><label>Name <input name=n value="typed secret"></label><h3>Services</h3><div>${boxes(['SEO', 'Print'])}</div>
      <label><input type=checkbox name=terms> I agree to the terms</label>
      <p>Emails</p><div><label><input type=radio name=m>Send the newsletter</label><label><input type=radio name=m>No emails</label></div></form>
      <form><label>Current <input name=c></label><input type=password></form><footer><form><input name=e placeholder="Your email"></form></footer>`,
    'return JSON.stringify(hyphenPage());');
    expect(JSON.parse(r).fields.map((f) => [f.type, f.label, f.options])).toEqual([['text', 'Name', undefined], ['many', 'Services', ['SEO', 'Print']]]);
    expect(r).not.toContain('secret');
  });

  it('leaves a page that asks for a card', async () => {
    expect(await on('<form><label>Company <input></label><label>Card number <input></label></form>', 'return hyphenPage();')).toEqual({ fields: [], payment: true });
  });

  it('ticks only what was answered, and nothing where someone already chose', async () => {
    const code = `hyphenAnswer(hyphenPage().fields[0], { values: ['SEO', 'Nope'] }); return [...document.querySelectorAll('input')].map((e) => e.checked);`;
    expect(await on(`<form><h3>Services</h3><div>${boxes(['SEO', 'Print'])}</div></form>`, code)).toEqual([true, false]);
    expect(await on(`<form><h3>Services</h3><div>${boxes(['SEO'])}${boxes(['Print'], 'checked')}</div></form>`, code)).toEqual([false, true]);
  });

  it('puts the logo in the logo box only, in a kind the site takes', async () => {
    const code = (type) => `const b = hyphenLogoBox(); return b ? [b.name, hyphenPutLogo(b, { type: '${type}', data: 'AAAA' }), b.files[0]?.name || null] : null;`;
    const form = '<form><label>Brochure <input type=file name=pdf></label><label>Company logo <input type=file name=pic accept=".png"></label></form>';
    expect(await on(form, code('image/png'))).toEqual(['pic', true, 'logo.png']);
    expect(await on(form, code('image/webp'))).toEqual(['pic', false, null]);
    expect(await on('<form><input type=file name=photo></form>', code('image/png'))).toBe(null);
  });

  it('reads a client\'s website, with text in a frame or shown only on scrolling', async () => {
    const pages = { '/': '<nav>Services <img alt=logo src=/logo.svg></nav><iframe src="/inner"></iframe><script>var hidden = 1</script>', '/inner': '<p style="display:none">We do SEO</p><a href="/work/a">Work</a>', '/logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10"/></svg>' };
    const server = http.createServer((req, res) => { res.setHeader('content-type', req.url.endsWith('.svg') ? 'image/svg+xml' : 'text/html'); res.end(pages[req.url] || ''); });
    await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
    const website = `http://localhost:${server.address().port}/`;
    const jobs = [[{ client_id: 1, client: 'C', website }]];
    const sent = [];
    const hookFn = async (e, p) => { if (e !== 'claim_listing_drafts') sent.push([e, p]); return { data: { drafts: jobs.shift() || [] } }; };
    try {
      await runDrafts({ hookFn, allowPrivate: true, claudeFn: async (prompt) => { expect(prompt).not.toContain('hidden'); return `<json>{"services":{"value":["SEO"]},"portfolio":{"value":["${website}work/a"]}}</json>`; } });
    } finally { server.close(); }
    const { logo } = sent[0][1];
    expect(Buffer.from(logo, 'base64').subarray(1, 4).toString()).toBe('PNG'); // the drawing, as a picture forms take
    expect(sent).toEqual([['submit_listing_draft', { client_id: 1, logo, found: [{ key: 'services', value: 'SEO', page: website }, { key: 'portfolio', value: `${website}work/a`, page: website }] }]]);
  });

  describe('a page with password boxes', () => {
    const PROFILE = `<label>Tagline <input name=tag></label><label>City <input name=city></label><h3>Services</h3><div>${boxes(['SEO', 'Print'])}</div>`;
    const CHANGE = '<label>New password <input type=password name=p1></label><label>Confirm password <input type=password name=p2></label>';
    const run = async (html, { path = '/company/edit', auto = false, mode = 'signup' } = {}) => {
      const page = await browser.newPage();
      try {
        await page.route('**/*', (r) => r.fulfill({ contentType: 'text/html', body: html }));
        await page.goto(`https://good.example${path}`);
        await page.addScriptTag({ content: fill + readFileSync('extensions/form-filler/run.js', 'utf8') });
        return await page.evaluate(async ([a, m]) => {
          const asked = [];
          window.chrome = { runtime: { sendMessage: async (msg) => {
            asked.push(msg.fields.map((f) => f.label));
            const services = msg.fields.find((f) => f.label === 'Services');
            return { details: [{ key: 'city', value: 'Bengaluru' }, { key: 'email', value: 'c@x.example' }], mac_online: true, form: { id: 1, status: 'ready', answers: services ? [{ i: services.i, values: ['SEO'] }] : [] } };
          } } };
          await hyphenRun({ client: 'C', clientId: 1, answers: [], details: [], guess: true, login: { mode: m, username: 'u@x.example', password: 'Test-only-123' } }, a); // eslint-disable-line no-undef
          const val = (n) => document.querySelector(`[name="${n}"]`)?.value;
          return { asked: asked[0] || null, city: val('city'), email: val('email'), seo: document.querySelector('[name="s[0]"]')?.checked, passwords: [...document.querySelectorAll('[type=password]')].map((e) => e.value).join(''), note: document.getElementById('hyphening-fill-note')?.innerText || '' };
        }, [auto, mode]);
      } finally { await page.close(); }
    };

    it('fills the profile, and never the boxes for changing the password', async () => {
      const pages = [`<form>${PROFILE}<button>Save</button></form><form><label>Email <input name=email></label>${CHANGE}<button>Update</button></form>`, `<form>${PROFILE}${CHANGE}<label>Security question <input name=q></label><button>Save</button></form>`];
      const results = await Promise.all(pages.flatMap((html) => [run(html), run(html, { auto: true }), run(html, { mode: 'signin' })]));
      for (const r of results) {
        expect(r).toMatchObject({ asked: ['Tagline', 'City', 'Services'], city: 'Bengaluru', seo: true, passwords: '' });
        expect(r.email || '').toBe('');
      }
      const only = await run(`<form>${CHANGE}<button>Update</button></form>`);
      expect(only).toMatchObject({ asked: null, passwords: '' });
      expect(only.note).toContain('Nothing to fill');
    });

    it('knows a signed-in page by its log out link', async () => {
      const html = `<a href="/logout">Log out</a><form>${PROFILE}<label>Password <input type=password></label><button>Save</button></form>`;
      expect(await run(html)).toMatchObject({ city: 'Bengaluru', passwords: '' });
    });

    it('still signs up, and sends nothing from that page', async () => {
      const html = (button) => `<form>${PROFILE}<label>Password <input type=password></label><button>${button}</button></form>`;
      for (const r of await Promise.all([run(html('Create account')), run(html('Continue'), { path: '/register' }), run(html('Next'), { path: '/start' }),
        run(`<form>${PROFILE}${CHANGE}<button>Sign up</button></form>`)])) {
        expect(r.asked).toBe(null);
        expect(r.passwords).toContain('Test-only-123');
      }
    });
  });
});
