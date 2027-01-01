import { describe, it, expect } from 'vitest';
import * as p from '../../scripts/lib/videoPlan.mjs';
import { layOut, captionGroups, captionPage, srt, premiereXml } from '../../scripts/lib/videoOutputs.mjs';
import { driveId } from '../../scripts/lib/drive.mjs';

/** Words 0.3 s each; "|" is a one second pause. */
const say = (text, at = 0) => {
  const out = [];
  let t = at;
  for (const w of text.split(/\s+/)) { if (w === '|') { t += 1; continue; } out.push({ text: w, start: t, end: t + 0.3 }); t += 0.3; }
  return out;
};
const text = (words, t) => words.slice(t.from, t.to + 1).map((w) => w.text).join(' ');

describe('the spoken lines of a script', () => {
  it("reads Reel Lab's layout: the hook and the script, nothing else", () => {
    expect(p.spokenLines(`HOOK (Nobody Tells You, scored 61.2)
Nobody tells you acne starts at 25.
On screen: ACNE AT 25

SCRIPT
Here is why. It is your hormones, not your soap.
Book a check.

ON-SCREEN TEXT
0:00  ACNE
0:04  HORMONES

Length: about 12 s spoken

CAPTION
Acne explained.
#acne #skin`)).toEqual(['Nobody tells you acne starts at 25.', 'Here is why.', 'It is your hormones, not your soap.', 'Book a check.']);
  });

  it('reads a script typed by hand', () => {
    expect(p.spokenLines(`Title: Acne
1. **Hook:** "Is this adult acne?" (zoom in)
Visual: doctor at desk
0:03 - 0:08 Dr. Divya: See a dermatologist, please. Right now.
[cut to photo] - Do not wait for it to vanish 😀
#acne`)).toEqual(['Is this adult acne?', 'See a dermatologist, please. Right now.', 'Do not wait for it to vanish']);
  });

  it('keeps a plain paragraph whole, titles included', () => {
    expect(p.spokenLines('I am Dr. Divya and I treat acne. Notes from my clinic help.')).toEqual(['I am Dr. Divya and I treat acne.', 'Notes from my clinic help.']);
  });
});

describe('finding each line in the footage', () => {
  it('finds a line with misheard words, and every take of it', () => {
    const words = say('hello there | this is adult acme after twenty five | sorry again | this is adult acne after twenty five | bye');
    const takes = p.findTakes('This is adult acne after twenty-five.', words);
    expect(takes).toHaveLength(2);
    expect(text(words, takes[0])).toBe('this is adult acne after twenty five');
    expect(text(words, takes[1])).toBe('this is adult acme after twenty five');
  });

  it('does not find a line that was never said', () => {
    expect(p.findTakes('Book a laser session today with us.', say('this is adult acne after twenty five years'))).toEqual([]);
  });

  it('uses the later of two equal takes, and carries on from there', () => {
    const words = say('this is adult acne | it needs a doctor | no wait | this is adult acne | it needs a doctor');
    const { picks } = p.chooseTakes(['This is adult acne.', 'It needs a doctor.'], [{ words }]);
    expect(picks.map((t) => t.from)).toEqual([10, 14]);
    expect(p.chooseTakes(['This is adult acne.', 'It needs a doctor.'], [{ words }], { 0: 1 }).picks[0].from).toBe(0);
  });

  it('leaves a missing line empty and still finds the next, in another clip', () => {
    const clips = [{ words: say('this is adult acne') }, { words: say('please see a dermatologist soon') }];
    const { picks } = p.chooseTakes(['This is adult acne.', 'Never said at all here.', 'Please see a dermatologist soon.'], clips);
    expect(picks.map((t) => t && t.clip)).toEqual([0, null, 1]);
  });

  it('cuts restarts and fillers, keeps and reports real extra words', () => {
    const words = say('we need to um plan some some retinoids really with procedures');
    const take = p.findTakes('We need to plan some retinoids with procedures.', words)[0];
    const { drop, kept } = p.extrasIn(take, words);
    expect(drop.map((i) => words[i].text)).toEqual(['um', 'some']);
    expect(kept).toEqual(['really']);
    expect(p.windowsOf(take, words, drop)).toHaveLength(3);
  });

  it('lists what was said outside the script', () => {
    const clips = [{ words: say('this is adult acne | and my favourite fruit is mango') }];
    const { all } = p.chooseTakes(['This is adult acne.'], clips);
    expect(p.unscripted(clips, all).map((x) => x.text)).toEqual(['and my favourite fruit is mango']);
  });

  it('times script words the speaker changed', () => {
    const words = say('this is grown up acne');
    const take = p.findTakes('This is adult acne.', words, 0)[0];
    const timed = p.timeWords('This is adult acne.', take, words);
    expect(timed.map((w) => w.text)).toEqual(['This', 'is', 'adult', 'acne.']);
    for (let i = 1; i < timed.length; i++) expect(timed[i].start).toBeGreaterThanOrEqual(timed[i - 1].start);
    expect(timed[3].start).toBeCloseTo(1.2);
  });
});

