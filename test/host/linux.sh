#!/bin/bash
# Supply the directory containing Exact's app and app.exact.
set -euo pipefail
if [[ ${T3REX_TEST_XVFB:-} != 1 ]]; then
  unset WAYLAND_DISPLAY
  export T3REX_TEST_XVFB=1 XDG_SESSION_TYPE=x11 GSK_RENDERER=cairo LIBGL_ALWAYS_SOFTWARE=1
  exec xvfb-run -a -s '-screen 0 1440x900x24 -nolisten tcp' dbus-run-session -- bash "$0" "$@"
fi
source_dir=$(cd "$1" && pwd)
test -f "$source_dir/app.exact"
root=$(mktemp -d /tmp/t3rex-test-XXXXXXXX)
stage="$root/T3RexExperimental"
pid=
cleanup() {
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  rm -rf "$root"
}
trap cleanup EXIT
mkdir "$stage"
cp "$source_dir/app" "$source_dir/app.exact" "$stage"
mkdir "$stage/assets" "$stage/bin" "$stage/profile"
export HOME="$stage/profile" T3REX_TEST_EVENTS="$stage/events" GDK_BACKEND=x11
cat > "$stage/assets/workspace.html" <<'HTML'
<!doctype html><meta charset=utf-8><input autofocus id="entry">
<script>
const post = value => window.webkit.messageHandlers.studio.postMessage(value);
const send = data => post(JSON.stringify(data));
window.__packet = (channel, encoded) => {
  send({channel, value: atob(encoded)});
  if (channel === 'data') post('consumed');
};
entry.oninput = () => send({input: entry.value});
entry.onkeypress = e => send({key: e.key, character: e.charCode});
window.addEventListener('resize', () => send({width: innerWidth}));
post('ready');
post('status:Widget ready');
</script>
HTML
cat > "$stage/bin/t3rex-core" <<'SH'
#!/bin/sh
printf 'hello\n'
cat >> "$T3REX_TEST_EVENTS"
SH
chmod +x "$stage/bin/t3rex-core"
touch "$T3REX_TEST_EVENTS"
"$stage/app" >"$stage/host.log" 2>&1 &
pid=$!
expect() {
  for ((i=0; i<100; i++)); do
    if grep -qF "$1" "$T3REX_TEST_EVENTS"; then return; fi
    kill -0 "$pid" 2>/dev/null || break
    sleep .1
  done
  echo "Missing widget event $1" >&2
  cat "$stage/host.log" "$T3REX_TEST_EVENTS" >&2
  exit 1
}
expect '"channel":"data","value":"hello\n"'
window=$(xdotool search --onlyvisible --name 'T3Rex' | tail -1)
xdotool windowfocus "$window" windowsize "$window" 1180 742
expect '"width":'
# Exact toolbar across the top, below the GTK client-side decorations.
xdotool mousemove --window "$window" 65 75 click 1
expect '"channel":"command","value":"sessions"'
xdotool mousemove --window "$window" 915 75 click 1
expect '"channel":"command","value":"shell"'
xdotool mousemove --window "$window" 990 75 click 1
expect '"channel":"command","value":"agent"'
xdotool type --delay 40 'T3Rex'
expect '"input":"T3Rex"'
xdotool key --delay 50 ctrl+shift+u 0 3 b b space
expect '"input":"T3Rexλ"'
xdotool key --delay 50 ctrl+shift+u 0 3 b b Return
# Depending on WebKitGTK the input method either commits directly or
# exposes the Unicode character on keypress. Neither is an ordinary Return.
expect $'"input":"T3Rexλλ"\n"key":"Enter","character":955'
if grep -qF '"key":"Enter","character":13' "$T3REX_TEST_EVENTS"; then
  echo 'Unicode composition also emitted a carriage return' >&2
  exit 1
fi
xdotool key Return
expect '"key":"Enter","character":13'
echo 'Exact toolbar, WebKit, pipe, resize, keyboard and GTK input method passed.'
