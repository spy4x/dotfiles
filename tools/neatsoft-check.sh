#!/usr/bin/env bash
# Issuemill starts one monthly NeatSoft compliance check from the code workspace.
# It checks what NEATSOFT PTE. LTD. owes the Singapore authorities,
# logs the result and pushes the owner only when something needs doing. Runs hourly on the 15th to
# the 20th from neatsoft-check.timer. A marker per month makes every later fire that month a no-op;
# a busy machine or a refused start writes no marker, so the next fire retries.
set -Eeuo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
STATE=${NEATSOFT_CHECK_STATE:-$HOME/.local/state/neatsoft-check}
MEMORY=${NEATSOFT_CHECK_MEMORY:-$HOME/sync/code/ai-memory}
PRESSURE=${NEATSOFT_CHECK_PRESSURE:-/sys/fs/cgroup/user.slice/cpu.pressure}
MONTH=${NEATSOFT_CHECK_MONTH:-$(date +%Y-%m)}
MAX_PRESSURE=40

[ -e "$STATE/$MONTH" ] && exit 0

# A missing or unreadable pressure file is no reason to hold.
avg60=$(sed -n 's/^some .*avg60=\([0-9.]*\).*/\1/p' "$PRESSURE" 2>/dev/null || true)
if [ -n "$avg60" ] && awk -v p="$avg60" -v m="$MAX_PRESSURE" 'BEGIN { exit !(p > m) }'; then
  echo "holding: user CPU pressure avg60=$avg60 is above $MAX_PRESSURE; the next fire retries"
  exit 0
fi

if [ ! -d "$MEMORY" ]; then
  echo "no ai-memory folder at $MEMORY" >&2
  exit 1
fi
# ai-memory has no project account. Start in the workspace with the business profile.
cd "$HOME/apps/issuemill"
brief=$(cat "$REPO/tools/neatsoft-check.md")
# shellcheck disable=SC2016 # The backticks are literal Markdown.
printf '%s\n\nWork in the memory repository at `%s`.\n' "$brief" "$MEMORY" |
  sh infra/scripts/engine-db-env.sh deno task engine:run start --cwd "$HOME/sync/code" \
    --model opus --effort medium --mode write --account neatsoft \
    --name "neatsoft-check-$MONTH" --deadline 1h --budget-usd 10 --brief -

mkdir -p "$STATE"
date -Is >"$STATE/$MONTH"
