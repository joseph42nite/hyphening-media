#!/usr/bin/env bash
# Zero-token health check, run before any blog or SEO work and by Q's routines
# (00:45 and 10:55 IST). Builds on client-status.sh: same read-only login and
# GET /api/status/clients, plus
#   - what changed since the last run (new / deleted / deactivated clients,
#     flags switched, GSC/GA4 changed), kept in a state file between runs;
#   - per-client readiness for every client with a flag on (GSC, client note,
#     repo on this Mac, deploy manifest);
#   - the Mac itself (portal, vault drive, Claude CLI, plugins, disk, connector).
# Credentials are never printed.
#
#   scripts/health-check.sh            print the summary
#   scripts/health-check.sh --write    also write the three vault notes
#
# Exit code: 0 = OK or warnings only, 2 = BLOCKED (callers must stop), 1 = the
# script itself failed. Rules for readers: Vault SOPs/Health check.md.
#
# Env overrides (for testing): BASE_URL, VAULT_DIR, NOTES_DIR, CLIENTS_DIR,
# STATE_FILE.
set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
BASE_URL="${BASE_URL:-https://hypheningmedia.com}"
VAULT_DIR="${VAULT_DIR:-/Volumes/Mac Valhalla/Vault}"
NOTES_DIR="${NOTES_DIR:-$VAULT_DIR/Companies/Hyphening/Docs}"
CLIENTS_DIR="${CLIENTS_DIR:-$VAULT_DIR/Companies/Hyphening/Clients}"
STATE_FILE="${STATE_FILE:-$HOME/.hyphening/health-state.json}"

JAR="$(mktemp)"; OUT="$(mktemp)"; trap 'rm -f "$JAR" "$OUT"' EXIT

# Portal pull. A failure here is reported as BLOCKED, not a script error, so
# the health note still gets written and says why.
FETCH_ERROR=""
if [ ! -f "$REPO/.env" ]; then
  FETCH_ERROR="no .env in $REPO"
else
  set -a; . "$REPO/.env"; set +a
  if [ -z "${Q_READONLY_EMAIL:-}" ] || [ -z "${Q_READONLY_PASSWORD:-}" ]; then
    FETCH_ERROR="Q_READONLY_EMAIL / Q_READONLY_PASSWORD missing in .env"
  # Body goes in on stdin so the password never appears in the process list.
  elif ! python3 -c 'import json,os;print(json.dumps({"email":os.environ["Q_READONLY_EMAIL"],"password":os.environ["Q_READONLY_PASSWORD"]}))' \
      | curl -sf --max-time 20 -c "$JAR" -H 'Content-Type: application/json' -d @- \
      "$BASE_URL/api/auth/login" >/dev/null; then
    FETCH_ERROR="login failed at $BASE_URL"
  elif ! curl -sf --max-time 20 -b "$JAR" "$BASE_URL/api/status/clients" >"$OUT"; then
    FETCH_ERROR="GET /api/status/clients failed at $BASE_URL"
  fi
fi
unset Q_READONLY_EMAIL Q_READONLY_PASSWORD

CONNECTOR_UP=0; pgrep -f scripts/mac_connector.mjs >/dev/null 2>&1 && CONNECTOR_UP=1
CLAUDE_BIN="$(command -v claude || true)"
DOCKER_UP=0; docker info >/dev/null 2>&1 && DOCKER_UP=1

python3 -I - "$OUT" "$BASE_URL" "${1:-}" "$FETCH_ERROR" "$VAULT_DIR" "$NOTES_DIR" \
  "$CLIENTS_DIR" "$STATE_FILE" "$CONNECTOR_UP" "$CLAUDE_BIN" "$DOCKER_UP" "$JAR" <<'PY'
import json, os, re, shutil, subprocess, sys
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

(out, base, mode, fetch_error, vault, notes_dir, clients_dir, state_file,
 connector_up, claude_bin, docker_up, jar) = sys.argv[1:13]
write = mode == "--write"
now = datetime.now(timezone.utc)
now_iso = now.strftime("%Y-%m-%dT%H:%M:%SZ")
ist = now.astimezone(ZoneInfo("Asia/Kolkata"))
HOME = os.path.expanduser("~")

OK, WARN, BLOCKED = "OK", "WARN", "BLOCKED"
system = []  # (level, check, detail)

# ---- system ---------------------------------------------------------------
data = None
if fetch_error:
    system.append((BLOCKED, "Portal", fetch_error))
else:
    try:
        data = json.load(open(out))
        system.append((OK, "Portal", f"{base}/api/status/clients, {len(data['clients'])} clients"))
    except Exception as e:
        system.append((BLOCKED, "Portal", f"unreadable response: {e}"))

