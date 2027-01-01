#!/usr/bin/env python3
"""Sound side of the video worker: finds the speech inside the chosen parts, and joins the final sound.

  audio.py segments < job.json   {"wav", "windows": [[s, e]], "fps", "max_gap", "sensitivity"} -> [[first_frame, end_frame], ...] per window
  audio.py mix < job.json        {"wavs": [path], "segments": [[clip, first_frame, end_frame]], "fps", "tail_frames", "out"}

WAVs are 48 kHz 16-bit stereo. Speech detection is the method from Dr. Divya's editing skill (cut_tight.py): a 20 ms
slice counts as speech when its voice band or its hiss band (s, sh, f, t) is clearly above the room's own noise.
Cuts land on whole video frames, so the picture, the sound and the Premiere timeline can never drift apart.
"""
import json, math, sys, wave
import numpy as np

RATE = 48000


def read(path):
    with wave.open(path) as w:
        assert (w.getframerate(), w.getnchannels(), w.getsampwidth()) == (RATE, 2, 2), path
        return np.frombuffer(w.readframes(w.getnframes()), np.int16).reshape(-1, 2)


def segments(job):
    audio = read(job['wav']).astype(np.float32).mean(1) / 32768
    step, hop = 960, 0.02
    count = len(audio) // step
    frames = audio[:count * step].reshape(-1, step) * np.hanning(step).astype(np.float32)
    power = np.abs(np.fft.rfft(frames, axis=1)) ** 2
    freq = np.fft.rfftfreq(step, 1 / RATE)
    db = lambda lo, hi: 10 * np.log10(power[:, (freq >= lo) & (freq <= hi)].sum(1) + 1e-12)
    voice, hiss = db(300, 3400), db(3500, 8000)
    soft = job.get('sensitivity', 0)          # dB more sensitive, used again when a word went missing
    # Digital silence would drag the noise floor down, so it isn't counted as room noise.
    floor = lambda x: np.percentile(x[x > -100] if (x > -100).any() else x, 8)
    active = np.maximum(voice - (floor(voice) + 13 - soft), hiss - (floor(hiss) + 15 - soft)) >= 0
    fps, gap = job['fps'], job.get('max_gap', 0.08)
    out = []
    for start, end in job['windows']:
        lo, hi = int(start / hop), min(int(math.ceil(end / hop)), count)
        on = np.where(active[lo:hi])[0] + lo
        if not len(on):                       # too quiet to detect: keep it all rather than lose a line
            on = np.array([lo, max(hi - 1, lo)])
            runs = [[lo, hi]]
        else:
            runs = [[on[0], on[0] + 1]]
            for i in on[1:]:
                if (i - runs[-1][1]) * hop > gap: runs.append([i, i + 1])
                else: runs[-1][1] = i + 1
        cut = []
        for a, b in runs:
            first = max(int(math.floor((a * hop - 0.015) * fps)), 0)
            last = min(int(math.ceil((b * hop + 0.03) * fps)), int(len(audio) / RATE * fps))
            if last - first < 2: continue
            if cut and first <= cut[-1][1]: cut[-1][1] = max(last, cut[-1][1])
            else: cut.append([first, last])
        out.append(cut)
    return out


def mix(job):
    per = RATE // job['fps']                  # 24, 25 and 30 all divide 48000
    clips = {}
    pieces = []
    fade = np.linspace(0, 1, 288, dtype=np.float32)[:, None]   # 6 ms, so no cut clicks
    for clip, first, last in job['segments']:
        if clip not in clips: clips[clip] = read(job['wavs'][clip])
        part = clips[clip][first * per:last * per].astype(np.float32)
        short = (last - first) * per - len(part)
        if short > 0: part = np.pad(part, ((0, short), (0, 0)))
        part[:288] *= fade
        part[-288:] *= fade[::-1]
        pieces.append(part)
    pieces.append(np.zeros((job.get('tail_frames', 0) * per, 2), np.float32))
    with wave.open(job['out'], 'wb') as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(RATE)
        w.writeframes(np.clip(np.concatenate(pieces), -32768, 32767).astype('<i2').tobytes())
    return {'seconds': sum(len(p) for p in pieces) / RATE}


print(json.dumps({'segments': segments, 'mix': mix}[sys.argv[1]](json.load(sys.stdin))))
