#!/bin/bash
# Keeps a day copy of the Mac connector running 11:00-18:00 IST without
# OpenMausBot, so daytime clicks (Reel Lab, SEO cards like backlink gap, ads,
# growth, plugin updates, pasted quote requests, site checks) run straight away instead of waiting for the night.
#
# Anything launchd starts gets EPERM on the Mac Valhalla vault, so this copy
# runs only the workers that don't need it (MAC_CONNECTOR_KINDS below). Blog
# drafts, SEO fixes, deploys and outreach wait for Q's night connector. The
# copy exits by itself outside 11:00-18:00 (MAC_CONNECTOR_HOURS), so it can't
# be left running when Q starts the night connector at 00:55.
#
#   bash scripts/launchd/connector-day.sh install     install or reinstall the launchd job
#   bash scripts/launchd/connector-day.sh uninstall   remove it (and stop the day copy)
#   bash scripts/launchd/connector-day.sh tick        what launchd runs (safe to run by hand)
#
# tick: inside 11:00-18:00 IST, starts the day copy unless a connector (this
# one or Q's) is already running; the server keeps only one connection, so two
# would keep replacing each other.
# Log: ~/Library/Logs/mac-connector-day.log
set -uo pipefail

LABEL=com.hyphening.mac-connector-day
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
LOG="$HOME/Library/Logs/mac-connector-day.log"
SELF="$REPO/scripts/launchd/$(basename "$0")"
KINDS=seo,ads,ig,growth,plugins,quotes,site_check,signup_prep,video
HOURS=11:00-18:00

log() { echo "[$(TZ=Asia/Kolkata date '+%Y-%m-%d %H:%M IST')] $*"; }
connector_running() { pgrep -f 'scripts/mac_connector\.mjs' >/dev/null; }

install() {
  local node
  node="$(command -v node || true)"
  [ -n "$node" ] || { echo "node not found on PATH. Load nvm first and rerun." >&2; exit 1; }
  launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
  mkdir -p "$(dirname "$PLIST")" "$(dirname "$LOG")"
  local slots="" h m
  for t in 11:00 11:30 12:00 12:30 13:00 13:30 14:00 14:30 15:00 15:30 16:00 16:30 17:00 17:30; do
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
  <key>EnvironmentVariables</key>
  <dict>
    <!-- The node this was installed with, then the tools the workers use. -->
    <key>PATH</key><string>$(dirname "$node"):$HOME/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <!-- IST times; the Mac's clock is IST. A slot missed while asleep runs on wake. -->
  <key>StartCalendarInterval</key>
  <array>
$slots  </array>
  <key>RunAtLoad</key><true/>
  <!-- The connector outlives the tick that started it. -->
  <key>AbandonProcessGroup</key><true/>
  <!-- Background would throttle every worker the connector starts. -->
  <key>ProcessType</key><string>Standard</string>
  <key>StandardOutPath</key><string>$LOG</string>
  <key>StandardErrorPath</key><string>$LOG</string>
</dict>
</plist>
EOF
  plutil -lint "$PLIST" >/dev/null || exit 1
  launchctl bootstrap "$DOMAIN" "$PLIST" || exit 1
  echo "Installed $LABEL (node $("$node" -v)). Log: $LOG"
}

tick() {
  local now H M m
  now=$(TZ=Asia/Kolkata date '+%H %M')
  read -r H M <<<"$now"
  m=$((10#$H * 60 + 10#$M))
  [ "$m" -ge 660 ] && [ "$m" -lt 1080 ] || return 0   # 11:00-18:00
  if connector_running; then
    return 0
  fi
  cd "$REPO" || { log "day: cannot cd to $REPO."; return 0; }
  MAC_CONNECTOR_KINDS="$KINDS" MAC_CONNECTOR_HOURS="$HOURS" \
    nohup node scripts/mac_connector.mjs >>"$LOG" 2>&1 </dev/null &
  disown
  log "day: started the day connector (pid $!, runs $KINDS)."
}

case "${1:-}" in
  install) install ;;
  uninstall)
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null
    rm -f "$PLIST"
    echo "Removed $LABEL. A day connector already running exits by 18:00, or stop it with: pkill -f scripts/mac_connector.mjs" ;;
  tick) tick ;;
  *) echo "usage: $0 install|uninstall|tick" >&2; exit 2 ;;
esac
