#!/bin/bash
# Installs or updates insa-url for the current user. Run it with:
#   curl -fsSL https://github.com/KaguSoftware/insta-tcp/releases/latest/download/install.sh | bash
# It only writes to "~/Library/Application Support/insa-url" and "~/Applications/insa-url.app".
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

  local release major minor
  release="$(sw_vers -productVersion)"
  major="${release%%.*}"
  minor="0"
  case "$release" in
  *.*)
    minor="${release#*.}"
    minor="${minor%%.*}"
    ;;
  esac
  if [ "$arch" = "arm64" ]; then
    [ "$major" -ge 14 ] || fail "insa-url needs macOS 14 or newer on this Mac. You have macOS $release."
  else
    # The bundled Node.js needs 13.5.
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
    fail "The download did not finish. Please check your connection and run the command again."
}

cleanup() {
  [ -z "${work:-}" ] || rm -rf "${work:?}"
  # A version that never became the current one is of no use.
  if [ -n "${target:-}" ] && [ "${switched:-no}" != "yes" ]; then
    rm -rf "${target:?}"
  fi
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

install_python() {
  local python
  python="$(cat "$target/runtime/python-version")"
  say ""
  say "Installing Python and the speech packages. This can take a few minutes."
  (
    cd "$target/worker"
    # Everything stays inside the version's folder; nothing on this Mac is used or changed.
    unset VIRTUAL_ENV PYTHONPATH PYTHONHOME
    UV_PROJECT_ENVIRONMENT="$target/venv" \
      UV_PYTHON_INSTALL_DIR="$target/python" \
      UV_CACHE_DIR="$work/uv-cache" \
      UV_LINK_MODE="copy" \
      "$target/runtime/uv" sync --frozen --no-config --no-default-groups --managed-python --no-build \
      --python "$python"
  ) || fail "Python could not be installed. Your previous version, if any, is unchanged.
Please check your connection and run the command again."

  "$target/venv/bin/python" -c "import av, ctranslate2, fastapi, faster_whisper, onnxruntime, rapidocr, uvicorn, yt_dlp" ||
    fail "The speech packages do not work on this Mac. Your previous version, if any, is unchanged."
  "$target/runtime/node" --version >/dev/null ||
    fail "Node.js does not work on this Mac. Your previous version, if any, is unchanged."
}

make_app() {
  local build="$work/insa-url.app" plist
  local unchanged="Your previous version, if any, is unchanged."
  osacompile -s -o "$build" "$target/mac/app.applescript" || fail "The app could not be created. $unchanged"
  plist="$build/Contents/Info.plist"
  cp "$target/mac/insa-url.icns" "$build/Contents/Resources/applet.icns"
  # Newer systems prefer the stock icon in the asset catalogue, so that goes.
  rm -f "${build:?}/Contents/Resources/Assets.car"
  plutil -remove CFBundleIconName "$plist" >/dev/null 2>&1 || true
  plutil -replace CFBundleIconFile -string applet "$plist"
  plutil -replace CFBundleIdentifier -string "$bundle_id" "$plist"
  plutil -replace CFBundleName -string insa-url "$plist"
  plutil -replace CFBundleShortVersionString -string "$VERSION" "$plist"
  printf '%s\n' "$support/insa.sh" >"$build/Contents/Resources/control-path.txt"
  # The changes above need a fresh local signature.
  codesign --force --deep --sign - "$build" >/dev/null 2>&1 || fail "The app could not be signed. $unchanged"
}

# Puts the new app where the old one was, and brings the old one back if that fails.
place_app() {
  mkdir -p "$HOME/Applications"
  rm -rf "${app:?}.old"
  [ ! -e "$app" ] || mv "$app" "$app.old"
  if ! mv "$work/insa-url.app" "$app"; then
    [ ! -e "$app.old" ] || mv "$app.old" "$app"
    fail "The app could not be copied to your Applications folder."
  fi
  rm -rf "${app:?}.old"
}

main() {
  case "$VERSION" in
  @*) fail "This copy of the installer has no version. Please use the one from the releases page." ;;
  esac
  [ -n "${HOME:-}" ] || fail "HOME is not set."
  check_mac

  support="$HOME/Library/Application Support/insa-url"
  app="$HOME/Applications/insa-url.app"
  bundle_id="com.kagusoftware.insa-url"
  base="${INSA_RELEASE_URL:-https://github.com/KaguSoftware/insta-tcp/releases/download/v$VERSION}"
  work="" target="" locked="" switched="no"
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM HUP

  if [ -e "$app" ] && ! grep -q "$bundle_id" "$app/Contents/Info.plist" 2>/dev/null; then
    fail "There is already a different app at $app. Please move it away first."
  fi

  mkdir -p "$support/versions" "$support/logs"
  local free
  free="$(df -Pk "$support" | awk 'NR==2 {print $4}')"
  [ "${free:-0}" -ge 3145728 ] ||
    fail "Please free some disk space first. insa-url needs at least 3 GB, and its speech models about 3 GB more."

  take_lock
  work="$(mktemp -d "$support/.download.XXXXXX")"

  local name="insa-url-$VERSION-mac-$arch.tar.gz" wanted actual
  say "Downloading insa-url $VERSION."
  fetch "$base/$name" "$work/$name"
  fetch "$base/$name.sha256" "$work/$name.sha256"

  wanted="$(awk 'NR==1 {print $1}' "$work/$name.sha256")"
  actual="$(shasum -a 256 "$work/$name" | awk '{print $1}')"
  if [ -z "$wanted" ] || [ "$wanted" != "$actual" ]; then
    fail "The download is damaged or was changed on the way. Nothing was installed."
  fi

  mkdir "$work/unpacked"
  tar -xzf "$work/$name" -C "$work/unpacked"
  [ -f "$work/unpacked/insa-url/scripts/run.mjs" ] || fail "The download is incomplete. Nothing was installed."

  # A folder of its own each time, so the version in use is never written over.
  # Python environments cannot be moved, so it is built where it will stay.
  target="$support/versions/$VERSION-$(date +%Y%m%d%H%M%S)-$$"
  mv "$work/unpacked/insa-url" "$target"

  install_python
  make_app

  # From here on the new version is used.
  local previous=""
  previous="$(cat "$support/current" 2>/dev/null || true)"
  if [ -f "$support/insa.sh" ]; then
    # An open copy of the old app is closed first, then what it was running.
    pkill -f "$app/Contents/MacOS/applet" >/dev/null 2>&1 || true
    /bin/bash "$support/insa.sh" stop >/dev/null 2>&1 || true
  fi
  place_app
  # Moved into place, so a script that is still running is never written over.
  local script
  for script in insa.sh uninstall.sh; do
    cp "$target/mac/$script" "$support/$script.new"
    mv -f "$support/$script.new" "$support/$script"
  done
  basename "$target" >"$support/current.new"
  mv -f "$support/current.new" "$support/current"
  switched="yes"

  # Older versions are removed; the data and models folders are never touched.
  local old
  for old in "${support:?}/versions"/*; do
    [ "$old" = "$target" ] || rm -rf "${old:?}"
  done

  say ""
  if [ -n "$previous" ]; then
    say "insa-url is updated to $VERSION. Your transcripts and settings are unchanged."
  else
    say "insa-url $VERSION is installed."
    say "The first time you transcribe, it downloads a speech model of about 1.6 GB."
  fi
  say "You can open it any time from the Applications folder in your home folder."
  if [ -z "${INSA_NO_OPEN:-}" ]; then
    say "Opening it now."
    # Started by the app's own update: the page is already open in the browser.
    if [ -n "${INSA_UPDATE:-}" ]; then
      mkdir -p "$support/run"
      : >"$support/run/no-browser"
    fi
    open "$app" || say "It could not be opened by itself. Please open it from your Applications folder."
  fi
}

main "$@"
