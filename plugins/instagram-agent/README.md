# Instagram agent skills (vendored)

A fixed copy of [Jakeschincariol/instagram-agent-skill](https://github.com/Jakeschincariol/instagram-agent-skill),
MIT (see `LICENSE`), taken at commit `d03c56bb598be770c60b201f94237e5d1a4268a6`
(13 September 2026). Copied rather than installed so an upstream change can't
alter what the Reel Lab writes without someone reading the diff first.

`ig-dm` is left out on purpose: automated DMs break Instagram's terms and the
clinics don't run creator-style DM funnels.

## What uses it

| Skill | Used by |
| --- | --- |
| `ig-reel` (+ `hooks.json`, `hookscore.py`, `beats.py`) | Reel Lab: Script Tracker, "From viral reel" and "Improve hooks" |
| `ig-caption` (`caption.py`) | Reel Lab caption and its checks |
| `ig-human` (`humanize.py`, `detect.py`, `slop.json`) | Reel Lab: every hook, script line and caption is cleaned and scored |
| `ig-plan`, `ig-story`, `ig-carousel` | planned: "Plan shoot & calendar" |
| `ig-profile` | planned: profile score in onboarding |
| `ig-comment` | planned: comment queue (staff post by hand) |
| `ig-audit`, `ig-viral` (`swipe.py`) | planned: learning loop from the content tracker |
| `ig-repurpose`, `ig-reply` | later |

The worker is `scripts/ig_worker.mjs`; the server side is `src/services/reelLab.js`.

## Our additions

- `healthcare.json`: hook formulas the Reel Lab never uses for a client on the
  healthcare compliance profile, and the rules every healthcare script follows.
  Edit it here; the upstream files are left as they came.

The Python tools need only Python 3 (standard library, no network). The
worker uses `IG_PYTHON` or `python3`.

## Updating

`UPSTREAM.json` pins the upstream commit this copy was taken at. Upstream tags
no releases, so it is tracked by commit:

1. The Mac's plugin update worker reports this commit and upstream's newest
   one every hour. A difference shows in Script Tracker (admins) and in the
   morning brief.
2. Q's Monday plugin review reads the diff (these files are prompts the worker
   follows, so a change is a behaviour change) and reports a verdict for that
   exact commit.
3. Update & test in Script Tracker, once Q has reviewed it: the Mac re-copies
   upstream on a local `ig-skills/<sha>-<id>` branch (skills/, templates/ and
   LICENSE; ig-dm left out; this README, `healthcare.json` and `UPSTREAM.json`
   kept), checks the skills and tools the Reel Lab uses are still there, and
   runs the Reel Lab tests. The live copy is never touched and nothing is
   pushed: read the branch, then push and merge it yourself.

By hand it is the same: re-copy, update `UPSTREAM.json` and the commit above,
and run `npx vitest run src/tests/reel_lab*.test.js`.
