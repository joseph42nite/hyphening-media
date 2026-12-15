/**
 * A client's writer brief (crm_clients.blog_writer_brief, migration 134) and
 * taboo phrases (brand_taboo_phrases, onboarding) for the night blog worker.
 *
 * The brief goes into the prompt word for word and wins over the worker's
 * default steps. The taboo check runs on the finished draft: the model's
 * word that it followed the brief is not enough (F16s, Dec 2026: drafts
 * called FWB a "Freight Waybill" and said F16s books airline space).
 */

/** Prompt lines for the brief, or [] when the client has none. */
export function writerBriefSection(brief, clientName) {
  const text = String(brief || '').trim();
  if (!text) return [];
  return [
    `## Writer brief for ${clientName} (this wins)`,
    'Follow this brief exactly. Where it conflicts with the steps or the output format below (facts, terms, internal links, sections, how the post ends), the brief wins. Use only the product facts it gives; never add others.',
    '',
    '<writer_brief>',
    text,
    '</writer_brief>',
  ];
}

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A phrase as a case-insensitive pattern: whole words only, a hyphen and a
 * space count as the same ("Cargo-XML" catches "cargo XML"), and a trailing
 * "s" or "es" still matches ("e-booking confirmations").
 */
function phrasePattern(phrase) {
  const parts = phrase.trim().split(/[\s-]+/).filter(Boolean).map(escape);
  return new RegExp(`(?<![A-Za-z0-9])${parts.join('[\\s-]+')}(?:e?s)?(?![A-Za-z0-9])`, 'gi');
}

/**
 * Taboo phrases found in the given texts (the post, its title, meta, excerpt).
 * Returns [{ phrase, count }] in the list's order.
 */
export function tabooHits(texts, phrases) {
  const haystack = (Array.isArray(texts) ? texts : [texts]).filter(Boolean).map(String).join('\n');
  const hits = [];
  for (const raw of Array.isArray(phrases) ? phrases : []) {
    const phrase = String(raw || '').trim();
    if (!phrase) continue;
    const count = (haystack.match(phrasePattern(phrase)) || []).length;
    if (count) hits.push({ phrase, count });
  }
  return hits;
}

/** One blocker line per hit, for the Blog Monitor. */
export function tabooBlockers(hits) {
  return hits.map(({ phrase, count }) => `uses the taboo phrase "${phrase}"${count > 1 ? ` (${count} times)` : ''}: remove or reword it`);
}
