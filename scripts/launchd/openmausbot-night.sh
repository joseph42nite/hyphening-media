#!/bin/bash
# Opens OpenMausBot and Antigravity for the night and quits them in the
# morning, so they aren't using RAM during the working day
# (docs/NIGHT_PIPELINE.md). Antigravity's "Hyphening Blog Covers" job draws
# the blog covers at 03:00 and 06:00 IST, and only runs while the app is open
# (scripts/lib/coverQueue.mjs).
#
# Q, inside OpenMausBot, still starts the Mac connector at 00:55 and stops it
# at 05:30: launchd can't run the connector itself because anything launchd
# starts gets EPERM on the Mac Valhalla vault. Opening an app is fine.
#
#   bash scripts/launchd/openmausbot-night.sh install     install or reinstall the launchd job
#   bash scripts/launchd/openmausbot-night.sh uninstall   remove it
#   bash scripts/launchd/openmausbot-night.sh tick        what launchd runs (safe to run by hand)
#
# tick, by IST time:
#   00:35-05:30  opens each app in the background if it isn't running
#                (00:35 is before Q's 00:45 health check; later ticks reopen
#                one that quit during the night, so Antigravity is open for
#                the 03:00 covers run).
#   07:45-10:30  quits them, after Vesper's 06:30 review and Moneypenny's 07:30
#                brief; on Mondays from 09:15, after Q's 09:00 plugin check.
#                Only an app this job opened or found running at night, and
#                OpenMausBot not while a worker is still running (a later tick
#                retries). An app opened by hand during the day is left alone.
# Log: ~/Library/Logs/openmausbot-night.log
set -uo pipefail

LABEL=com.hyphening.openmausbot-night
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"
LOG="$HOME/Library/Logs/openmausbot-night.log"
MARKS="$HOME/Library/Application Support/hyphening"
# Process names; each lives at /Applications/<name>.app.
APPS=(OpenMausBot Antigravity)
SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"

log() { echo "[$(TZ=Asia/Kolkata date '+%Y-%m-%d %H:%M IST')] $*"; }
running() { pgrep -x "$1" >/dev/null; }
mark() {
  # OpenMausBot keeps its original marker name, so a mark left by the old
  # script before an upgrade is still honoured.
  if [ "$1" = OpenMausBot ]; then echo "$MARKS/openmausbot-night.opened"
  else echo "$MARKS/$(echo "$1" | tr '[:upper:]' '[:lower:]')-night.opened"; fi
}

install() {
  local a
  for a in "${APPS[@]}"; do [ -d "/Applications/$a.app" ] || { echo "/Applications/$a.app not found." >&2; exit 1; }; done
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  mkdir -p "$(dirname "$PLIST")" "$(dirname "$LOG")"
  # Mac clock times, written as IST: the job's slots are IST times.
  local slots="" h m
  for t in 00:35 01:15 02:00 03:00 04:00 05:00 07:45 08:15 08:45 09:15 09:45 10:15; do
    h=$((10#${t%:*})); m=$((10#${t#*:}))
    slots+="    <dict><key>Hour</key><integer>$h</integer><key>Minute</key><integer>$m</integer></dict>"$'\n'
  done
  cat > "$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$SELF</string>
    <string>tick</string>
  </array>
  <!-- IST times; the Mac's clock is IST. A slot missed while asleep runs on wake. -->
  <key>StartCalendarInterval</key>
  <array>
$slots  </array>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF
  plutil -lint "$PLIST" >/dev/null || exit 1
  launchctl bootstrap "$DOMAIN" "$PLIST" || exit 1
  echo "Installed $LABEL. Log: $LOG"
}

open_for_night() {
  local app=$1 mk; mk=$(mark "$1")
  if running "$app"; then
    touch "$mk"
    log "night: $app already running."
  else
    open -g -a "/Applications/$app.app" && touch "$mk" && log "night: opened $app." || log "night: could not open $app."
  fi
}

quit_for_day() {
  local app=$1 mk; mk=$(mark "$1")
  if [ ! -f "$mk" ]; then
    log "morning: $app: nothing to quit (not opened for the night)."
    return
  fi
  if ! running "$app"; then
    rm -f "$mk"; log "morning: $app already closed."
    return
  fi
  if [ "$app" = OpenMausBot ] && pgrep -f 'scripts/[a-z_]*_worker\.mjs|hyphening-ads/scripts/ads_worker\.mjs' >/dev/null; then
    log "morning: a worker is still running; will quit OpenMausBot at the next slot."
    return
  fi
  # SIGTERM quits it cleanly (OpenMausBot's server log ends "exited code=0"),
  # and needs no Automation permission the way an AppleScript quit would.
  pkill -TERM -x "$app"
  for _ in 1 2 3 4 5 6 7 8 9 10; do running "$app" || break; sleep 3; done
  if running "$app"; then log "morning: $app didn't quit; will try again at the next slot."
  else rm -f "$mk"; log "morning: quit $app."; fi
}

tick() {
  local now dow m a
  now=$(TZ=Asia/Kolkata date '+%H %M %u')
  read -r H M dow <<<"$now"
  m=$((10#$H * 60 + 10#$M))

  if [ "$m" -ge 35 ] && [ "$m" -lt 330 ]; then
    mkdir -p "$MARKS"
    for a in "${APPS[@]}"; do open_for_night "$a"; done
    return
  fi

  local quit_from=465                       # 07:45
  [ "$dow" = "1" ] && quit_from=555         # Monday 09:15
  if [ "$m" -ge "$quit_from" ] && [ "$m" -lt 630 ]; then
    for a in "${APPS[@]}"; do quit_for_day "$a"; done
  fi
}

case "${1:-}" in
  install) install ;;
  uninstall) launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null; rm -f "$PLIST"; for a in "${APPS[@]}"; do rm -f "$(mark "$a")"; done; echo "Removed $LABEL." ;;
  tick) tick ;;
  *) echo "usage: $0 install|uninstall|tick" >&2; exit 2 ;;
esac
