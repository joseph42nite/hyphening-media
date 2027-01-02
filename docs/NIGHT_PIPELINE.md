# The night pipeline

What runs overnight, what starts each step, how to tell when it didn't run, and
the plan to stop it depending on OpenMausBot being open. Setting up the Mac is
in [MAC_SETUP.md](MAC_SETUP.md).

## The night, step by step (IST)

| Time | Step | Started by | What happens |
|---|---|---|---|
| 00:30 | Night deploys | Server cron (`src/services/scheduler.js`) | Signals the Mac; `deploy_worker` pushes and deploys every batch 007 pressed **Deploy** on. The server hands out deploys only between 00:30 and 03:00. |
| 00:35 | OpenMausBot and Antigravity open | launchd `com.hyphening.openmausbot-night` | `scripts/launchd/openmausbot-night.sh tick` opens both in the background; ticks at 01:15, 02:00, 03:00, 04:00 and 05:00 reopen one that quit |
| 00:45 | Health check | Q | `scripts/health-check.sh --write` |
| 00:55 | Mac connector on | Q | `scripts/mac_connector.mjs` dials the portal; on connect it runs every worker once (catch-up), then sweeps every 10 minutes |
| 00:55 | Backup to the external drive | Night connector, `backup` worker | `offsite_backup_worker` copies the live database, uploads, blog audio and covers to `Hyphening Backups` on the Mac Valhalla drive, encrypted, checks the copy opens, and keeps 30. Tries again every 10 minutes until 05:30. The Today page warns admins after 2 days without one. The server's `.env` is not included. The key is `~/.config/hyphening/backup.key` on the Mac |
| 01:00 | Night blog drafts | Server cron | `queueBlogRuns` (Blog fleet on Auto), then wakes the blog worker. Leiter reports at 01:05 (`blog-runs.mjs list queued,running`). |
| 01:15 | Night SEO audits | Server cron | `queueNightAudits`: every SEO-on client's cards past their cadence (`dueSkills` in `src/services/seoNight.js`), then wakes the SEO worker. Tanner reports at 01:20 (`seo-runs.mjs status`). |
| 02:00 | Night video | Server cron, only with the `video` switch on Auto (Video Monitor tab) | `queueVideoNight`: the oldest approved script with footage, one a night, then wakes the video worker. See [Videos](#videos) |
| 03:00 | Blog covers drawn | Antigravity's "Hyphening Blog Covers" job | Draws each pending request in `~/.hyphening/covers/requests` (left by the blog worker); the worker attaches them to the drafts on its next pass. Runs again at 06:00. Only runs while Antigravity is open; a draft approved before its cover is drawn keeps its Unsplash photo |
| 03:30 | Night SEO fixes | Server cron | `queueSeoFixes`: one fix batch per client with a site repo, then wakes the fix worker. Boothroyd reports at 03:35 (`seo-runs.mjs status`). |
| 04:00 | Directory and placement checks | Server cron, only with the `site_checks` switch on Auto (Manual tasks tab) | `queueSiteChecks`: up to 40 sites from backlink gap tasks; `site_check_worker` reads each one and suggests keep, skip or unsure. Omkar (the social media manager login) leads the directories from the Directory sign-ups sections in Manual tasks, and an admin decides anything that costs money; directories nobody has moved for 3 days (7 when waiting on the directory) show on Today; with a client's auto-close on, clear-cut skips close by themselves and can be reopened. It never submits a listing or spends money |
| 04:30 | Sign-up forms prepared | Server cron, same `site_checks` switch | `queuePreps`: up to 30 directories in "Ready to sign up"; `signup_prep_worker` opens each sign-up page in Chrome in the background and answers its form from the client's listing details. It can't submit: only page loads are let through. By day a person presses **Fill form**, which needs the Chrome extension in `extensions/form-filler` ([setup](../extensions/form-filler/README.md)). The same worker answers the profile forms behind a directory's sign-in, whose questions the extension read by day (`pageForms.js`), prepares ones already seen for other clients, and looks for missing business details on the client's own website (`listingDrafts.js`) for a person to accept |
| 05:00 | Google checks | Server cron, only with the `google_checks` switch on Auto (Manual tasks → Search Console & analytics; off by default) | `runGoogleChecks` (`src/services/googleChecks.js`): can we read each SEO-on client's Search Console and GA4, which Search Console and GA4 tasks are finished, and whether Google picked up the pages changed by fixes and posts at least 3 days ago. Closes only a task the check covers completely, and it can be reopened. Plain API calls; the Mac isn't needed. The 03:30 sort decides which check covers a task |
| 05:30 | Mac connector off | Q | `pkill -f scripts/mac_connector.mjs`; a worker already running finishes its pass |
| 06:30 | Review night drafts | Vesper | |
| 07:30 | Start-of-day brief | Moneypenny | |
| 07:45 | OpenMausBot and Antigravity quit | launchd `com.hyphening.openmausbot-night` | Mondays 09:15, after Q's plugin check. OpenMausBot is skipped while a worker is running (retries every 30 min until 10:15). Each app quits only if the job opened it or found it open at night |

Day: OpenMausBot is closed from 07:45 to save RAM, so Q's 10:55 health check
runs only if you open it by hand. The connector still runs 11:00–18:00: launchd's
`com.hyphening.mac-connector-day` (`scripts/launchd/connector-day.sh`) starts a
day copy that runs only the workers that don't need the vault (SEO audits, ads,
Reel Lab, growth, plugins, site checks, sign-up forms) and exits by itself outside those hours. Blog drafts,
SEO fixes, deploys and outreach pressed by day wait for the night. Plugin
review Mondays 09:00 (Q), outreach prospects Sundays 02:00 (Boothroyd). Every routine's exact prompt
is in `~/agent-setup/openmausbot/routines/`.

