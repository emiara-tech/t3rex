#!/usr/bin/env bash
# Reconstruct the source SDK consumed by exact-cli's Linux provider linker.
set -euo pipefail
src=$(cd "$1" && pwd)
dest=$(cd "$2" && pwd)
sdk="$dest/linux-sdk"
mkdir -p "$sdk"
# sdk_identity rejects symlinks and hashes every entry. Keep build outputs outside.
rsync -rt --delete --exclude=/.git --exclude=/target --exclude=node_modules \
  --exclude=/llp/current --exclude=/game/fixtures/storm/game --exclude=/docs/site/CLAUDE.md \
  "$src/" "$sdk/"
temp=$(mktemp -d)
trap 'rm -rf "$temp"' EXIT
cd "$temp"
mkdir src
echo 'fn main() {}' > src/main.rs
cat > Cargo.toml <<EOF
[workspace]
resolver = "2"
[package]
name = "exact-linux-provider"
version = "0.1.0"
edition = "2021"
publish = false
[dependencies]
exact-linux = { path = "$sdk/host/linux", features = ["providers", "desktop"] }
EOF
# Resolve only the selected subset of Exact's own dependency lock.
cp "$sdk/Cargo.lock" .
cp "$sdk/rust-toolchain.toml" .
cargo fetch --target "$(rustc -vV | sed -n 's/^host: //p')"
cp Cargo.lock "$sdk/Provider.lock"
