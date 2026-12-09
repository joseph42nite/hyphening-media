/**
 * Blog cover images from Google's Gemini image model, called over its REST
 * API (not the Gemini CLI: the CLI has no image tool of its own, and its image
 * extension needs the same API key anyway).
 *
 *   GEMINI_API_KEY       Google AI Studio key with billing on (required; no key → no Gemini cover; the
 *                        draft waits for Antigravity's overnight cover instead)
 *   COVER_FFMPEG         ffmpeg that writes the .webp cover (default 'ffmpeg' on PATH)
 *   GEMINI_IMAGE_MODEL   image model id (default gemini-2.5-flash-image)
 *
 * Claude writes the picture's subject (meta.json cover_prompt); coverPrompt()
 * wraps it in the client's Cover style and the house rules, and healthcare
 * clients get stricter ones.
 */

import os from 'os';
import path from 'path';
import { mkdtemp, writeFile, readFile, rm } from 'fs/promises';
import { run } from './proc.mjs';

export const IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || 'gemini-2.5-flash-image';
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';

const HOUSE_RULES = [
  'Wide 16:9 blog cover image, high resolution, polished professional quality.',
  'Follow the brand look above: its colours are the dominant palette (backgrounds, objects, light and accents) and its style (photograph or illustration) is the style of the image. Without one: editorial photograph or clean, modern illustration, natural light.',
  'Uncluttered composition with one clear focal point and room to breathe.',
  'If the subject includes a chart, graph or diagram, draw it as clean shapes only (bars, lines, arrows, nodes, routes on a map) in the brand colours, with no numbers, labels or words on it.',
  'No text, letters, numbers, captions, logos, watermarks or brand marks anywhere in the image.',
  'No recognisable real people, celebrities or trademarked products.',
];

const HEALTHCARE_RULES = [
  'This is for a medical clinic: no patients, no faces, no bodies or body parts shown with a condition, no skin close-ups, no before/after, no wounds, needles in skin or procedures being performed.',
  'Prefer calm still life: clinic textures, plants, skincare bottles without labels, soft fabrics, abstract shapes.',
];

/**
 * The full prompt sent to the image model (Gemini, or Antigravity overnight)
 * for Claude's `subject`. `style` is the client's Cover style (palette, look,
 * what to avoid); without one, `brand` (their positioning) gives the feel.
 */
export function coverPrompt(subject, { healthcare = false, brand = '', style = '' } = {}) {
  return [
    `Subject: ${String(subject).trim().slice(0, 1500)}`,
    style ? `Brand look: ${String(style).trim().slice(0, 800)}`
      : brand ? `Brand feel: ${String(brand).trim().slice(0, 300)}` : '',
    ...HOUSE_RULES,
    ...(healthcare ? HEALTHCARE_RULES : []),
  ].filter(Boolean).join('\n');
}

/** First inline image in a generateContent response, or null. */
export function imageFromResponse(body) {
  for (const cand of body?.candidates || []) {
    for (const part of cand?.content?.parts || []) {
      const data = part.inlineData || part.inline_data;
      if (data?.data && /^image\//.test(data.mimeType || data.mime_type || '')) {
        return { buf: Buffer.from(data.data, 'base64'), mime: data.mimeType || data.mime_type };
      }
    }
  }
  return null;
}

/**
 * Any cover → WebP (quality 82) with ffmpeg's libwebp, so a 1.5 MB PNG is
 * ~70 KB. If ffmpeg can't, PNG → JPEG with macOS sips (~250 KB); if neither
 * works the original is kept. sips can read WebP but not write it.
 */
export async function shrink(img, { ffmpeg = process.env.COVER_FFMPEG || 'ffmpeg' } = {}) {
  if (img.mime === 'image/webp') return img;
  const dir = await mkdtemp(path.join(os.tmpdir(), 'cover-'));
  const input = img.mime === 'image/jpeg' ? 'in.jpg' : 'in.png';
  try {
    await writeFile(path.join(dir, input), img.buf);
    const webp = await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-c:v', 'libwebp', '-quality', '82', 'out.webp'], { cwd: dir, timeoutMs: 60000 })
      .catch(() => ({ code: 1 }));
    if (webp.code === 0) {
      const buf = await readFile(path.join(dir, 'out.webp')).catch(() => null);
      if (buf && buf.length > 1024 && buf.subarray(8, 12).toString() === 'WEBP') return { buf, mime: 'image/webp' };
    }
    if (process.platform !== 'darwin' || img.mime !== 'image/png') return img;
    const jpg = await run('sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '82', input, '--out', 'out.jpg'], { cwd: dir, timeoutMs: 60000 });
    if (jpg.code !== 0) return img;
    return { buf: await readFile(path.join(dir, 'out.jpg')), mime: 'image/jpeg' };
  } catch {
    return img;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * One cover. Resolves { buf, mime, model } or { problem } (never throws), so a
 * failed image never costs the post: the draft waits for Antigravity's cover.
 */
export async function generateCover(prompt, { apiKey = process.env.GEMINI_API_KEY, model = IMAGE_MODEL, fetchFn = fetch } = {}) {
  if (!apiKey) return { problem: 'no GEMINI_API_KEY in .env' };
  try {
    const res = await fetchFn(`${ENDPOINT}/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      signal: AbortSignal.timeout(120000),
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '16:9' } },
      }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return { problem: `Gemini ${model} HTTP ${res.status}: ${String(body?.error?.message || '').slice(0, 200)}` };
    const img = imageFromResponse(body);
    if (!img) {
      const why = body?.promptFeedback?.blockReason || body?.candidates?.[0]?.finishReason || 'no image in the response';
      return { problem: `Gemini ${model} returned no image (${why})` };
    }
    return { ...(await shrink(img)), model };
  } catch (err) {
    return { problem: `Gemini ${model} call failed: ${err.message}` };
  }
}
