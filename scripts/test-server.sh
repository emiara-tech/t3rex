#!/usr/bin/env bash
# Use an upstream T3 release for fixtures without installing it into the user's home.
set -euo pipefail
cd "$(dirname "$0")/.."
source upstream/versions.env
case $(uname -s)/$(uname -m) in
  Darwin/arm64) os=darwin-arm64; digest=$T3_TEST_DARWIN_ARM64_SHA256 ;;
  Linux/x86_64) os=linux-x64; digest=$T3_TEST_LINUX_X64_SHA256 ;;
  *) echo "No fixture release pinned for this system." >&2; exit 1 ;;
esac
mkdir -p .research
dir="$PWD/.research/server-$T3_TEST_VERSION-$os"
if [[ ! -x "$dir/t3" ]]; then
  temp=$(mktemp -d "$PWD/.research/server.XXXXXXXX")
  trap 'rm -rf "$temp"' EXIT
  url="https://github.com/pingdotgg/t3code/releases/download/v$T3_TEST_VERSION/t3-$T3_TEST_VERSION-$os.tar.gz"
  curl --proto '=https' --fail --location --silent --show-error --retry 3 -o "$temp/release.tar.gz" "$url"
  node --input-type=module - "$temp/release.tar.gz" "$digest" <<'JS'
import {createHash} from 'node:crypto'
import {createReadStream} from 'node:fs'
const hash = createHash('sha256')
for await (const part of createReadStream(process.argv[2])) hash.update(part)
if(hash.digest('hex')!==process.argv[3]) throw Error('Unexpected T3 release digest')
JS
  tar -xzf "$temp/release.tar.gz" -C "$temp"
  # The Darwin release includes the version in its top-level directory.
  root="$temp/t3-$os"
  [[ "$os" != darwin-* ]] || root="$temp/t3-$T3_TEST_VERSION-$os"
  if [[ ! -x "$root/t3" ]]; then
    echo "Missing executable in the verified $os T3 archive." >&2
    exit 1
  fi
  mv "$root" "$dir"
fi
echo "$dir/t3"
