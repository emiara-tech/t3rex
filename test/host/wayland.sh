#!/usr/bin/env bash
# Test the installed package with the Wayland backend only. Both the compositor
# and the client use a new runtime directory, session bus and clipboard.
set -euo pipefail
cd "$(dirname "$0")/../.."
unset DISPLAY XAUTHORITY WAYLAND_SOCKET WAYLAND_DISPLAY SWAYSOCK I3SOCK DBUS_SESSION_BUS_ADDRESS
export XDG_SESSION_TYPE=wayland GDK_BACKEND=wayland GSK_RENDERER=cairo LIBGL_ALWAYS_SOFTWARE=1
export WLR_BACKENDS=headless WLR_RENDERER=pixman WLR_LIBINPUT_NO_DEVICES=1
exec dbus-run-session -- bash -seu <<'SESSION'
runtime=$(mktemp -d /tmp/t3rex-wayland-XXXXXXXX)
export XDG_RUNTIME_DIR="$runtime"
cat > "$runtime/config" <<'CONFIG'
xwayland disable
output HEADLESS-1 mode 1440x900
focus_follows_mouse no
seat seat0 fallback true
CONFIG
HOME="$runtime" sway --config "$runtime/config" >"$runtime/log" 2>&1 &
pid=$!
cleanup() {
  kill "$pid" 2>/dev/null || true
  wait "$pid" || true
  rm -rf "$runtime"
}
trap cleanup EXIT
for ((i=0; i<100; i++)); do
  if ! kill -0 "$pid" 2>/dev/null; then cat "$runtime/log" >&2; exit 1; fi
  if [[ -S "$runtime/wayland-1" || -S "$runtime/wayland-0" ]]; then break; fi
  sleep .05
done
for socket in "$runtime"/wayland-*; do
  if [[ -S "$socket" ]]; then export WAYLAND_DISPLAY="${socket##*/}"; fi
done
for socket in "$runtime"/sway-ipc.*."$pid".sock; do
  if [[ -S "$socket" ]]; then export SWAYSOCK="$socket"; fi
done
test -S "$runtime/$WAYLAND_DISPLAY" && test -S "$SWAYSOCK"
swaymsg -t get_version -r >/dev/null
export T3REX_TEST_WAYLAND=1
pnpm exec node --test test/package.integration.ts
SESSION
