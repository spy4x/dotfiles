#!/usr/bin/env bash
# Waits for CI on a pull request's head over REST and prints the result with each pipeline URL.
# gh's own PR checks watch is GraphQL and polls every 10 seconds: one wait costs about 90 queries of
# the account's shared hourly budget, and a wave of them locks every `gh pr` and `gh issue` command
# on the account (spy4x/dotfiles#447). This reads the PR head, then the head's two CI sources, its
# combined commit status and its check runs, with `gh api` only, every CI_WAIT_INTERVAL seconds
# (default 60), until CI_WAIT_DEADLINE seconds (default 540, so a foreground call fits the harness's
# 10-minute limit) have passed. Woodpecker reports through commit statuses, GitHub Actions through
# check runs. Green requires at least one successful status or check run, all statuses successful,
# and all current checks completed with success, skipped or neutral. Skipped and neutral checks
# alone count as no result. Red: a status fails or errs, or a current check
# run ends with failure, cancelled, timed_out or action_required. Anything else is pending. A check
# run is current unless it belongs to a GitHub Actions workflow run that a newer run of the same
# workflow and event on the same head replaced, such as one a concurrency group cancelled; replaced
# runs are ignored. `ci/woodpecker/pr/wip` (the light `[WIP]` pipeline) is also ignored so removing
# `[WIP]` waits for the full pipelines instead of passing on the WIP status alone.
# It prints the head first, so a reviewer can compare it with `git rev-parse HEAD`.
#
# Usage: ci-wait.sh <owner/repo> <number>
# Exit: 0 green, 1 red, 2 still pending at the deadline (no status or check run included), 3 bad
# arguments or a gh call that failed twice in a row.
# Output after the head: the overall state (success, failure or pending), then one line per status
# and per current check run: its name, its state or conclusion, and its URL.
set -Eeuo pipefail

interval=${CI_WAIT_INTERVAL:-60}
deadline=${CI_WAIT_DEADLINE:-540}

fail() {
  echo "ci-wait: $*" >&2
  exit 3
}

[ $# -eq 2 ] || fail "usage: ci-wait.sh <owner/repo> <number>"
repo=$1 number=$2
[[ $repo =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ && $repo != *..* ]] ||
  fail "the repository must look like owner/repo, not '$repo'."
[[ $number =~ ^[1-9][0-9]*$ ]] || fail "the PR number must be a positive integer, not '$number'."
[[ $interval =~ ^[0-9]+$ && $deadline =~ ^[0-9]+$ ]] ||
  fail "CI_WAIT_INTERVAL and CI_WAIT_DEADLINE must be whole seconds."

# One retry rides out a transient network or API error; a second failure is real.
api() {
  gh api "$@" || gh api "$@"
}

sha=$(api "repos/$repo/pulls/$number" --jq .head.sha) || fail "cannot read PR #$number of $repo."
echo "head $sha"

# Each filter prints its source's state first: none (no result), success, failure or pending,
# then one line per entry. Each is one line, so a logged gh call stays on one line.
# `ci/woodpecker/pr/wip` is left out (as in `pr-is-mine.sh`), and the status state is computed from
# the remaining entries so a green or cancelled WIP run never decides the result.
status_jq='.statuses |= map(select(.context != "ci/woodpecker/pr/wip")) |'
status_jq+=' (if .statuses == [] then "none"'
status_jq+=' elif any(.statuses[]; .state | IN("failure", "error")) then "failure"'
status_jq+=' elif all(.statuses[]; .state == "success") then "success"'
status_jq+=' else "pending" end),'
status_jq+=' (.statuses[] | "\(.context) \(.state) \(.target_url // "")")'
# The check suites of workflow runs that a newer run of the same workflow and event replaced, as a
# comma-separated list. A push run and a pull_request run test different commits, so neither
# replaces the other.
replaced_jq='[.workflow_runs | group_by([.workflow_id, .event])[] | sort_by(.id)[:-1][]'
replaced_jq+=' | .check_suite_id]'
replaced_jq+=' | map(tostring) | join(",")'
checks_jq=' (if all(.check_runs[]; .status == "completed" and'
checks_jq+=' (.conclusion | IN("skipped", "neutral"))) then "none"'
checks_jq+=' elif any(.check_runs[]; .conclusion |'
checks_jq+=' IN("failure", "cancelled", "timed_out", "action_required")) then "failure"'
checks_jq+=' elif all(.check_runs[]; .status == "completed" and'
checks_jq+=' (.conclusion | IN("success", "skipped", "neutral"))) then "success"'
checks_jq+=' else "pending" end),'
checks_jq+=' (.check_runs[] | "\(.name) \(.conclusion // .status) \(.html_url // "")")'

start=$SECONDS
while :; do
  replaced=$(api "repos/$repo/actions/runs?head_sha=$sha&per_page=100" --jq "$replaced_jq") ||
    fail "cannot read the workflow runs of $sha in $repo."
  [[ $replaced =~ ^[0-9,]*$ ]] || fail "unexpected workflow runs of $sha in $repo."
  current=".check_runs |= map(select(.check_suite.id | IN([$replaced][]) | not)) |"
  statuses=$(api "repos/$repo/commits/$sha/status?per_page=100" --jq "$status_jq") ||
    fail "cannot read the status of $sha in $repo."
  checks=$(api "repos/$repo/commits/$sha/check-runs?per_page=100" --jq "$current$checks_jq") ||
    fail "cannot read the check runs of $sha in $repo."
  s=${statuses%%$'\n'*} c=${checks%%$'\n'*}
  if [ "$s" = failure ] || [ "$c" = failure ]; then
    state=failure
  elif [[ $s$c != nonenone && $s =~ ^(success|none)$ && $c =~ ^(success|none)$ ]]; then
    state=success
  else
    state=pending
  fi
  report=$state
  [[ $statuses == *$'\n'* ]] && report+=$'\n'${statuses#*$'\n'}
  [[ $checks == *$'\n'* ]] && report+=$'\n'${checks#*$'\n'}
  case $state in
  success)
    echo "$report"
    exit 0
    ;;
  failure)
    echo "$report"
    exit 1
    ;;
  esac
  # Stop before a sleep that would end past the deadline, so no poll runs after it.
  if ((SECONDS - start + interval > deadline)); then
    echo "$report"
    echo "ci-wait: CI on $sha of $repo is still pending after ${deadline}s." >&2
    exit 2
  fi
  sleep "$interval"
done
