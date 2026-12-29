#!/usr/bin/env bash
# Exercise the service and adapter together without a desktop SDK or an old dist/.
set -euo pipefail
cd "$(dirname "$0")/.."
T3REX_CLI=$(scripts/test-server.sh)
T3REX_TEST_TOOLS=$(mktemp -d)
trap 'rm -rf "$T3REX_TEST_TOOLS"' EXIT
export T3REX_CLI T3REX_TEST_TOOLS
cargo build --locked --bin t3rex-core
target=$(cargo metadata --no-deps --format-version 1 | node -p "JSON.parse(require('fs').readFileSync(0)).target_directory")
install -m 755 "$target/debug/t3rex-core" "$T3REX_TEST_TOOLS/t3rex-core"
node scripts/assets.mjs "$T3REX_TEST_TOOLS"
node --test --test-concurrency=3 test/{server,drivers,service}.integration.ts
