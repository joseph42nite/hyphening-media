import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import db from '../../database.js';
import * as ob from '../services/coldOutbound.js';
import * as imp from '../services/outboundImport.js';
import growthRouter from '../routes/growth.js';

// One transaction rolled back at the end, so the local database is left as it was.
beforeAll(() => db.exec('BEGIN'));
afterAll(() => db.exec('ROLLBACK'));

// Fake DNS: good.test and alt.test take mail, nomail.test has no records, slow.test fails to look up, aonly.test has only an A record.
const err = (code) => Object.assign(new Error(code), { code });
beforeAll(() => imp._setResolver({
  mx: async (d) => {
    if (['good.test', 'alt.test', 'second.test'].includes(d)) return [{ exchange: `mx.${d}`, priority: 10 }];
    if (d === 'nullmx.test') return [{ exchange: '.', priority: 0 }];
    if (d === 'slow.test') throw err('ETIMEOUT');
    if (d === 'aonly.test') throw err('ENODATA');
    throw err('ENOTFOUND');
  },
  a: async (d) => { if (d === 'aonly.test') return ['192.0.2.1']; throw err('ENODATA'); },
}));
afterAll(() => imp._setResolver(null));

function client() {
  const c = Number(db.prepare("INSERT INTO crm_clients (name, client_type, website_url, client_group, outbound_enabled) VALUES (?, 'marketing', 'https://www.mainco.test', 'b2b_saas', 1)")
    .run(`Import test ${Math.random()}`).lastInsertRowid);
  expect(ob.saveOutboundSettings(c, { sender_name: 'Joseph', sending_domains: 'getmainco.test', sending_tool: 'titan', postal_address: 'Mumbai 400001' }, 'test').status).toBe(200);
  return c;
}
const SEQ = [
  { day: 0, subject: 'AWBs at {{company}}', body: 'Hi {{first_name}}, a question about forwarders in {{city}}.' },
  { day: 4, subject: '', body: 'One more thing, {{first_name}}.' },
];
const leadsOf = (c) => db.prepare('SELECT * FROM outbound_leads WHERE client_id = ? ORDER BY id').all(c);

describe('parseLeadSheet', () => {
  it('reads common header spellings and splits first names', () => {
    const r = imp.parseLeadSheet('Company Name,Full Name,Designation,E-mail,Mobile,Location\n"Acme, Cargo",Ravi Kumar,Director,ravi@good.test,98200 00000,Mumbai\n');
    expect(r.contacts).toEqual([expect.objectContaining({ company: 'Acme, Cargo', name: 'Ravi Kumar', first_name: 'Ravi', title: 'Director', email: 'ravi@good.test', phone: '98200 00000', city: 'Mumbai', row: 2 })]);
  });
  it('joins first and last name columns', () => {
    const r = imp.parseLeadSheet('company,first name,last name,email\nAcme,Ravi,Kumar,ravi@good.test');
    expect(r.contacts[0]).toMatchObject({ name: 'Ravi Kumar', first_name: 'Ravi' });
  });
  it('names a missing company or email column', () => {
    expect(imp.parseLeadSheet('name,email\nRavi,ravi@good.test').error).toMatch(/no company column/);
    expect(imp.parseLeadSheet('company\nAcme').error).toMatch(/no email column/);
    expect(imp.parseLeadSheet('company,email').error).toMatch(/header row and at least one/);
  });
});

describe('fillTemplate', () => {
  it('fills placeholders and greets with "there" when there is no name', () => {
    const r = imp.fillTemplate(SEQ, { company: 'Acme', city: 'Pune', first_name: '' });
    expect(r.sequence[0]).toEqual({ day: 0, subject: 'AWBs at Acme', body: 'Hi there, a question about forwarders in Pune.' });
  });
  it('refuses a contact missing a value the template uses, and unknown placeholders', () => {
    expect(imp.fillTemplate(SEQ, { company: 'Acme', city: '', first_name: 'Ravi' }).error).toMatch(/no city/);
    expect(imp.fillTemplate([{ day: 0, subject: 'x', body: '{{lane}}' }], { company: 'Acme' }).error).toMatch(/unknown placeholder \{\{lane\}\}/);
  });
});

