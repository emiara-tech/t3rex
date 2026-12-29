#!/usr/bin/env bash
# Resolve workspace-specific Cargo configuration, including CARGO_TARGET_DIR.
set -euo pipefail
cd "${1:-.}"
cargo metadata --no-deps --format-version 1 | node -p "JSON.parse(require('fs').readFileSync(0)).target_directory"
