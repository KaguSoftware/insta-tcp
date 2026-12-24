#!/bin/bash
# Builds the macOS release files. Needs macOS or Linux tools, Node.js and pnpm.
#   bash packaging/mac/build.sh <output folder>
# Writes, for both kinds of Mac, insa-url-<version>-mac-<arch>.tar.gz and its .sha256,
# plus install.sh and uninstall.sh. The app itself is the same on both; only the
# bundled Node.js and uv differ.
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

main() {
  [ -n "${1:-}" ] || fail "Usage: build.sh <output folder>"
  local here repo icon
  here="$(cd "$(dirname "$0")" && pwd)"
  repo="$(cd "$here/../.." && pwd)"
  mkdir -p "$1"
  out="$(cd "$1" && pwd)"
  pins="$here/../shared/versions.json"
  # Node.js on Windows (Git Bash, when trying this out) needs a Windows path.
  if command -v cygpath >/dev/null 2>&1; then pins="$(cygpath -m "$pins")"; fi
  icon="$repo/packaging/icons/insa-url.icns"
  [ -f "$icon" ] || fail "The app icon is missing: packaging/icons/insa-url.icns"

  work="$(mktemp -d "${TMPDIR:-/tmp}/insa-build.XXXXXX")"
  trap 'rm -rf "${work:?}"' EXIT

  local version node_version uv_version python_version
  node_version="$(pin node)"
  uv_version="$(pin uv)"
  python_version="$(pin python)"

  # INSA_PAYLOAD reuses a payload that is already built.
  local payload="${INSA_PAYLOAD:-}"
  if [ -z "$payload" ]; then
    node "$repo/packaging/shared/payload.mjs" "$work/shared"
    payload="$work/shared/payload"
  fi
  version="$(tr -d '[:space:]' <"$payload/VERSION")"
  case "$version" in "" | *[!0-9A-Za-z.+-]*) fail "Unexpected version: $version" ;; esac

  local arch uv_arch root name
  for arch in arm64 x64; do
    uv_arch="x86_64"
    [ "$arch" = "x64" ] || uv_arch="aarch64"

    rm -rf "${work:?}/tree" "${work:?}/tools"
    root="$work/tree/insa-url"
    mkdir -p "$root/runtime" "$root/mac" "$work/tools"
    cp -R "$payload/." "$root/"

    local node_name="node-v$node_version-darwin-$arch" uv_name="uv-$uv_arch-apple-darwin"
    download "https://nodejs.org/dist/v$node_version/$node_name.tar.gz" "$(pin "node-$arch")" "$work/tools/node.tar.gz"
    download "https://github.com/astral-sh/uv/releases/download/$uv_version/$uv_name.tar.gz" \
      "$(pin "uv-$uv_arch")" "$work/tools/uv.tar.gz"
    tar -xzf "$work/tools/node.tar.gz" -C "$work/tools" "$node_name/bin/node"
    tar -xzf "$work/tools/uv.tar.gz" -C "$work/tools" "$uv_name/uv"
    cp "$work/tools/$node_name/bin/node" "$root/runtime/node"
    cp "$work/tools/$uv_name/uv" "$root/runtime/uv"
    chmod 755 "$root/runtime/node" "$root/runtime/uv"
    printf '%s\n' "$python_version" >"$root/runtime/python-version"

    cp "$here/insa.sh" "$here/uninstall.sh" "$here/app.applescript" "$root/mac/"
    cp "$icon" "$root/mac/insa-url.icns"

    name="insa-url-$version-mac-$arch.tar.gz"
    # Without this, macOS tar adds "._" files.
    COPYFILE_DISABLE=1 tar -czf "$out/$name" -C "$work/tree" insa-url
    (cd "$out" && shasum -a 256 "$name" >"$name.sha256")
    printf 'Built %s\n' "$out/$name"
  done

  sed "s/^VERSION=\"@VERSION@\"\$/VERSION=\"$version\"/" "$here/install.sh" >"$out/install.sh"
  grep -q "^VERSION=\"$version\"\$" "$out/install.sh" || fail "The version could not be written into install.sh."
  # The app's own update checks install.sh against this before running it.
  (cd "$out" && shasum -a 256 install.sh >install.sh.sha256)
  cp "$here/uninstall.sh" "$out/uninstall.sh"
}

main "$@"
