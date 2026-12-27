#!/usr/bin/env bash
# Called in an unprivileged staging tree. This script never installs packages.
set -euo pipefail
cd "$(dirname "$0")/.."
app=$1
output=$2
version=${3/-/\~}
deb="$4/debian"
id=tech.emiara.t3rex.exact
name=t3rex-experimental
root="$deb/usr/lib/$name"
mkdir -p "$deb/DEBIAN" "$deb/usr/bin" "$root"
cp -R "$app/." "$root"
ln -s "../lib/$name/$name" "$deb/usr/bin/$name"
ln -s "../lib/$name/bin/t3rex-core" "$deb/usr/bin/t3rex-core"
install -Dm644 "packaging/linux/$id.desktop" "$deb/usr/share/applications/$id.desktop"
install -Dm644 packaging/icon.svg "$deb/usr/share/icons/hicolor/scalable/apps/$id.svg"
install -Dm644 packaging/linux/$name.apparmor "$deb/etc/apparmor.d/$name"
install -Dm644 "$root/assets/Notices.txt" "$deb/usr/share/doc/$name/copyright"
install -m755 packaging/linux/{postinst,prerm} "$deb/DEBIAN/"
echo "/etc/apparmor.d/$name" >"$deb/DEBIAN/conffiles"
if command -v desktop-file-validate >/dev/null; then
  desktop-file-validate "$deb/usr/share/applications/$id.desktop"
fi
cat >"$deb/DEBIAN/control" <<EOF
Package: $name
Version: $version
Architecture: amd64
Section: devel
Priority: optional
Installed-Size: $(du -sk "$deb/usr" | cut -f1)
Maintainer: emiara <61361584+emiara@users.noreply.github.com>
Homepage: https://github.com/emiara-tech/t3rex
Depends: libc6 (>= 2.39), libstdc++6 (>= 12), libgtk-4-1 (>= 4.14), libwebkitgtk-6.0-4, git
Recommends: xdg-utils, fonts-dejavu-core
Description: Experimental terminal and T3 agent desktop workspace
 A graphical Expo Exact workspace with detachable shell processes,
 split panes, and native access to a separate local T3 Code server.
EOF
chmod -R go-w "$deb"
dpkg-deb --root-owner-group --build -Zxz -z5 "$deb" "$output"
dpkg-deb --info "$output" >/dev/null
dpkg-deb --extract "$output" "$4/extracted"
diff -qr "$root" "$4/extracted/usr/lib/$name"