vault_ok = os.path.isdir(vault) and os.access(vault, os.W_OK)
system.append((OK if vault_ok else BLOCKED, "Vault drive", vault if vault_ok else f"{vault} not mounted or not writable"))

system.append((OK, "Claude CLI", claude_bin) if claude_bin else (BLOCKED, "Claude CLI", "`claude` not on PATH; night workers can't run"))

# The version Claude Code runs (installed_plugins.json), not whichever folder
# exists: on 2026-11-21 the cache held claude-seo 2.5.0 while 2.4.2 ran.
plugin_ids = {
    "claude-seo plugin": "claude-seo@agricidaniel-claude-seo",
    "claude-blog plugin": "claude-blog@agricidaniel-blog",
    "claude-ads plugin": "claude-ads@ai-marketing-hub-claude-ads",
}
try:
    installed = json.load(open(f"{HOME}/.claude/plugins/installed_plugins.json")).get("plugins", {})
except Exception:
    installed = {}
seo_version = None
for name, pid in plugin_ids.items():
    entry = next(iter(installed.get(pid) or []), None)
    if entry and os.path.isdir(entry.get("installPath", "")):
        system.append((OK, name, entry.get("version") or "installed"))
        if pid.startswith("claude-seo@"):
            seo_version = entry.get("version")
    else:
        system.append((WARN, name, "not installed in Claude Code"))

# The claude-seo Python runtime is built for one version. Built for another,
# every tool says "runtime is not ready" and SEO cards run shallow.
try:
    rt = json.load(open(f"{HOME}/.claude/plugins/data/claude-seo-agricidaniel-claude-seo/runtime-state.json"))
    built = rt.get("plugin_version")
    if seo_version and built != seo_version:
        system.append((WARN, "claude-seo runtime", f"built for {built}, but {seo_version} runs: SEO cards run without their tools. Press Update & test in the SEO Monitor, or rerun /seo setup"))
    elif seo_version:
        system.append((OK, "claude-seo runtime", f"ready for {built}"))
except Exception:
    if seo_version:
        system.append((WARN, "claude-seo runtime", "never set up: SEO cards run without their tools"))

# Matching versions are not enough: the launcher must also find the Python the
# runtime was built with. Inside a skill run it only has Claude Code's own
# environment, and without CLAUDE_SEO_PYTHON it finds /usr/bin/python3 (3.9)
# and refuses. Run it the way a skill does: only the setting from
# ~/.claude/settings.json, not this shell's.
seo_root = next(iter(installed.get("claude-seo@agricidaniel-claude-seo") or []), {}).get("installPath")
if seo_root and os.path.isfile(f"{seo_root}/scripts/claude-seo"):
    try:
        claude_env = json.load(open(f"{HOME}/.claude/settings.json")).get("env") or {}
    except Exception:
        claude_env = {}
    # A skill's Bash calls get no CLAUDE_PLUGIN_DATA, so the launcher uses
    # CLAUDE_SEO_DATA_DIR or else ~/Library/Application Support/claude-seo,
    # which no update rebuilds (2026-11-22: 2.6.2 failed its smoke check so).
    env = {k: v for k, v in os.environ.items() if k not in ("CLAUDE_SEO_PYTHON", "CLAUDE_SEO_DATA_DIR", "CLAUDE_PLUGIN_DATA")}
    env["CLAUDE_PLUGIN_ROOT"] = seo_root
    for k in ("CLAUDE_SEO_PYTHON", "CLAUDE_SEO_DATA_DIR"):
        if claude_env.get(k):
            env[k] = claude_env[k]
    seo_data = f"{HOME}/.claude/plugins/data/claude-seo-agricidaniel-claude-seo"
    if os.path.realpath(claude_env.get("CLAUDE_SEO_DATA_DIR") or "") != os.path.realpath(seo_data):
        system.append((WARN, "claude-seo runtime folder", f"skill runs do not use the runtime updates rebuild. Set CLAUDE_SEO_DATA_DIR={seo_data} in ~/.claude/settings.json env"))
    try:
        probe = subprocess.run([f"{seo_root}/scripts/claude-seo", "run", "drift_history.py", "https://example.com/"],
                               env=env, cwd="/tmp", capture_output=True, text=True, timeout=120)
        if probe.returncode == 0:
            system.append((OK, "claude-seo tools", "start in a skill run"))
        else:
            why = (probe.stderr or probe.stdout).strip().splitlines()[-1:] or ["no output"]
            system.append((WARN, "claude-seo tools", f"refuse to start in a skill run: {why[0][:160].rstrip('.')}. Check CLAUDE_SEO_PYTHON and CLAUDE_SEO_DATA_DIR in ~/.claude/settings.json env"))
    except Exception as e:
        system.append((WARN, "claude-seo tools", f"could not check: {e}"))

