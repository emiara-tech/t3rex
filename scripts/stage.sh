#!/usr/bin/env bash
# Copy the compiled helper and assets to a separate development bundle.
set -euo pipefail
cd "$(dirname "$0")/.."
platform=$(uname)
target=$(cargo metadata --no-deps --format-version 1 | node -p "JSON.parse(require('fs').readFileSync(0)).target_directory")
profile=debug
if [[ "${PROFILE:-}" == release ]]; then
  profile=release
  cargo build --bin t3rex-core --locked --release
else
  cargo build --bin t3rex-core --locked
fi
pnpm run assets
mkdir -p dist
if [[ "$platform" == Darwin ]]; then
  source_app=${1:-desktop/.exact/build/macos/T3RexExperimental.app}
  out=dist/T3RexExperimental.app
  test -d "$source_app/Contents/MacOS"
  ditto "$source_app" "$out"
  tools="$out/Contents/Helpers"
  assets="$out/Contents/Resources/Studio"
else
  source_app=${1:?Pass the Exact Linux build directory}
  out=dist/T3RexExperimental
  mkdir -p "$out"
  cp "$source_app/app" "$source_app/app.exact" "$out/"
  tools="$out/bin"
  assets="$out/assets"
fi
mkdir -p "$tools" "$assets"
cp "$target/$profile/t3rex-core" "$tools/t3rex-core"
cp dist/studio/bridge.cjs "$tools/"
cp dist/studio/{workspace.html,Notices.txt} "$assets/"
if [[ "$platform" == Darwin ]]; then
  codesign --force --sign - "$tools/t3rex-core"
  codesign --force --deep --sign - "$out"
  codesign --verify --deep --strict "$out"
fi
echo "$out"
