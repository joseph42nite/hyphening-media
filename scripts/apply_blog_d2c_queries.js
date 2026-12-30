/**
 * D2C search wording for three published posts (rec 3880; client_id 10).
 *
 * Posts live only in the blog_posts table, so this can't ship with a code push.
 * Run once on the server after 007 approves:
 *
 *   node scripts/apply_blog_d2c_queries.js           # dry run, prints the change
 *   node scripts/apply_blog_d2c_queries.js --apply   # writes it
 *
 * Changes only meta_title, meta_description and one new FAQ entry per post.
 * Title and slug stay the same. A post whose search title or description was
 * edited since 2026-12-30 is skipped, never overwritten. Safe to run twice.
 */

import db from '../database.js';
import { logAction } from '../src/services/auditLogger.js';

const APPLY = process.argv.includes('--apply');

const UPDATES = [
  {
    slug: 'performance-marketing-agency',
    old: {
      meta_title: 'Performance Marketing Agency: Costs & Metrics for D2C',
      meta_description: 'What a performance marketing agency does, what Indian agencies charge, and the margin and new-customer metrics D2C brands should hold them to.',
    },
    next: {
      meta_title: 'D2C Performance Marketing Agency: Costs & Metrics',
      meta_description: 'What a D2C performance marketing agency does, what Indian agencies charge, and the margin and new-customer metrics to hold one to.',
    },
    question: 'What is D2C performance marketing?',
    answer: 'D2C performance marketing is paid advertising for a brand that sells directly to its customers, planned and judged on orders, new customers and contribution margin rather than reach. It usually covers Meta and Google campaigns, creative testing and conversion tracking.',
  },
  {
    slug: 'social-media-marketing-services',
    old: {
      meta_title: 'Social Media Marketing Services: What D2C Brands Need',
      meta_description: 'Six social media marketing services, what each should deliver, and the order-based metric that shows whether it works for your D2C brand.',
    },
    next: {
      meta_title: 'D2C Social Media Marketing Services: What You Need',
      meta_description: 'Six D2C social media marketing services, what each should deliver, and the order-based metric that shows whether it works for your brand.',
    },
    question: 'What is D2C social media marketing?',
    answer: "D2C social media marketing uses organic posts, paid social and creators to sell a brand's products directly to its customers. Judge it on orders, new-customer share and cost per order, not on reach or follower growth.",
  },
  {
    slug: 'whatsapp-marketing-for-d2c-brands',
    old: {
      meta_title: 'WhatsApp Marketing for D2C Brands: Wins and Backfires',
      meta_description: 'Where WhatsApp marketing works for Indian D2C brands, where it backfires, what Meta charges and limits, and a holdout test to check if it pays.',
    },
    next: {
      meta_title: 'D2C WhatsApp Marketing: Where It Works and Backfires',
      meta_description: 'Where D2C WhatsApp marketing works in India, where it backfires, what Meta charges and limits, and a holdout test to check if it pays.',
    },
    question: 'What is D2C WhatsApp marketing?',
    answer: "D2C WhatsApp marketing is how direct-to-consumer brands use WhatsApp to send order updates, cart and refill reminders and opted-in promotions, and to answer buyers' questions. In our view, messages triggered by the customer's own action suit it better than broadcasts to the whole list.",
  },
];

const FAQ_HEADING = '\n## FAQ\n\n';
let failed = false;

const run = db.transaction(() => {
  for (const u of UPDATES) {
    const row = db.prepare('SELECT id, content, meta_title, meta_description FROM blog_posts WHERE slug = ?').get(u.slug);
    if (!row) {
      console.error(`[SKIP] ${u.slug}: not found`);
      failed = true;
      continue;
    }
    const edited = Object.keys(u.next).filter((k) => row[k] !== u.old[k] && row[k] !== u.next[k]);
    if (edited.length) {
      console.error(`[SKIP] ${u.slug}: ${edited.join(', ')} edited since 2026-12-30, not overwriting`);
      failed = true;
      continue;
    }

    const next = { ...u.next, content: row.content };
    if (!row.content.includes(`### ${u.question}`)) {
      if (row.content.split(FAQ_HEADING).length !== 2) {
        console.error(`[SKIP] ${u.slug}: expected exactly one "## FAQ" heading`);
        failed = true;
        continue;
      }
      next.content = row.content.replace(FAQ_HEADING, () => `${FAQ_HEADING}### ${u.question}\n\n${u.answer}\n\n`);
    }

    const changed = Object.keys(next).filter((k) => row[k] !== next[k]);
    if (!changed.length) {
      console.log(`[OK] ${u.slug}: already applied`);
      continue;
    }

    console.log(`[${APPLY ? 'APPLY' : 'DRY RUN'}] id ${row.id} ${u.slug}: ${changed.join(', ')}`);
    for (const k of ['meta_title', 'meta_description']) {
      if (changed.includes(k)) console.log(`  ${k}: "${row[k]}" -> "${next[k]}"`);
    }
    if (changed.includes('content')) console.log(`  new FAQ: ${u.question}\n    ${u.answer}`);

    if (APPLY) {
      const diff = Object.fromEntries(changed.map((k) => [k, next[k]]));
      diff.updated_at = new Date().toISOString();
      const set = Object.keys(diff).map((k) => `${k} = ?`).join(', ');
      db.prepare(`UPDATE blog_posts SET ${set} WHERE id = ?`).run(...Object.values(diff), row.id);
      logAction({
        action: 'update',
        entityType: 'blog_post',
        entityId: row.id,
        diff: { ...u.next, new_faq: u.question, note: 'D2C search wording, rec 3880 (scripts/apply_blog_d2c_queries.js)' },
      });
    }
  }
});
run();

if (!APPLY) console.log('\nDry run only. Re-run with --apply to write.');
process.exit(failed ? 1 : 0);
