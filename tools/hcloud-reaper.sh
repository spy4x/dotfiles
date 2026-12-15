#!/usr/bin/env bash
# Deletes temporary Hetzner Cloud servers, so a rented test or CI server never outlives its job,
# whether or not the agent session that rented it is still alive. Runs every 10 minutes from
# hcloud-reaper.timer, and 2 minutes after each boot. Setup: docs/hcloud-reaper.md.
#
# A server is temporary when it carries the label purpose=ci-burst or temporary=true. It is deleted
# once its label expires=<unix seconds> has passed, or, without that label, 24 hours after it was
# created. A server without either label is never touched, and one whose expires is not a whole
# number of seconds is kept and reported. A deletion, or a failure to list or delete, is sent to ntfy.
set -Euo pipefail
export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"

DEFAULT_LIFETIME_SECONDS=86400
ACCOUNTS=${HCLOUD_REAPER_ACCOUNTS:-$HOME/sync/code/homelab/.env.accounts}

notify() {
  local url topic token
  url=$(sed -n 's/^NTFY_URL=//p' "$ACCOUNTS" 2>/dev/null)
  topic=$(sed -n 's/^NTFY_TOPIC=//p' "$ACCOUNTS" 2>/dev/null)
  token=$(sed -n 's/^NTFY_TOKEN=//p' "$ACCOUNTS" 2>/dev/null)
  [[ -n "$url" && -n "$topic" ]] || return 0
  # The token goes through a file descriptor, so it never shows in the process list.
  curl -fsS -m 20 -o /dev/null \
    -H @<(printf 'Authorization: Bearer %s\n' "$token") \
    -H "Title: $1" --data-binary "$2" "$url/$topic" || true
}

now=$(date +%s)
failed=0
declare -A seen=()
for selector in purpose=ci-burst temporary=true; do
  if ! list=$(hcloud server list -l "$selector" -o json); then
    notify "Temporary servers: listing failed" "hcloud server list -l $selector failed on $(hostname). Servers labelled $selector may still run and cost money: check the Hetzner console."
    failed=1
    continue
  fi
  # Fields are joined by the unit separator, never a tab: read merges empty tab-separated fields.
  while IFS=$'\x1f' read -r name expires created; do
    [[ -n "$name" && -z "${seen[$name]:-}" ]] || continue
    seen[$name]=1
    if [[ -z "$expires" ]]; then
      deadline=$(($(date -d "$created" +%s) + DEFAULT_LIFETIME_SECONDS))
    elif [[ "$expires" =~ ^[0-9]+$ ]]; then
      deadline=$expires
    else
      echo "keeping $name: its expires label is not unix seconds: $expires"
      notify "Temporary server kept: $name" "Its expires label '$expires' is not unix seconds, so $(hostname) cannot tell when to delete it. Fix the label or delete it in the Hetzner console."
      failed=1
      continue
    fi
    if ((now < deadline)); then
      echo "keeping $name until $(date -d "@$deadline" -Is)"
    elif hcloud server delete "$name"; then
      echo "deleted $name"
      notify "Temporary server deleted: $name" "Its deadline $(date -d "@$deadline" -Is) had passed."
    else
      notify "Temporary server NOT deleted: $name" "hcloud server delete $name failed on $(hostname). It still costs money: delete it in the Hetzner console."
      failed=1
    fi
  done < <(jq -r '.[] | [.name, (.labels.expires // ""), .created] | join("\u001f")' <<<"$list")
done
exit "$failed"
