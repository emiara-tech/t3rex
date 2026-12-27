#!/bin/bash
set -eu
mkdir -p .research
app="dist/Trial.app/Contents"
mkdir -p "$app/MacOS"
test -f dist/T3Rex.app/Contents/Info.plist || integration/package.sh
npm run build
ditto dist/Assets "$app/Resources"
cp dist/T3Rex.app/Contents/Info.plist "$app/"
swiftc -swift-version 5 -D TRIAL -target "$(uname -m)-apple-macos14.0" -I .build/release .build/release/SwiftTerm.o Sources/T3Rex/[A-Z]*.swift test/native/main.swift -o "$app/MacOS/T3Rex"
"$app/MacOS/T3Rex"
