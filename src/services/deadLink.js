/**
 * Whether the link an outreach email calls dead is still dead. It is checked
 * when the prospect is found, which can be weeks before the email goes.
 *   dead    the page is gone (400, 404, 410) or the website no longer exists
 *   works   it opens
 *   unsure  anything else: a timeout, a block on robots, a server error
 */

import dns from 'dns/promises';
import net from 'net';

const TIMEOUT_MS = 12000;
const MAX_HOPS = 5;
const GONE = [400, 404, 410];

// The address comes from someone else's page: never ask our own server or network.
const inside = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]]) inside.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10]]) inside.addSubnet(ip, bits, 'ipv6');

const real = { lookup: (host) => dns.lookup(host, { all: true }), fetch: (...a) => fetch(...a) };
let io = real;
/** Swappable in tests, so nothing reaches the internet. */
export function _setIo(fake) { io = fake ? { ...real, ...fake } : real; }

export async function deadLinkState(url) {
  try {
    let at = new URL(url);
    for (let hop = 0; hop <= MAX_HOPS; hop++) {
      if (!/^https?:$/.test(at.protocol)) return 'unsure';
      const found = await io.lookup(at.hostname.replace(/^\[|\]$/g, ''));
      if (found.some((a) => inside.check(a.address, a.family === 6 ? 'ipv6' : 'ipv4'))) return 'unsure';
      const res = await io.fetch(at.href, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS), headers: { 'user-agent': 'Mozilla/5.0 (compatible; HyphenOutreach/1.0)' } });
      await res.body?.cancel?.().catch(() => {});
      const next = res.status >= 300 && res.status < 400 && res.headers.get('location');
      if (next) { at = new URL(next, at); continue; }
      if (GONE.includes(res.status)) return 'dead';
      return res.status >= 200 && res.status < 300 ? 'works' : 'unsure';
    }
    return 'unsure';
  } catch (err) {
    return (err.cause?.code || err.code) === 'ENOTFOUND' ? 'dead' : 'unsure';
  }
}