if os.path.isdir(vault):
    free_gb = shutil.disk_usage(vault).free / 1e9
    lvl = BLOCKED if free_gb < 2 else WARN if free_gb < 10 else OK
    system.append((lvl, "Disk (Mac Valhalla)", f"{free_gb:.0f} GB free"))

# Two connectors. Night: launchd's com.hyphening.openmausbot-night opens
# OpenMausBot at 00:35 and quits it at 07:45, and Q runs the connector
# 00:55-05:30 IST inside it; the 00:45 check is the one that catches a missing
# job. Day: launchd's com.hyphening.mac-connector-day runs a copy 11:00-18:00
# for the workers that don't need the vault (scripts/launchd/connector-day.sh).
minutes = ist.hour * 60 + ist.minute
in_night = 55 <= minutes < 330
in_day = 660 <= minutes < 1080
def job_loaded(label):
    return subprocess.run(["launchctl", "print", f"gui/{os.getuid()}/{label}"], capture_output=True).returncode == 0
if job_loaded("com.hyphening.openmausbot-night"):
    system.append((OK, "OpenMausBot night job", "opens it at 00:35, quits it at 07:45 (Mon 09:15) IST"))
else:
    system.append((WARN, "OpenMausBot night job", "not installed: nothing opens OpenMausBot at night. Run bash scripts/launchd/openmausbot-night.sh install"))
if job_loaded("com.hyphening.mac-connector-day"):
    system.append((OK, "Day connector job", "runs the connector 11:00-18:00 IST (SEO, ads, Reel Lab, growth, plugins)"))
else:
    system.append((WARN, "Day connector job", "not installed: daytime clicks wait for the night. Run bash scripts/launchd/connector-day.sh install"))
if connector_up == "1":
    system.append((OK, "Mac connector", "running"))
elif in_night:
    system.append((WARN, "Mac connector", "not running inside its night window (00:55-05:30 IST): night fixes, blog drafts and deploys wait"))
elif in_day:
    system.append((WARN, "Mac connector", "not running inside the day window (11:00-18:00 IST): see ~/Library/Logs/mac-connector-day.log"))
else:
    system.append((OK, "Mac connector", "off between windows (night 00:55, day 11:00 IST)"))
system.append((OK, "Docker", "running" if docker_up == "1" else "not running (Kokoro starts it when audio renders)"))

# ---- client notes: client_id -> {repo, note} --------------------------------
notes = {}
if os.path.isdir(clients_dir):
    for f in sorted(os.listdir(clients_dir)):
        if not f.endswith(".md"):
            continue
        text = open(os.path.join(clients_dir, f), encoding="utf-8").read()
        fm = re.match(r"^---\n(.*?)\n---", text, re.S)
        meta = dict(re.findall(r"^(\w+):\s*\"?([^\"\n]*)\"?\s*$", fm.group(1), re.M)) if fm else {}
        if meta.get("client_id", "").isdigit():
            notes[int(meta["client_id"])] = {"note": f[:-3], "repo": meta.get("repo", "").strip()}

def manifest_check(repo):
    path = os.path.join(repo, "hyphening.deploy.json")
    if not os.path.exists(path):
        return WARN, "no deploy manifest: audits and drafts only"
    try:
        m = json.load(open(path))
    except Exception as e:
        return WARN, f"deploy manifest is not valid JSON ({e})"
    missing = [k for k in ("client_id", "branch", "deploy", "health_check") if k not in m]
    if missing:
        return WARN, f"deploy manifest missing {', '.join(missing)}"
    if m.get("deploy", {}).get("type") not in ("git_push", "ssh_pull_build", "ssh_rsync_static", "ssh_upload_files", "cms_api", "handoff"):
        return WARN, "deploy manifest has an unknown deploy.type"
    return OK, f"deploy manifest OK ({m['deploy']['type']})"

def portal_get(path):
    """GET a read-only portal endpoint with the session from the login above.
    None when the portal doesn't serve it (not deployed yet) or the call fails."""
    try:
        r = subprocess.run(["curl", "-sf", "--max-time", "20", "-b", jar, f"{base}{path}"],
                           capture_output=True, text=True)
        return json.loads(r.stdout) if r.returncode == 0 else None
    except Exception:
        return None

blog_config = lambda cid: portal_get(f"/api/clients/{cid}/blog-config")

