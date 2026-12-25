#!/bin/bash
# The end to end test of the macOS install, for a throwaway GitHub runner only: it installs
# into the real home folder and into /Applications, opens the app and removes it all again.
# The real home folder, because the app asks macOS where it is and ignores $HOME.
#   bash packaging/mac/ci-test.sh <folder with the release files> <model cache folder> [<pictures folder>]
set -euo pipefail

fail() {
  printf '::error::%s\n' "$*" >&2
  exit 1
}
step() { printf '\n=== %s ===\n' "$*"; }

[ "${GITHUB_ACTIONS:-}" = "true" ] || fail "This test only runs on GitHub Actions."
[ -n "${1:-}" ] && [ -n "${2:-}" ] || fail "Usage: ci-test.sh <release folder> <model cache folder> [<pictures folder>]"
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../.." && pwd)"
release="$(cd "$1" && pwd)"
mkdir -p "$2" "${3:-${RUNNER_TEMP:?}/pictures}"
cache="$(cd "$2" && pwd)"
pictures="$(cd "${3:-$RUNNER_TEMP/pictures}" && pwd)"
scratch="$(mktemp -d "${RUNNER_TEMP:?}/insa.XXXXXX")"

# Kept from the installers and the app, which would otherwise inherit it.
token="${GH_TOKEN:-}"
unset GH_TOKEN
support="$HOME/Library/Application Support/insa-url"
app="$HOME/Applications/insa-url.app"
shared_app="/Applications/insa-url.app"
old_url="http://127.0.0.1:3000"
debug=9333
server=""
[ ! -e "$support" ] && [ ! -e "$app" ] && [ ! -e "$shared_app" ] || fail "There is already an insa-url on this computer."

case "$(uname -m)" in
arm64) arch="arm64" ;;
*) arch="x64" ;;
esac
version="$(sed -n 's/^VERSION="\(.*\)"$/\1/p' "$release/install.sh")"
[ -n "$version" ] || fail "install.sh has no version."

# What there is to see when something went wrong.
finish() {
  local code=$?
  if [ "$code" != "0" ]; then
    set +e
    screencapture -x "$pictures/screen.png"
    node "$here/cdp.mjs" "$debug" picture "$pictures/page.png"
    local log
    for log in "$support/shell/app.log" "$support/logs/update.log" "$support/logs/insa-url.log" "$scratch/releases.log"; do
      [ -f "$log" ] || continue
      cp "$log" "$pictures/"
      printf '\n--- %s ---\n' "$log" >&2
      tail -n 80 "$log" >&2
    done
  fi
  [ -z "$server" ] || kill "$server" 2>/dev/null
  exit "$code"
}
trap finish EXIT

# Piped, the way a friend runs it.
install() { INSA_RELEASE_URL="file://${1:-$release}" /bin/bash <"$release/install.sh"; }
version_of() { tr -d '[:space:]' <"$1/Contents/Resources/payload/VERSION"; }
signed() { codesign --verify --deep --strict --verbose=2 "$1" || fail "The signature of $1 is not valid."; }
app_pid() { cat "$support/shell/app.pid" 2>/dev/null || true; }
alive() { [ -n "$1" ] && kill -0 "$1" 2>/dev/null; }

# until_true <seconds> <what was expected> <command...>
until_true() {
  local seconds="$1" what="$2" end
  shift 2
  end=$((SECONDS + seconds))
  until "$@" >/dev/null 2>&1; do
    [ "$SECONDS" -lt "$end" ] || fail "$what"
    sleep 2
  done
}

nothing_running() {
  local port left=""
  local ports="3000 3010 8210"
  ports="$ports $(jq -r '.ports // {} | .web, .worker' "$support/shell/settings.json" 2>/dev/null | grep -v null | tr '\n' ' ' || true)"
  for _ in $(seq 1 30); do
    left="$(pgrep -fl "insa-url\.app/Contents/|$support/runtime/|$support/versions/" || true)"
    for port in $ports; do
      left="$left$(lsof -nP "-iTCP:$port" -sTCP:LISTEN || true)"
    done
    [ -n "$left" ] || return 0
    sleep 1
  done
  fail "Still running: $left"
}

# ---- the desktop app, through its page

# page <JavaScript> : its value as JSON.
page() { printf '%s' "$1" | node "$here/cdp.mjs" "$debug" eval; }
page_true() { [ "$(page "$1")" = "true" ]; }
get() { page "fetch('$1').then((r) => r.json())"; }
post() { page "fetch('$1', { method: 'POST', headers: { 'X-Insa': '1' } }).then((r) => r.ok)"; }