describe('captions follow what was said', () => {
  const said = (text, line, misheard) => {
    const words = text.split(' ').map((t, i) => ({ text: t, start: i * 0.4, end: i * 0.4 + 0.3 }));
    const take = p.findTakes(line, words)[0];
    return p.saidLine(line, take, words, p.extrasIn(take, words).drop, misheard);
  };
  it('keeps words the speaker changed, added or left out', () => {
    expect(said('We must plan strong retinoids with some other procedures', 'We need to plan strong retinoids with some procedures.').text).toBe('We must plan strong retinoids with some other procedures.');
    expect(said('do not use easy home remedy for this', 'Do not use easy home remedies for this.').text).toBe('Do not use easy home remedy for this.');
    expect(said('need to rule out hormonal issues', 'We need to rule out hormonal issues.')).toMatchObject({ text: 'Need to rule out hormonal issues.', missing: [0] });
  });
  it('takes only the spelling from the script, and says so', () => {
    const r = said('ask Doctor Divia about the green for acne', 'Ask Doctor Divya about the cream for acne.', [['green', 'cream']]);
    expect(r.text).toBe('Ask Doctor Divya about the cream for acne.');
    expect(r.respelled).toEqual([['Divia', 'Divya'], ['green', 'cream']]);
    expect(said('welcome to your dermatologist diagnosis', 'Welcome to Your Dermatologist Diagnoses,').text).toBe('Welcome to Your Dermatologist Diagnosis.');
    expect(said('about the green for acne', 'About the cream for acne.').text).toBe('About the green for acne.');
    expect(said('we use prescription strength retinoids here', 'We use prescription-strength retinoids here.').text).toBe('We use prescription-strength retinoids here.');
    expect(said('we use um prescription strength retinoids here', 'We use prescription-strength retinoids here.').text).toBe('We use prescription-strength retinoids here.');
  });
  it('finds a line said in completely other words between its neighbours', () => {
    const text = 'this is a picture of adult acne. honestly sunscreen is the thing people forget every morning. book a visit with a dermatologist today.';
    const words = text.split(' ').map((t, i) => ({ text: t, start: i * 0.4, end: i * 0.4 + 0.3 }));
    const lines = ['This is a picture of adult acne.', 'Apply SPF 50 sunscreen daily without fail.', 'Book a visit with a dermatologist today.'];
    const { picks, all } = p.chooseTakes(lines, [{ words }]);
    expect(picks[1]).toBe(null);
    const own = p.ownWords(lines, picks, p.unscripted([{ words }], all, 2), [{ words }]);
    expect(words.slice(own[1].from, own[1].to + 1).map((w) => w.text).join(' ')).toBe('honestly sunscreen is the thing people forget every morning.');
    expect(p.ownWords(['This is a picture of adult acne.', 'Drink plenty of water.', lines[2]], picks, p.unscripted([{ words }], all, 2), [{ words }])).toEqual({});
  });
});

it("keeps only the settings that make sense in Claude's answer", () => {
  const t = p.cleanTweaks({ keywords: ['Retinoids', 'adult acne', 7], skip_lines: [2, 9, 'x'], use_take: { 1: 2, 12: 1, 3: 'no' }, caption_text: { 1: 'New', 2: '' }, add_unscripted: [{ id: 'x1', after_line: 1 }, { id: 'x9' }], caption_top: 99999, max_gap: 'big', cannot_do: ['add music'] }, 3, ['x1']);
  expect(t).toMatchObject({ keywords: ['retinoids', 'adult', 'acne'], skip: [1], choose: { 0: 2 }, captions: { 0: 'New' }, add: [{ id: 'x1', after: 1 }], caption_top: 1450, cannot: ['add music'], zoom: true, endcard: true });
  expect(t.max_gap).toBeUndefined();
  expect(p.cleanTweaks(null, 3).skip).toEqual([]);
});