# ---- clients and readiness --------------------------------------------------
clients = {c["id"]: c for c in data["clients"]} if data else {}
readiness = []  # (client, level, [details])
for cid, c in clients.items():
    flags = [k for k in ("blog", "seo", "ads") if c[f"{k}_enabled"]]
    if not flags:
        continue
    lines, level = [], OK
    def add(lvl, msg):
        global level
        lines.append(msg)
        if lvl == WARN:
            level = WARN
    if not c["is_active"]:
        add(WARN, "flags on but client is inactive: no work runs")
    if "seo" in flags or "ads" in flags:
        add(OK, f"GSC {c['gsc_property']}") if c["gsc_property"] else add(WARN, "no GSC property: SEO runs without Search Console data")
    cfg = blog_config(cid)
    if cfg is None:
        add(OK, "blog-config not available from the portal yet")
    else:
        pipe = cfg["pipeline"]
        if "blog" in flags:
            add(OK, "brand form filled") if cfg["onboarding"]["filled"] else add(WARN, "brand & voice form not filled in")
            add(OK, f"publishes via {pipe['blog_publish_target']}, bar {pipe['quality_bar']}")
            if pipe["blog_posts_per_month"] == 0:
                add(WARN, "posts per month is 0: the night schedule will skip it")
            if pipe["blog_publish_target"] == "cms_api" and not cfg["publish_credential"]["set"]:
                add(WARN, "publishes to its CMS but no publishing key is saved")
    info = notes.get(cid)
    if cfg and cfg["pipeline"].get("repo_path"):
        info = {**(info or {"note": None}), "repo": cfg["pipeline"]["repo_path"]}
    if not info or not info.get("note"):
        add(WARN, "no client note in Clients/: onboarding not done")
    else:
        add(OK, f"client note [[Companies/Hyphening/Clients/{info['note']}]]")
    if info:
        repo = info["repo"]
        if not repo:
            add(OK, "no repo on this Mac (handoff / CMS only)")
        elif not os.path.isdir(repo):
            add(WARN, f"repo {repo} not found on this Mac")
        else:
            lvl, msg = manifest_check(repo)
            add(lvl, f"repo {repo}; {msg}")
    readiness.append((c, level, lines, flags))

# ---- changes since last run -------------------------------------------------
FIELDS = ("name", "is_active", "blog_enabled", "blog_audio_enabled", "seo_enabled", "ads_enabled", "gsc_property", "ga4_property_id")
FLAG_LABEL = {"blog_audio_enabled": "blog audio"}
prev, first_run = {}, False
try:
    prev = {int(k): v for k, v in json.load(open(state_file))["clients"].items()}
except FileNotFoundError:
    first_run = True
except Exception:
    first_run = True
changes = []
if data and not first_run:
    for cid in sorted(set(clients) - set(prev)):
        changes.append(f"NEW client {cid} {clients[cid]['name']}: onboarding not started")
    for cid in sorted(set(prev) - set(clients)):
        changes.append(f"DELETED client {cid} {prev[cid]['name']}: archive its room")
    for cid in sorted(set(clients) & set(prev)):
        a, b = prev[cid], clients[cid]
        for f in FIELDS:
            if f not in a:  # a field newer than the saved state: nothing to compare yet
                continue
            if a.get(f) != b.get(f):
                if f == "is_active":
                    changes.append(f"client {cid} {b['name']}: {'reactivated' if b[f] else 'DEACTIVATED: archive its room'}")
                elif f.endswith("_enabled"):
                    changes.append(f"client {cid} {b['name']}: {FLAG_LABEL.get(f, f.split('_')[0])} switched {'ON' if b[f] else 'off'}")
                else:
                    changes.append(f"client {cid} {b['name']}: {f} {a.get(f) or 'unknown'} -> {b.get(f) or 'unknown'}")

# ---- night blog pipeline ----------------------------------------------------
blog = portal_get("/api/blog-runs/summary") if data else None
blog_line = None
if blog:
    blog_line = (f"Blog fleet {blog['automation']}: {blog['ready']} ready to approve, "
                 f"{blog['client_review']} with clients, {blog['failed_last_24h']} failed in the last 24h, "
                 f"{blog['running']} queued/running, {blog['approved_unpublished']} approved but not published")
    system.append((WARN if blog["failed_last_24h"] else OK, "Night blog", blog_line))

overall = BLOCKED if any(l == BLOCKED for l, *_ in system) else \
          WARN if any(l == WARN for l, *_ in system) or any(r[1] == WARN for r in readiness) else OK