# launch <path of the app> : the way Finder opens it, with a door for the test.
launch() {
  local name settings=()
  # Said outright: macOS does not promise that an opened app gets this shell's variables.
  for name in INSA_UPDATE_SOURCE INSA_RELEASE_URL INSA_NO_OPEN; do
    [ -z "${!name:-}" ] || settings+=(--env "$name=${!name}")
  done
  until_true 30 "macOS did not open $1." open ${settings[@]+"${settings[@]}"} "$1" --args "--remote-debugging-port=$debug" "--remote-allow-origins=*" --use-mock-keychain
}
shown() { page_true "document.readyState === 'complete' && window.insa?.platform === 'mac' && document.body.innerText.trim().length > 0"; }
# wait_ready [seconds]
wait_ready() {
  until_true "${1:-240}" "The page did not show." shown
  until_true 180 "The worker did not answer." page_true "fetch('/api/health').then((r) => r.ok)"
}
start() {
  launch "$app"
  wait_ready
}
quit() {
  local pid
  pid="$(app_pid)"
  alive "$pid" || fail "The app is not running."
  # What the menu's Quit does.
  kill -TERM "$pid"
  nothing_running
}

# ---- transcripts

transcribe_page() {
  local data job state
  data="$(base64 <"$scratch/clip.aiff" | tr -d '\n')"
  job="$(page "(async () => {
    const bytes = Uint8Array.from(atob('$data'), (c) => c.charCodeAt(0));
    const form = new FormData();
    form.append('files', new File([bytes], 'clip.aiff'));
    const answer = await fetch('/api/jobs/upload', { method: 'POST', headers: { 'X-Insa': '1' }, body: form });
    return (await answer.json()).created[0].id;
  })()" | jq -er .)" || fail "The clip was not accepted."
  state=""
  for _ in $(seq 1 600); do
    state="$(get "/api/jobs/$job" | jq -r .status)"
    case "$state" in done | error) break ;; esac
    sleep 2
  done
  [ "$state" = "done" ] || fail "Transcription ended as '$state': $(get "/api/jobs/$job")"
  printf '%s\n' "$job"
}
text_of() { jq -r '[.original[].text] | join(" ")'; }
# has_transcript <job> : it is there and still says what was spoken.
has_transcript() {
  get "/api/jobs/$1/transcript" | text_of | grep -qi fox || fail "The transcript $1 is gone."
}

keep_model() {
  if [ -f "$support/models/transcribe/.complete" ] && [ ! -d "$cache/transcribe" ]; then
    cp -R "$support/models/transcribe" "$cache/"
  fi
}
restore_model() {
  [ -d "$cache/transcribe" ] || return 0
  mkdir -p "$support/models"
  cp -R "$cache/transcribe" "$support/models/"
}

# ---- releases served from this computer, for updates from inside the app

port=4455
source="http://127.0.0.1:$port"
serve_releases() {
  local site="$scratch/site"
  mkdir -p "$site/releases" "$site/download/v$version"
  cp "$release/install.sh" "$release/install.sh.sha256" "$site/download/v$version/"
  jq -n --arg tag "v$version" --arg base "$source/download/v$version" '{tag_name: $tag, assets: [
    ("install.sh", "install.sh.sha256") | {name: ., browser_download_url: "\($base)/\(.)"}]}' >"$site/releases/latest"
  python3 -m http.server "$port" --bind 127.0.0.1 --directory "$site" >"$scratch/releases.log" 2>&1 &
  server=$!
  # Python looks up this computer's name before it answers, which can take a while here.
  until_true 120 "The test's own releases are not served." curl -sf -o /dev/null "$source/releases/latest"
}

checked() { page_true "fetch('/api/update').then((r) => r.json()).then((u) => u.state === 'ready' || u.error !== null)"; }
# Looks for the update and waits until it is downloaded, then asks for the install.
install_from_app() {
  post /api/update/check >/dev/null
  until_true 600 "The check for an update never ended." checked
  [ "$(get /api/update | jq -r .state)" = "ready" ] || fail "No update was offered: $(get /api/update)"
  [ "$(post /api/update/install)" = "true" ] || fail "The app refused to install: $(get /api/update)"
}

