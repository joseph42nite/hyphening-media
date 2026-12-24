import { describe, it, expect } from 'vitest';
import { fixLongDashes, fixLongDashesDeep, countLongDashes } from '../../scripts/lib/longDashes.mjs';

describe('fixLongDashes', () => {
  it.each([
    ['The nano tiers — creators with small audiences — win.', 'The nano tiers, creators with small audiences, win.'],
    ['Consumers—especially Gen Z—are sceptical.', 'Consumers, especially Gen Z, are sceptical.'],
    ["That's not a small gain — it's a channel shift.", "That's not a small gain. It's a channel shift."],
    ['1. **Go regional** — commission local content', '1. **Go regional**: commission local content'],
    ['Tie pay to outcomes — clicks, sales, codes — and grow.', 'Tie pay to outcomes (clicks, sales, codes) and grow.'],
    ['Keywords matter less — they trust people.', 'Keywords matter less. They trust people.'],
    ['- Telegram — best for content', '- Telegram: best for content'],
    ['## Search Has Changed — Permanently', '## Search Has Changed: Permanently'],
    ['Costs rose – and kept rising.', 'Costs rose, and kept rising.'],
    ['One — two. Three — four.', 'One, two. Three, four.'],
    ['| Plan | — | 10 |', '| Plan | - | 10 |'],
    ['Between 10—20 posts', 'Between 10–20 posts'],
  ])('%s', (from, to) => expect(fixLongDashes(from)).toBe(to));

  it('leaves ranges, code, addresses and clean text alone', () => {
    for (const s of ['5–7% engagement', '`a — b`', '```\na — b\n```', '[x](https://a.test/a—b)', 'well-known, plain text', '- item\n\n---\n']) {
      expect(fixLongDashes(s)).toBe(s);
    }
    expect(fixLongDashes(null)).toBe('');
  });

  it('leaves no long dash in running text', () => {
    const post = '# A — B\n\nOne — two — three — four.\n— Source\n\nEnds with —\n> "Quote." — Someone, 2026';
    expect(countLongDashes(fixLongDashes(post))).toBe(0);
  });

  it('cleans every string in the meta', () => {
    expect(fixLongDashesDeep({ title: 'A — B', tags: ['x — y'], n: 3, schema: { headline: 'A — B', url: 'https://a.test/a—b' }, none: null }))
      .toEqual({ title: 'A, B', tags: ['x, y'], n: 3, schema: { headline: 'A, B', url: 'https://a.test/a—b' }, none: null });
  });
});
