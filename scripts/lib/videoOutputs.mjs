/**
 * What the video worker writes from one cut: the caption layer (a HyperFrames
 * page), the Premiere Pro timeline and the subtitle file. Pure functions; every
 * time is in whole video frames (tests: src/tests/video_outputs.test.js).
 *
 * A segment is { clip, in, out, start, zoom } : frames in the clip, where it
 * starts in the video, and 'wide' or 'tight'. A word is { text, start, end } in
 * frames of the video.
 */

import { norm } from './videoPlan.mjs';

export const W = 1080;
export const H = 1920;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Lay segments end to end and pick wide or tight: it changes at a sentence or a comma, at least 1.3 s apart. */
export function layOut(lines, fps, zoomOn = true) {
  const segments = [];
  let at = 0;
  let zoom = 'wide';
  let changed = 0;
  lines.forEach((line, n) => {
    const mapped = [];
    const own = line.segments.map(([a, b]) => {
      const word = line.words.find((w) => w.start * fps >= a - 1 && w.start * fps < b);
      const before = word && line.words[line.words.indexOf(word) - 1];
      const fresh = !segments.length ? false : (line.words[0] === word || /[,.;:?!]$/.test(before?.text || ''));
      if (zoomOn && fresh && (at - changed) / fps >= 1.3) { zoom = zoom === 'wide' ? 'tight' : 'wide'; changed = at; }
      const seg = { clip: line.clip, in: a, out: b, start: at, zoom, line: n };
      at += b - a;
      return seg;
    });
    // A word that starts in a pause that was cut starts where the sound comes back.
    const place = (t) => {
      const f = t * fps;
      const s = own.find((x) => f < x.out) || own.at(-1);
      return s.start + Math.min(Math.max(f - s.in, 0), s.out - s.in);
    };
    for (const w of line.words) mapped.push({ text: w.text, start: place(w.start), end: Math.max(place(w.end), place(w.start) + 1) });
    line.timed = mapped;
    line.start = own[0].start;
    line.end = at;
    segments.push(...own);
  });
  return { segments, frames: at };
}

