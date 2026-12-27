#!/usr/bin/env bash
# Release packages carry the official executable and its complete notices.
set -euo pipefail
cd "$(dirname "$0")/.."
source upstream/versions.env
case $(uname -s)/$(uname -m) in
  Darwin/arm64) name=darwin-arm64; archive=tar.gz; digest=$NODE_DARWIN_ARM64_SHA256 ;;
  Linux/x86_64) name=linux-x64; archive=tar.xz; digest=$NODE_LINUX_X64_SHA256 ;;
  *) echo 'No pinned Node distribution for this host.' >&2; exit 1 ;;
esac
package="node-v$NODE_RELEASE-$name"
file="$package.$archive"
mkdir -p .research
tmp=$(mktemp -d "$PWD/.research/node.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
if [[ ! -f ".research/$file" ]]; then
  curl --proto '=https' --fail --location --silent --show-error --retry 3 \
    -o "$tmp/$file" "https://nodejs.org/dist/v$NODE_RELEASE/$file"
  mv "$tmp/$file" .research/
fi
node --input-type=module - ".research/$file" "$digest" <<'JS'
import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
const hash = createHash('sha256')
for await (const part of createReadStream(process.argv[2])) hash.update(part)
if (hash.digest('hex') !== process.argv[3]) throw Error('Unexpected Node archive digest')
JS
tar -xf ".research/$file" -C "$tmp" "$package/bin/node" "$package/LICENSE"
install -m 755 "$tmp/$package/bin/node" "$1/node"
install -m 644 "$tmp/$package/LICENSE" "$2/Node-LICENSE.txt"
[[ $("$1/node" -v) == "v$NODE_RELEASE" ]]
