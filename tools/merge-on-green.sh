#!/usr/bin/env bash
# Merges a wave's pull requests once their CI is green, one after another, and prints one line
# per PR: `merged <repo>#<n> <head>`, `red <repo>#<n> <pipeline URLs>`, `pending <repo>#<n>: ...`
# or `skipped <repo>#<n>: <reason>` (spy4x/dotfiles#449). For each PR it refuses a `[WIP]` title,
# runs the sibling pr-is-mine.sh, polls CI with the sibling ci-wait.sh, runs pr-is-mine.sh again on
# the finished head, merges over REST at that head and deletes the branch.
# Right after `[WIP]` leaves the title the head still carries the previous run's green status, so
# GitHub may refuse the merge because required checks are pending: the script then goes on polling.
# Any other refusal, a merge conflict or a moved head skips the PR at once.
# A head with no statuses, no check runs, no CI config and an unprotected base branch is a
# repository without CI, so it counts as green instead of waiting for a report that never comes.
# REST only (`gh api`): GraphQL's hourly budget runs out during waves (spy4x/dotfiles#447).
# One deadline covers the whole run, so a foreground call fits the harness's 10-minute limit; once
# it passes, every later PR is reported pending without a wait.
#
# Usage: merge-on-green.sh <owner/repo>:<number>:<worktree> ...
# Env: MERGE_ON_GREEN_DEADLINE seconds for the whole run (default 540), MERGE_ON_GREEN_INTERVAL
# seconds between status polls (default 60), MERGE_ON_GREEN_METHOD squash (default), rebase or
# merge.
# Exit: 0 every PR merged, 1 any PR did not, 3 bad usage.
set -Eeuo pipefail

here=$(dirname "$0")
interval=${MERGE_ON_GREEN_INTERVAL:-60}
deadline=${MERGE_ON_GREEN_DEADLINE:-540}
method=${MERGE_ON_GREEN_METHOD:-squash}

usage() {
  echo "merge-on-green: $*" >&2
  exit 3
}

