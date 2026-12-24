#!/bin/bash
# Builds the macOS release files. Needs a Mac, Node.js, pnpm and desktop/ installed
# (pnpm install in desktop/, then node desktop/node_modules/electron/install.js).
#   bash packaging/mac/build.sh <output folder>
# Writes, for both kinds of Mac, insa-url-<version>-mac-<arch>.tar.gz and .dmg, each with
# its .sha256, plus install.sh, install.sh.sha256 and uninstall.sh.
set -euo pipefail

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

# pin <key> : a value from packaging/shared/versions.json
pin() {
  node -e 'const v = require(process.argv[1]); const x = v[process.argv[2]] ?? v.macSha256[process.argv[2]]; if (!x) process.exit(1); process.stdout.write(x)' \
    "$pins" "$1" || fail "versions.json has no $1."
}

# download <url> <sha256> <file>
download() {
  curl --proto "=https" --proto-redir "=https" --tlsv1.2 --fail --location --retry 3 --silent --show-error \
    --output "$3" "$1"
  local actual
  actual="$(shasum -a 256 "$3" | awk '{print $1}')"
  [ "$actual" = "$2" ] || fail "The checksum of $1 does not match versions.json."
}

checksum() {
  (cd "$out" && shasum -a 256 "$1" >"$1.sha256")
}

# Ad hoc, and without the hardened runtime: that is only needed for notarizing, and with
# no team to compare it would refuse to load Electron's own framework. Without it,
# V8 needs no entitlements either.
sign() {
  codesign --force --sign - --timestamp=none "$1" || fail "Could not sign $1."
}

# Inside out: every signature seals the ones below it, so those must be final first.
sign_app() {
  local app="$1" file name

  # Programs and libraries that are not the main program of a bundle (uv, dylibs,
  # the crash handler). A bundle's main program is signed with its bundle.
  find "$app/Contents" -type f \( -perm -100 -o -name '*.dylib' -o -name '*.node' -o -name '*.so' \) -print >"$work/programs"
  while IFS= read -r file; do
    name="${file##*/}"
    case "$file" in
    */Contents/MacOS/*) continue ;;
    */"$name".framework/Versions/*/"$name") continue ;;
    esac
    case "$(file -b "$file")" in
    *Mach-O*) sign "$file" ;;
    esac
  done <"$work/programs"

  # The helper apps and frameworks, deepest first.
  find "$app/Contents" -depth -type d \( -name '*.app' -o -name '*.framework' \) -print >"$work/bundles"
  while IFS= read -r file; do
    sign "$file"
  done <"$work/bundles"

  sign "$app"
  codesign --verify --deep --strict --verbose=2 "$app" || fail "The signature of $app is not valid."
}

# make_dmg <folder> <file> : hdiutil now and then answers "Resource busy" on GitHub's Macs.
make_dmg() {
  local try
  for try in 1 2 3 4 5; do
    if hdiutil create -volname insa-url -srcfolder "$1" -fs HFS+ -format UDZO -ov "$2"; then return 0; fi
    [ "$try" = "5" ] || sleep "$((try * 5))"
  done
  fail "The disk image could not be made."
}

# build_app <arch> : the shell, the payload and uv in one signed app, then packed twice.
build_app() {
  local arch="$1" uv_arch="x86_64"
  [ "$arch" = "x64" ] || uv_arch="aarch64"

  local output folder tree="$work/tree-$arch" app content name
  output="$(node "$repo/desktop/build.mjs" "$work/shell-$arch" --platform darwin --arch "$arch")" ||
    fail "desktop/build.mjs failed for $arch."
  printf '%s\n' "$output"
  folder="$(printf '%s\n' "$output" | tail -n 1 | tr -d '\r')"
  [ -d "$folder/insa-url.app/Contents/MacOS" ] || fail "desktop/build.mjs left no insa-url.app in '$folder'."

  mkdir -p "$tree"
  app="$tree/insa-url.app"
  mv "$folder/insa-url.app" "$app"
  grep -q "<string>$bundle_id</string>" "$app/Contents/Info.plist" || fail "The app does not have the id $bundle_id."
  [ -f "$app/Contents/MacOS/insa-url" ] || fail "The app's program is not called insa-url."

  content="$app/Contents/Resources/payload"
  rm -rf "${content:?}"
  mkdir -p "$content/bin"
  cp -R "$payload/." "$content/"
  cp "$pins" "$content/versions.json"
  cp "$here/uninstall.sh" "$content/uninstall.sh"
  local uv_name="uv-$uv_arch-apple-darwin"
  download "https://github.com/astral-sh/uv/releases/download/$uv_version/$uv_name.tar.gz" \
    "$(pin "uv-$uv_arch")" "$work/uv-$arch.tar.gz"
  tar -xzf "$work/uv-$arch.tar.gz" -C "$work" "$uv_name/uv"
  cp "$work/$uv_name/uv" "$content/bin/uv"
  chmod 755 "$content/bin/uv"

  sign_app "$app"

  name="insa-url-$version-mac-$arch.tar.gz"
  # Without this, macOS tar adds "._" files.
  COPYFILE_DISABLE=1 tar -czf "$out/$name" -C "$tree" insa-url.app
  checksum "$name"
  printf 'Built %s\n' "$out/$name"

  name="insa-url-$version-mac-$arch.dmg"
  ln -s /Applications "$tree/Applications"
  make_dmg "$tree" "$out/$name"
  checksum "$name"
  printf 'Built %s\n' "$out/$name"
  rm -rf "${tree:?}" "${work:?}/shell-$arch"
}

main() {
  [ -n "${1:-}" ] || fail "Usage: build.sh <output folder>"
  local tool
  for tool in node curl shasum codesign hdiutil file; do
    command -v "$tool" >/dev/null 2>&1 || fail "$tool is missing. This build needs a Mac with Node.js."
  done
  here="$(cd "$(dirname "$0")" && pwd)"
  repo="$(cd "$here/../.." && pwd)"
  mkdir -p "$1"
  out="$(cd "$1" && pwd)"
  pins="$here/../shared/versions.json"
  # Node.js on Windows (Git Bash, when trying this out) needs a Windows path.
  if command -v cygpath >/dev/null 2>&1; then pins="$(cygpath -m "$pins")"; fi
  bundle_id="com.kagusoftware.insa-url"

  work="$(mktemp -d "${TMPDIR:-/tmp}/insa-build.XXXXXX")"
  trap 'rm -rf "${work:?}"' EXIT

  uv_version="$(pin uv)"

  # INSA_PAYLOAD reuses a payload that is already built.
  payload="${INSA_PAYLOAD:-}"
  if [ -z "$payload" ]; then
    node "$repo/packaging/shared/payload.mjs" "$work/shared"
    payload="$work/shared/payload"
  fi
  version="$(tr -d '[:space:]' <"$payload/VERSION")"
  case "$version" in "" | *[!0-9A-Za-z.+-]*) fail "Unexpected version: $version" ;; esac

  local arch
  for arch in arm64 x64; do
    build_app "$arch"
  done

  sed "s/^VERSION=\"@VERSION@\"\$/VERSION=\"$version\"/" "$here/install.sh" >"$out/install.sh"
  grep -q "^VERSION=\"$version\"\$" "$out/install.sh" || fail "The version could not be written into install.sh."
  # The app's own update checks install.sh against this before running it.
  checksum install.sh
  cp "$here/uninstall.sh" "$out/uninstall.sh"
}

main "$@"
