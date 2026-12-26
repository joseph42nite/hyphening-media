import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import express from 'express';
import sitemapRouter from '../routes/sitemap.js';
import { LANDING_PAGE_SLUGS } from '../routes/publicLeads.js';

// A static landing page is registered in five places by hand; a missed one
// means a 404, a page Google never hears about, or a lead saved as "unknown".
const read = (p) => fs.readFileSync(path.resolve(p), 'utf8');
const DIR = 'frontend/public/landing-pages';
const pageFiles = fs.readdirSync(path.resolve(DIR)).filter((f) => f.endsWith('.html') && f !== 'kage.html').map((f) => f.replace('.html', ''));
const decode = (t) => t.replace(/<[^>]+>/g, '').replace(/&amp;/g, '&');

describe('static landing pages', () => {
  it('lists every page file as a lead source', () => {
    expect([...LANDING_PAGE_SLUGS].sort()).toEqual(pageFiles.sort());
  });

  it('puts every page in the sitemap', async () => {
    const server = express().use(sitemapRouter).listen(0);
    try {
      const xml = await (await fetch(`http://localhost:${server.address().port}/sitemap.xml`)).text();
      for (const slug of LANDING_PAGE_SLUGS) expect(xml).toContain(`/landing-pages/${slug}</loc>`);
    } finally {
      server.close();
    }
  });

  it.each(LANDING_PAGE_SLUGS)('%s is served, labelled and describes itself', (slug) => {
    const served = read('server.js').match(/const LANDING_SLUGS = \[([\s\S]*?)\]/)[1];
    expect(served).toContain(`'${slug}'`);
    expect(read('frontend/src/components/dashboard/LeadsTab.jsx')).toContain(`'website:landing:${slug}'`);

    const html = read(`${DIR}/${slug}.html`);
    const url = `https://hypheningmedia.com/landing-pages/${slug}`;
    expect(html).toContain(`<link rel="canonical" href="${url}">`);
    expect(html).toContain(`<meta property="og:url" content="${url}">`);
    expect(html).toContain(`data-enquiry-source="landing:${slug}"`);

    const schemas = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
    const text = decode(html.slice(html.indexOf('<body>')));
    for (const q of schemas.find((s) => s['@type'] === 'FAQPage')?.mainEntity || []) {
      expect(text).toContain(q.name);
    }
    for (const [, target] of html.matchAll(/href="\/landing-pages\/([a-z0-9-]+)"/g)) {
      expect(LANDING_PAGE_SLUGS).toContain(target);
    }
  });
});