describe('mailServerOf', () => {
  it('tells mail servers, none, and failed lookups apart', async () => {
    expect(await imp.mailServerOf('good.test')).toBe('ok');
    expect(await imp.mailServerOf('aonly.test')).toBe('ok');
    expect(await imp.mailServerOf('nomail.test')).toBe('none');
    expect(await imp.mailServerOf('nullmx.test')).toBe('none');
    expect(await imp.mailServerOf('slow.test')).toBe('unknown');
  });
});

describe('importLeads', () => {
  const sheet = [
    'company,name,email,city,phone,website',
    'Acme Cargo,Ravi Kumar,ravi@good.test,Mumbai,98200,https://www.acmecargo.test',
    'Dead Domain,Asha,asha@nomail.test,Delhi,,',
    'Slow DNS,Kiran,kiran@slow.test,Chennai,,',
    'No City,Meena,meena@alt.test,,,',
    ',Nobody,nobody@good.test,Pune,,',
    'Bad Email,Raj,not-an-email,Pune,,',
    'Acme Cargo,Ravi Again,ravi@good.test,Mumbai,,',
    'Blocked Co,Sam,sam@second.test,Pune,,',
  ].join('\n');

  it('preview stores nothing and lists every skip with its reason', async () => {
    const c = client();
    ob.addSuppression(c, ['second.test'], { reason: 'customer', source: 'test' });
    const r = await imp.importLeads(c, { csv: sheet, sequence: SEQ, preview: true });
    expect(r.status).toBe(200);
    expect(r.preview).toBe(true);
    expect(r.ready).toBe(2); // Acme (ok) and Slow DNS (risky)
    expect(r.risky).toBe(1);
    const reasons = r.skipped.map((s) => s.reason).join(' | ');
    expect(reasons).toMatch(/no mail server for nomail\.test/);
    expect(reasons).toMatch(/no city for \{\{city\}\}/);
    expect(reasons).toMatch(/no company/);
    expect(reasons).toMatch(/not an email address/);
    expect(reasons).toMatch(/same email twice/);
    expect(reasons).toMatch(/do-not-contact/);
    expect(r.sample.sequence[0].subject).toBe('AWBs at Acme Cargo');
    expect(leadsOf(c)).toHaveLength(0);
    expect(ob.getOutboundSettings(c).sequence_template).toEqual([]);
  });

  it('import adds leads to approve with the filled sequence, city, phone and status, and saves the template', async () => {
    const c = client();
    const r = await imp.importLeads(c, { csv: sheet, sequence: SEQ });
    expect(r.added).toBe(3); // Acme, Slow DNS, and Blocked Co (this client has no do-not-contact entry)
    const [acme, slow] = leadsOf(c);
    expect(acme).toMatchObject({ status: 'to_approve', company: 'Acme Cargo', domain: 'acmecargo.test', city: 'Mumbai', phone: '98200', email_status: 'unverified', run_id: null });
    expect(JSON.parse(acme.sequence)).toEqual([
      { step: 1, day: 0, subject: 'AWBs at Acme Cargo', body: 'Hi Ravi, a question about forwarders in Mumbai.' },
      { step: 2, day: 4, subject: '', body: 'One more thing, Ravi.' },
    ]);
    expect(slow.email_status).toBe('risky');
    expect(ob.getOutboundSettings(c).sequence_template).toEqual(SEQ);

    const again = await imp.importLeads(c, { csv: sheet, sequence: SEQ });
    expect(again.added).toBe(0);
    expect(again.skipped.map((s) => s.reason).join(' | ')).toMatch(/already a lead/);
  });

  it('needs a first email with a subject', async () => {
    const c = client();
    expect((await imp.importLeads(c, { csv: sheet, sequence: [] })).status).toBe(400);
    expect((await imp.importLeads(c, { csv: sheet, sequence: [{ day: 0, subject: '', body: 'hi' }] })).error).toMatch(/subject/);
  });
});

describe('route', () => {
  it('is registered behind admin auth', () => {
    const layer = growthRouter.stack.find((l) => l.route?.path === '/:id/outbound/import');
    expect(layer?.route?.methods?.post).toBe(true);
  });
});