[ $# -gt 0 ] || usage "usage: merge-on-green.sh <owner/repo>:<number>:<worktree> ..."
[[ $interval =~ ^[0-9]+$ && $deadline =~ ^[0-9]+$ ]] ||
  usage "MERGE_ON_GREEN_INTERVAL and MERGE_ON_GREEN_DEADLINE must be whole seconds."
[[ $method =~ ^(squash|rebase|merge)$ ]] ||
  usage "MERGE_ON_GREEN_METHOD must be squash, rebase or merge, not '$method'."

# One retry rides out a transient network or API error; a second failure is real.
api() {
  gh api "$@" || gh api "$@"
}

# Prints why the head of a PR counts as green without CI, or nothing when CI exists or may exist.
# Fails when a read fails: an error is never taken for "no CI".
no_ci() {
  local repo=$1 sha=$2 base=$3 value path err
  value=$(api "repos/$repo/commits/$sha/status?per_page=100" --jq '.statuses | length') || return 1
  [ "$value" = 0 ] || return 0
  value=$(api "repos/$repo/commits/$sha/check-runs?per_page=1" --jq .total_count) || return 1
  [ "$value" = 0 ] || return 0
  value=$(api "repos/$repo/branches/$base" --jq .protected) || return 1
  [ "$value" = false ] || return 0
  for path in .woodpecker.yml .woodpecker.yaml .woodpecker .github/workflows; do
    if err=$(gh api "repos/$repo/contents/$path?ref=$sha" --silent 2>&1); then
      return 0
    fi
    [[ $err == *"(HTTP 404)"* ]] || return 1
  done
  echo "no statuses, no check runs, no CI config and $base is unprotected"
}

# Whether GitHub refused a merge only because required checks have not finished. The whole message
# must say so: a failing check or a second reason beside the pending one is a real refusal.
checks_pending() {
  local unfinished='(expected|pending|queued|in progress)'
  local re='^gh: (Repository rule violations found[[:space:]]+)?'
  re+="(Required status check \"[^\"]*\" is $unfinished"
  re+="|[0-9]+ of [0-9]+ required status checks (are|have not succeeded: [0-9]+) $unfinished)"
  re+='\.[[:space:]]+\(HTTP 405\)$'
  [[ $1 =~ $re ]]
}

start=$SECONDS
expired=
merged=0
for arg; do
  IFS=: read -r repo number worktree <<<"$arg"
  pr="$repo#$number"
  if ! [[ $repo =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ && $repo != *..* ]]; then
    echo "skipped $arg: the repository must look like owner/repo."
    continue
  elif ! [[ $number =~ ^[1-9][0-9]*$ ]]; then
    echo "skipped $arg: the PR number must be a positive integer."
    continue
  elif [ -z "$worktree" ]; then
    echo "skipped $arg: the worktree is missing."
    continue
  elif [ -n "$expired" ]; then
    echo "pending $pr: deadline reached"
    continue
  fi

  if ! fields=$(api "repos/$repo/pulls/$number" \
    --jq '[.title, .head.sha, .head.ref, .base.ref, (.mergeable | tostring)] | @tsv'); then
    echo "skipped $pr: cannot read the PR."
    continue
  fi
  IFS=$'\t' read -r title sha ref base mergeable <<<"$fields"
  if [[ $title == "[WIP]"* ]]; then
    echo "skipped $pr: the title still has [WIP]"
    continue
  fi
  if ! err=$("$here/pr-is-mine.sh" "$repo" "$number" "$worktree" 2>&1 >/dev/null); then
    echo "skipped $pr: $err"
    continue
  fi

  if ! reason=$(no_ci "$repo" "$sha" "$base"); then
    echo "skipped $pr: cannot tell whether $repo has CI."
    continue
  fi
  while :; do
    # null means that GitHub is still computing it.
    if [ "$mergeable" = false ]; then
      echo "skipped $pr: merge conflict with $base"
      continue 2
    fi
    code=0
    if [ -z "$reason" ]; then
      # A deadline shorter than the interval makes ci-wait.sh poll once.
      out=$(CI_WAIT_DEADLINE=0 CI_WAIT_INTERVAL=1 "$here/ci-wait.sh" "$repo" "$number" 2>&1) ||
        code=$?
    fi
    case $code in
    0)
      # The head may have moved during the wait, and the one-pipeline check needs finished statuses.
      if ! err=$("$here/pr-is-mine.sh" "$repo" "$number" "$worktree" 2>&1 >/dev/null); then
        echo "skipped $pr: $err"
        continue 2
      fi
      if err=$(gh api -X PUT "repos/$repo/pulls/$number/merge" -f merge_method="$method" \
        -f sha="$sha" --silent 2>&1); then
        break
      elif ! checks_pending "$err"; then
        echo "skipped $pr: the merge failed: $err"
        continue 2
      fi
      ;;
    1)
      # A red status, or a check run that ended red, as ci-wait.sh prints them.
      urls=$(awk '$(NF - 1) ~ /^(failure|error|cancelled|timed_out|action_required)$/ &&
        $NF ~ /^https?:/ { print $NF }' <<<"$out")
      echo "red $pr ${urls//$'\n'/ }"
      continue 2
      ;;
    2) ;;
    *)
      echo "skipped $pr: ${out##*ci-wait: }"
      continue 2
      ;;
    esac

    # Stop before a sleep that would end past the deadline, so no poll runs after it.
    if ((SECONDS - start + interval > deadline)); then
      echo "pending $pr: CI still pending at the deadline"
      expired=1
      continue 2
    fi
    sleep "$interval"
    if ! fields=$(api "repos/$repo/pulls/$number" --jq '"\(.head.sha) \(.mergeable)"'); then
      echo "skipped $pr: cannot read the PR."
      continue 2
    fi
    read -r head mergeable <<<"$fields"
    if [ "$head" != "$sha" ]; then
      echo "skipped $pr: the head moved from $sha to $head"
      continue 2
    fi
  done
  merged=$((merged + 1))
  note=${reason:+ ($reason)}
  if ! err=$(gh api -X DELETE "repos/$repo/git/refs/heads/$ref" --silent 2>&1); then
    note+=" (the branch $ref was not deleted: $err)"
  fi
  echo "merged $pr $sha$note"
done
[ "$merged" -eq $# ] || exit 1
