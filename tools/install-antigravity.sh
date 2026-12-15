#!/usr/bin/env bash
# Installs the Google Antigravity desktop app on Linux from Google's tarball into
# ~/.local/share/antigravity, with a launcher in ~/.local/bin and a desktop entry.
# The app updates itself (resources/app-update.yml), so the pinned URL only matters for the
# first install. Skips the 230 MB download when the app is already installed.
# https://antigravity.google/download/linux
set -euo pipefail

DIR="$HOME/.local/share/antigravity"
[ -x "$DIR/antigravity" ] && { echo "Antigravity: already installed"; exit 0; }

case "$(uname -m)" in
  x86_64) ARCH=linux-x64 ;;
  aarch64) ARCH=linux-arm ;;
  *) echo "Antigravity: unsupported architecture, skipping"; exit 0 ;;
esac
URL="https://storage.googleapis.com/antigravity-public/antigravity-hub/2.41.0-4809739280973824/$ARCH/Antigravity.tar.gz"

TMP=$(mktemp -d)
trap 'find "$TMP" -delete' EXIT
curl -fsSL -o "$TMP/app.tar.gz" "$URL"
mkdir -p "$TMP/x" "$DIR"
tar xzf "$TMP/app.tar.gz" -C "$TMP/x" --strip-components=1
cp -a "$TMP/x/." "$DIR/"

mkdir -p "$HOME/.local/bin" "$HOME/.local/share/applications" "$HOME/.local/share/icons/hicolor/256x256/apps"
ln -sf "$DIR/antigravity" "$HOME/.local/bin/antigravity"
if command -v magick >/dev/null; then
  magick "$DIR/resources/app.asar.unpacked/icon.ico[0]" -resize 256x256 \
    "$HOME/.local/share/icons/hicolor/256x256/apps/antigravity.png" || true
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
echo "Antigravity: installed in $DIR"
