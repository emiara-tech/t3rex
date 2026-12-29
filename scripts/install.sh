#!/usr/bin/env bash
# Shipped next to SHA256SUMS in the desktop artifacts. No downloads, profile
# changes or server startup. System package managers own native dependencies.
set -euo pipefail
cd "$(dirname "$0")"
fail() { echo "$*" >&2; exit 1; }
check=false
portable=false
for option in "$@"; do
  case $option in
    --check) check=true ;;
    --portable) portable=true ;;
    -h|--help) echo 'Usage: bash install.sh [--check] [--portable]'; exit 0 ;;
    *) fail 'Use bash install.sh [--check] [--portable].' ;;
  esac
done

shopt -s nullglob
case $(uname -s)/$(uname -m) in
  Darwin/arm64)
    if $portable; then fail 'Portable archives are for Linux.'; fi
    kind=mac
    files=(T3Rex-*-macos-arm64.zip)
    hash=(shasum -a 256)
    ;;
  Linux/x86_64)
    hash=(sha256sum)
    arch=(t3rex-experimental-*.pkg.tar.zst)
    deb=(T3Rex-*-ubuntu-24.04-amd64.deb)
    if ! $portable && (( ${#arch[@]} )) && command -v pacman >/dev/null; then
      kind=arch
      files=("${arch[@]}")
    elif ! $portable && (( ${#deb[@]} )) && grep -qx 'ID=ubuntu' /etc/os-release &&
        grep -qx 'VERSION_ID="24.04"' /etc/os-release; then
      kind=ubuntu
      files=("${deb[@]}")
    else
      kind=portable
      files=(T3Rex-*-linux-x64.tar.gz)
    fi
    ;;
  *) fail 'Choose a build for Apple silicon or x86-64 Linux.' ;;
esac

(( ${#files[@]} == 1 )) || fail 'Unpack one matching desktop artifact with its SHA256SUMS and install.sh in the same directory.'
package=${files[0]}
digest=$("${hash[@]}" "$package")
grep -Fxq -- "$digest" SHA256SUMS || fail "Checksum failed for $package. Obtain a fresh copy from a trusted build."
echo "Verified $package"
case $kind in
  arch|ubuntu)
    if [[ $kind == arch ]]; then
      install=(sudo pacman -U "./$package")
    else
      install=(sudo apt install "./$package")
    fi
    echo "System package and dependencies via ${install[*]}"
    if $check; then exit 0; fi
    "${install[@]}"
    echo 'Open T3Rex Experimental from the application menu or run t3rex-experimental.'
    ;;
  mac)
    target="$HOME/Applications"
    app=T3RexExperimental.app
    ;;
  portable)
    target="$HOME/.local/opt"
    app=T3RexExperimental
    ;;
esac

if [[ $kind == portable || $kind == mac ]]; then
  echo "Per-user install in $target/$app"
  if $check; then
    stage=$(mktemp -d)
  else
    [[ ! -e "$target/$app" && ! -L "$target/$app" ]] || fail 'An app already exists there. Move it aside before installing.'
    mkdir -p "$target"
    stage=$(mktemp -d "$target/.t3rex.XXXXXXXX")
  fi
  trap 'rm -rf "$stage"' EXIT
  if [[ $kind == mac ]]; then
    ditto -x -k "$package" "$stage"
    codesign --verify --deep --strict "$stage/$app"
    launch="$target/$app"
  else
    tar -xzf "$package" -C "$stage"
    "$stage/$app/t3rex-experimental" --check
    launch="$target/$app/t3rex-experimental"
  fi
  if $check; then exit 0; fi
  mv "$stage/$app" "$target/"
  echo "Open $launch"
fi
echo 'On first launch, choose Set up T3Rex to connect an agent or start with a shell.'
