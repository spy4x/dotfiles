#!/usr/bin/env bash
# Collapses an agent's routine shell calls into one each:
#   ship.sh check <log file> <command> [args...]  runs a check into a log, prints only what matters
#   ship.sh pr <commit subject> [path...]         stages, commits, pushes, opens or finds the PR
#     (puts `[WIP]` back on an open PR's title first when the repo's Woodpecker files check it)
# SHIP_RATE_LIMIT_MAX_WAIT (seconds, default 900) caps how long `pr` waits out GitHub rate limits;
# SHIP_SLEEP (default `sleep`) is the command it waits with.
# A push that runs a pre-push hook takes a machine-wide slot first (heavy.sh); one without, none.
set -euo pipefail

# This script's directory, resolved before `pr` changes directory, to find heavy.sh beside it.
HERE=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

FAIL='FAIL|[Ee]rror|failed|✗|panicked'

usage() {
  echo "usage: ship.sh check <log file> <command> [args...]" >&2
  echo "       ship.sh pr <commit subject> [path...]" >&2
  exit 2
}

# Runs a command into a log without colour codes, so a grep of the log finds every line. The
# command keeps its colour (no NO_COLOR: Seed's tests assert colour); only what is written drops it.
# heavy.sh's status lines (`heavy: …`) also reach stdout as they come, so a wait for a slot shows.
# Returns the command's exit code.
to_log() {
  local log=$1
  shift
  "$@" 2>&1 | sed -u $'s/\e\\[[0-9;?]*[A-Za-z]//g' | tee "$log" |
    { grep --line-buffered '^heavy: ' || true; }
}

# Prints `exit <n>`, then the log's last 3 lines on success, then the log path. On failure it
# prints the count of failing lines and the last 40 lines, where a check's or hook's summary sits;
# early matches are often errors passing tests log on purpose, so the first 20 are added only
# when the tail has none.
report() {
  local code=$1 log=$2 n
  echo "exit $code"
  if [ "$code" -eq 0 ]; then
    tail -n 3 "$log"
  else
    n=$(grep -c -E "$FAIL" "$log" || true)
    if [ "$n" -gt 0 ]; then
      echo "failing lines: $n"
      echo "last 40 lines:"
    else
      echo "no failing line matched; last 40 lines:"
    fi
    tail -n 40 "$log"
    if [ "$n" -gt 0 ] && ! grep -q -E "$FAIL" <(tail -n 40 "$log"); then
      echo "first failing lines:"
      grep -n -m 20 -E "$FAIL" "$log" || true
    fi
  fi
  echo "log: $log"
}

check() {
  local log=$1 code=0
  shift
  mkdir -p "$(dirname "$log")"
  to_log "$log" "$@" || code=$?
  report "$code" "$log"
  exit "$code"
}

# Runs `deno task hooks:install` when the repository defines it and has no hook of its own (no
# `core.hooksPath`, no hook file), so a worktree made by `git worktree add` refuses a red push too.
install_hooks() {
  local dir log code=0
  grep -qs '"hooks:install"' deno.json deno.jsonc || return 0
  [ -z "$(git config core.hooksPath || true)" ] || return 0
  dir=$(git rev-parse --git-path hooks)
  [ -z "$(find "$dir" -maxdepth 1 -type f ! -name '*.sample' 2>/dev/null)" ] || return 0
  log="$WORK/hooks.log"
  to_log "$log" deno task hooks:install || code=$?
  if [ "$code" -eq 0 ]; then
    echo "installed hooks (deno task hooks:install)"
    return 0
  fi
  # A warning, not a stop: some installers fail in a linked worktree, where `.git` is a file.
  # The log is kept for the agent to read, so it moves out of WORK.
  log=$(mktemp -d)/hooks.log
  mv "$WORK/hooks.log" "$log"
  echo "warning: deno task hooks:install failed (exit $code), pushing without its hook; log: $log"
}

