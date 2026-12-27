#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
swift build -c release
bin=$(swift build -c release --show-bin-path)
npm run build
name="T3Rex"
app="dist/$name.app"
dir="$app/Contents"
mkdir -p "$dir/MacOS" "$dir/Resources"
cp "$bin/T3Rex" "$dir/MacOS/"
ditto dist/Assets "$dir/Resources"
cp -f LICENSE docs/*LICENSE.txt "$dir/Resources/"
mkdir -p dist/App.iconset
swift integration/Icon.swift dist/App.iconset
iconutil -c icns dist/App.iconset -o "$dir/Resources/App.icns"
cat > "$dir/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>$name</string>
<key>CFBundleIconFile</key><string>App</string>
<key>CFBundleExecutable</key><string>T3Rex</string>
<key>CFBundleIdentifier</key><string>tech.emiara.t3rex.studio</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>0.2</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>CFBundleDocumentTypes</key><array><dict>
<key>CFBundleTypeRole</key><string>Viewer</string>
<key>LSHandlerRank</key><string>Alternate</string>
<key>LSItemContentTypes</key><array><string>public.folder</string></array>
</dict></array>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
EOF
codesign --force --sign - "$app"
