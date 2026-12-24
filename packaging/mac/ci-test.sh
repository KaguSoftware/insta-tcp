#!/bin/bash
# The end to end test of the macOS install, for a throwaway GitHub runner only: it takes
# port 3000, opens the app and deletes the insa-url it installed under a home folder of its own.
#   bash packaging/mac/ci-test.sh <folder with the release files> <model cache folder>
set -euo pipefail

fail() {
  printf '::error::%s\n' "$*" >&2
  [ ! -f "${log:-}" ] || tail -n 80 "$log" >&2
  exit 1
}
step() { printf '\n=== %s ===\n' "$*"; }

[ "${GITHUB_ACTIONS:-}" = "true" ] || fail "This test only runs on GitHub Actions."
[ -n "${1:-}" ] && [ -n "${2:-}" ] || fail "Usage: ci-test.sh <release folder> <model cache folder>"
repo="$(cd "$(dirname "$0")/../.." && pwd)"
release="$(cd "$1" && pwd)"
mkdir -p "$2"
cache="$(cd "$2" && pwd)"
scratch="$(mktemp -d "${RUNNER_TEMP:?}/insa.XXXXXX")"

export HOME="$scratch/home"
mkdir -p "$HOME"
export INSA_RELEASE_URL="file://$release"
export INSA_NO_OPEN=1

support="$HOME/Library/Application Support/insa-url"
app="$HOME/Applications/insa-url.app"
log="$support/logs/insa-url.log"
url="http://127.0.0.1:3000"

# Piped, the way a friend runs it.
install() { /bin/bash <"$release/install.sh" || fail "The installer failed."; }
control() { /bin/bash "$support/insa.sh" "$@"; }

wait_ready() {
  local i
  for i in $(seq 1 180); do
    if curl -sf -o /dev/null "$url/api/health"; then return 0; fi
    sleep 1
  done
  fail "The app did not answer after three minutes."
}

nothing_running() {
  local i port left=""
  for i in $(seq 1 30); do
    left="$(pgrep -fl "$support/versions/" || true)"
    for port in 3000 3010 8210; do
      left="$left$(lsof -nP -iTCP:$port -sTCP:LISTEN || true)"
    done
    [ -n "$left" ] || return 0
    sleep 1
  done
  fail "Still running: $left"
}

start() {
  control start
  wait_ready
}
stop() {
  control stop
  nothing_running
}

job_done() { curl -sf "$url/api/jobs/$1" | jq -e '.status == "done"' >/dev/null; }

step "The icon can be read"
sips -g pixelWidth "$repo/packaging/icons/insa-url.icns" || fail "macOS cannot read the icon."
nothing_running

step "Install into an empty home folder"
install
[ -x "$app/Contents/MacOS/applet" ] || fail "The app was not created."
sips -g pixelWidth "$app/Contents/Resources/applet.icns" || fail "The app's icon cannot be read."
codesign --verify --deep "$app" || fail "The app's signature is not valid."
if [ -d "$cache/transcribe" ]; then
  mkdir -p "$support/models"
  cp -R "$cache/transcribe" "$support/models/"
fi

step "Start and transcribe a spoken clip"
start
say -o "$scratch/clip.aiff" "The quick brown fox jumps over the lazy dog."
job="$(curl -sf -H "X-Insa: 1" -F "files=@$scratch/clip.aiff" "$url/api/jobs/upload" | jq -er '.created[0].id')" ||
  fail "The clip was not accepted."
state=""
for _ in $(seq 1 600); do
  state="$(curl -sf "$url/api/jobs/$job" | jq -r .status)"
  case "$state" in done | error) break ;; esac
  sleep 2
done
[ "$state" = "done" ] || fail "Transcription ended as '$state': $(curl -s "$url/api/jobs/$job")"
text="$(curl -sf "$url/api/jobs/$job/transcript" | jq -r '[.original[].text] | join(" ")')"
printf 'Heard: %s\n' "$text"
printf '%s' "$text" | grep -qi fox || fail "The transcript does not contain the expected word."
if [ -f "$support/models/transcribe/.complete" ] && [ ! -d "$cache/transcribe" ]; then
  cp -R "$support/models/transcribe" "$cache/"
fi

step "Stop"
stop

step "Update while it is running"
start
install
nothing_running
[ "$(find "$support/versions" -mindepth 1 -maxdepth 1 | wc -l | tr -d ' ')" = "1" ] || fail "Old versions were left behind."
start
job_done "$job" || fail "The transcript was lost in the update."
stop

