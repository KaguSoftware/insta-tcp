#!/bin/bash
# Removes insa-url for the current user. Your transcripts are kept unless you say yes.
#   bash "$HOME/Library/Application Support/insa-url/uninstall.sh" [--keep-data | --delete-data]
set -euo pipefail

say() { printf '%s\n' "$*"; }
fail() {
  printf '\n%s\n' "$*" >&2
  exit 1
}

# Sets delete_data. Anything but a clear yes keeps the transcripts.
ask() {
  local answer=""
  delete_data="no"
  if { true </dev/tty; } 2>/dev/null; then
    printf 'Also delete your transcripts and saved audio? This cannot be undone. [y/N] ' >/dev/tty
    IFS= read -r answer </dev/tty || answer=""
  fi
  case "$answer" in y | Y | yes | Yes | YES) delete_data="yes" ;; esac
}

is_ours() {
  grep -q "com.kagusoftware.insa-url" "$1/Contents/Info.plist" 2>/dev/null
}

# The processes whose program lies inside a bundle.
bundle_pids() {
  ps -axww -o pid=,command= | PREFIX="$1/Contents/" awk '{
    pid = $1
    sub(/^ *[0-9]+ +/, "")
    if (index($0, ENVIRON["PREFIX"]) == 1) print pid
  }'
}

stop_bundle() {
  local signal pids
  for signal in TERM KILL; do
    pids="$(bundle_pids "$1")"
    [ -n "$pids" ] || return 0
    # shellcheck disable=SC2086 # one word for each process
    kill "-$signal" $pids 2>/dev/null || true
    for _ in $(seq 1 20); do
      [ -n "$(bundle_pids "$1")" ] || return 0
      sleep 0.5
    done
  done
  fail "insa-url could not be closed. Please quit it and try again."
}

# The desktop app records its process id. Ids get reused, so the program is checked.
close_desktop() {
  local pid command bundle=""
  pid="$(cat "$support/shell/app.pid" 2>/dev/null | tr -d '[:space:]' || true)"
  case "$pid" in
  "" | *[!0-9]*) return 0 ;;
  esac
  command="$(ps -ww -p "$pid" -o command= 2>/dev/null || true)"
  case "$command" in
  /*.app/Contents/MacOS/insa-url | /*.app/Contents/MacOS/insa-url\ *) bundle="${command%%/Contents/MacOS/insa-url*}" ;;
  *) return 0 ;;
  esac
  is_ours "$bundle" || return 0
  kill -TERM "$pid" 2>/dev/null || true
  for _ in $(seq 1 60); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.5
  done
  stop_bundle "$bundle"
}

main() {
  [ -n "${HOME:-}" ] || fail "HOME is not set."
  [ "$(id -u)" != "0" ] || fail "Please run this without sudo, as your normal user."
  local support="${HOME:?}/Library/Application Support/insa-url"
  local old="${HOME:?}/Applications/insa-url.app"

  case "${1:-}" in
  --keep-data) delete_data="no" ;;
  --delete-data) delete_data="yes" ;;
  "")
    if [ -d "$support/data" ]; then ask; else delete_data="yes"; fi
    ;;
  *) fail "Usage: uninstall.sh [--keep-data | --delete-data]" ;;
  esac

  # Version 0.1.x.
  if [ -f "$support/insa.sh" ]; then
    pkill -f "$old/Contents/MacOS/applet" >/dev/null 2>&1 || true
    /bin/bash "$support/insa.sh" stop || fail "insa-url could not be stopped. Please quit it and try again."
  fi
  close_desktop

  local login="no"
  if grep -q '"openAtLogin"[[:space:]]*:[[:space:]]*true' "$support/shell/settings.json" 2>/dev/null; then
    login="yes"
  fi

  local app
  for app in "/Applications/insa-url.app" "$old"; do
    is_ours "$app" || continue
    stop_bundle "$app"
    rm -rf "${app:?}" "${app:?}.old" 2>/dev/null ||
      say "$app could not be removed. Ask an administrator of this Mac to move it to the Bin."
  done

  if [ -d "$support" ]; then
    rm -rf "${support:?}/runtime" "${support:?}/shell" "${support:?}/versions" "${support:?}/models" \
      "${support:?}/logs" "${support:?}/run" "${support:?}/updates" "${support:?}/.installing" "${support:?}"/.download.*
    rm -f "${support:?}/current" "${support:?}/current.new" "${support:?}/insa.sh.new" "${support:?}/uninstall.sh.new" \
      "${support:?}/insa.sh" "${support:?}/uninstall.sh"
    # Phones paired with this Mac are always forgotten.
    rm -f "${support:?}/data/devices.json" "${support:?}/data/devices.json.tmp" "${support:?}/.DS_Store"
    [ "$delete_data" = "no" ] || rm -rf "${support:?}/data"
    rmdir "$support/data" 2>/dev/null || true
    rmdir "$support" 2>/dev/null || true
  fi
  # What macOS itself keeps about the app.
  rm -rf "${HOME:?}/Library/Caches/com.kagusoftware.insa-url" \
    "${HOME:?}/Library/Saved Application State/com.kagusoftware.insa-url.savedState"
  rm -f "${HOME:?}/Library/Preferences/com.kagusoftware.insa-url.plist"

  if [ -d "$support/data" ]; then
    say "insa-url is removed. Your transcripts are still in:"
    say "  $support/data"
    say "Installing again brings them back."
  else
    say "insa-url is removed."
  fi
  if [ "$login" = "yes" ]; then
    say "If insa-url is still listed in System Settings > General > Login Items, remove it there."
  fi
}

main "$@"
