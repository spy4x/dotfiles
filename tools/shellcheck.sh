#!/bin/sh
# Runs shellcheck on every shell script with a shebang (aliases.sh is sourced by zsh, so it is
# left out). The `shellcheck` task and CI's `shellcheck` step both run this, so the list lives here.
set -eu
cd "$(dirname "$0")/.."
exec shellcheck tools/*.sh tools/vpn-guard/*.sh media/demo/recipe/*.sh \
  ai-harnesses/settings/claude/mods/harness-rules/bin/gh
