#!/usr/bin/env bash
# Extract reviewed renderer sources by commit, even if the upstream worktree is dirty.
set -euo pipefail
cd "$(dirname "$0")/.."
source upstream/versions.env
repo=$(git -C "$1" rev-parse --show-toplevel)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
git -C "$repo" show "$T3_REV:apps/web/deps/$WORDS" >"$tmp/words.tgz"
node --input-type=module - "$tmp/words.tgz" "$WORDS_SHA256" <<'JS'
import { readFileSync } from "node:fs"
import { createHash } from "node:crypto"
if (createHash("sha256").update(readFileSync(process.argv[2])).digest("hex") !== process.argv[3]) {
  throw Error("The pinned Words archive does not match versions.env")
}
JS
git -C "$repo" show "$T3_REV:packages/shared/src/markdownStreamBlocks.ts" >"$tmp/markdownStreamBlocks.ts"
git -C "$repo" show "$T3_REV:packages/client-runtime/src/state/pendingUserInput.ts" >"$tmp/pendingUserInput.ts"
git -C "$repo" show "$T3_REV:apps/web/src/components/chat/MarkdownCodeBlock.logic.ts" |
  awk '/^const CODE_FENCE_LANGUAGE_REGEX/ {active=1} /^\/\/ Markdown reads/ {exit} active' |
  sed '${/^$/d;}' > "$tmp/fence.ts"
grep -q 'export function extractFenceTitle' "$tmp/fence.ts"
test "$(wc -l < "$tmp/fence.ts")" -lt 100
git -C "$repo" show "$T3_REV:LICENSE" >"$tmp/T3-LICENSE.txt"
tar -xf "$tmp/words.tgz" -C "$tmp" package/LICENSE.md package/NOTICE.md package/t3-fork.json package/dist/core.js package/dist/words.wasm
mkdir -p vendor/words/dist vendor/t3
cp "$tmp"/package/{LICENSE.md,NOTICE.md,t3-fork.json} vendor/words/
cp "$tmp"/package/dist/{core.js,words.wasm} vendor/words/dist/
cp "$tmp"/{fence,markdownStreamBlocks,pendingUserInput}.ts vendor/t3/
cp "$tmp/T3-LICENSE.txt" docs/