# A release whose new version cannot prepare itself, with a checksum that is right.
make_broken() {
  local name="insa-url-$version-mac-$arch.tar.gz" tree="$scratch/broken-tree"
  mkdir -p "$tree" "$scratch/broken"
  tar -xzf "$release/$name" -C "$tree"
  printf 'process.exit(1);\n' >"$tree/insa-url.app/Contents/Resources/payload/scripts/setup.mjs"
  COPYFILE_DISABLE=1 tar -czf "$scratch/broken/$name" -C "$tree" insa-url.app
  (cd "$scratch/broken" && shasum -a 256 "$name" >"$name.sha256")
  rm -rf "${tree:?}"
}

say -o "$scratch/clip.aiff" "The quick brown fox jumps over the lazy dog."
export INSA_NO_OPEN=1

# ----------------------------------------------------------------------------------------

step "The icon can be read"
sips -g pixelWidth "$repo/packaging/icons/insa-url.icns" || fail "macOS cannot read the icon."
nothing_running

step "Install from the Terminal into an empty account"
install
[ -x "$app/Contents/MacOS/insa-url" ] || fail "The app was not created."
signed "$app"
[ "$(version_of "$app")" = "$version" ] || fail "The wrong version was installed."
restore_model

step "Start, see the page, transcribe a spoken clip, quit"
start
node "$here/cdp.mjs" "$debug" picture "$pictures/first-start.png" || true
job="$(transcribe_page)"
has_transcript "$job"
keep_model
# Images for a chat: the files themselves, in the order of the post.
slides="$support/data/media/0123456789abcdef0123456789abcdef"
mkdir -p "$slides"
for number in 10 2 1; do printf picture >"$slides/slide-$number.jpg"; done
page_true "window.insa.copySlides('0123456789abcdef0123456789abcdef')" || fail "The pictures were not copied."
copied="$(osascript -l JavaScript -e 'ObjC.import("AppKit");
  const items = $.NSPasteboard.generalPasteboard.pasteboardItems;
  Array.from({ length: Number(items.count) }, (_, n) =>
    $.NSURL.URLWithString(items.objectAtIndex(n).stringForType("public.file-url")).filePathURL.lastPathComponent.js).join(" ")')"
[ "$copied" = "slide-1.jpg slide-2.jpg slide-10.jpg" ] || fail "The clipboard holds: $copied"
rm -rf "${slides:?}"
quit
# Running it must not have written into the signed bundle.
signed "$app"

step "Open it again, and a second time while it runs"
start
has_transcript "$job"
first="$(app_pid)"
open "$app"
sleep 5
[ "$(app_pid)" = "$first" ] && alive "$first" || fail "Opening it again did not keep the one copy."
quit

