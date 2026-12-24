#!/bin/bash
# Installs or updates insa-url for the current user. Run it with:
#   curl -fsSL https://github.com/KaguSoftware/insta-tcp/releases/latest/download/install.sh | bash
# The app's own update runs it too, and so does the update of version 0.1.x.
# It writes to "~/Library/Application Support/insa-url" and to insa-url.app: the one
# named by INSA_APP_PATH, the one already in an Applications folder, or a new one in
# "~/Applications".
# Everything is inside functions and nothing runs until the last line, so a download
# that stops halfway does nothing.
set -euo pipefail

# Filled in when a release is built.
VERSION="@VERSION@"

say() { printf '%s\n' "$*"; }
fail() {
  printf '\n%s\n' "$*" >&2
  exit 1
}

unchanged="Your previous version, if any, is unchanged."

check_mac() {
  [ "$(uname -s)" = "Darwin" ] || fail "This installer is for macOS."
  [ "$(id -u)" != "0" ] || fail "Please run this without sudo, as your normal user."

  # A Terminal running under Rosetta reports an Intel processor on Apple silicon.
  if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = "1" ]; then
    arch="arm64"
  elif [ "$(uname -m)" = "x86_64" ]; then
    arch="x64"
  else
    fail "Sorry, this kind of Mac is not supported."
  fi

  local release major minor="0"
  release="$(sw_vers -productVersion)"
  major="${release%%.*}"
  case "$release" in
  *.*)
    minor="${release#*.}"
    minor="${minor%%.*}"
    ;;
  esac
  if [ "$arch" = "arm64" ]; then
    [ "$major" -ge 14 ] || fail "insa-url needs macOS 14 or newer on this Mac. You have macOS $release."
  else
    [ "$major" -gt 13 ] || { [ "$major" -eq 13 ] && [ "$minor" -ge 5 ]; } ||
      fail "insa-url needs macOS 13.5 or newer on this Mac. You have macOS $release."
  fi
}

# fetch <url> <file>
fetch() {
  local protocols="=https"
  # Only the automated tests install from a folder on the same computer.
  case "$base" in file://*) protocols="=file" ;; esac
  curl --proto "$protocols" --proto-redir "=https" --tlsv1.2 --fail --location --retry 3 \
    --progress-bar --output "$2" "$1" ||
    fail "The download did not finish. $unchanged
Please check your connection and run the command again."
}

is_ours() {
  grep -q "$bundle_id" "$1/Contents/Info.plist" 2>/dev/null
}

open_app() {
  # None of the installer's or the old app's settings may reach the new one: with
  # ELECTRON_RUN_AS_NODE it would start as plain Node.js and show nothing.
  for _ in 1 2 3; do
    env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS -u NODE_COMPILE_CACHE -u INSA_HOME -u INSA_PYTHON \
      -u INSA_APP_KEY -u INSA_APP_PORT -u INSA_WORKER_PORT -u INSA_APP_PATH -u INSA_UPDATE \
      open "$1" </dev/null && return 0
    # Right after a copy was closed, macOS can still take it for running.
    sleep 2
  done
  return 1
}

cleanup() {
  # Stopped between the two moves: the old app goes back.
  if [ "${switched:-no}" != "yes" ] && [ -n "${previous:-}" ] && [ -e "$previous" ] && [ ! -e "$app" ]; then
    mv "$previous" "$app" || printf 'The old app is at %s\n' "$previous" >&2
  fi
  # A copy that was closed for nothing is opened again. The app's own update does that
  # itself.
  if [ "${switched:-no}" != "yes" ] && [ -n "${closed:-}" ] && [ -z "${INSA_UPDATE:-}" ] && [ -z "${INSA_NO_OPEN:-}" ]; then
    open_app "$closed" || true
  fi
  [ -z "${work:-}" ] || rm -rf "${work:?}"
  [ -z "${locked:-}" ] || rm -rf "${locked:?}"
}