**The connector runs 00:55–05:30 (Q, every worker) and 11:00–18:00 (launchd's day copy, vault-free workers only).** Only one runs at a time: the server keeps one connection, and both starters check for a running connector first.
The 00:30 deploy signal goes to nobody; the deploy starts at about 00:55 from
the connector's catch-up pass, still inside the 00:30–03:00 deploy window. The
connector also refuses to start workers outside those hours itself
(`WINDOWS_IST` in `scripts/mac_connector.mjs`), so one started by hand at
night doesn't run work early.

## Videos

Video Monitor (`/dashboard?page=videos`) turns an approved script and its raw footage into a finished reel.

0. Nothing is cut until someone presses **Cut tonight** (or the `video` switch is on Auto). Cutting runs only at night, 00:55–05:30;
   every video pressed is cut, one after another. Exports of approved videos also run by day.
1. Someone adds a Google Drive link (or presses **It is on the Mac** and puts the clips in `~/Projects/hyphening-videos/<number>-<title>/footage`).
   Drive must be shared with the service account the page names, or open to anyone with the link.
2. `scripts/video_worker.mjs` listens with TinyASR, matches the best take of each script line, cuts pauses, restarts and
   anything not in the script, adds captions in the client's font and the end card, and sends a small preview and one picture per line.
   Captions show what was said, even where it differs from the script; the script only corrects spelling. Differences are listed for the check.
   The full-size video stays on the Mac until it is approved. Footage must arrive in full colour: nothing is graded.
3. An admin approves it or asks for changes in plain words. Approval deletes the preview and pictures from the website.
   The finished video stays on the Mac.
4. The worker then saves the final MP4 and a Premiere Pro package (zip: timeline XML, trimmed clips, caption layer, sound, SRT)
   in Google Drive, `Hyphening Reels/<client>/<title>/`, and the page links to them. The editor needs no access to the Mac or
   to Claude. Full-size video never touches the server.

The worker opens Google Drive on the Mac when it needs it and closes it when it is done.

Once, on the Mac: Google Drive for desktop, signed in, with a `Hyphening Reels` folder in My Drive, shared with the editor and
(as Viewer) with the service account, which finds the links. Until then a cut still works, and its card says what is missing.

A client needs a brand look once: a folder in `video-brands/` (`brand.json`, logo, fonts), then **Brand look** on the page.
The Mac needs ffmpeg, TinyASR, numpy for `/usr/bin/python3`, Node 22+ in nvm and the Xcode command line tools (face check).

## When it doesn't run

The server queues the night's work itself (00:30 deploys, 01:00 blog, 01:15
audits, 03:30 fixes, 04:00 site checks; `NIGHT_JOBS` in `src/services/scheduler.js`). The work
only *runs* while the Mac connector is on, and Q starts that at 00:55. If
OpenMausBot isn't running, the work is queued but waits: nothing runs that
night and the bots post no reports. It all runs when the connector next comes
on (deploys only inside 00:30–03:00).

How to tell:

- SEO Monitor: a red "Nothing ran last night" banner (from 24 Nov 2026).
- SEO Monitor: "no SEO skills ran last night", a deploy still "queued for
  tonight" the next morning, and the plugins line saying the Mac last reported
  hours ago.
- `pgrep -x OpenMausBot` prints nothing.
- `~/Library/Logs/openmausbot/server.log` ends in `exited`, with no
  `[Scheduled routine ...]` lines since.