step "A damaged download and a broken build change nothing"
start
first="$(app_pid)"
cp -R "$release" "$scratch/damaged"
for file in "$scratch"/damaged/*.tar.gz; do echo damaged >>"$file"; done
if install "$scratch/damaged"; then fail "A damaged download was installed."; fi
make_broken
if install "$scratch/broken"; then fail "A broken build was installed."; fi
[ "$(version_of "$app")" = "$version" ] && signed "$app" || fail "A failed install changed the app."
[ "$(app_pid)" = "$first" ] && alive "$first" || fail "A failed install closed the app."
has_transcript "$job"
quit

step "The app updates itself: first a damaged download, then a good one"
serve_releases
export INSA_UPDATE_SOURCE="$source"
# Makes the installed copy look old. This breaks its seal, which the update replaces.
printf '0.0.1\n' >"$app/Contents/Resources/payload/VERSION"
export INSA_RELEASE_URL="file://$scratch/damaged"
start
install_from_app
until_true 600 "The failed update was not reported." page_true \
  "fetch('/api/update').then((r) => r.json()).then((u) => u.error?.code === 'update_failed')"
[ "$(version_of "$app")" = "0.0.1" ] || fail "A failed update changed the installed version."
has_transcript "$job"
quit

export INSA_RELEASE_URL="file://$release"
# Without this the installer opens the app again, as it does for a person.
unset INSA_NO_OPEN
start
export INSA_NO_OPEN=1
first="$(app_pid)"
ready_lines() { grep -c "Ready\." "$support/shell/app.log" || true; }
before="$(ready_lines)"
install_from_app
reopened() {
  local pid
  pid="$(app_pid)"
  [ "$pid" != "$first" ] && alive "$pid" && [ ! -e "$support/.installing" ]
}
until_true 900 "The update did not close the app and open the new one." reopened
[ "$(version_of "$app")" = "$version" ] || fail "The update did not replace the app."
# The new copy was opened by the installer, without the test's door: ask its files.
until_true 120 "The new version did not finish the update." \
  jq -e '.pending == null and .error == null' "$support/data/update.json"
ready_again() { [ "$(ready_lines)" -gt "$before" ]; }
until_true 120 "The new version did not start its servers." ready_again
quit
signed "$app"
unset INSA_UPDATE_SOURCE INSA_RELEASE_URL

step "Uninstall everything"
/bin/bash "$support/uninstall.sh" --delete-data
[ ! -e "$support" ] && [ ! -e "$app" ] || fail "Something was left behind."
nothing_running

step "Install the published 0.1.x and use it"
# The newest published 0.1.x, so that this keeps meaning the same after 0.2.0 is out.
releases="$(curl -sfL --retry 3 ${token:+-H "Authorization: Bearer $token"} \
  "https://api.github.com/repos/KaguSoftware/insta-tcp/releases?per_page=50")" || fail "GitHub's list of releases could not be read."
tag="$(printf '%s' "$releases" | jq -r '[.[] | select((.draft or .prerelease) | not) | select(.tag_name | startswith("v0.1."))][0].tag_name // empty')"
[ -n "$tag" ] || fail "There is no published 0.1.x release."
curl -sfL --retry 3 -o "$scratch/old-install.sh" \
  "https://github.com/KaguSoftware/insta-tcp/releases/download/$tag/install.sh" || fail "The installer of $tag could not be fetched."
/bin/bash <"$scratch/old-install.sh" || fail "Installing $tag failed."
[ -f "$support/insa.sh" ] || fail "$tag did not install as expected."
restore_model

old_start() {
  /bin/bash "$support/insa.sh" start
  until_true 180 "$tag did not answer." curl -sf -o /dev/null "$old_url/api/health"
}
old_start
job="$(curl -sf -H "X-Insa: 1" -F "files=@$scratch/clip.aiff" "$old_url/api/jobs/upload" | jq -er '.created[0].id')" ||
  fail "$tag did not accept the clip."
old_done() { curl -sf "$old_url/api/jobs/$job" | jq -e '.status == "done" or .status == "error"'; }
until_true 1200 "$tag never finished the transcript." old_done
spoken="$(curl -sf "$old_url/api/jobs/$job/transcript" | text_of)"
printf '%s' "$spoken" | grep -qi fox || fail "$tag heard: $spoken"
keep_model
/bin/bash "$support/insa.sh" stop
# A paired phone.
printf '{"enabled":false,"address":null,"network":null,"devices":[{"id":"ci-phone","name":"Test phone","tokenHash":"%064d","pairedAt":"2026-01-01T00:00:00.000Z","lastSeenAt":"2026-01-01T00:00:00.000Z"}]}' 0 \
  >"$support/data/devices.json"
devices="$(shasum -a 256 "$support/data/devices.json" | awk '{print $1}')"
models() { (cd "$support/models" && find . -type f -exec stat -f '%N %z %m' {} + | sort); }
models >"$scratch/models.before"

step "Update $tag to this build"
export INSA_UPDATE_SOURCE="$source" INSA_RELEASE_URL="file://$release"
old_start
if curl -sf "$old_url/api/update" | jq -e .supported >/dev/null 2>&1; then
  # Its own button, its own helper.
  curl -sf -X POST -H "X-Insa: 1" "$old_url/api/update/check" >/dev/null || fail "$tag refused to check."
  old_ready() { curl -sf "$old_url/api/update" | jq -e '.state == "ready"'; }
  until_true 600 "$tag did not offer the update." old_ready
  curl -sf -X POST -H "X-Insa: 1" "$old_url/api/update/install" >/dev/null || fail "$tag refused to install."
else
  # Versions before 0.1.2 cannot update themselves: the Terminal command does it.
  INSA_UPDATE=1 /bin/bash <"$release/install.sh" || fail "Updating $tag failed."
fi
updated() { [ -f "$app/Contents/Resources/payload/VERSION" ] && [ ! -e "$support/.installing" ] && [ ! -e "$support/insa.sh" ]; }
until_true 900 "The update from $tag did not finish." updated
unset INSA_UPDATE_SOURCE INSA_RELEASE_URL
nothing_running
[ "$(version_of "$app")" = "$version" ] && signed "$app" || fail "This build is not in place."
[ ! -e "$support/versions" ] && [ ! -e "$support/current" ] && [ ! -e "$support/run" ] || fail "Files of $tag were left behind."
[ "$(shasum -a 256 "$support/data/devices.json" | awk '{print $1}')" = "$devices" ] || fail "devices.json changed."
models >"$scratch/models.after"
diff "$scratch/models.before" "$scratch/models.after" || fail "The models changed."
start
[ "$(get "/api/jobs/$job/transcript" | text_of)" = "$spoken" ] || fail "The transcript of $tag did not survive."
get /api/remote | jq -e '.devices[0].name == "Test phone"' >/dev/null || fail "The paired phone was forgotten."
quit

step "Uninstall, keeping transcripts"
/bin/bash "$support/uninstall.sh" --keep-data
[ ! -e "$app" ] || fail "The app is still there."
[ -f "$support/data/insa.db" ] || fail "The transcripts were deleted."
[ ! -e "$support/runtime" ] && [ ! -e "$support/shell" ] || fail "Program files were left behind."

step "Drag the app out of the disk image and open it, with nothing prepared"
dmg="$release/insa-url-$version-mac-$arch.dmg"
mkdir -p "$scratch/disk"
hdiutil attach "$dmg" -nobrowse -readonly -mountpoint "$scratch/disk"
[ -L "$scratch/disk/Applications" ] || fail "The disk image has no link to Applications."
signed "$scratch/disk/insa-url.app"
ditto "$scratch/disk/insa-url.app" "$shared_app"
until_true 60 "The disk image could not be ejected." hdiutil detach "$scratch/disk"
restore_model
launch "$shared_app"
# The app makes the Python environment itself now.
wait_ready 900
ls "$support/runtime"/venv-*/.complete >/dev/null || fail "The app did not prepare its environment."
[ "$(get "/api/jobs/$job/transcript" | text_of)" = "$spoken" ] || fail "The kept transcript did not come back."
signed "$shared_app"