take_lock() {
  local lock="${support:?}/.installing" other
  if ! mkdir "$lock" 2>/dev/null; then
    other="$(cat "$lock/pid" 2>/dev/null || true)"
    if [ -n "$other" ] && kill -0 "$other" 2>/dev/null; then
      fail "Another installation is already running. Please wait for it to finish."
    fi
    rm -rf "${lock:?}"
    mkdir "$lock"
  fi
  locked="$lock"
  echo "$$" >"$lock/pid"
}

# Sets app, the place the new version goes.
choose_app() {
  app="${INSA_APP_PATH:-}"
  app="${app%/}"
  # macOS runs a downloaded app from a read-only copy of its own; that is not its place.
  case "$app" in */AppTranslocation/*) app="" ;; esac
  if [ -n "$app" ]; then
    case "$app" in
    /*.app) ;;
    *) fail "INSA_APP_PATH is not the path of an app: $app" ;;
    esac
  elif is_ours "/Applications/insa-url.app"; then
    app="/Applications/insa-url.app"
  else
    app="$HOME/Applications/insa-url.app"
  fi
  if [ -e "$app" ] && ! is_ours "$app"; then
    fail "There is already a different app at $app. Please move it away first."
  fi
  parent="$(dirname "$app")"
  mkdir -p "$parent" 2>/dev/null || true
  [ -w "$parent" ] || fail "insa-url cannot write to $parent. $unchanged
If it was opened from its disk image, drag it into Applications first. Otherwise ask an administrator of this Mac."
}

# run_node <app> <arguments> : the app's own program, working as Node.js.
run_node() {
  local program="$1/Contents/MacOS/insa-url"
  shift
  INSA_HOME="$support" ELECTRON_RUN_AS_NODE=1 "$program" "$@" </dev/null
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
  fail "insa-url could not be closed. $unchanged
Please quit it and run this again."
}

# The desktop app records its process id. Ids get reused, so the program is checked.
close_desktop() {
  local pid command bundle=""
  pid="$(cat "$support/shell/app.pid" 2>/dev/null | tr -d '[:space:]' || true)"
  case "$pid" in
  "" | *[!0-9]*) ;;
  *)
    command="$(ps -ww -p "$pid" -o command= 2>/dev/null || true)"
    case "$command" in
    /*.app/Contents/MacOS/insa-url | /*.app/Contents/MacOS/insa-url\ *)
      bundle="${command%%/Contents/MacOS/insa-url*}"
      is_ours "$bundle" || bundle=""
      ;;
    esac
    ;;
  esac
  if [ -n "$bundle" ]; then
    closed="$bundle"
    # Quits the way the app's own Quit does, and stops what it started.
    kill -TERM "$pid" 2>/dev/null || true
    for _ in $(seq 1 60); do
      kill -0 "$pid" 2>/dev/null || break
      sleep 0.5
    done
    stop_bundle "$bundle"
  fi
  [ ! -d "$app" ] || stop_bundle "$app"
}

# Version 0.1.x: an AppleScript app that started a hidden runner.
close_old() {
  [ -f "$support/insa.sh" ] || return 0
  local old="$HOME/Applications/insa-url.app"
  case "$(/bin/bash "$support/insa.sh" status 2>/dev/null || true)" in
  ready | starting) closed="$old" ;;
  esac
  pkill -f "$old/Contents/MacOS/applet" >/dev/null 2>&1 || true
  /bin/bash "$support/insa.sh" stop >/dev/null 2>&1 || true
}

# Puts the new app where the old one was. The old one is kept until that has worked.
place_app() {
  previous="$parent/.insa-url.previous.$$"
  if [ -e "$app" ]; then
    mv "$app" "$previous" || fail "The old app could not be moved aside. $unchanged"
  fi
  mv "$work/insa-url.app" "$app" || fail "The app could not be copied to $parent. $unchanged"
  switched="yes"
  rm -rf "${parent:?}"/.insa-url.previous.* 2>/dev/null || say "An old copy was left in $parent."
}

# What version 0.1.x left behind. The data, models, updates and logs folders stay.
remove_old() {
  local old="$HOME/Applications/insa-url.app"
  if [ "$old" != "$app" ] && [ -f "$old/Contents/MacOS/applet" ] && is_ours "$old"; then
    rm -rf "${old:?}"
  fi
  rm -rf "${support:?}/versions" "${support:?}/run"
  rm -f "${support:?}/current" "${support:?}/current.new" "${support:?}/insa.sh" "${support:?}/insa.sh.new"
}

main() {
  case "$VERSION" in
  @*) fail "This copy of the installer has no version. Please use the one from the releases page." ;;
  esac
  [ -n "${HOME:-}" ] || fail "HOME is not set."
  unset ELECTRON_RUN_AS_NODE NODE_OPTIONS
  check_mac

  support="$HOME/Library/Application Support/insa-url"
  bundle_id="com.kagusoftware.insa-url"
  base="${INSA_RELEASE_URL:-https://github.com/KaguSoftware/insta-tcp/releases/download/v$VERSION}"
  work="" locked="" previous="" closed="" switched="no"
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM HUP

  choose_app
  local existed="no"
  if [ -e "$app" ] || [ -f "$support/current" ]; then existed="yes"; fi

  mkdir -p "$support/logs"
  take_lock
  # Beside the target, so that the swap at the end is a rename. Anything an
  # interrupted run left there goes first.
  rm -rf "${parent:?}"/.insa-url-install.* 2>/dev/null || true
  work="$(mktemp -d "$parent/.insa-url-install.XXXXXX")"
  local free
  free="$(df -Pk "$parent" | awk 'NR==2 {print $4}')"
  [ "${free:-0}" -ge 1048576 ] || fail "Please free some disk space first. insa-url needs at least 3 GB, and its speech models about 3 GB more."

  local name="insa-url-$VERSION-mac-$arch.tar.gz" wanted actual
  say "Downloading insa-url $VERSION."
  fetch "$base/$name" "$work/$name"
  fetch "$base/$name.sha256" "$work/$name.sha256"

  wanted="$(awk 'NR==1 {print $1}' "$work/$name.sha256")"
  actual="$(shasum -a 256 "$work/$name" | awk '{print $1}')"
  if [ -z "$wanted" ] || [ "$wanted" != "$actual" ]; then
    fail "The download is damaged or was changed on the way. Nothing was installed."
  fi

  tar -xzf "$work/$name" -C "$work" || fail "The download could not be unpacked. $unchanged"
  rm -f "${work:?}/$name"
  local new="$work/insa-url.app"
  local setup="Contents/Resources/payload/scripts/setup.mjs"
  if [ ! -f "$new/$setup" ] || [ ! -x "$new/Contents/MacOS/insa-url" ] || ! is_ours "$new"; then
    fail "The download is incomplete. Nothing was installed."
  fi
  [ "$(run_node "$new" -e 'process.stdout.write("works")' || true)" = "works" ] ||
    fail "The new version does not start on this Mac. $unchanged"

  say ""
  say "Preparing Python and the speech packages. The first time takes a few minutes."
  # Made while the old version still runs, so that a failure costs nothing.
  run_node "$new" "$new/$setup" --plain || fail "$unchanged Please run this again."
  local environment
  environment="$(run_node "$new" "$new/$setup" --name)" || fail "$unchanged Please run this again."

  close_old
  close_desktop
  place_app
  remove_old

  # Moved into place, so a script that is still running is never written over.
  cp "$app/Contents/Resources/payload/uninstall.sh" "$support/uninstall.sh.new"
  mv -f "$support/uninstall.sh.new" "$support/uninstall.sh"
  run_node "$app" "$app/$setup" --tidy "$environment" ||
    say "An older Python environment could not be removed. It does no harm."

  say ""
  if [ "$existed" = "yes" ]; then
    say "insa-url is updated to $VERSION. Your transcripts and settings are unchanged."
  else
    say "insa-url $VERSION is installed."
    say "The first time you transcribe, it downloads a speech model of about 1.6 GB."
  fi
  if [ "$app" = "$HOME/Applications/insa-url.app" ]; then
    say "You can open it any time from the Applications folder in your home folder."
  else
    say "You can open it any time from $parent."
  fi
  if [ -z "${INSA_NO_OPEN:-}" ]; then
    say "Opening it now."
    open_app "$app" || say "It could not be opened by itself. Please open it from your Applications folder."
  fi
}

main "$@"
