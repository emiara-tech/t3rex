#!/usr/bin/env bash
# Keep CLI-only checks independent of Xcode, GTK and the Linux provider SDK.
set -euo pipefail
cd "$(dirname "$0")/.."
source upstream/versions.env
compiler=${EXACT_BIN:-"$PWD/.research/bin/exact"}
if [[ -z ${EXACT_BIN:-} && ( ! -x "$compiler" || ! -f "$compiler.rev" || $(cat "$compiler.rev") != "$EXACT_REV" ) ]]; then
  scripts/setup-exact.sh --cli-only >&2
fi
[[ "$compiler" == /* ]] || compiler="$PWD/$compiler"
cd desktop
exec "$compiler" "$@"
