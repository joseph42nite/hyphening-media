/**
 * One signed call to the Ops Center webhook (/api/webhooks/webhook), the same
 * HMAC channel every worker uses. The secret comes from the repo .env and is
 * never printed. Returns the parsed reply; throws on an error status.
 */

import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.env') });

// No default: a worker run without it must not post signed events to the live site.
export const API = (process.env.HYPHENING_API_URL || '').replace(/\/$/, '');
const SECRET = process.env.HYPHENING_HMAC_SECRET || process.env.OPENCLAW_HMAC_SECRET;

// A 429 is refused before the server does anything, so it's safe to retry.
// 09/11/2026 every worker died on its first 429 and the night's work never ran.
const RETRY_WAIT_MS = 60_000;
const RETRIES = 2;
// Hyphening's own night deploy restarts the server, so a worker reporting in
// those seconds gets no answer or a 502-504. Wait it out: a lost finish_* call
// leaves its job stuck. Sending one twice is harmless, since the server refuses
// a job that is already finished.
const DOWN_WAIT_MS = 10_000;
const DOWN_RETRIES = 6;

export async function hook(event_type, payload, attempt = 0, down = 0, downWaitMs = DOWN_WAIT_MS) {
  if (!API) throw new Error('HYPHENING_API_URL is not set in the repo .env');
  if (!SECRET) throw new Error('HYPHENING_HMAC_SECRET is not set in the repo .env');
  const body = JSON.stringify({ event_type, payload });
  const again = async (why) => {
    console.warn(`[hook] ${event_type} -> ${why}, retrying in ${downWaitMs / 1000} s`);
    await new Promise(r => setTimeout(r, downWaitMs));
    return hook(event_type, payload, attempt, down + 1, downWaitMs);
  };
  const res = await fetch(`${API}/api/webhooks/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-openclaw-signature': crypto.createHmac('sha256', SECRET).update(body).digest('hex'),
      'x-openclaw-timestamp': new Date().toISOString(),
      'x-openclaw-nonce': crypto.randomUUID(),
    },
    body,
  }).catch((err) => {
    if (down < DOWN_RETRIES) return null;
    throw err;
  });
  if (!res) return again('no answer');
  if ([502, 503, 504].includes(res.status) && down < DOWN_RETRIES) return again(`HTTP ${res.status}`);
  if (res.status === 429 && attempt < RETRIES) {
    console.warn(`[hook] ${event_type} -> HTTP 429, retrying in ${RETRY_WAIT_MS / 1000} s`);
    await new Promise(r => setTimeout(r, RETRY_WAIT_MS));
    return hook(event_type, payload, attempt + 1, down, downWaitMs); // signed afresh: new timestamp and nonce
  }
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${event_type} -> HTTP ${res.status}: ${json.message || json.error || JSON.stringify(json).slice(0, 300)}`);
  return json;
}
