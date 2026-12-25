import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import db from '../../database.js';
import { pageDataScript } from '../services/publicContent.js';
import { articleJsonLd, prerenderPath } from '../services/prerender.js';

const SLUG = `page-data-${Date.now()}`;
const read = (script) => JSON.parse(script.replace(/^<script[^>]*>/, '').replace(/<\/script>$/, ''));

beforeAll(() => {
  db.prepare(`INSERT INTO blog_posts (title, slug, content, status, published_at) VALUES (?, ?, ?, 'published', '2026-12-01 10:00:00')`)
    .run('Post', SLUG, 'Body </script><script>alert(1)</script> $& end');
  db.prepare(`INSERT INTO blog_posts (title, slug, content, status) VALUES (?, ?, ?, 'draft')`).run('Draft', `${SLUG}-draft`, 'Secret');
  db.prepare(`INSERT INTO case_studies (title, slug, client_name, summary, content, cover_image_url, written_by, status, published_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, 'published', '2026-12-01 10:00:00')`)
    .run('Study', SLUG, 'Acme Clinic', 'Summary.', 'Body', '/uploads/a.webp', 'Joseph ');
});
afterAll(() => {
  db.prepare('DELETE FROM blog_posts WHERE slug IN (?, ?)').run(SLUG, `${SLUG}-draft`);
  db.prepare('DELETE FROM case_studies WHERE slug = ?').run(SLUG);
});

describe('pageDataScript', () => {
  it('embeds the article, and its text cannot close the script tag', () => {
    const script = pageDataScript(`/blog/${SLUG}`);
    expect(script.match(/<\/script>/g)).toHaveLength(1);
    const { key, payload } = read(script);
    expect(key).toBe(`blog/${SLUG}`);
    expect(payload.post.content).toBe('Body </script><script>alert(1)</script> $& end');
    expect(payload).toHaveProperty('related');
    expect(payload).toHaveProperty('linked_posts');
    expect(read(pageDataScript(`/case-studies/${SLUG}`)).payload.case_study.title).toBe('Study');
  });

  it('is empty for drafts, unknown slugs and other pages', () => {
    for (const p of [`/blog/${SLUG}-draft`, '/blog/nope', '/case-studies/nope', '/blog', '/', '/blog/%E0%A4%A']) {
      expect(pageDataScript(p), p).toBe('');
    }
  });
});

describe('case study schema and byline', () => {
  it('has an Article with the full author name, client, date and absolute image', () => {
    const ld = read(articleJsonLd(`/case-studies/${SLUG}`));
    expect(ld).toMatchObject({
      '@type': 'Article',
      headline: 'Study',
      description: 'Summary.',
      image: 'https://hypheningmedia.com/uploads/a.webp',
      author: { '@type': 'Person', name: 'Joseph George', jobTitle: 'CEO' },
      about: { name: 'Acme Clinic' },
      datePublished: '2026-12-01T10:00:00.000Z',
      url: `https://hypheningmedia.com/case-studies/${SLUG}`,
    });
  });

  it('shows the author and date in the served HTML', () => {
    const html = prerenderPath(`/case-studies/${SLUG}`);
    expect(html).toContain('By Joseph George');
    expect(html).toContain('<time datetime="2026-12-01">');
  });
});
