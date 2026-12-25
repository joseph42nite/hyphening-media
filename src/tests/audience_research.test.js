import { describe, it, expect } from 'vitest';
import { audienceStep, cleanAudienceQuestions } from '../../scripts/lib/audienceResearch.mjs';

describe('audience research', () => {
  it('keeps questions that say where they came from', () => {
    expect(cleanAudienceQuestions([
      { question: '  Is a monthly\nretainer worth it? ', urls: ['https://reddit.com/r/x/1', 'https://reddit.com/r/x/1', 'javascript:alert(1)'] },
      { question: 'One link given alone?', url: 'https://www.quora.com/q' },
      { question: 'is a monthly retainer worth it?', urls: ['https://reddit.com/r/x/2'] },
      { question: 'No link', urls: [] },
      { question: 'Bad link', urls: ['javascript:alert(1)'] },
      { urls: ['https://reddit.com'] },
      null,
    ])).toEqual([
      { question: 'Is a monthly retainer worth it?', urls: ['https://reddit.com/r/x/1'] },
      { question: 'One link given alone?', urls: ['https://www.quora.com/q'] },
    ]);
  });

  it('survives anything that is not a list, and stops at eight', () => {
    for (const x of [undefined, null, 'text', {}]) expect(cleanAudienceQuestions(x)).toEqual([]);
    expect(cleanAudienceQuestions(Array.from({ length: 20 }, (_, i) => ({ question: `Q${i}`, url: 'https://a.test/' })))).toHaveLength(8);
  });

  it('is stricter for clinics', () => {
    expect(audienceStep()).toContain('never cite it as a source');
    expect(audienceStep()).not.toContain('clinic');
    expect(audienceStep({ healthcare: true })).toContain('take questions only');
  });
});