# ---- print ------------------------------------------------------------------
print(f"health: {overall}  generated_at: {now_iso}  ({ist:%Y-%m-%d %H:%M} IST)")
for l, n, d in system:
    print(f"  [{l}] {n}: {d}")
for c, l, lines, flags in readiness:
    print(f"  [{l}] client {c['id']} {c['name']} ({'/'.join(flags)}): " + "; ".join(lines))
if first_run and data:
    print("  changes: first run, baseline saved")
for ch in changes:
    print(f"  change: {ch}")
if data and not changes and not first_run:
    print("  changes: none")

# ---- write notes and state --------------------------------------------------
if write and vault_ok and os.path.isdir(notes_dir):
    LINK = "[[Companies/Hyphening/SOPs/Health check]]"
    changes_md = ("- Unknown: the client list couldn't be read (see System)." if not data else
                  "- First run: baseline saved, no comparison yet." if first_run else
                  "\n".join(f"- {c}" for c in changes) if changes else "- None.")
    if data:
        onoff = lambda v: "ON" if v else "off"
        rows = [("id", "name", "active", "blog", "seo", "ads", "gsc_property", "ga4_property_id")]
        for c in data["clients"]:
            rows.append((str(c["id"]), c["name"], "yes" if c["is_active"] else "no",
                         onoff(c["blog_enabled"]), onoff(c["seo_enabled"]), onoff(c["ads_enabled"]),
                         c["gsc_property"] or "unknown", c["ga4_property_id"] or "unknown"))
        w = [max(len(r[i]) for r in rows) for i in range(len(rows[0]))]
        line = lambda r: "| " + " | ".join(r[i].ljust(w[i]) for i in range(len(r))) + " |"
        table = "\n".join([line(rows[0]), "|" + "|".join("-" * (x + 2) for x in w) + "|"] + [line(r) for r in rows[1:]])
        open(os.path.join(notes_dir, "Hyphening - Client Status.md"), "w").write(f"""---
type: status-snapshot
company: "Hyphening"
generated_at: {data['generated_at']}
source: {base}/api/status/clients
---
# Hyphening: client status snapshot

**generated_at: {data['generated_at']}** (auto-generated by `scripts/health-check.sh --write`; do not hand-edit). Rules: [[Companies/Hyphening/Docs/Hyphening - Client Status Protocol]] · {LINK}.

## Changes since last check
{changes_md}

{table}
""")
        log = os.path.join(notes_dir, "Hyphening - Client Changes.md")
        if not os.path.exists(log):
            open(log, "w").write("---\ntype: change-log\ncompany: \"Hyphening\"\n---\n"
                                 "# Hyphening: client changes\n\nAppended by `scripts/health-check.sh --write`, newest at the bottom. "
                                 f"Do not hand-edit. Rules: {LINK}.\n\n")
        if changes:
            with open(log, "a") as fh:
                for c in changes:
                    fh.write(f"- {now_iso} · {c}\n")

    sys_md = "\n".join(f"| {l} | {n} | {d} |" for l, n, d in system)
    rd_md = "\n".join(f"| {l} | {c['id']} {c['name']} | {'/'.join(flags)} | {'; '.join(lines)} |"
                      for c, l, lines, flags in readiness) or "| — | no client has a flag on | | |"
    open(os.path.join(notes_dir, "Hyphening - Health Check.md"), "w").write(f"""---
type: health-check
company: "Hyphening"
generated_at: {now_iso}
overall: {overall}
---
# Hyphening: health check — {overall}

**generated_at: {now_iso}** ({ist:%Y-%m-%d %H:%M} IST). Auto-generated by `scripts/health-check.sh --write`; do not hand-edit. Rules: {LINK}. Stop all blog and SEO work if this says BLOCKED or is older than 24 hours.

## Changes since last check
{changes_md}

## Clients with a flag on
| Status | Client | Flags | Readiness |
|---|---|---|---|
{rd_md}

## System
| Status | Check | Detail |
|---|---|---|
{sys_md}

Full client list: [[Companies/Hyphening/Docs/Hyphening - Client Status]] · history: [[Companies/Hyphening/Docs/Hyphening - Client Changes]].
""")
    print("wrote notes in", notes_dir)

# Only a --write run moves the baseline, so a quick look never swallows a
# change before the notes have reported it.
if data and write:
    os.makedirs(os.path.dirname(state_file), exist_ok=True)
    json.dump({"saved_at": now_iso, "clients": {str(k): {f: v[f] for f in FIELDS if f in v} for k, v in clients.items()}},
              open(state_file, "w"), indent=1)

sys.exit(2 if overall == BLOCKED else 0)
PY
