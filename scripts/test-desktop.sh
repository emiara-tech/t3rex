#!/usr/bin/env bash
# Never drive the user's display or clipboard.
set -euo pipefail
cd "$(dirname "$0")/.."
suite=test/desktop.integration.ts
if [[ ${1:-} == package ]]; then
  suite=test/package.integration.ts
elif [[ ${1:-} == native ]]; then
  T3REX_CLI=$(scripts/test-server.sh)
  export T3REX_CLI
fi
if [[ $(uname) == Darwin ]]; then
  exec pnpm exec node --test "$suite"
fi
if [[ ${1:-} != package ]]; then
  test/host/linux.sh dist/T3RexExperimental
fi
unset WAYLAND_DISPLAY
export GDK_BACKEND=x11 XDG_SESSION_TYPE=x11 T3REX_TEST_XVFB=1
export GSK_RENDERER=cairo LIBGL_ALWAYS_SOFTWARE=1
exec xvfb-run -a -s '-screen 0 1440x900x24 -nolisten tcp' dbus-run-session -- pnpm exec node --test "$suite"