# `gh api "$@"`, waiting out a rate limit until the reset GitHub reports (at most
# SHIP_RATE_LIMIT_MAX_WAIT seconds across all calls of one run), and retrying HTTP 5xx or
# unparseable responses up to three attempts total. Any other failure returns at once with gh's
# message. The seconds left and transient-failure flag live in files: callers run it in a subshell,
# `$(gh_api …)`.
gh_api() {
  local out code budget remaining reset wait status server_errors=0
  local server_re='HTTP 5[0-9]{2}([^0-9]|$)|unexpected end of JSON input'
  server_re+='|invalid character .* looking for beginning of value|unexpected EOF'
  : >"$WORK/gh.transient"
  [ -f "$WORK/wait-budget" ] || echo "${SHIP_RATE_LIMIT_MAX_WAIT:-900}" >"$WORK/wait-budget"
  budget=$(cat "$WORK/wait-budget")
  while :; do
    code=0
    out=$(gh api "$@" 2>"$WORK/gh.err") || code=$?
    if [ "$code" -eq 0 ]; then
      printf '%s\n' "$out"
      return 0
    fi
    if grep -qi 'rate limit' "$WORK/gh.err"; then
      if [ "$budget" -le 0 ]; then
        cat "$WORK/gh.err" >&2
        echo 1 >"$WORK/gh.transient"
        return "$code"
      fi
      # The rate_limit endpoint itself is not rate limited. It always reports a core reset time, so
      # the reset counts only when core has no requests left; otherwise the limit is a secondary
      # one, which reports no reset, and the wait is 60 seconds.
      read -r remaining reset < <(gh api rate_limit \
        --jq '.resources.core | "\(.remaining) \(.reset)"' 2>/dev/null || true) || true
      wait=60
      if [ "${remaining:-}" = 0 ] && [[ ${reset:-} =~ ^[0-9]+$ ]]; then
        wait=$((reset - $(date +%s) + 1))
        [ "$wait" -ge 1 ] || wait=1
      fi
      [ "$wait" -le "$budget" ] || wait=$budget
      budget=$((budget - wait))
      echo "$budget" >"$WORK/wait-budget"
      echo "GitHub rate limit exceeded; retrying in ${wait}s" >&2
      "${SHIP_SLEEP:-sleep}" "$wait"
      continue
    fi
    if grep -qiE "$server_re" "$WORK/gh.err"; then
      server_errors=$((server_errors + 1))
      status=$(grep -m 1 -oiE 'HTTP 5[0-9]{2}([^0-9]|$)' "$WORK/gh.err" || true)
      status=${status%%$'\n'*}
      status=${status%[!0-9]}
      if [ "$server_errors" -ge 3 ]; then
        echo "GitHub server error (${status:-unparseable response}) after $server_errors attempts:" \
          >&2
        cat "$WORK/gh.err" >&2
        echo 1 >"$WORK/gh.transient"
        return "$code"
      fi
      wait=$((server_errors * 2))
      echo "GitHub server error (${status:-unparseable response}); retrying in ${wait}s" >&2
      "${SHIP_SLEEP:-sleep}" "$wait"
      continue
    fi
    cat "$WORK/gh.err" >&2
    return "$code"
  done
}