step "Update from the Terminal while it runs, where it is"
install | tee "$scratch/update.out" || fail "The installer failed."
! grep -q "Downloading Python" "$scratch/update.out" || fail "An unchanged environment was downloaded again."
[ ! -e "$app" ] || fail "A second copy was installed."
signed "$shared_app"
nothing_running

step "Remove everything"
/bin/bash "$support/uninstall.sh" --delete-data
[ ! -e "$support" ] && [ ! -e "$shared_app" ] || fail "Something was left behind."
nothing_running

step "Update the published 0.3.0, with folders, from inside the app"
curl -sfL --retry 3 -o "$scratch/install-030.sh" \
  "https://github.com/KaguSoftware/insta-tcp/releases/download/v0.3.0/install.sh" || fail "The installer of 0.3.0 could not be fetched."
/bin/bash <"$scratch/install-030.sh" || fail "Installing 0.3.0 failed."
[ "$(version_of "$app")" = "0.3.0" ] || fail "0.3.0 is not in place."
restore_model
export INSA_UPDATE_SOURCE="$source" INSA_RELEASE_URL="file://$release"
start
job="$(transcribe_page)"
spoken="$(get "/api/jobs/$job/transcript" | text_of)"
folder="$(page "(async () => {
  const send = (path, method, body) => fetch(path, { method, headers: { 'X-Insa': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  const parent = await send('/api/folders', 'POST', { name: 'Software' });
  const child = await send('/api/folders', 'POST', { name: 'Front end', parentId: parent.id });
  await send('/api/jobs/$job/folder', 'PUT', { folderId: child.id });
  return child.id;
})()" | jq -er .)" || fail "0.3.0 did not make the folders."
install_from_app
renewed() { [ "$(version_of "$app")" = "$version" ] && [ ! -e "$support/.installing" ]; }
until_true 900 "The update from 0.3.0 did not finish." renewed
unset INSA_UPDATE_SOURCE INSA_RELEASE_URL
nothing_running
signed "$app"
start
[ "$(get "/api/jobs/$job/transcript" | text_of)" = "$spoken" ] || fail "The transcript of 0.3.0 did not survive."
[ "$(get "/api/jobs/$job" | jq -r .folderId)" = "$folder" ] || fail "The transcript left its folder."
get /api/folders | jq -e '.folders | length == 2' >/dev/null || fail "The folders of 0.3.0 did not survive."
quit
/bin/bash "$support/uninstall.sh" --delete-data
nothing_running

printf '\nThe macOS install works.\n'
