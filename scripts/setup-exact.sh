#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
source upstream/versions.env
case ${1:-} in
  ''|--cli-only) ;;
  *) echo 'Usage: scripts/setup-exact.sh [--cli-only]' >&2; exit 2 ;;
esac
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
if [[ ${EXACT_CLI_CACHED:-false} != true || ! -x "$bin/exact" || ! -f "$bin/exact.rev" || $(cat "$bin/exact.rev") != "$EXACT_REV" ]]; then
  (cd "$src" && cargo build --locked -p exact-cli --bin exact)
  target=$(cd "$src" && cargo metadata --no-deps --format-version 1 | node -p "JSON.parse(require('fs').readFileSync(0)).target_directory")
  # A hostless session can still be executing the previous copy.
  next=$(mktemp "$bin/.exact.XXXXXXXX")
  trap 'rm -f "$next"' EXIT
  install -m 755 "$target/debug/exact" "$next"
  mv -f "$next" "$bin/exact"
  echo "$EXACT_REV" > "$bin/exact.rev"
fi
if [[ ${1:-} == --cli-only ]]; then
  exec "$bin/exact" --version
fi
if [[ $(uname) == Linux ]]; then
  scripts/linux-sdk.sh "$src" "$bin"
elif [[ $(uname) == Darwin ]]; then
  # Exact builds Apple archives offline. A CLI build alone leaves out
  # dependencies used by the native host and the release standard library.
  (
    cd "$src"
    cargo fetch --locked
    # Match the pinned Exact catalogue's build-std bootstrap. Restrict it to
    # fetching the locked rust-src manifest with the pinned compiler.
    RUSTC_BOOTSTRAP=1 cargo fetch --locked --target aarch64-apple-darwin \
      --manifest-path "$(rustc --print sysroot)/lib/rustlib/src/rust/library/Cargo.toml"
  )
fi
"$bin/exact" --version
