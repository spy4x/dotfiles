#!/usr/bin/env bash
# Waits for CI on a pull request's head over REST and prints the result with each pipeline URL.
# gh's own PR checks watch is GraphQL and polls every 10 seconds: one wait costs about 90 queries of
# the account's shared hourly budget, and a wave of them locks every `gh pr` and `gh issue` command
# on the account (spy4x/dotfiles#447). This reads the PR head and the head's combined commit status
# with `gh api` only, every CI_WAIT_INTERVAL seconds (default 60), until CI_WAIT_DEADLINE seconds
# (default 540, so a foreground call fits the harness's 10-minute limit) have passed.
# Woodpecker reports through commit statuses, not check runs.
# It prints the head first, so a reviewer can compare it with `git rev-parse HEAD`.
#
# Usage: ci-wait.sh <owner/repo> <number>
# Exit: 0 green, 1 red (failure or error), 2 still pending at the deadline (no statuses included),
# 3 bad arguments or a gh call that failed twice in a row.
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

start=$SECONDS
while :; do
  report=$(api "repos/$repo/commits/$sha/status?per_page=100" \
    --jq '.state, (.statuses[] | "\(.context) \(.state) \(.target_url // "")")') ||
    fail "cannot read the status of $sha in $repo."
  state=${report%%$'\n'*}
  case $state in
  success)
    echo "$report"
    exit 0
    ;;
  failure | error)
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
