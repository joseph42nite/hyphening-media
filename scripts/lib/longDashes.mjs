/**
 * Takes long dashes (—) out of a finished blog draft. The prompt asks the
 * writer not to use them; this makes sure, so staff never have to.
 *
 * A pair around an aside becomes commas (brackets when the aside is itself a
 * list), a label's dash a colon, a dash before
 * a new sentence a full stop, and anything else a comma. A spaced short dash
 * ( – ) is the same habit and goes too; number ranges (5–7%) stay.
 */
const DASH = /[ \t]*—[ \t]*|[ \t]+–[ \t]+/g;
// Words that open a new sentence rather than carry on the old one.
const CLAUSE = /^(?:(?:it|they|you|we|he|she)\b|(?:there|that|this)(?:['’]s|\s+(?:is|are|was|were|has|have|will|can|means))\b)/i;

function fixLine(line) {
  // A table cell that is only a dash means "none".
  const text = line.replace(/\|[ \t]*—[ \t]*(?=\|)/g, '| - ');
  const heading = /^\s*#{1,6}\s/.test(text);
  // Work sentence by sentence, so two dashes are a pair only within one. The number of a list item ends no sentence.
  return text.split(/(?<=[.!?]["”’*)]*\s)(?<!^\s*\d+\.\s)/).map((sentence) => {
    const total = (sentence.match(DASH) || []).length;
    const aside = total === 2 ? sentence.split(DASH)[1] : '';
    const brackets = aside.includes(',') && !/[()]/.test(aside);
    let seen = 0;
    return sentence.replace(DASH, (match, at) => {
      seen += 1;
      const before = sentence.slice(0, at);
      const after = sentence.slice(at + match.length);
      if (!before.trim()) return match.replace(/[—–]/, '-');
      if (!after.trim()) return '';
      if (/\d$/.test(before) && /^\d/.test(after)) return '–';
      if (/[,;:]$/.test(before)) return ' ';
      const label = /^\s*(?:[-*+]|\d+[.)])\s+(?:\*\*[^*]+\*\*|[^\s—]+(?:\s[^\s—]+){0,3})$/.test(before);
      if (brackets && !label) return seen === 1 ? ' (' : /^[,.;:!?]/.test(after) ? ')' : ') ';
      if (seen === 1 && (heading || label)) return ': ';
      if (total === 1 && CLAUSE.test(after)) return '. \u0000';
      return ', ';
    }).replace(/\u0000(.)/g, (_, c) => c.toUpperCase());
  }).join('');
}

/** `text` without long dashes. Code blocks, inline code and link addresses are left alone. */
export function fixLongDashes(text) {
  let fenced = false;
  return String(text ?? '').split('\n').map((line) => {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; return line; }
    if (fenced || !/[—–]/.test(line)) return line;
    const kept = [];
    const safe = line.replace(/`[^`]*`|\]\([^)]*\)|https?:\/\/\S+/g, (m) => `\u0001${kept.push(m) - 1}\u0002`);
    return fixLine(safe).replace(/\u0001(\d+)\u0002/g, (_, i) => kept[i]);
  }).join('\n');
}

/** The same for every string inside a draft's meta (titles, tags, schema). Addresses are left alone. */
export function fixLongDashesDeep(value) {
  if (typeof value === 'string') return fixLongDashes(value);
  if (Array.isArray(value)) return value.map(fixLongDashesDeep);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fixLongDashesDeep(v)]));
  return value;
}

export const countLongDashes = (text) => (String(text ?? '').match(/—/g) || []).length;
