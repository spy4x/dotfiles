#!/usr/bin/env bash
# Installs the Google Antigravity desktop app on Linux from Google's tarball into
# ~/.local/share/antigravity, with a launcher in ~/.local/bin and a desktop entry.
# The app does not update itself from a tarball install (its updater only works for an
# AppImage or a package). To update: bump VERSION to the one on the download page and run
# this script again; it reinstalls when the installed version differs.
# https://antigravity.google/download/linux
set -euo pipefail

VERSION=2.41.0-4809739280973824
DIR="$HOME/.local/share/antigravity"
[ "$(cat "$DIR/.installed-version" 2>/dev/null)" = "$VERSION" ] &&
  { echo "Antigravity: $VERSION already installed"; exit 0; }

case "$(uname -m)" in
  x86_64) ARCH=linux-x64 ;;
  aarch64) ARCH=linux-arm ;;
  *) echo "Antigravity: unsupported architecture, skipping"; exit 0 ;;
esac
URL="https://storage.googleapis.com/antigravity-public/antigravity-hub/$VERSION/$ARCH/Antigravity.tar.gz"

# Unpack next to the target, then swap, so a failed run never leaves a half-copied app.
mkdir -p "$(dirname "$DIR")"
TMP=$(mktemp -d -p "$(dirname "$DIR")" .antigravity-XXXXXX)
trap 'find "$TMP" -delete' EXIT
curl -fsSL -o "$TMP/app.tar.gz" "$URL"
mkdir "$TMP/new" "$TMP/old"
tar xzf "$TMP/app.tar.gz" -C "$TMP/new" --strip-components=1
echo "$VERSION" >"$TMP/new/.installed-version"
[ -d "$DIR" ] && mv "$DIR" "$TMP/old/app"
mv "$TMP/new" "$DIR"

mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications" \
  "$HOME/.local/share/icons/hicolor/256x256/apps"
ln -sf "$DIR/antigravity" "$HOME/.local/bin/antigravity"
if command -v magick >/dev/null; then
  magick "$DIR/resources/app.asar.unpacked/icon.ico[0]" -resize 256x256 \
    "$HOME/.local/share/icons/hicolor/256x256/apps/antigravity.png" || true
else
  echo "Antigravity: no ImageMagick, so the menu entry has no icon"
fi
cat >"$HOME/.local/share/applications/antigravity.desktop" <<EOF
[Desktop Entry]
Name=Antigravity
Comment=Google Antigravity agent app
Exec=$DIR/antigravity %U
Icon=antigravity
Type=Application
Categories=Development;
StartupWMClass=Antigravity
EOF
update-desktop-database "$HOME/.local/share/applications" 2>/dev/null || true
echo "Antigravity: $VERSION installed in $DIR"
