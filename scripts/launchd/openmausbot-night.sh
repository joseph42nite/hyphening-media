#!/bin/bash
# Opens OpenMausBot for the night and quits it in the morning, so it isn't
# using ~1.2 GB of RAM during the working day (docs/NIGHT_PIPELINE.md).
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
#   00:35-05:30  opens OpenMausBot in the background if it isn't running
#                (00:35 is before Q's 00:45 health check; later ticks reopen it
#                if it quit during the night).
#   07:45-10:30  quits it, after Vesper's 06:30 review and Moneypenny's 07:30
#                brief; on Mondays from 09:15, after Q's 09:00 plugin check.
#                Only if this job opened it or found it running at night, and
#                not while a worker is still running (a later tick retries).
#                OpenMausBot opened by hand during the day is left alone.
# Log: ~/Library/Logs/openmausbot-night.log
set -uo pipefail

LABEL=com.hyphening.openmausbot-night
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"
APP=/Applications/OpenMausBot.app
LOG="$HOME/Library/Logs/openmausbot-night.log"
MARK="$HOME/Library/Application Support/hyphening/openmausbot-night.opened"
SELF="$(cd "$(dirname "$0")" && pwd)/$(basename "$0")"

log() { echo "[$(TZ=Asia/Kolkata date '+%Y-%m-%d %H:%M IST')] $*"; }
running() { pgrep -x OpenMausBot >/dev/null; }

install() {
  [ -d "$APP" ] || { echo "$APP not found." >&2; exit 1; }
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

tick() {
  local now dow m
  now=$(TZ=Asia/Kolkata date '+%H %M %u')
  read -r H M dow <<<"$now"
  m=$((10#$H * 60 + 10#$M))

  if [ "$m" -ge 35 ] && [ "$m" -lt 330 ]; then
    mkdir -p "$(dirname "$MARK")"
    if running; then
      touch "$MARK"
      log "night: OpenMausBot already running."
    else
      open -g -a "$APP" && touch "$MARK" && log "night: opened OpenMausBot." || log "night: could not open OpenMausBot."
    fi
    return
  fi

  local quit_from=465                       # 07:45
  [ "$dow" = "1" ] && quit_from=555         # Monday 09:15
  if [ "$m" -ge "$quit_from" ] && [ "$m" -lt 630 ]; then
    if [ ! -f "$MARK" ]; then
      log "morning: nothing to quit (not opened for the night)."
      return
    fi
    if ! running; then
      rm -f "$MARK"; log "morning: OpenMausBot already closed."
      return
    fi
    if pgrep -f 'scripts/[a-z_]*_worker\.mjs|hyphening-ads/scripts/ads_worker\.mjs' >/dev/null; then
      log "morning: a worker is still running; will try again at the next slot."
      return
    fi
    # SIGTERM quits it cleanly (its server log ends "exited code=0"), and
    # needs no Automation permission the way an AppleScript quit would.
    pkill -TERM -x OpenMausBot
    for _ in 1 2 3 4 5 6 7 8 9 10; do running || break; sleep 3; done
    if running; then log "morning: OpenMausBot didn't quit; will try again at the next slot."
    else rm -f "$MARK"; log "morning: quit OpenMausBot."; fi
    return
  fi
}

case "${1:-}" in
  install) install ;;
  uninstall) launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null; rm -f "$PLIST" "$MARK"; echo "Removed $LABEL." ;;
  tick) tick ;;
  *) echo "usage: $0 install|uninstall|tick" >&2; exit 2 ;;
esac
