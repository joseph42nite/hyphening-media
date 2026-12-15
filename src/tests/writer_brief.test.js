/**
 * The writer brief goes into the blog prompt word for word, and the client's
 * taboo phrases are checked on the finished draft (scripts/lib/writerBrief.mjs).
 */

import { describe, it, expect } from 'vitest';
import { writerBriefSection, tabooHits, tabooBlockers } from '../../scripts/lib/writerBrief.mjs';

// F16s's list, as in the vault note "F16s - Blog Writer Brief".
const F16S_TABOO = [
  'Descartes', 'Cargo-XML', 'Freight Waybill', 'Freight House List', 'instant booking',
  'e-booking confirmation', 'instant dynamic pricing', '100% accurate', '100% compliance',
  '24/7 support', '99.9% uptime', 'under 3 seconds', 'Focus Road',
];

describe('writerBriefSection', () => {
  it('adds nothing when the client has no brief', () => {
    expect(writerBriefSection('', 'F16s')).toEqual([]);
    expect(writerBriefSection(null, 'F16s')).toEqual([]);
    expect(writerBriefSection('   ', 'F16s')).toEqual([]);
  });

  it('puts the brief in word for word and says it wins', () => {
    const brief = 'FWB = Air Waybill message.\nNEVER WRITE\n- that F16s books space';
    const text = writerBriefSection(`  ${brief}\n`, 'F16s').join('\n');
    expect(text).toContain('## Writer brief for F16s (this wins)');
    expect(text).toContain(`<writer_brief>\n${brief}\n</writer_brief>`);
    expect(text).toMatch(/the brief wins/);
  });
});

describe('tabooHits', () => {
  it('passes a clean F16s draft', () => {
    const post = 'The FWB is the Air Waybill message. Data is sent straight to the airlines, and an FNA comes back onto the waybill.';
    expect(tabooHits([post], F16S_TABOO)).toEqual([]);
  });

  it('catches the mistakes the brief forbids, in any case, hyphen or plural', () => {
    const post = [
      'F16s sends a freight waybill (FWB) and a Freight House List.',
      'Messages go through cargo xml to Descartes. Descartes then replies.',
      'You get E-Booking Confirmations and 100% accurate data, 24/7 support.',
    ].join('\n');
    expect(tabooHits([post], F16S_TABOO)).toEqual([
      { phrase: 'Descartes', count: 2 },
      { phrase: 'Cargo-XML', count: 1 },
      { phrase: 'Freight Waybill', count: 1 },
      { phrase: 'Freight House List', count: 1 },
      { phrase: 'e-booking confirmation', count: 1 },
      { phrase: '100% accurate', count: 1 },
      { phrase: '24/7 support', count: 1 },
    ]);
  });

  it('checks the title and meta too, not just the body', () => {
    expect(tabooHits(['clean body', 'Instant booking for forwarders', undefined], F16S_TABOO))
      .toEqual([{ phrase: 'instant booking', count: 1 }]);
  });

  it('matches whole words only', () => {
    expect(tabooHits(['Focus Roadmap for 2027'], ['Focus Road'])).toEqual([]);
    expect(tabooHits(['under 3 seconds'], ['under 3 seconds'])).toHaveLength(1);
  });

  it('ignores a missing or empty list', () => {
    expect(tabooHits(['anything'], undefined)).toEqual([]);
    expect(tabooHits(['anything'], ['', '  '])).toEqual([]);
  });
});

describe('tabooBlockers', () => {
  it('says which phrase and how often', () => {
    expect(tabooBlockers([{ phrase: 'Descartes', count: 2 }, { phrase: 'Cargo-XML', count: 1 }])).toEqual([
      'uses the taboo phrase "Descartes" (2 times): remove or reword it',
      'uses the taboo phrase "Cargo-XML": remove or reword it',
    ]);
  });
});