/** Caption groups: at most `max` words, a new one after punctuation or a pause. Shown from just before the first word. */
export function captionGroups(words, { fps, max = 3, end }) {
  const groups = [];
  words.forEach((w, i) => {
    const prev = words[i - 1];
    const g = groups.at(-1);
    if (!g || g.words.length >= max || /[.,;:?!…]["”’]?$/.test(prev.text) || w.start - prev.end > 0.45 * fps) groups.push({ words: [w] });
    else g.words.push(w);
  });
  const lead = Math.round(0.04 * fps);
  groups.forEach((g, i) => {
    g.from = Math.max(0, Math.floor(g.words[0].start) - lead);
    const next = groups[i + 1] ? Math.max(0, Math.floor(groups[i + 1].words[0].start) - lead) : end;
    g.to = Math.max(Math.min(next, Math.ceil(g.words.at(-1).end + 0.6 * fps), end), g.from + 1);
  });
  return groups;
}

/** The see-through layer over the picture: captions, then the end card. Look from the brand file. */
export function captionPage({ brand, groups, keywords = [], frames, tail, fps, top, size }) {
  const c = brand.captions;
  const e = tail ? brand.endcard : null;
  const sec = (f) => (f / fps).toFixed(3);
  const keys = new Set(keywords.map(norm));
  const html = [];
  const js = [];
  groups.forEach((g, i) => {
    const words = g.words.map((w, k) => {
      const shown = w.text.replace(/[.,;:?!…]+(["”’]?)$/, '$1');
      js.push(`tl.fromTo("#g${i}_${k}",{opacity:0,y:14,filter:"blur(14px)"},{opacity:1,y:0,filter:"blur(0px)",duration:.28,ease:"expo.out",immediateRender:false},${Math.max(w.start / fps - 0.03, g.from / fps).toFixed(3)});`);
      return `<span class="w${keys.has(norm(shown)) ? ' k' : ''}" id="g${i}_${k}">${esc(shown)}</span>`;
    });
    html.push(`<div id="g${i}" class="clip g" data-start="${sec(g.from)}" data-duration="${sec(g.to - g.from)}" data-track-index="1">${words.join('')}</div>`);
  });
  if (e) js.push(`tl.fromTo(".e",{opacity:0,y:18},{opacity:1,y:0,duration:.5,stagger:.12,ease:"power2.out",immediateRender:false},${(frames / fps + 0.12).toFixed(3)});`);
  const fonts = brand.fonts.map((f) => `@font-face{font-family:"${f.family}";src:url("brand/${f.file}");font-weight:${f.weight || 400};font-style:${f.style || 'normal'}}`).join('\n');
  return `<!doctype html>
<html lang="${brand.language || 'en'}"><head><meta charset="utf-8"><meta name="viewport" content="width=${W}, height=${H}">
<script src="https://cdn.jsdelivr.net/npm/gsap@3.14.2/dist/gsap.min.js"></script>
<style>
${fonts}
*{margin:0;padding:0;box-sizing:border-box}
html,body{width:${W}px;height:${H}px;overflow:hidden;background:transparent}
.g{position:absolute;left:60px;width:960px;top:${top}px;height:220px;display:flex;flex-wrap:wrap;align-items:center;justify-content:center;align-content:center;gap:6px 16px;text-align:center}
.w{font:${c.weight} ${size}px/1.12 "${c.font}",sans-serif;letter-spacing:${c.tracking || 0}em;color:${c.color};opacity:0;text-shadow:0 2px 4px rgba(${c.shadow},.7),0 6px 26px rgba(${c.shadow},.6)}
.w.k{color:${c.key_color};text-shadow:none;padding:0 .14em;border-radius:8px;background:linear-gradient(180deg,transparent 10%,${c.key_background} 10%,${c.key_background} 92%,transparent 92%)}
${e ? `#end{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:30px;background:${e.background};font-family:"${c.font}",sans-serif;text-align:center}
#end img{width:520px;height:auto}
#end .eb{font-weight:600;font-size:28px;letter-spacing:.22em;color:${e.accent}}
#end .t{font-family:"${e.title_font}",serif;font-style:${e.title_style || 'normal'};font-weight:${e.title_weight || 700};font-size:96px;letter-spacing:-.015em;color:${e.color}}
#end .l{font-weight:500;font-size:28px;letter-spacing:.22em;color:${e.soft_color}}` : ''}
</style></head><body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${sec(frames + tail)}" data-width="${W}" data-height="${H}" data-fps="${fps}">
${html.join('\n')}
${e ? `<div id="end" class="clip" data-start="${sec(frames)}" data-duration="${sec(tail)}" data-track-index="2">${e.logo ? `<img class="e" src="brand/${e.logo}" alt="">` : ''}${e.eyebrow ? `<div class="e eb">${esc(e.eyebrow)}</div>` : ''}<div class="e t">${esc(e.title)}</div>${e.line ? `<div class="e l">${esc(e.line)}</div>` : ''}</div>` : ''}
</div>
<script>
const tl = gsap.timeline({ paused: true });
${js.join('\n')}
window.__timelines = window.__timelines || {};
window.__timelines["main"] = tl;
tl.seek(0);
</script></body></html>
`;
}

/** Subtitles, one per caption group. */
export function srt(groups, fps) {
  const t = (f) => {
    const ms = Math.round((f / fps) * 1000);
    const p = (n, l = 2) => String(n).padStart(l, '0');
    return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
  };
  return groups.map((g, i) => `${i + 1}\n${t(g.from)} --> ${t(g.to)}\n${g.words.map((w) => w.text).join(' ')}\n`).join('\n');
}

/**
 * The timeline as Final Cut Pro 7 XML, which Premiere Pro opens with File >
 * Import: every cut a separate clip with its zoom, sound linked, captions on the
 * track above. `clips`: [{ file, frames }]; `overlay`: { file, frames }.
 */
export function premiereXml({ title, fps, clips, segments, frames, tail, overlay, zoom }) {
  const rate = `<rate><timebase>${fps}</timebase><ntsc>FALSE</ntsc></rate>`;
  const url = (f) => f.split('/').map(encodeURIComponent).join('/');
  const seen = new Set();
  const fileOf = (id, file, length, audio, alpha) => {
    if (seen.has(id)) return `<file id="${id}"/>`;
    seen.add(id);
    return `<file id="${id}"><name>${esc(file.split('/').pop())}</name><pathurl>${url(file)}</pathurl>${rate}<duration>${length}</duration><timecode>${rate}<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode><media><video><samplecharacteristics>${rate}<width>${W}</width><height>${H}</height><anamorphic>FALSE</anamorphic><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics>${alpha ? '<alphatype>straight</alphatype>' : ''}</video>${audio ? '<audio><samplecharacteristics><depth>16</depth><samplerate>48000</samplerate></samplecharacteristics><channelcount>2</channelcount></audio>' : ''}</media></file>`;
  };
  // Scale is percent; the centre is a fraction of the frame away from the middle.
  const motion = (z) => {
    const scale = zoom[z] * 100;
    const x = (z === 'tight' ? zoom.tight_x || 0 : 0) / W;
    const y = (zoom.y || 0) / H;
    return `<filter><effect><name>Basic Motion</name><effectid>basic</effectid><effectcategory>motion</effectcategory><effecttype>motion</effecttype><mediatype>video</mediatype><parameter><parameterid>scale</parameterid><name>Scale</name><valuemin>0</valuemin><valuemax>1000</valuemax><value>${+scale.toFixed(3)}</value></parameter><parameter><parameterid>center</parameterid><name>Center</name><value><horiz>${+x.toFixed(6)}</horiz><vert>${+y.toFixed(6)}</vert></value></parameter></effect></filter>`;
  };
  const links = (i) => [['video', 1, `v${i}`], ['audio', 1, `a${i}`], ['audio', 2, `b${i}`]].map(([type, track, ref]) => `<link><linkclipref>${ref}</linkclipref><mediatype>${type}</mediatype><trackindex>${track}</trackindex><clipindex>${i + 1}</clipindex>${type === 'audio' ? '<groupindex>1</groupindex>' : ''}</link>`).join('');
  const item = (s, i, id, extra) => {
    const c = clips[s.clip];
    return `<clipitem id="${id}"><masterclipid>m${s.clip + 1}</masterclipid><name>${esc(c.file.split('/').pop())}</name><enabled>TRUE</enabled><duration>${c.frames}</duration>${rate}<start>${s.start}</start><end>${s.start + s.out - s.in}</end><in>${s.in}</in><out>${s.out}</out>${fileOf(`clip-${s.clip + 1}`, c.file, c.frames, true)}${extra}${links(i)}</clipitem>`;
  };
  const video = segments.map((s, i) => item(s, i, `v${i}`, motion(s.zoom))).join('\n');
  const audio = (ch, p) => segments.map((s, i) => item(s, i, `${p}${i}`, `<sourcetrack><mediatype>audio</mediatype><trackindex>${ch}</trackindex></sourcetrack>`)).join('\n');
  const total = frames + tail;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="4">
<sequence id="sequence-1"><name>${esc(title)}</name><duration>${total}</duration>${rate}<timecode>${rate}<string>00:00:00:00</string><frame>0</frame><displayformat>NDF</displayformat></timecode>
<media>
<video><format><samplecharacteristics>${rate}<width>${W}</width><height>${H}</height><anamorphic>FALSE</anamorphic><pixelaspectratio>square</pixelaspectratio><fielddominance>none</fielddominance></samplecharacteristics></format>
<track>
${video}
</track>
<track><clipitem id="captions-1"><name>${esc(overlay.file.split('/').pop())}</name><enabled>TRUE</enabled><duration>${overlay.frames}</duration>${rate}<start>0</start><end>${Math.min(total, overlay.frames)}</end><in>0</in><out>${Math.min(total, overlay.frames)}</out><alphatype>straight</alphatype>${fileOf('captions', overlay.file, overlay.frames, false, true)}</clipitem></track>
</video>
<audio><numOutputChannels>2</numOutputChannels><format><samplecharacteristics><depth>16</depth><samplerate>48000</samplerate></samplecharacteristics></format>
<track>
${audio(1, 'a')}
<outputchannelindex>1</outputchannelindex></track>
<track>
${audio(2, 'b')}
<outputchannelindex>2</outputchannelindex></track>
</audio>
</media></sequence>
</xmeml>
`;
}
