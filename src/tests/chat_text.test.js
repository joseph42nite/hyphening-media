import { describe, it, expect } from 'vitest';
import { messageParts, mergeMessages, chatTime } from '../../frontend/src/lib/chatText.js';

const links = (text, names) => messageParts(text, names).filter((p) => p.type === 'link').map((p) => p.href);
const mentions = (text, names) => messageParts(text, names).filter((p) => p.type === 'mention').map((p) => p.text);

describe('messageParts', () => {
  it('links web addresses and leaves sentence punctuation out', () => {
    expect(links('See https://a.com/x?y=1&z=2#top, then www.b.com.')).toEqual(['https://a.com/x?y=1&z=2#top', 'https://www.b.com']);
    expect(links('(https://a.com/b) and https://en.wikipedia.org/wiki/Foo_(bar)')).toEqual(['https://a.com/b', 'https://en.wikipedia.org/wiki/Foo_(bar)']);
    expect(links('first\nHTTPS://A.com/Doc\nlast')).toEqual(['HTTPS://A.com/Doc']);
  });

  it('links nothing else', () => {
    for (const text of ['javascript:alert(1)', 'data:text/html,x', 'me@www.a.com', 'https://', 'www.', 'plain', '']) {
      expect(links(text)).toEqual([]);
    }
  });

  it('highlights full names, and not part of a longer word, an email or a link', () => {
    const names = ['Asha', 'Asha Rao', 'Omkar'];
    expect(mentions('@asha rao and (@Omkar), @Asha!', names)).toEqual(['@asha rao', '@Omkar', '@Asha']);
    expect(mentions('@Ashanti me@omkar.com https://a.com/@Omkar', names)).toEqual([]);
    expect(mentions('@A.B', ['A.B'])).toEqual(['@A.B']);
    expect(mentions('@AxB', ['A.B', null])).toEqual([]);
  });

  it('never loses a character', () => {
    const text = '  Hi @Omkar,\n\n(www.a.com) https:// https://b.com... <b>ok</b>  ';
    expect(messageParts(text, ['Omkar']).map((p) => p.text).join('')).toBe(text);
  });
});

describe('mergeMessages', () => {
  it('keeps each message once, in order', () => {
    expect(mergeMessages([{ id: 3 }, { id: 1 }], [{ id: 2 }, { id: 3 }]).map((m) => m.id)).toEqual([1, 2, 3]);
  });
});

describe('chatTime', () => {
  it('reads the saved time as UTC and adds the year only when it differs', () => {
    const now = new Date('2026-12-28T12:00:00Z');
    const expected = new Date('2026-12-20T06:30:00Z').toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    expect(chatTime('2026-12-20 06:30:00', now)).toBe(expected);
    expect(chatTime('2025-06-20 06:30:00', now)).toContain('2025');
  });
});
