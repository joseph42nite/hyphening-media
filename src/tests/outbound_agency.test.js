import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import db from '../../database.js';
import * as ob from '../services/coldOutbound.js';
import * as growth from '../services/growth.js';
import { saveBrain } from '../services/clientBrain.js';

// One transaction, rolled back at the end: the local database is left as it was.
let us; let freight;
const lead = (n, extra = {}) => ({ company: `Co ${n}`, domain: `${n}.example`, contact_email: `a@${n}.example`, sequence: [{ day: 0, subject: 'x', body: 'Hi' }], ...extra });
const reasons = (r) => Object.fromEntries(r.skipped.map((s) => [s.lead, s.reason]));

beforeAll(() => {
  db.exec('BEGIN');
  db.prepare("UPDATE crm_clients SET name = 'Someone Else' WHERE name = 'Hyphening Media'").run();
  const add = db.prepare("INSERT INTO crm_clients (name, website_url, contact_email, client_group, outbound_enabled, is_active) VALUES (?, ?, ?, 'b2b_services', 1, ?)");
  us = Number(add.run('Hyphening Media', 'https://hyphening.example', 'us@hyphening.example', 1).lastInsertRowid);
  freight = Number(add.run('Freight Co', 'https://www.freight.example', 'boss@gmail.com', 1).lastInsertRowid);
  add.run('Past Clinic', 'https://www.instagram.com/pastclinic', 'dr@pastclinic.example', 0);
  const enquiry = db.prepare('INSERT INTO leads (client_name, email, website, spam_reason) VALUES (?, ?, ?, ?)');
  enquiry.run('Asked', 'asked@gmail.com', 'https://asked.example/contact', null);
  enquiry.run('Spam', 'x@spam.example', null, 'bot');
  db.prepare("INSERT INTO campaign_leads (client_id, email) VALUES (?, 'hi@adlead.example')").run(us);
  db.prepare("INSERT INTO campaign_leads (client_id, email) VALUES (?, 'p@patient.example')").run(freight);
  const other = db.prepare("INSERT INTO outbound_leads (client_id, company, domain, contact_email, status) VALUES (?, 'C', ?, ?, ?)");
  other.run(freight, 'emailed.example', 'a@emailed.example', 'in_sequence');
  other.run(freight, 'onlyfound.example', 'a@onlyfound.example', 'to_approve');
});
afterAll(() => db.exec('ROLLBACK'));

describe("Hyphening's own outbound", () => {
  it('leaves out clients, enquiries and people another outbound wrote to', () => {
    const r = ob.insertLeads(us, ['freight', 'pastclinic', 'asked', 'adlead', 'emailed', 'spam', 'patient', 'onlyfound', 'fresh'].map((n) => lead(n)));
    expect(reasons(r)).toEqual({
      'Co freight': 'one of our clients', 'Co pastclinic': 'one of our clients', 'Co asked': 'already one of our leads',
      'Co adlead': 'already one of our leads', 'Co emailed': "already contacted by another client's outbound",
    });
    expect(r.added).toBe(4);
  });

  it('matches a shared mail domain by exact address only', () => {
    const r = ob.insertLeads(us, [
      lead('g1', { domain: 'newclinic.example', contact_email: 'newclinic@gmail.com' }),
      lead('g2', { domain: 'another.example', contact_email: 'Boss@gmail.com' }),
      lead('g3', { domain: 'third.example', contact_email: 'asked@gmail.com' }),
    ]);
    expect(r.added).toBe(1);
    expect(reasons(r)).toEqual({ 'Co g2': 'one of our clients', 'Co g3': 'already one of our leads' });
  });

  it('stops an approved lead that becomes a client before the next email', () => {
    ob.insertLeads(us, [lead('signed')]);
    expect(ob.sendBlock(us, 'a@signed.example')).toBeNull();
    db.prepare("INSERT INTO crm_clients (name, website_url) VALUES ('Signed', 'https://signed.example')").run();
    expect(ob.sendBlock(us, 'a@signed.example')).toEqual({ stop: 'one of our clients' });
    const id = db.prepare("SELECT id FROM outbound_leads WHERE client_id = ? AND domain = 'signed.example'").get(us).id;
    expect(ob.decideLead(us, id, 'approve').status).toBe(409);
  });

  it('changes nothing for other clients', () => {
    expect(ob.insertLeads(freight, [lead('asked'), lead('pastclinic')]).added).toBe(2);
  });

  it('tells the prospect run which domains to skip, without personal addresses', () => {
    db.prepare("INSERT OR REPLACE INTO plugin_status (plugin, repo, installed_version) VALUES ('marketing-skills', 'x', '1')").run();
    ob.saveOutboundSettings(us, { sender_name: 'A', sending_domains: 'gethyphening.example', offer: 'x', booking_method: 'reply_only', reply_owner_email: 'a@b.example', postal_address: 'x', target_countries: 'India' });
    saveBrain(us, { sections: { product_overview: 'x', target_audience: 'x', pains: 'x', proof_points: 'No proof yet' }, claims: [{ claim: 'c', source: 's' }] });
    const q = growth.queueGrowthRun(us, 'outbound_prospects', 'test');
    expect(q.status).toBe(200);
    const { suppression } = growth.claimGrowthRuns('test', 5).find((j) => j.run_id === q.run.id);
    expect(suppression).toEqual(expect.arrayContaining(['freight.example', 'asked.example', 'emailed.example']));
    expect(suppression).not.toContain('gmail.com');
    expect(suppression.some((v) => v.includes('@'))).toBe(false);
  });
});
