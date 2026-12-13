#!/bin/bash
# Records the "Under the hood" demo and encodes it into media/demo/ (see README.md beside this).
# Clones spy4x/dotfiles into a scratch dir with empty harness homes under a scratch /home/demo
# (enter.sh), records demo.tape with vhs into media/demo/.raw/demo-raw.mp4, then runs encode.ts.
# The real ~/.claude, ~/.codex, ~/.gemini and ~/.config are never read or written: bwrap hides /home.
# Usage: media/demo/recipe/record.sh [git ref, default main]
#   DOTFILES_REPO=<url or path> clones from somewhere other than GitHub.
set -euo pipefail
here=$(dirname "$(realpath "$0")")
raw_dir="$here/../.raw"
ref=${1:-main}
repo=${DOTFILES_REPO:-https://github.com/spy4x/dotfiles.git}
work=$(mktemp -d)
trap 'find "$work" -delete' EXIT

home="$work/stage/home/demo"
mkdir -p "$home/.claude" "$home/.codex" "$home/.gemini/config" "$work/stage/deno" \
  "$raw_dir"
git clone -q "$repo" "$home/dotfiles"
git -C "$home/dotfiles" checkout -q "$ref"
cp "$here/enter.sh" "$here/demo.tape" "$work/"
cp "$here/demo.vim" "$here/demo.bashrc" "$home/"

# Off camera: fill the deno cache. `--check` writes nothing, so the homes stay empty for the clip.
"$here/enter.sh" "$work/stage" -c 'deno task ai --check > /dev/null 2>&1 || true'

# Chromium's singleton socket path must stay short, so vhs gets /tmp whatever TMPDIR says.
(cd "$work" && TMPDIR=/tmp systemd-run --user --scope --quiet -p TasksMax=4000 -p MemoryMax=8G \
  timeout 300 vhs demo.tape)
# The 84 px caption band goes below the terminal, never over it: pad the take to 1280x800.
# Tag TV-range BT.709 so libx264 writes VUI range metadata that encodeDemo's TV-range check reads.
ffmpeg -hide_banner -loglevel error -y -i "$work/demo-raw.mp4" \
  -vf "pad=1280:800:0:0:color=0x15120f" -c:v libx264 -preset veryfast -crf 12 -pix_fmt yuv420p \
  -color_range tv -colorspace bt709 -color_primaries bt709 -color_trc bt709 \
  "$raw_dir/demo-raw.mp4"

cd "$here/../../.."
deno run -A media/demo/recipe/encode.ts