describe('the timeline', () => {
  const lines = () => [
    { clip: 0, segments: [[10, 40], [60, 100]], words: [{ text: 'Adult', start: 0.44, end: 1.5 }, { text: 'acne.', start: 1.9, end: 3.9 }] },
    { clip: 1, segments: [[5, 55]], words: [{ text: 'See', start: 0.24, end: 1 }, { text: 'someone.', start: 1, end: 2.1 }] },
  ];
  it('has no gaps or overlaps, and moves words out of cut pauses', () => {
    const ls = lines();
    const { segments, frames } = layOut(ls, 25);
    expect(segments.map((s) => s.start)).toEqual([0, 30, 70]);
    expect(frames).toBe(120);
    expect(ls[0].timed[1].start).toBe(30);      // said at frame 47.5, inside the pause
    expect(ls[1].timed[0].start).toBeCloseTo(71);
    expect(segments.map((s) => s.zoom)).toEqual(['wide', 'wide', 'tight']);
    expect(layOut(lines(), 25, false).segments.every((s) => s.zoom === 'wide')).toBe(true);
  });

  it('captions: three words at most, new group after punctuation, never overlapping', () => {
    const words = say('one two three four five. six').map((w) => ({ ...w, start: w.start * 25, end: w.end * 25 }));
    const g = captionGroups(words, { fps: 25, end: 60 });
    expect(g.map((x) => x.words.length)).toEqual([3, 2, 1]);
    for (let i = 1; i < g.length; i++) expect(g[i].from).toBeGreaterThanOrEqual(g[i - 1].to);
    expect(g.at(-1).to).toBeLessThanOrEqual(60);
    expect(srt(g, 25)).toMatch(/^1\n00:00:00,000 --> 00:00:00,8\d0\none two three\n/);
    const html = captionPage({ brand: { fonts: [], captions: { font: 'X' } }, groups: [{ from: 0, to: 9, words: [{ text: '<b>Acne</b>,', start: 0, end: 9 }] }], keywords: ['acne'], frames: 60, tail: 0, fps: 25, top: 1180, size: 74 });
    expect(html).not.toContain('<b>');
    expect(html).not.toContain('id="end"');
  });

  it('Premiere: clips, sound and captions line up', () => {
    const { segments, frames } = layOut(lines(), 25);
    const xml = premiereXml({ title: 'A & B', fps: 25, clips: [{ file: 'media/clip 1.mov', frames: 200 }, { file: 'media/clip-2.mov', frames: 90 }], segments, frames, tail: 65, overlay: { file: 'media/captions.mov', frames: 185 }, zoom: { wide: 1.05, tight: 1.12, tight_x: -18, y: 40 } });
    expect(xml).toContain('A &amp; B');
    expect(xml).toContain('<pathurl>media/clip%201.mov</pathurl>');
    expect(xml.match(/<clipitem /g)).toHaveLength(3 * 3 + 1);
    expect(xml.match(/<file id="clip-1"><name>/g)).toHaveLength(1);
    for (const [, s, e, i, o] of xml.matchAll(/<start>(\d+)<\/start><end>(\d+)<\/end><in>(\d+)<\/in><out>(\d+)<\/out>/g)) expect(e - s).toBe(o - i);
    expect(xml).toContain('<value>112</value>');
  });
});

it('reads folder, file and id links from Google Drive', () => {
  const id = '1KqxmKUh2s7kvJCVGIpF5jzJ1YgowExac';
  for (const l of [`https://drive.google.com/drive/folders/${id}?usp=sharing`, `https://drive.google.com/file/d/${id}/view`, `https://drive.google.com/open?id=${id}`, `https://drive.google.com/drive/u/0/folders/${id}`]) expect(driveId(l)).toBe(id);
  expect(driveId('https://example.com')).toBeNull();
});
