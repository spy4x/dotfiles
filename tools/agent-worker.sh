#!/usr/bin/env bash
# Spawn a single isolated AI worker (`agy`, `codex`, or `claude`) as a transient systemd user unit.
# Each worker gets its own cgroup (MemoryMax, RuntimeMaxSec, KillMode=control-group) and
# writes JSON, extracted text, and stderr logs to disk so an orchestrator stays lean and
# workers survive compaction or restarts.
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: agent-worker.sh [options] <name> <model> <workdir> <prompt-file>

Spawn an isolated AI worker (`agy`, `codex`, or `claude`) inside a transient
systemd user unit with memory, runtime, and cgroup-cleanup caps.

Options:
  --harness <name>        Worker harness: agy, codex, or claude (default: agy)
  --effort <level>        Reasoning effort for codex or claude (e.g. low, medium, high)
  --account <profile>     Required for Claude only. Use the repository’s claude-as profile.
  --unit-prefix <prefix>  Systemd unit prefix (default: <harness>)
  --runtime <seconds>     Hard unit deadline in seconds, >= 120 (default: 3600)
  --memory <limit>        systemd MemoryMax limit (default: 6G)
  --log-dir <path>        Directory for <name>.{json,txt,err} logs
                          (default: ${XDG_DATA_HOME:-$HOME/.local/share}/<harness>-workers/logs)
  -h, --help              Show this help and exit

Wrappers:
  agy-worker.sh           Calls agent-worker.sh --harness agy
  codex-worker.sh         Calls agent-worker.sh --harness codex
  claude-worker.sh        Calls agent-worker.sh --harness claude

Examples:
  agy-worker.sh --unit-prefix docs fix-auth gemini-4-neon-high /path/to/wt brief.md
  codex-worker.sh --effort medium lane1 gpt-6.2-sol /path/to/wt brief.md
  claude-worker.sh --account personal --effort high rev-42 opus /path/to/wt rev.md
  claude-worker.sh --account neatsoft fix-12 opus /path/to/wt brief.md
EOF
}

HARNESS="agy"
EFFORT=""
ACCOUNT=""
UNIT_PREFIX=""
RUNTIME_SEC=3600
MEMORY_MAX="6G"
LOG_DIR=""

while [ "$#" -gt 0 ]; do
  case "$1" in
    --harness)
      [ "$#" -ge 2 ] || { echo "Missing value for --harness" >&2; exit 2; }
      HARNESS=$2
      shift 2
      ;;
    --account)
      [ "$#" -ge 2 ] || { echo "Missing value for --account" >&2; exit 2; }
      ACCOUNT=$2
      shift 2
      ;;
    --effort)
      [ "$#" -ge 2 ] || { echo "Missing value for --effort" >&2; exit 2; }
      EFFORT=$2
      shift 2
      ;;
    --unit-prefix)
      [ "$#" -ge 2 ] || { echo "Missing value for --unit-prefix" >&2; exit 2; }
      UNIT_PREFIX=$2
      shift 2
      ;;
    --runtime)
      [ "$#" -ge 2 ] || { echo "Missing value for --runtime" >&2; exit 2; }
      RUNTIME_SEC=$2
      shift 2
      ;;
    --memory)
      [ "$#" -ge 2 ] || { echo "Missing value for --memory" >&2; exit 2; }
      MEMORY_MAX=$2
      shift 2
      ;;
    --log-dir)
      [ "$#" -ge 2 ] || { echo "Missing value for --log-dir" >&2; exit 2; }
      LOG_DIR=$2
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    --)
      shift
      break
      ;;
    -*)
      echo "Unknown option: $1" >&2
      usage >&2
      exit 2
      ;;
    *)
      break
      ;;
  esac
done

if [ "$#" -ne 4 ]; then
  usage >&2
  exit 2
fi

NAME=$1
MODEL=$2
WORKDIR=$3
PROMPT_FILE=$4

case "$HARNESS" in
  agy|codex|claude) ;;
  *)
    echo "Invalid --harness: $HARNESS (expected agy, codex, or claude)" >&2
    exit 2
    ;;
esac

if [ -n "$EFFORT" ]; then
  if [ "$HARNESS" = "agy" ]; then
    echo "Invalid --effort: agy encodes effort in the model name" >&2
    exit 2
  fi
  if ! [[ "$EFFORT" =~ ^[a-zA-Z0-9_-]+$ ]]; then
    echo "Invalid --effort: $EFFORT" >&2
    exit 2
  fi
fi

if [ -z "$UNIT_PREFIX" ]; then
  UNIT_PREFIX="$HARNESS"
fi

if [ -z "$LOG_DIR" ]; then
  LOG_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/${HARNESS}-workers/logs"
fi

if ! [[ "$NAME" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]*$ ]]; then
  echo "Invalid worker name: $NAME (allowed: letters, digits, ., _, -)" >&2
  exit 2
fi

if ! [[ "$UNIT_PREFIX" =~ ^[a-zA-Z0-9][a-zA-Z0-9._-]*$ ]]; then
  echo "Invalid unit prefix: $UNIT_PREFIX" >&2
  exit 2
fi

if [ -z "$MODEL" ]; then
  echo "Invalid model: must not be empty" >&2
  exit 2
fi

if ! [[ "$RUNTIME_SEC" =~ ^[1-9][0-9]*$ ]] || [ "$RUNTIME_SEC" -lt 120 ]; then
  echo "Invalid --runtime: $RUNTIME_SEC (must be a base-10 integer >= 120)" >&2
  exit 2
