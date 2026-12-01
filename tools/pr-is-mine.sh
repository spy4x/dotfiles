#!/usr/bin/env bash
# Proves a pull request is this lane's own before anyone merges it: not from a fork, on the
# branch the lane's worktree has checked out, and at the commit that worktree holds. An outsider
# can copy an issue and a diff, never the branch and commit the lane pushed (spy4x/dotfiles#435).
# It also refuses while the head's Woodpecker checks come from different pipelines.
# On a pass it records the PR's head under the state dir; the harness-rules gh shim merges only
# a PR whose current head has that record, so a head pushed after the check is refused.
#
# Usage: pr-is-mine.sh <owner/repo> <number> <worktree>
set -Eeuo pipefail

STATE=${PR_IS_MINE_STATE:-${XDG_STATE_HOME:-$HOME/.local/state}/pr-is-mine}

fail() {
  echo "pr-is-mine: $*" >&2
  exit 1
}

[ $# -eq 3 ] || fail "usage: pr-is-mine.sh <owner/repo> <number> <worktree>"
repo=$1 number=$2 worktree=$3
[[ $repo =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ && $repo != *..* ]] ||
  fail "the repository must look like owner/repo, not '$repo'."
[[ $number =~ ^[1-9][0-9]*$ ]] || fail "the PR number must be a positive integer, not '$number'."

branch=$(git -C "$worktree" symbolic-ref --quiet --short HEAD) ||
  fail "the worktree $worktree has no branch checked out."
head=$(git -C "$worktree" rev-parse HEAD) || fail "cannot read HEAD in the worktree $worktree."

# REST, not GraphQL: GraphQL's hourly budget runs out during night waves. A deleted fork has no
# head repository; it gets a name no repository can have (`read` would drop an empty field).
fields=$(gh api "repos/$repo/pulls/$number" \
  --jq '[.head.repo.full_name // "(a deleted fork)", .base.repo.full_name, .head.ref, .head.sha]
    | @tsv') ||
  fail "cannot read PR #$number of $repo."
IFS=$'\t' read -r from base ref sha <<<"$fields"

[ "$from" = "$base" ] ||
  fail "PR #$number of $repo comes from another repository ($from), not $base."
[ "$ref" = "$branch" ] ||
  fail "PR #$number of $repo is on the branch $ref, but the worktree is on $branch."
[ "$sha" = "$head" ] ||
  fail "PR #$number of $repo is at $sha, but the worktree's HEAD is $head. Push it, or check out" \
    "the lane's own worktree."

# Woodpecker cancels only pipelines of the same event, so a push and a body edit can both report
# to the same check names on one head, and the last report wins: all green while one pipeline
# failed (spy4x/pursekin#388). So every Woodpecker check on the head must name one pipeline: the
# merge rests on one pipeline's whole run, never a mix of two.
# The combined status holds each check's newest report. `[WIP]` runs report only `pr/wip`, and a
# cancelled run reports `error`; neither is a result to merge on, so both are left out.
checks=$(gh api "repos/$repo/commits/$sha/status?per_page=100" --jq '.statuses[]
  | select((.context | startswith("ci/woodpecker/")) and .context != "ci/woodpecker/pr/wip"
    and (.state | IN("success", "failure", "pending")))
  | "\(.context) from pipeline \((.target_url // "")
    | capture("/pipeline/(?<n>[0-9]+)").n? // "unknown")"') ||
  fail "cannot read the checks on $sha of $repo."
# shellcheck disable=SC2001 # sed trims every line; ${var//} would treat them as one string.
if [ "$(sed 's/.* //' <<<"$checks" | sort -u | wc -l)" -gt 1 ]; then
  fail "the Woodpecker checks on $sha of $repo come from different pipelines (${checks//$'\n'/, })," \
    "so one may hide the other's failure. Wait for the newest pipeline to finish and run this" \
    "again, or restart it: tools/woodpecker-api.sh repos/<id>/pipelines/<n> -X POST."
fi

mkdir -p "$STATE/$repo/$number"
touch "$STATE/$repo/$number/$sha"
echo "PR #$number of $repo is this lane's own: branch $ref at $sha."