- `~/Library/Logs/openmausbot-night.log` has no "night:" line for that night
  (the Mac was asleep, or the job isn't installed: `launchctl print
  gui/$(id -u)/com.hyphening.openmausbot-night`).

Fix: everything waiting runs the next night. SEO audits, ads, Reel Lab and
growth also run the same day from 11:00 on the day connector; for fixes and
drafts the same day, open OpenMausBot before 11:00 and Q starts a full connector. A
deploy can't be pushed during the day; it goes out the next night.

26 Nov 2026: OpenMausBot quit at 17:09 and nothing reopened it, so the connector
missed the nights of 28 and 29 Nov. That is why the night job was added (29 Nov).

6-7 Dec 2026: OpenMausBot was open all night but its Claude sign-in had expired
(`Failed to authenticate: OAuth session expired`), so every bot turn failed in
seconds (`failed: unknown` in `server.log`) and Q never started the connector.
Since then the night job (`scripts/launchd/openmausbot-night.sh`) checks from
01:15 IST: if no connector is running it works out why (OpenMausBot closed, its
Claude sign-in expired, or bots failing otherwise, using one tiny test prompt
through `~/.openmausbot/tools/npm/bin/claude`) and posts it with the sign-in's
expiry date to `POST /api/mac-connector/night-check` (`MAC_CONNECTOR_SECRET` as
`x-connector-secret`; table `mac_night_checks`, migration 129). The red banner
names the cause, and a yellow one warns 3 days before the sign-in expires. To
sign in again: `~/.openmausbot/tools/npm/bin/claude /login`. No banner cause
means the Mac never ran the check, usually because it was asleep.


## Plan: the night runs without OpenMausBot

**In progress.** OpenMausBot is ~1.2 GB of RAM and a
single point of failure. None of the night steps need a bot: each is one shell
command or one webhook call. The bots can keep their reporting (posting
results to rooms) without being the thing that starts the work.

1. **Done: the server starts its own night queues.** `NIGHT_JOBS` in
   `src/services/scheduler.js` runs the bots' own webhook handlers
   (`handleQueueBlogRuns`, `handleQueueSeoNight`, `handleQueueSeoFixes`) at
   01:00, 01:15 and 03:30 IST on the first PM2 process, marked `by: 'server'`
   (SEO runs show `night:server`). Fleet switches, budget caps and in-flight
   checks are unchanged, and a second start the same night adds nothing, so a
   bot still on `start` is harmless. The webhooks stay for manual starts.
   Deployed 23 Nov 2026. The same day the three routines became report-only
   ("Report night blog drafts" 01:05, "Report night SEO audits" 01:20,
   "Report night SEO fixes" 03:35): Leiter runs `blog-runs.mjs list
   queued,running 1`, Tanner and Boothroyd run `seo-runs.mjs status`. They
   were edited in `~/.openmausbot/routines.json` with OpenMausBot quit (the
   running app rewrites that file); backup `routines.json.bak-20261123-night-report`.
2. **Tried and rolled back (23 Nov 2026): launchd keeps the connector
   running.** `scripts/launchd/install-mac-connector.sh` installed
   `com.hyphening.mac-connector` (KeepAlive, connected all day, workers only
   inside the windows; `ProcessType Standard`, since `Background` throttles
   every worker). It ran for about an hour, then was removed: **anything
   launchd starts gets EPERM on the external Mac Valhalla drive** (macOS
   privacy protection; tested with a one-off launchd job reading and writing
   the vault). The workers need the vault: the health check (it exits 1, which
   the workers don't treat as BLOCKED, so they'd run ungated), blog narration's
   audio queue, the healthcare compliance note and the night report. Processes
   OpenMausBot starts have access, so Q's four connector routines are back on
   (backup `routines.json.bak-20261123-q-back`). To retry: give the pinned
   `node` Full Disk Access (System Settings > Privacy & Security, redo after
   each Node upgrade; it covers every Node script), rerun the vault test, then
   install and disable Q's routines.
   **30 Nov 2026: the day half is back without Full Disk Access.** A launchd
   test reached the repo, `.env`, the IG skills, python, ffmpeg and the
   `claude` login; only the vault failed. So the day job runs just the workers
   that never touch the vault (`MAC_CONNECTOR_KINDS=seo,ads,ig,growth,plugins,quotes`,
   `MAC_CONNECTOR_HOURS=11:00-18:00`); plugin updates' night-report line is
   skipped by day (non-fatal).
3. **Dropped: launchd health checks.** The check that gates the night is the
   one the blog and fix workers run themselves before each run; Q's 00:45 and
   10:55 routines only post the result to rooms, which needs Q anyway. Same
   vault-drive problem as step 2.
4. **Done (dashboard only, no Telegram).** Every connector connection is
   recorded in `mac_connector_sessions` (migration 124), and its
   `last_seen_at` moves on each 20 s heartbeat. The table works across the PM2
   cluster, where the socket lives in only one process. `lastNightConnection()`
   in `src/services/macConnector.js` checks whether the Mac was connected at any
   point in the last finished 00:30–03:00 IST window. If it wasn't, the SEO
   Monitor shows a red "Nothing ran last night" banner above the totals. The
   banner stays off until the table has a session from before that night, so
   it doesn't fire on the first night after the deploy.
5. **Not reached: OpenMausBot is still needed at night**, to start the
   connector. What changed: the server queues the night work itself, the bots
   only report, and the dashboard says when nothing ran.

Where it ended: 1 and 4 are done, 2 was rolled back, 3 was dropped.

Known limit: the server's 00:30 deploy signal (`pushRunSignal`) only reaches
the connector if its socket is in the same PM2 process as the scheduler. That
doesn't matter: the 00:55 catch-up pass and the 10-minute sweeps start the
deploy worker anyway.
Update this doc and `~/agent-setup/openmausbot/routines` as each step lands.
