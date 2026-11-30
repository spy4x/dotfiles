#!/usr/bin/env bash
# Collapses an agent's routine shell calls into one each:
#   ship.sh check <log file> <command> [args...]  runs a check into a log, prints only what matters
#   ship.sh pr <commit subject> [path...]         stages, commits, pushes, opens or finds the PR
set -euo pipefail

FAIL='FAIL|[Ee]rror|failed|✗|panicked'

usage() {
  echo "usage: ship.sh check <log file> <command> [args...]" >&2
  echo "       ship.sh pr <commit subject> [path...]" >&2
  exit 2
}

# Prints `exit <n>`, then the summary on success or the failing lines on failure, then the log path.
# Colour codes are stripped from what it prints; the log keeps them.
report() {
  local code=$1 log=$2 n
  plain() { sed $'s/\e\[[0-9;]*[A-Za-z]//g' "$log"; }
  echo "exit $code"
  if [ "$code" -eq 0 ]; then
    plain | tail -n 3
  else
    n=$(plain | grep -c -E "$FAIL" || true)
    if [ "$n" -gt 0 ]; then
      echo "failing lines: $n"
      # grep stops at 40 matches, so sed may die of SIGPIPE on a long log.
      plain | grep -n -m 40 -E "$FAIL" || true
    else
      echo "no failing line matched; last 40 lines:"
      plain | tail -n 40
    fi
  fi
  echo "log: $log"
}

check() {
  local log=$1 code=0
  shift
  mkdir -p "$(dirname "$log")"
  # No NO_COLOR here: Seed's tests assert colour; report() strips colour codes from what it prints.
  "$@" >"$log" 2>&1 || code=$?
  report "$code" "$log"
  exit "$code"
}

pr() {
  local subject=$1 top untracked branch logs code=0 url base
  shift
  top=$(git rev-parse --show-toplevel)
  # Staging would mark conflicted files resolved and commit their conflict markers.
  if [ -n "$(git diff --name-only --diff-filter=U)" ]; then
    echo "unresolved merge conflicts, nothing committed:" >&2
    git diff --name-only --diff-filter=U >&2
    exit 1
  fi
  # Paths are staged before the cd, so they stay relative to where the agent stands.
  if [ $# -gt 0 ]; then git add -- "$@"; else git add -u; fi
  cd "$top"

  untracked=$(git ls-files --others --exclude-standard)
  if [ -n "$untracked" ]; then
    echo "untracked, not committed: $(wc -l <<<"$untracked")"
    head -n 10 <<<"$untracked"
  fi

  if git diff --cached --quiet; then
    echo "nothing to commit"
  else
    git commit -q -m "$subject"
    echo "committed $(git rev-parse --short HEAD) $subject"
  fi

  WORK=$(mktemp -d)
  trap 'find "$WORK" -delete' EXIT
  mkdir "$WORK/deno"
  logs=$(mktemp -d)
  branch=$(git rev-parse --abbrev-ref HEAD)
  # No NO_COLOR here: a repository's pre-push check may need colour (Seed's tests assert it).
  CI=true DENO_DIR="$WORK/deno" git push -u origin HEAD >"$logs/push.log" 2>&1 || code=$?
  if [ "$code" -ne 0 ]; then
    report "$code" "$logs/push.log"
    exit "$code"
  fi
  find "$logs" -delete
  echo "pushed $branch"

  # REST, not `gh pr`: GraphQL's hourly limit is shared by every agent on the account and runs
  # out first. `gh api` fills {owner} and {repo} from the remote, query string included.
  # Only an open PR counts: a merged or closed one for this branch gets a new PR.
  if url=$(gh api "repos/{owner}/{repo}/pulls?head={owner}:$branch&state=open" \
    --jq '.[0].html_url // empty' 2>/dev/null) && [ -n "$url" ]; then
    echo "PR: $url"
    return
  fi
  printf '%s\n\n%s\n' '<!-- agent -->' 'Work in progress. The body is completed before review.' \
    >"$WORK/body.md"
  base=$(gh api "repos/{owner}/{repo}" --jq .default_branch)
  url=$(gh api "repos/{owner}/{repo}/pulls" -f head="$branch" -f base="$base" \
    -f title="[WIP] $subject" -F body=@"$WORK/body.md" --jq .html_url)
  echo "PR: $url"
}

case "${1:-}" in
  check) [ $# -ge 3 ] || usage; shift; check "$@" ;;
  pr) [ $# -ge 2 ] && [ -n "$2" ] || usage; shift; pr "$@" ;;
  *) usage ;;
esac
