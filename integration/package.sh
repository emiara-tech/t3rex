#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
swift build -c release
bin=$(swift build -c release --show-bin-path)
for mode in Workspace Companion; do
  name="T3Rex $mode"
  app="dist/$name.app"
  dir="$app/Contents"
  mkdir -p "$dir/MacOS" "$dir/Resources"
  cp "$bin/T3Rex" "$dir/MacOS/"
  cp LICENSE docs/SwiftTerm-LICENSE.txt "$dir/Resources/"
  rex=false
  if [ "$mode" = Companion ]; then rex=true; fi
  cat > "$dir/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleName</key><string>$name</string>
<key>CFBundleExecutable</key><string>T3Rex</string>
<key>CFBundleIdentifier</key><string>tech.emiara.t3rex.$mode</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>CFBundleShortVersionString</key><string>0.1</string>
<key>LSMinimumSystemVersion</key><string>14.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>RexCompanion</key><$rex/>
<key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
EOF
  codesign --force --sign - "$app"
done
