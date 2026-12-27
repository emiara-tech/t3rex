#!/usr/bin/env bash
# Only called under the private X display started by check-field.sh.
set -euo pipefail
export HOME="$2"
"$1" >"$2/log" 2>&1 &
app=$!
cleanup() {
  if [[ $? != 0 ]]; then cat "$2/log"; fi
  kill "$app" 2>/dev/null || true
  wait "$app" 2>/dev/null || true
}
trap 'cleanup "$@"' EXIT
window=$(timeout 15 xdotool search --sync --onlyvisible --all --pid "$app" --name 'Widget reader' | head -1)
xdotool windowfocus "$window" windowsize "$window" 540 360
xdotool mousemove --sync --window "$window" 95 72 click 1
xdotool type --delay 25 'Exact GTK field'
xdotool key ctrl+a ctrl+c
value=$(timeout 4 xclip -selection clipboard -o)
test "$value" = 'Exact GTK field'
echo 'Typed into the linked GTK field and copied its selection.'
