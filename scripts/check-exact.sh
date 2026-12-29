#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Keep successful checks short in a parallel log. Preserve complete failures.
check() {
  local output
  if ! output=$(scripts/exact.sh "$@"); then
    printf '%s\n' "$output" >&2
    return 1
  fi
  printf '%s\n' "$output" | sed -n '1p; /^macos:/p; /: not proven/p; /^warning\[/p'
}
for file in desktop/*.contract; do
  check fmt --canonical --check "${file#desktop/}"
done
check check linux
check check macos
check test --target linux --target macos
check verify
