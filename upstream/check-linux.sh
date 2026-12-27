#!/usr/bin/env bash
# Verify the proposal in a disposable source tree. Leave the product SDK intact.
set -euo pipefail
cd "$(dirname "$0")/.."
source upstream/versions.env
root=$PWD
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
src="$tmp/exact"
cli="$tmp/bin/exact"
mkdir -p "$src" "$tmp/bin" "$tmp/field" "$tmp/plain"
if git -C .research/exact cat-file -e "$EXACT_REV^{commit}" 2>/dev/null; then
  git -C .research/exact archive "$EXACT_REV" | tar -xf - -C "$src"
else
  git init -q "$src"
  git -C "$src" fetch --depth 1 https://github.com/expo/exact.git "$EXACT_REV"
  git -C "$src" checkout -q --detach "$EXACT_REV"
fi
# Remove the iframe from the refusal repro to leave only a linked GTK view.
cp -R upstream/repro/iframe/{app.json,modules} "$tmp/field"
sed '/iframe src=/d' upstream/repro/iframe/app.contract >"$tmp/field/app.contract"
printf 'component App:\n  view:\n    text "Hello"\n' >"$tmp/plain/app.contract"
export CARGO_PROFILE_DEV_DEBUG=0 CARGO_PROFILE_TEST_DEBUG=0 CARGO_BUILD_JOBS=${CARGO_BUILD_JOBS:-3}
build() {
  (cd "$src" && cargo build --locked -p exact-cli --bin exact)
  cp "$src/target/debug/exact" "$cli"
}
refusal() {
  local message=$1
  shift
  if "$cli" "$@" >"$tmp/refusal" 2>&1; then
    echo "Expected a refusal for $*" >&2
    return 1
  fi
  grep -F "$message" "$tmp/refusal" || { cat "$tmp/refusal"; return 1; }
}
build
(cd upstream/repro/iframe && refusal 'This Linux window has no' check linux)
if [[ $(uname -m) == aarch64 ]]; then
  (cd "$tmp/field" && refusal 'Linux x86-64' build linux --plan)
fi
(
  cd "$src"
  patch --batch -p1 <"$root/upstream/0001-linux-arm64-provider.patch"
  rustfmt --check --edition 2021 --config skip_children=true cli/src/ops/linux.rs \
    cli/src/ops/linux/tests.rs host/linux/api/src/presenter.rs
  cargo test --locked -p exact-cli --lib ops::linux::tests::
)
build
if [[ $(uname -m) == aarch64 ]]; then
  (cd "$tmp/plain" && refusal 'Linux x86-64' build linux --plan)
fi
scripts/linux-sdk.sh "$src" "$tmp/bin"
(
  cd "$tmp/field"
  "$cli" check linux
  "$cli" build linux --release --version 1.0 --json >receipt.json || { cat receipt.json; exit 1; }
  "$root/upstream/check-field.sh" receipt.json
)