fi

if ! [[ "$MEMORY_MAX" =~ ^[1-9][0-9]*([KMGTP]|%)?$ ]]; then
  echo "Invalid --memory: $MEMORY_MAX (expected systemd size like 6G, 512M, or 50%)" >&2
  exit 2
fi

if [ "$HARNESS" = claude ]; then
  if [ -z "$ACCOUNT" ]; then
    echo "--account is required for Claude" >&2
    exit 2
  fi
  if ! [[ "$ACCOUNT" =~ ^[a-z0-9][a-z0-9-]*$ ]]; then
    echo "Invalid --account: $ACCOUNT (expected a claude-as profile name)" >&2
    exit 2
  fi
elif [ -n "$ACCOUNT" ]; then
  echo "--account works only with --harness claude" >&2
  exit 2
fi

if [ ! -d "$WORKDIR" ]; then
  echo "Working directory not found: $WORKDIR" >&2
  exit 1
fi

if [ ! -f "$PROMPT_FILE" ] || [ ! -r "$PROMPT_FILE" ]; then
  echo "Prompt file not found or unreadable: $PROMPT_FILE" >&2
  exit 1
fi

mkdir -p -- "$LOG_DIR"

WORKDIR=$(realpath -- "$WORKDIR")
PROMPT_FILE=$(realpath -- "$PROMPT_FILE")
LOG_DIR=$(realpath -- "$LOG_DIR")

UNIT="${UNIT_PREFIX}-${NAME}"
JSON_LOG="${LOG_DIR}/${NAME}.json"
ERR_LOG="${LOG_DIR}/${NAME}.err"
TXT_LOG="${LOG_DIR}/${NAME}.txt"
INNER_TIMEOUT=$((10#$RUNTIME_SEC - 60))

systemctl --user reset-failed "${UNIT}.service" 2>/dev/null || true

Q_WORKDIR=$(printf %q "$WORKDIR")
Q_PROMPT=$(printf %q "$PROMPT_FILE")
Q_MODEL=$(printf %q "$MODEL")
Q_JSON=$(printf %q "$JSON_LOG")
Q_ERR=$(printf %q "$ERR_LOG")
Q_TXT=$(printf %q "$TXT_LOG")

case "$HARNESS" in
  agy)
    DESC="Antigravity worker: ${UNIT} (${MODEL})"
    CMD=": >${Q_JSON}; : >${Q_ERR}; : >${Q_TXT}; cd ${Q_WORKDIR} && timeout ${INNER_TIMEOUT} agy -p \"\$(cat ${Q_PROMPT})\" --dangerously-skip-permissions --model ${Q_MODEL} --output-format json </dev/null >${Q_JSON} 2>${Q_ERR}; RC=\$?; jq -jr 'if type == \"object\" and (.response | type) == \"string\" then .response else \"\" end' ${Q_JSON} >${Q_TXT} 2>/dev/null || : >${Q_TXT}; exit \$RC"
    ;;
  codex)
    DESC="Codex worker: ${UNIT} (${MODEL})"
    EFFORT_FLAG=""
    if [ -n "$EFFORT" ]; then
      Q_EFFORT=$(printf %q "$EFFORT")
      EFFORT_FLAG=" -c model_reasoning_effort=${Q_EFFORT}"
    fi
    CMD=": >${Q_JSON}; : >${Q_ERR}; : >${Q_TXT}; cd ${Q_WORKDIR} && timeout ${INNER_TIMEOUT} codex exec -C ${Q_WORKDIR} --model ${Q_MODEL}${EFFORT_FLAG} --dangerously-bypass-approvals-and-sandbox --json -o ${Q_TXT} - <${Q_PROMPT} >${Q_JSON} 2>${Q_ERR}"
    ;;
  claude)
    DESC="Claude worker: ${UNIT} (${MODEL})"
    CLAUDE_CMD="claude-as $(printf %q "$ACCOUNT")"
    EFFORT_FLAG=""
    if [ -n "$EFFORT" ]; then
      Q_EFFORT=$(printf %q "$EFFORT")
      EFFORT_FLAG=" --effort ${Q_EFFORT}"
    fi
    CMD=": >${Q_JSON}; : >${Q_ERR}; : >${Q_TXT}; cd ${Q_WORKDIR} && timeout ${INNER_TIMEOUT} ${CLAUDE_CMD} -p --dangerously-skip-permissions --model ${Q_MODEL}${EFFORT_FLAG} --output-format json <${Q_PROMPT} >${Q_JSON} 2>${Q_ERR}; RC=\$?; jq -jr 'if type == \"object\" and (.result | type) == \"string\" then .result else \"\" end' ${Q_JSON} >${Q_TXT} 2>/dev/null || : >${Q_TXT}; exit \$RC"
    ;;
esac

systemd-run --user \
  --unit="${UNIT}.service" \
  --description="${DESC}" \
  --setenv="PATH=${PATH}" \
  -p "RuntimeMaxSec=${RUNTIME_SEC}" \
  -p "MemoryMax=${MEMORY_MAX}" \
  -p "KillMode=control-group" \
  /usr/bin/bash -c "$CMD"

echo "Started ${UNIT}.service (harness=${HARNESS}, model=${MODEL}, workdir=${WORKDIR}, log=${JSON_LOG})"
