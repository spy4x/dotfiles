#!/bin/sh
# Runs `claude plugin test` for every Claude Code mod when `claude` is on PATH.
# Local `deno task check` calls this; environments without `claude` skip with a notice.
set -eu
cd "$(dirname "$0")/.."

if ! command -v claude >/dev/null 2>&1; then
  echo "mod-tests: claude is not on PATH; skipping mod tests." >&2
  exit 0
fi

found=0
for d in ai-harnesses/settings/claude/mods/*/; do
  [ -d "$d" ] || continue
  found=1
  claude plugin test "$d"
done
if [ "$found" -eq 0 ]; then
  echo "mod-tests: no mod directories found under ai-harnesses/settings/claude/mods/." >&2
  exit 1
fi
