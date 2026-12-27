#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source upstream/versions.env
src="$PWD/.research/exact"
bin="$PWD/.research/bin"
mkdir -p "$bin"
if [[ ! -e "$src/.git" ]]; then
  git init -q "$src"
  git -C "$src" remote add origin https://github.com/expo/exact.git
fi
if ! git -C "$src" rev-parse --verify -q HEAD >/dev/null; then
  git -C "$src" fetch --depth 1 origin "$EXACT_REV"
  git -C "$src" checkout --detach "$EXACT_REV"
fi
[[ $(git -C "$src" rev-parse HEAD) == "$EXACT_REV" ]] || {
  echo "Expected Exact $EXACT_REV in .research/exact. Move that checkout aside and rerun setup." >&2
  exit 1
}
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-4}
# This Contract app links native views. Exact's optional web and TypeScript
# toolchain is not used by either desktop build.
(cd "$src" && cargo build --locked -p exact-cli --bin exact)
cp "$src/target/debug/exact" "$bin/exact"
if [[ $(uname) == Linux ]]; then
  scripts/linux-sdk.sh "$src" "$bin"
fi
"$bin/exact" --version
