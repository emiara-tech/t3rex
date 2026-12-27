#!/usr/bin/env bash
# Test the actual Exact conversion on a Swift toolchain with Foundation.
set -euo pipefail
cd "$(dirname "$0")/.."
source upstream/versions.env
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
file=host/macos/swift/ControlTrace.swift
git -C .research/exact archive "$EXACT_REV" "$file" | tar -xf - -C "$tmp"
test_case() {
  sed -n '/private nonisolated static func luma(/,/^  }/p' "$tmp/$file" >"$tmp/method"
  sed "/^  \/\/ INSERT/r $tmp/method" upstream/repro/trace.swift >"$tmp/main.swift"
  swiftc -swift-version 5 "$tmp/main.swift" -o "$tmp/trace"
}
if test_case 2>"$tmp/stock.log"; then
  "$tmp/trace"
  echo 'The installed Swift compiler also accepted the original overload.'
else
  grep -F "ambiguous use of 'withUnsafeMutableBytes'" "$tmp/stock.log" || { cat "$tmp/stock.log"; exit 1; }
fi
patch -s -d "$tmp" -p1 <upstream/0002-macos-trace-buffer.patch
test_case
"$tmp/trace"
echo 'The explicit raw buffer produced the expected padded-row and empty-image bytes.'
