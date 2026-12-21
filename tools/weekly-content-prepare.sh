#!/usr/bin/env bash
# One verified recording kit per ISO week. Recovery and rollout: docs/weekly-content.md.
set -Eeuo pipefail
umask 077

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
STATE=${WEEKLY_CONTENT_STATE:-$HOME/.local/state/weekly-content}
SKILL=${WEEKLY_CONTENT_SKILL:-$REPO/ai-harnesses/skills/weekly-content/SKILL.md}
CODE=${WEEKLY_CONTENT_CODE:-$HOME/sync/code}
PRESSURE=${WEEKLY_CONTENT_PRESSURE:-/sys/fs/cgroup/user.slice/cpu.pressure}
WEEK=${WEEKLY_CONTENT_WEEK:-$(date +%G-W%V)}
ENGINE=${WEEKLY_CONTENT_ENGINE:-$HOME/apps/issuemill}
RECORDINGS=${WEEKLY_CONTENT_RECORDINGS:-$HOME/recordings}
MAX_PRESSURE=40
[[ $WEEK =~ ^[0-9]{4}-W[0-9]{2}$ ]] || exit 1
base=$STATE/$WEEK
mkdir -p "$STATE"
exec 9>"$STATE/prepare.lock"
flock -n 9 || exit 0

hold() {
  echo "$WEEK: $1. Reconcile before restarting (docs/weekly-content.md)." >&2
  exit 1
}

engine() (
  cd "$ENGINE" || exit 1
  exec sh infra/scripts/engine-db-env.sh deno task engine:run "$@"
)

# Replace a record atomically, including the reservation made before contacting the engine.
record() {
  printf '%s\n' "$2" >"$1.tmp"
  mv -T "$1.tmp" "$1"
}

verified() {
  local slug kit
  slug=$(cat "$base.slug") || return 1
  [[ $slug =~ ^[a-z0-9][a-z0-9-]*$ ]] || return 1
  kit=$RECORDINGS/$slug/kit.md
  [[ -f $kit && ! -L $kit && ! -L $RECORDINGS/$slug && -f $base.draft && -f $base.notified ]] &&
    grep -Fq -- "$WEEK" "$kit" && grep -Eq -- "(^|[^[:alnum:]_-])record $slug([^[:alnum:]_-]|$)" "$kit"
}

if [[ -e $base ]]; then
  if grep -qx 'verified' "$base"; then
    verified || hold "completed kit or receipts missing"
    exit 0
  fi
  [[ ! -e $base.legacy ]] || hold "multiple legacy markers"
  mv -T "$base" "$base.legacy"
fi
if [[ -e $base.legacy ]] && ! grep -qx "$WEEK" "$base.cleared" 2>/dev/null; then
  hold "legacy start marker is not proof of completion"
fi

# A failed wait (including a timeout) leaves the id for the next fire. Only a known terminal
# failure without any work reserved permits another attempt.
finish() {
  local id reply status rc=0
  id=$(cat "$base.run")
  [[ $id =~ ^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$ ]] ||
    hold "uncertain start"
  reply=$(engine wait "$id" --timeout 125m) || rc=$?
  status=$(jq -er --arg id "$id" 'select(.success == true and .output.id == $id) | .output.status' <<<"$reply") ||
    hold "cannot confirm run $id"
  if [[ $rc == 0 && $status == "done" ]]; then
    verified || hold "run $id finished without a verified kit"
    record "$base" verified
    exit 0
  fi
  case "$rc:$status" in
    4:failed|4:timeout|4:budget|4:turns|4:limited|4:stopped)
      mv -T "$base.run" "$base.failed"
      echo "$WEEK: run $id ended $status" >&2
      exit 1 ;;
    *) hold "run $id needs inspection" ;;
  esac
}

[[ ! -e $base.run ]] || finish
for evidence in "$base.slug" "$base.draft" "$base.notified"; do
  [[ ! -e $evidence ]] || hold "partial kit, post or push"
done
for kit in "$RECORDINGS"/*/kit.md; do
  [[ -f $kit ]] || continue
  if grep -Fq -- "$WEEK" "$kit"; then hold "existing kit for this week"; else
    [[ $? == 1 ]] || hold "cannot inspect kit"
  fi
done

# A missing or unreadable pressure file is no reason to hold.
avg60=$(sed -n 's/^some .*avg60=\([0-9.]*\).*/\1/p' "$PRESSURE" 2>/dev/null || true)
if [ -n "$avg60" ] && awk -v p="$avg60" -v m="$MAX_PRESSURE" 'BEGIN { exit !(p > m) }'; then
  echo "holding: user CPU pressure avg60=$avg60 is above $MAX_PRESSURE; the next fire retries"
  exit 0
fi

name=$(sed -n 's/^[0-9][0-9]*\. \(.*\), now\.$/\1/p' "$SKILL" 2>/dev/null | head -n1 || true)
if [ -z "$name" ]; then
  echo "no line '<n>. <Name>, now.' in $SKILL: cannot tell whose turn it is" >&2
  exit 1
fi
project=${name,,}
if [ ! -d "$CODE/$project" ]; then
  echo "the project on turn, $name, has no folder $CODE/$project" >&2
  exit 1
fi

# Read only explicit repository entries in the account table. A missing or ambiguous
# mapping (including a changed table format) must never select a fallback account.
[[ $project =~ ^[a-z0-9][a-z0-9.-]*$ ]] || hold "invalid project name"
account=$(awk -F'|' -v repo="$project" '
  $3 ~ /^ *`(personal|neatsoft)` *$/ && index($4, "`" repo "`") {
    gsub(/[ `]/, "", $3)
    print $3
  }
' "$REPO/docs/claude-accounts.md")
[[ $account == personal || $account == neatsoft ]] || hold "no unique account mapped for project"

attempt=0
if [[ -e $base.attempt ]]; then attempt=$(cat "$base.attempt"); fi
[[ $attempt =~ ^[0-2]$ ]] || hold "attempt limit reached or count invalid"
record "$base.attempt" "$((attempt + 1))"
record "$base.run" starting
rc=0
reply=$({
  cat "$REPO/tools/weekly-content-prepare.md" &&
    printf '\nWeek: %s\nReceipt prefix: %s\nEngine checkout: %s\nRecordings: %s\n' \
      "$WEEK" "$base" "$ENGINE" "$RECORDINGS"
} | engine start --account "$account" --cwd "$CODE/$project" --model opus --effort medium \
  --mode write --name "weekly-content-$WEEK" --deadline 2h --budget-usd 20 --brief -) || rc=$?
# Only this refusal is known to precede run creation. Other exit-1 replies can be ambiguous.
if [[ $rc == 1 ]] && jq -e --arg reason "No sign-in for account $account" '
  .success == false and (.error == $reason or (.error | startswith($reason + ": ")))
' <<<"$reply" >/dev/null; then
  mv -T "$base.run" "$base.refused"
  echo "$WEEK: engine refused the start" >&2
  exit 1
fi
[[ $rc == 0 ]] || hold "uncertain start"
id=$(jq -er 'select(.success == true) | .output.id | strings' <<<"$reply") || hold "missing run id"
record "$base.run" "$id"
finish