step "A damaged download changes nothing"
before="$(cat "$support/current")"
cp -R "$release" "$scratch/damaged"
for file in "$scratch"/damaged/*.tar.gz; do echo damaged >>"$file"; done
if INSA_RELEASE_URL="file://$scratch/damaged" /bin/bash <"$release/install.sh"; then
  fail "A damaged download was installed."
fi
[ "$(cat "$support/current")" = "$before" ] || fail "A damaged download changed the installed version."

step "The app updates itself"
version="$(sed -n 's/^VERSION="\(.*\)"$/\1/p' "$release/install.sh")"
site="$scratch/site"
mkdir -p "$site/releases" "$site/download/v$version"
port=4455
source="http://127.0.0.1:$port"
cp "$release/install.sh" "$release/install.sh.sha256" "$site/download/v$version/"
jq -n --arg tag "v$version" --arg base "$source/download/v$version" '{tag_name: $tag, assets: [
  ("install.sh", "install.sh.sha256") | {name: ., browser_download_url: "\($base)/\(.)"}]}' >"$site/releases/latest"
python3 -m http.server "$port" --bind 127.0.0.1 --directory "$site" >"$scratch/releases.log" 2>&1 &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
# Python looks up this computer's name before it answers, which can take a while here.
for _ in $(seq 1 120); do
  if curl -sf -o /dev/null "$source/releases/latest"; then break; fi
  sleep 1
done
curl -sf -o /dev/null "$source/releases/latest" || fail "The test's own releases are not served: $(cat "$scratch/releases.log")"

field() { curl -sf "$url/api/update" | jq -r "$1"; }
send() { curl -sf -X POST -H "X-Insa: 1" "$url/api/update/$1" >/dev/null || fail "The app refused to $1."; }
# wait_for <jq filter> <what was expected>
wait_for() {
  local i
  for i in $(seq 1 600); do
    if curl -sf "$url/api/update" 2>/dev/null | jq -e "$1" >/dev/null; then return 0; fi
    sleep 2
  done
  fail "$2: $(curl -s "$url/api/update")"
}
# Looks for the update and waits until it is downloaded, or until the app says why not.
find_update() {
  send check
  wait_for '.state == "ready" or .error != null' "The check never ended"
  [ "$(field .state)" = "ready" ] || fail "No update was offered: $(curl -s "$url/api/update")"
}
older() { printf '0.0.1\n' >"$support/versions/$(cat "$support/current")/VERSION"; }

export INSA_UPDATE_SOURCE="$source"

older
export INSA_RELEASE_URL="file://$scratch/damaged"
before="$(cat "$support/current")"
start
find_update
send install
wait_for '.error.code == "update_failed"' "The failed update was not reported"
[ "$(field .version)" = "0.0.1" ] && [ "$(cat "$support/current")" = "$before" ] ||
  fail "A failed update changed the installed version."
job_done "$job" || fail "The old version does not work after a failed update."
stop

export INSA_RELEASE_URL="file://$release"
# Without this the installer opens the app again, as it does for a person.
unset INSA_NO_OPEN
start
export INSA_NO_OPEN=1
find_update
runner="$(cat "$support/run/pid")"
send install
for _ in $(seq 1 600); do
  kill -0 "$runner" 2>/dev/null || break
  sleep 2
done
! kill -0 "$runner" 2>/dev/null || fail "The update never closed the old app: $(cat "$support/logs/update.log")"
wait_for ".version == \"$version\" and .error == null" "The new version did not open"
job_done "$job" || fail "The transcript was lost in the update."
pkill -f "$app/Contents/MacOS/applet" || true
nothing_running
unset INSA_UPDATE_SOURCE

step "Open the app, open it again, then quit it"
open "$app"
wait_ready
open "$app"
sleep 3
[ "$(pgrep -f "$app/Contents/MacOS/applet" | wc -l | tr -d ' ')" = "1" ] || fail "Expected exactly one copy of the app."
# The runner may not allow one program to send another a quit request.
if ! perl -e 'alarm 30; exec @ARGV' osascript -e 'tell application id "com.kagusoftware.insa-url" to quit'; then
  printf '::warning::Could not ask the app to quit; ended it instead, which tests the watcher.\n'
  pkill -f "$app/Contents/MacOS/applet" || true
fi
nothing_running

step "Uninstall, keeping transcripts"
/bin/bash "$support/uninstall.sh" --keep-data
[ ! -e "$app" ] || fail "The app is still there."
[ -f "$support/data/insa.db" ] || fail "The transcripts were deleted."
[ ! -e "$support/versions" ] || fail "Program files were left behind."

step "Install again, then remove everything"
install
start
job_done "$job" || fail "The kept transcript did not come back."
stop
/bin/bash "$support/uninstall.sh" --delete-data
[ ! -e "$support" ] && [ ! -e "$app" ] || fail "Something was left behind."
nothing_running

printf '\nThe macOS install works.\n'
