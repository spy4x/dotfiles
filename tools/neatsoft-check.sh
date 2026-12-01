#!/usr/bin/env bash
# Starts the monthly NeatSoft compliance check: one headless lead (ringmaster-prototype's
# `agent-run`) in ai-memory that checks what NEATSOFT PTE. LTD. owes the Singapore authorities,
# logs the result and pushes the owner only when something needs doing. Runs hourly on the 15th to
# the 20th from neatsoft-check.timer. A marker per month makes every later fire that month a no-op;
# a busy machine or a refused start writes no marker, so the next fire retries.
set -Eeuo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
STATE=${NEATSOFT_CHECK_STATE:-$HOME/.local/state/neatsoft-check}
MEMORY=${NEATSOFT_CHECK_MEMORY:-$HOME/sync/code/ai-memory}
PRESSURE=${NEATSOFT_CHECK_PRESSURE:-/sys/fs/cgroup/user.slice/cpu.pressure}
MONTH=${NEATSOFT_CHECK_MONTH:-$(date +%Y-%m)}
DEFAULT_AGENT_RUN="deno run -A $HOME/sync/code/ringmaster-prototype/src/agent-run.ts"
read -ra AGENT_RUN <<<"${AGENT_RUN:-$DEFAULT_AGENT_RUN}"
# The same limit as ringmaster-prototype's DEFAULT_PRESSURE_PERCENT (src/limits.ts).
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
project=$(basename "$MEMORY")

# A project's lead limit defaults to 0, which refuses the start. Raise it to 1, never lower it.
limit=$("${AGENT_RUN[@]}" limit | sed -n "s/^$project: [0-9]* of \([0-9]*\) lead runs.*/\1/p")
if [ "${limit:-0}" -lt 1 ]; then
  "${AGENT_RUN[@]}" limit --project "$project" --leads 1
fi

"${AGENT_RUN[@]}" start --cwd "$MEMORY" --model opus --effort medium --mode lead \
  --name "neatsoft-check-$MONTH" --deadline 1h --budget-usd 10 \
  --brief "$REPO/tools/neatsoft-check.md"

mkdir -p "$STATE"
date -Is >"$STATE/$MONTH"
