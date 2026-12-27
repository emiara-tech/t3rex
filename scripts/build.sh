#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
compiler=${EXACT_BIN:-"$PWD/.research/bin/exact"}
if [[ ! -x "$compiler" ]]; then
  echo 'Run scripts/setup-exact.sh first or set EXACT_BIN to the pinned compiler.' >&2
  exit 1
fi
case $(uname -s)/$(uname -m) in
  Darwin/arm64) platform=macos ;;
  Linux/x86_64) platform=linux ;;
  *) echo 'Supported build hosts are Apple silicon and x86-64 Linux.' >&2; exit 1 ;;
esac
args=(build "$platform" --json)
host=desktop
if [[ "${PROFILE:-}" == release ]]; then
  args+=(--release --version "$(node -p "require('./package.json').version.split('-')[0]")")
  if [[ "$platform" == linux ]]; then
    # A release uses a separate cache because the native provider cache key
    # does not include compiler source remapping.
    host=dist/linux-host
    mkdir -p "$host"
    rsync -rt --delete --exclude=/target --exclude=/.exact desktop/ "$host/"
  fi
fi
mkdir -p dist
report="$PWD/dist/exact-$platform.json"
build=("$compiler")
if [[ "$platform" == macos && "${PROFILE:-}" != release && "$compiler" == "$PWD/.research/bin/exact" ]]; then
  build=("$PWD/upstream/with-macos-trace.sh" "$compiler")
fi
echo "Building the $platform host with Exact…"
(
  if [[ "$host" == dist/linux-host ]]; then
    T3REX_RUSTC=$(rustup which rustc)
    export T3REX_RUSTC T3REX_ROOT="$PWD" RUSTC="$PWD/scripts/linux-rustc.sh"
  fi
  cd "$host" && "$compiler" check "$platform" && "${build[@]}" "${args[@]}" >"$report"
) || {
  test ! -s "$report" || cat "$report" >&2
  exit 1
}
bundle=$(node -e '
  const {result,verdict}=require(process.argv[1])
  if(verdict!=="pass"||!result?.bundle)throw Error("Exact did not produce a desktop bundle")
  console.log(result.bundle)
' "$report")
scripts/stage.sh "$bundle"
