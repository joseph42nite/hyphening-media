/**
 * Whether the link an outreach email calls dead is still dead. It is checked
 * when the prospect is found, which can be weeks before the email goes.
 *   dead    the page is gone (400, 404, 410) or the website no longer exists
 *   works   it opens
 *   unsure  anything else: a timeout, a block on robots, a server error
 */

import { fetchOutside, _setIo } from './outsideFetch.js';

export { _setIo };
const OPTIONS = { timeoutMs: 12000, userAgent: 'Mozilla/5.0 (compatible; HyphenOutreach/1.0)' };
const GONE = [400, 404, 410];

export async function deadLinkState(url) {
  try {
    const res = await fetchOutside(url, OPTIONS);
    if (!res) return 'unsure';
    await res.body?.cancel?.().catch(() => {});
    if (GONE.includes(res.status)) return 'dead';
    return res.status >= 200 && res.status < 300 ? 'works' : 'unsure';
  } catch (err) {
    return (err.cause?.code || err.code) === 'ENOTFOUND' ? 'dead' : 'unsure';
  }
}
