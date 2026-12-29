#!/usr/bin/env bash
# Distribution artifacts are built from source, never from an installed app.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 022
if [[ $(uname) == Linux ]] && ! command -v dpkg-deb >/dev/null; then
  echo 'Install dpkg for dpkg-deb. The Exact Linux release build needs it even for portable archives.' >&2
  exit 1
fi
pnpm exec node scripts/icon.mjs --check
PROFILE=release scripts/build.sh
version=$(node -p "require('./package.json').version")
tmp=$(mktemp -d "$PWD/dist/.package.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/products" "$tmp/check"
if [[ $(uname) == Darwin ]]; then
  app=T3RexExperimental.app
  archive="$tmp/products/T3Rex-$version-macos-arm64.zip"
  ditto -c -k --norsrc --noextattr --keepParent "dist/$app" "$archive"
  ditto -x -k "$archive" "$tmp/check"
  codesign --verify --deep --strict "$tmp/check/$app"
else
  app=T3RexExperimental
  archive="$tmp/products/T3Rex-$version-linux-x64.tar.gz"
  install -m755 packaging/linux/t3rex-experimental "dist/$app/t3rex-experimental"
  tar --sort=name --owner=0 --group=0 --numeric-owner -czf "$archive" -C dist "$app"
  tar -xzf "$archive" -C "$tmp/check"
  diff -qr "dist/$app" "$tmp/check/$app"
  # Only advertise a Debian package when linked with the tested Ubuntu ABI.
  if [[ -r /etc/os-release ]] && grep -qx 'ID=ubuntu' /etc/os-release &&
      grep -qx 'VERSION_ID="24.04"' /etc/os-release; then
    scripts/debian.sh "$tmp/check/$app" "$tmp/products/T3Rex-$version-ubuntu-24.04-amd64.deb" "$version" "$tmp"
  fi
fi
install -m755 scripts/install.sh "$tmp/products/install.sh"
install -m644 packaging/START-HERE.md "$tmp/products/START-HERE.md"
node scripts/verify-package.mjs "$tmp/check/$app" "$tmp/products"
bash "$tmp/products/install.sh" --check
if [[ -e dist/packages ]]; then
  mv dist/packages "$tmp/previous"
fi
mv "$tmp/products" dist/packages
echo 'Packages and checksums are in dist/packages.'
