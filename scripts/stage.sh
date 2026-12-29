#!/usr/bin/env bash
# Assemble a fresh app. Reusing a development directory can leave old helpers
# or a bundled Node runtime behind when changing profiles.
set -euo pipefail
cd "$(dirname "$0")/.."
platform=$(uname)
target=$(cargo metadata --no-deps --format-version 1 | node -p "JSON.parse(require('fs').readFileSync(0)).target_directory")
profile=debug
if [[ "${PROFILE:-}" == release ]]; then
  profile=release
  flags="--remap-path-prefix=$HOME=/builder"$'\x1f'"--remap-path-prefix=$PWD=/t3rex"
  CARGO_ENCODED_RUSTFLAGS="$flags" cargo build --bin t3rex-core --locked --release
else
  cargo build --bin t3rex-core --locked
fi
dest=${2:-dist}
node scripts/assets.mjs "$dest/studio"
tmp=$(mktemp -d "$dest/.stage.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
if [[ "$platform" == Darwin ]]; then
  source_app=${1:-desktop/.exact/build/macos/T3RexExperimental.app}
  name=T3RexExperimental.app
  out="$tmp/$name"
  test -d "$source_app/Contents/MacOS"
  ditto --norsrc --noextattr "$source_app" "$out"
  tools="$out/Contents/Helpers"
  assets="$out/Contents/Resources/Studio"
  scripts="$assets"
else
  source_app=${1:?Pass the Exact Linux build directory}
  name=T3RexExperimental
  out="$tmp/$name"
  mkdir -p "$out"
  install -m 755 "$source_app/app" "$out/app"
  install -m 644 "$source_app/app.exact" "$out/app.exact"
  tools="$out/bin"
  assets="$out/assets"
  scripts="$tools"
fi
mkdir -p "$tools" "$assets"
install -m 755 "$target/$profile/t3rex-core" "$tools/t3rex-core"
install -m 644 "$dest/studio/bridge.cjs" "$scripts/bridge.cjs"
cp "$dest/studio/"{workspace.html,Notices.txt} "$assets/"
if [[ "$profile" == release ]]; then
  scripts/runtime.sh "$tools" "$assets"
  node scripts/notices.mjs "$assets"
fi
if [[ "$platform" == Darwin ]]; then
  codesign --force --sign - "$tools/t3rex-core"
  if [[ -x "$tools/node" ]]; then
    codesign --force --sign - "$tools/node"
  fi
  codesign --force --sign - "$out"
  codesign --verify --deep --strict "$out"
fi
if [[ -e "$dest/$name" ]]; then
  mv "$dest/$name" "$tmp/previous"
fi
mv "$out" "$dest/$name"
echo "$dest/$name"
