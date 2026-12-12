#!/usr/bin/env bash
# Spawn a single isolated Antigravity (`agy -p`) worker as a transient systemd user unit.
# Each worker gets its own cgroup (MemoryMax, RuntimeMaxSec, KillMode=control-group) and
# writes JSON, extracted text, and stderr logs to disk so an orchestrator stays lean and
# workers survive compaction or restarts.
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: agy-worker.sh [options] <name> <model> <workdir> <prompt-file>

Spawn an isolated Antigravity worker (`agy -p --output-format json`) inside a
transient systemd user unit with memory, runtime, and cgroup-cleanup caps.

Options:
  --unit-prefix <prefix>  Systemd unit prefix (default: agy)
  --runtime <seconds>     Hard unit deadline in seconds, >= 120 (default: 3600)
  --memory <limit>        systemd MemoryMax limit (default: 6G)
  --log-dir <path>        Directory for <name>.{json,txt,err} logs
                          (default: ${XDG_DATA_HOME:-$HOME/.local/share}/agy-workers/logs)
  -h, --help              Show this help and exit

Examples:
  agy-worker.sh --unit-prefix docs fix-auth gemini-4-neon-high /path/to/wt brief.md
  agy-worker.sh --unit-prefix docs --runtime 1800 rev-42 gemini-4-neon-xhigh /path/to/wt rev.md
EOF
}

UNIT_PREFIX="agy"
RUNTIME_SEC=3600
MEMORY_MAX="6G"
LOG_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/agy-workers/logs"

while [ "$#" -gt 0 ]; do
  case "$1" in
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

if [ -z "$LOG_DIR" ]; then
  echo "Invalid --log-dir: must not be empty" >&2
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

mkdir -p "$LOG_DIR"

WORKDIR=$(realpath "$WORKDIR")
PROMPT_FILE=$(realpath "$PROMPT_FILE")
LOG_DIR=$(realpath "$LOG_DIR")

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

CMD=": >${Q_JSON}; : >${Q_ERR}; : >${Q_TXT}; cd ${Q_WORKDIR} && timeout ${INNER_TIMEOUT} agy -p \"\$(cat ${Q_PROMPT})\" --dangerously-skip-permissions --model ${Q_MODEL} --output-format json </dev/null >${Q_JSON} 2>${Q_ERR}; RC=\$?; python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); out=d.get(\"response\") if isinstance(d,dict) else \"\"; open(sys.argv[2],\"w\").write(out if isinstance(out,str) else \"\")' ${Q_JSON} ${Q_TXT} 2>/dev/null || true; exit \$RC"

systemd-run --user \
  --unit="${UNIT}.service" \
  --description="Antigravity worker: ${UNIT} (${MODEL})" \
  --setenv="PATH=${PATH}" \
  -p "RuntimeMaxSec=${RUNTIME_SEC}" \
  -p "MemoryMax=${MEMORY_MAX}" \
  -p "KillMode=control-group" \
  /usr/bin/bash -c "$CMD"

echo "Started ${UNIT}.service (model=${MODEL}, workdir=${WORKDIR}, log=${JSON_LOG})"
