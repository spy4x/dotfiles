#!/usr/bin/env bash
# Starts the cut of a new recording: one headless run (ringmaster-prototype's `agent-run`) that
# cuts ~/recordings/<slug>/raw.mkv into the long video, the Short and the thumbnails and pushes the
# paths to the owner once. Runs every 10 minutes from weekly-content-cut.timer and starts at most
# one run per fire, for the first folder in name order that:
#   - has a slug `record` accepts (lowercase letters, digits and dashes),
#   - has no `cut/` folder and no marker of a cut run started for it,
#   - has a raw.mkv whose size stays the same for $SETTLE seconds (a copy still being written
#     grows).
# A busy machine or a refused start writes no marker, so the next fire retries. Setup:
# docs/weekly-content.md.
set -Eeuo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
STATE=${WEEKLY_CONTENT_STATE:-$HOME/.local/state/weekly-content}/cut
RECORDINGS=${WEEKLY_CONTENT_RECORDINGS:-$HOME/recordings}
CODE=${WEEKLY_CONTENT_CODE:-$HOME/sync/code}
PRESSURE=${WEEKLY_CONTENT_PRESSURE:-/sys/fs/cgroup/user.slice/cpu.pressure}
SETTLE=${WEEKLY_CONTENT_SETTLE:-60}
DEFAULT_AGENT_RUN="deno run -A $HOME/sync/code/ringmaster-prototype/src/agent-run.ts"
read -ra AGENT_RUN <<<"${AGENT_RUN:-$DEFAULT_AGENT_RUN}"
# The same limit as the preparation run (tools/weekly-content-prepare.sh).
MAX_PRESSURE=40

candidates=()
for raw in "$RECORDINGS"/*/raw.mkv; do
  [ -f "$raw" ] || continue
  folder=${raw%/raw.mkv}
  slug=${folder##*/}
  if ! [[ "$slug" =~ ^[a-z0-9][a-z0-9-]*$ ]]; then
    echo "skipping $(printf '%q' "$folder"): not a slug (lowercase letters, digits and dashes)" >&2
    continue
  fi
  [ -e "$folder/cut" ] || [ -e "$STATE/$slug" ] || candidates+=("$slug")
done
[ "${#candidates[@]}" -gt 0 ] || exit 0

# A missing or unreadable pressure file is no reason to hold.
avg60=$(sed -n 's/^some .*avg60=\([0-9.]*\).*/\1/p' "$PRESSURE" 2>/dev/null || true)
if [ -n "$avg60" ] && awk -v p="$avg60" -v m="$MAX_PRESSURE" 'BEGIN { exit !(p > m) }'; then
  echo "holding: user CPU pressure avg60=$avg60 is above $MAX_PRESSURE; the next fire retries"
  exit 0
fi

for slug in "${candidates[@]}"; do
  raw="$RECORDINGS/$slug/raw.mkv"
  before=$(stat -c %s -- "$raw")
  sleep "$SETTLE"
  after=$(stat -c %s -- "$raw")
  if [ "$before" != "$after" ]; then
    echo "$raw is still being written ($before then $after bytes); the next fire retries"
    continue
  fi
  { cat "$REPO/tools/weekly-content-cut.md"; printf '\nThe recording: `%s`.\n' "$raw"; } |
    "${AGENT_RUN[@]}" start --cwd "$CODE/seed" --model opus --effort medium --mode read \
      --name "weekly-content-cut-$slug" --deadline 3h --budget-usd 15 --brief -
  mkdir -p "$STATE"
  date -Is >"$STATE/$slug"
  exit 0
done
