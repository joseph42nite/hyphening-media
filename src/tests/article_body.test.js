import { describe, it, expect } from 'vitest';
import { articleBody } from '../../frontend/src/lib/articleBody.js';

describe('articleBody', () => {
  it('drops an opening heading that repeats the title', () => {
    expect(articleBody('# My Post: A Guide\n\nIntro\n\n## Next', 'My Post: A Guide')).toBe('Intro\n\n## Next');
    expect(articleBody('\r\n# **My  post**\r\n\r\nIntro', 'My Post')).toBe('Intro');
    expect(articleBody('# My Post', 'My Post')).toBe('');
  });

  it('keeps everything else', () => {
    for (const md of ['# Another heading\n\nIntro', '## My Post\n\nIntro', 'Intro\n\n# My Post\n\nMore', 'Intro']) {
      expect(articleBody(md, 'My Post')).toBe(md);
    }
    expect(articleBody(null, 'My Post')).toBe('');
  });
});
