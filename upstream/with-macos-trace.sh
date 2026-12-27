#!/usr/bin/env bash
# Scope the source fix to a development build of the pinned, project-local SDK.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
# shellcheck source=upstream/versions.env
source "$here/versions.env"
src="$here/../.research/exact"
file=host/macos/swift/ControlTrace.swift
patch="$here/0002-macos-trace-buffer.patch"
if [[ $(git -C "$src" rev-parse HEAD) != "$EXACT_REV" ]]; then
  echo 'Unexpected Exact source revision. Check upstream/versions.env.' >&2
  exit 1
fi
# Refuse unrelated edits and overlapping builds. Only undo our own change.
original=$(git -C "$src" rev-parse "HEAD:$file")
if [[ $(git -C "$src" hash-object "$file") != "$original" ]]; then
  echo "Expected the original $file in the local SDK. Check for an active build or edits." >&2
  exit 1
fi
git -C "$src" apply "$patch"
fixed=$(git -C "$src" hash-object "$file")
restore() {
  if [[ $(git -C "$src" hash-object "$file") != "$fixed" ]]; then
    echo "Leaving modified $file untouched. Review the local SDK." >&2
    exit 1
  fi
  git -C "$src" apply -R "$patch"
}
trap restore EXIT
"$@"
