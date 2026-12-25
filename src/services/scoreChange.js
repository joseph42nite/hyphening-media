/**
 * The score a card had before its latest one, for the up/down mark on the SEO
 * and Ads Monitor cards. Only a fair comparison counts: the same score column
 * in both runs, and neither run missing the data it needed.
 *
 *   audits    the card's audits, newest first
 *   columnOf  (audit) => the column its score comes from, or null
 *   isGap     (audit) => whether it ran without its data
 *
 * Returns { score, at } or null.
 */
export function previousScore(audits, columnOf, isGap = () => false) {
  const [last, ...older] = audits;
  const column = last && columnOf(last);
  if (!column || isGap(last)) return null;
  const before = older.find((a) => columnOf(a) === column && !isGap(a));
  return before ? { score: before[column], at: before.created_at } : null;
}