pr() {
  local subject=$1 top untracked branch logs code=0 url base push
  shift
  top=$(git rev-parse --show-toplevel)
  # Staging would mark conflicted files resolved and commit their conflict markers.
  if [ -n "$(git diff --name-only --diff-filter=U)" ]; then
    echo "unresolved merge conflicts, nothing committed:" >&2
    git diff --name-only --diff-filter=U >&2
    exit 1
  fi
  WORK=$(mktemp -d)
  trap 'find "$WORK" -delete' EXIT
  mkdir "$WORK/deno"
  # Paths are staged before the cd, so they stay relative to where the agent stands.
  if [ $# -gt 0 ]; then git add -- "$@"; else git add -u; fi
  cd "$top"
  # Before the commit, so a pre-commit hook it installs runs on this commit as well.
  install_hooks

  untracked=$(git ls-files --others --exclude-standard)
  if [ -n "$untracked" ]; then
    echo "untracked, not committed: $(wc -l <<<"$untracked")"
    head -n 10 <<<"$untracked"
    echo 'pass paths after the subject to commit them: ship.sh pr "<subject>" <path>...'
  fi

  if git diff --cached --quiet; then
    echo "nothing to commit"
  else
    git commit -q -m "$subject"
    echo "committed $(git rev-parse --short HEAD) $subject"
  fi

  logs=$(mktemp -d)
  branch=$(git rev-parse --abbrev-ref HEAD)
  # Where Woodpecker files check the title for `[WIP]`, a push while it is off starts a full run,
  # and the body edit after it a second one. Putting it back first makes the push a light run.
  # Fails open: the push never waits on this.
  if git grep -q -F '[WIP]' HEAD -- .woodpecker .woodpecker.yml .woodpecker.yaml 2>/dev/null; then
    local open number sha title
    # Plain `gh api`: `gh_api` sleeps through rate limits and spends the wait budget.
    open=$(gh api "repos/{owner}/{repo}/pulls?head={owner}:$branch&state=open" \
      --jq '.[0] | select(.) | "\(.number)\t\(.head.sha)\t\(.title)"' 2>/dev/null) || open=error
    if [ "$open" = error ]; then
      echo "warning: could not look up the PR title, pushing as is" >&2
    elif [ -n "$open" ]; then
      IFS=$'\t' read -r number sha title <<<"$open"
      if [[ $title != '[WIP]'* ]] && [ "$sha" != "$(git rev-parse HEAD)" ]; then
        if gh api "repos/{owner}/{repo}/pulls/$number" -X PATCH -f title="[WIP] $title" \
          >/dev/null 2>&1; then
          echo "put [WIP] back on the PR title: remove it once the reviewer gate passes on the new head"
        else
          echo "warning: could not put [WIP] back on the PR title, pushing as is" >&2
        fi
      fi
    fi
  fi
  push=(git push -u origin HEAD)
  # `--git-path` honours core.hooksPath. The hook runs a check, so the push waits for a slot.
  [ ! -x "$(git rev-parse --git-path hooks/pre-push)" ] || push=("$HERE/heavy.sh" "${push[@]}")
  # No NO_COLOR here: a repository's pre-push check may need colour (Seed's tests assert it).
  CI=true DENO_DIR="$WORK/deno" to_log "$logs/push.log" "${push[@]}" || code=$?
  if [ "$code" -ne 0 ]; then
    report "$code" "$logs/push.log"
    exit "$code"
  fi
  find "$logs" -delete
  echo "pushed $branch"

  # REST, not `gh pr`: GraphQL's hourly limit is shared by every agent on the account and runs
  # out first. `gh api` fills {owner} and {repo} from the remote, query string included.
  # Only an open PR counts: a merged or closed one for this branch gets a new PR.
  code=0
  url=$(gh_api "repos/{owner}/{repo}/pulls?head={owner}:$branch&state=open" \
    --jq '.[0].html_url // empty') || code=$?
  if [ "$code" -eq 0 ] && [ -n "$url" ]; then
    echo "PR: $url"
    return
  fi
  if [ "$code" -ne 0 ] && [ -s "$WORK/gh.transient" ]; then
    echo "pushed $branch, but opening its PR failed; rerun ship.sh pr to retry" >&2
    exit 1
  fi
  printf '%s\n\n%s\n' '<!-- agent -->' 'Work in progress. The body is completed before review.' \
    >"$WORK/body.md"
  if ! base=$(gh_api "repos/{owner}/{repo}" --jq .default_branch) ||
    ! url=$(gh_api "repos/{owner}/{repo}/pulls" -f head="$branch" -f base="$base" \
    -f title="[WIP] $subject" -F body=@"$WORK/body.md" --jq .html_url); then
    echo "pushed $branch, but opening its PR failed; rerun ship.sh pr to retry" >&2
    exit 1
  fi
  echo "PR: $url"
}

case "${1:-}" in
  check) [ $# -ge 3 ] || usage; shift; check "$@" ;;
  pr) [ $# -ge 2 ] && [ -n "$2" ] || usage; shift; pr "$@" ;;
  *) usage ;;
esac
