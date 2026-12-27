#!/bin/sh
# Exact sets the provider's RUSTFLAGS itself. Add source remapping at the
# compiler boundary for the dedicated production host build directory.
set -eu
exec "$T3REX_RUSTC" "$@" \
  --remap-path-prefix="$HOME=/builder" \
  --remap-path-prefix="$T3REX_ROOT=/t3rex" \
  --remap-path-prefix="/tmp=/build" \
  --remap-path-prefix="$PWD=/sources"
