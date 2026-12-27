#!/usr/bin/env bash
# Check a provider-only release with the CLI receipt from check-linux.sh.
set -euo pipefail
case $(uname -m) in
  x86_64) deb=amd64 ;;
  aarch64) deb=arm64 ;;
  *) exit 1 ;;
esac
test "$(jq -r .verdict "$1")" = pass
test "$(jq -r .result.build_mode "$1")" = local-cargo
protocol=$(jq -r .result.host.protocol "$1")
[[ $protocol == "linux-$(uname -m)/"*"/rust-module-v4" ]]
package=$(jq -r .result.debian_package "$1")
test "$(dpkg-deb -f "$package" Architecture)" = "$deb"
echo "Linked $protocol and packaged $deb."
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
dpkg-deb -x "$package" "$tmp"
binary="$tmp/usr/lib/org.example.widgetreader/app"
test -x "$binary"
export GDK_BACKEND=x11 XDG_SESSION_TYPE=x11 GSK_RENDERER=cairo GTK_A11Y=none
export HOME="$tmp" XDG_RUNTIME_DIR="$tmp" GIO_USE_VFS=local
unset WAYLAND_DISPLAY
xvfb-run -a -s '-screen 0 1024x768x24 -nolisten tcp' dbus-run-session -- \
  bash "$(dirname "$0")/field-input.sh" "$binary" "$tmp"
