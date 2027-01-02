/**
 * Open an address that came from someone else, never our own server or network.
 * Every redirect is checked before it is followed.
 */

import dns from 'dns/promises';
import net from 'net';

const MAX_HOPS = 5;

const inside = new net.BlockList();
for (const [ip, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16]]) inside.addSubnet(ip, bits, 'ipv4');
for (const [ip, bits] of [['::', 127], ['fc00::', 7], ['fe80::', 10]]) inside.addSubnet(ip, bits, 'ipv6');

const real = { lookup: (host) => dns.lookup(host, { all: true }), fetch: (...a) => fetch(...a) };
let io = real;
/** Swappable in tests, so nothing reaches the internet. */
export function _setIo(fake) { io = fake ? { ...real, ...fake } : real; }

/** The final response, or null when it is not a public web address or redirects too often. Throws as fetch does. */
export async function fetchOutside(url, { timeoutMs, userAgent }) {
  let at = new URL(url);
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (!/^https?:$/.test(at.protocol)) return null;
    const found = await io.lookup(at.hostname.replace(/^\[|\]$/g, ''));
    if (found.some((a) => inside.check(a.address, a.family === 6 ? 'ipv6' : 'ipv4'))) return null;
    const res = await io.fetch(at.href, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs), headers: { 'user-agent': userAgent } });
    const next = res.status >= 300 && res.status < 400 && res.headers.get('location');
    if (!next) return res;
    await res.body?.cancel?.().catch(() => {});
    at = new URL(next, at);
  }
  return null;
}
