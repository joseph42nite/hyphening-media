import { describe, it, expect } from 'vitest';
import { parseKinds, parseHours, withinHours, istMinutes } from '../../scripts/lib/connectorOptions.mjs';

// IST is UTC+5:30, so 11:00 IST is 05:30 UTC.
const ist = (hhmm, day = '2026-11-30') => {
  const [h, m] = hhmm.split(':').map(Number);
  return new Date(Date.UTC(...day.split('-').map((x, i) => (i === 1 ? Number(x) - 1 : Number(x))), h, m) - 330 * 60000);
};

describe('day connector options', () => {
  it('kinds: unset means all, otherwise a trimmed set', () => {
    expect(parseKinds(undefined)).toBeNull();
    expect(parseKinds(' ')).toBeNull();
    expect([...parseKinds('seo, ads,ig,,growth')]).toEqual(['seo', 'ads', 'ig', 'growth']);
  });

  it('hours: HH:MM-HH:MM, start before end; anything else is null', () => {
    expect(parseHours('11:00-18:00')).toEqual([660, 1080]);
    expect(parseHours('11:00 - 18:00')).toEqual([660, 1080]);
    expect(parseHours('18:00-11:00')).toBeNull();
    expect(parseHours('18:00')).toBeNull();
    expect(parseHours('')).toBeNull();
  });

  it('within hours by IST, including after sleeping past midnight', () => {
    const hours = parseHours('11:00-18:00');
    expect(istMinutes(ist('11:00'))).toBe(660);
    expect(withinHours(hours, ist('10:59'))).toBe(false);
    expect(withinHours(hours, ist('11:00'))).toBe(true);
    expect(withinHours(hours, ist('17:59'))).toBe(true);
    expect(withinHours(hours, ist('18:00'))).toBe(false);
    // Asleep from 17:45 to 01:00: the day copy must exit on wake, so it isn't
    // the connector Q finds running at 00:55.
    expect(withinHours(hours, ist('01:00', '2026-12-01'))).toBe(false);
    // No hours: the night/manual connector never exits by itself.
    expect(withinHours(null, ist('03:00'))).toBe(true);
  });
});
