#!/usr/bin/env bash
# Package an existing Linux release. Keep the host package inventory and
# local build paths out of makepkg's .BUILDINFO.
set -euo pipefail
cd "$(dirname "$0")/.."
source upstream/versions.env
[[ $(uname -s)/$(uname -m) == Linux/x86_64 && $EUID -ne 0 ]] || {
  echo 'Build the Arch package as an unprivileged user on x86-64 Linux.' >&2
  exit 1
}
products=$(realpath "${1:-dist/packages}")
version=$(node -p "require('./package.json').version")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-z]+\.[0-9]+)?$ ]]
archive=T3Rex-$version-linux-x64.tar.gz
tmp=$(mktemp -d "$products/.arch.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
cp "$products/$archive" "$tmp/desktop.tar.gz"
digest=$(sha256sum "$tmp/desktop.tar.gz" | cut -d' ' -f1)
grep -Fqx "$digest  $archive" "$products/SHA256SUMS" || {
  echo 'The portable Linux archive does not match SHA256SUMS.' >&2
  exit 1
}
cp packaging/linux/tech.emiara.t3rex.exact.desktop packaging/icon.svg LICENSE "$tmp/"
sed "s/@VERSION@/${version/-/}/" packaging/linux/PKGBUILD.in > "$tmp/PKGBUILD"
epoch=${SOURCE_DATE_EPOCH:-$(stat -c %Y "$products/$archive")}
docker run --rm --network none --read-only --tmpfs /tmp --cap-drop ALL \
  --security-opt no-new-privileges --user "$(id -u):$(id -g)" \
  --mount "type=bind,src=$tmp,dst=/build" --workdir /build --env HOME=/build \
  --env "SOURCE_DATE_EPOCH=$epoch" \
  --env 'PACKAGER=emiara <61361584+emiara@users.noreply.github.com>' \
  "$ARCH_PACKAGER" bash -euc '
    makepkg --geninteg >> PKGBUILD
    # This step assembles prebuilt binaries. pacman resolves the runtime
    # dependencies on the target system when installing the package.
    makepkg --nodeps --nosign --noconfirm
    pacman -Qp ./*.pkg.tar.zst
    mkdir extracted
    bsdtar -xf ./*.pkg.tar.zst -C extracted
    diff -qr src/T3RexExperimental extracted/usr/lib/t3rex-experimental
    test -x extracted/usr/bin/t3rex-experimental
    test -x extracted/usr/bin/t3rex-core
  '
install -m755 scripts/install.sh "$tmp/install.sh"
install -m644 packaging/START-HERE.md "$tmp/START-HERE.md"
(cd "$tmp" && sha256sum ./*.pkg.tar.zst install.sh START-HERE.md | sed 's|  \./|  |' > SHA256SUMS && sha256sum -c SHA256SUMS)
mkdir -p "$products/arch"
mv "$tmp"/*.pkg.tar.zst "$tmp/SHA256SUMS" "$tmp/install.sh" "$tmp/START-HERE.md" "$products/arch/"
echo "Arch package and checksum are in $products/arch."
