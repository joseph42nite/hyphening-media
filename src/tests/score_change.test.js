import { describe, it, expect } from 'vitest';
import { previousScore } from '../services/scoreChange.js';

const col = (a) => (a.t != null ? 't' : a.h != null ? 'h' : null);
const at = (created_at, rest) => ({ created_at, ...rest });

describe('previousScore', () => {
  it('is the last run scored the same way', () => {
    expect(previousScore([at('3', { t: 80 }), at('2', { t: 70 }), at('1', { t: 60 })], col)).toEqual({ score: 70, at: '2' });
    expect(previousScore([at('3', { t: 0 }), at('2', { t: 0 })], col)).toEqual({ score: 0, at: '2' });
  });
  it('skips runs with no score, another kind of score or missing data', () => {
    const runs = [at('5', { t: 80 }), at('4', {}), at('3', { h: 90 }), at('2', { t: 10, gap: true }), at('1', { t: 60 })];
    expect(previousScore(runs, col, (a) => a.gap)).toEqual({ score: 60, at: '1' });
  });
  it('says nothing when the two cannot be compared', () => {
    expect(previousScore([], col)).toBe(null);
    expect(previousScore([at('1', { t: 80 })], col)).toBe(null);
    expect(previousScore([at('2', {}), at('1', { t: 80 })], col)).toBe(null);
    expect(previousScore([at('2', { t: 5, gap: true }), at('1', { t: 80 })], col, (a) => a.gap)).toBe(null);
  });
});
