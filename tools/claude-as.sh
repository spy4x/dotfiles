#!/usr/bin/env bash
# Runs the Claude Code CLI on a named account, keeping the one ~/.claude folder with its rules,
# skills and MCP servers. Personal runs use `claude-as personal`. Each profile's token
# is in ~/.config/claude-<profile>/token, readable only by you. See docs/claude-accounts.md.
#   claude-as <profile> --setup   sign in to that account once and store its token
#   claude-as <profile> [args]    run claude on that account, e.g. `claude-as work auth status`
set -euo pipefail

if [[ ! "${1:-}" =~ ^[a-z0-9][a-z0-9-]*$ ]]; then
  sed -n '2,6p' "$0" >&2
  exit 1
fi
profile="$1"
shift
claude="${CLAUDE_BIN:-claude}"
token_file="$HOME/.config/claude-$profile/token"

# Neither setup nor a run should use the parent session's credentials or provider.
unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN ANTHROPIC_BASE_URL CLAUDE_CODE_OAUTH_TOKEN
unset ANTHROPIC_CUSTOM_HEADERS CLAUDE_CONFIG_DIR
unset CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR
unset token # Do not export the selected token twice if the parent exported this name.
unset CLAUDE_CODE_USE_BEDROCK CLAUDE_CODE_USE_VERTEX CLAUDE_CODE_USE_FOUNDRY

if [[ "${1:-}" == "--setup" ]]; then
  echo "A browser opens: sign in with the $profile account."
  "$claude" setup-token
  mkdir -p "$(dirname "$token_file")"
  chmod 700 "$(dirname "$token_file")"
  read -rsp "Paste the token printed above (input is hidden): " token
  echo
  [[ "$token" =~ [^[:space:]] ]] || { echo "Empty token, nothing saved." >&2; exit 1; }
  (umask 077 && printf '%s' "$token" > "$token_file")
  chmod 600 "$token_file" # umask applies only to a new file: narrow an existing one too
  echo "Saved. Check: claude-as $profile auth status"
  exit 0
fi

if [[ ! -f "$token_file" ]] || ! token=$(<"$token_file") || [[ ! "$token" =~ [^[:space:]] ]]; then
  echo "No usable token. Run: claude-as $profile --setup" >&2
  exit 1
fi
CLAUDE_CODE_OAUTH_TOKEN="$token" exec "$claude" "$@"
