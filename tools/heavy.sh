#!/usr/bin/env bash
# Runs a heavy command (a full check, a push whose hook runs one) in one of N machine-wide slots,
# so parallel sessions in any repository cannot overload the machine:
#   heavy.sh <command> [args...]  waits for a free slot, then runs the command in it
#   heavy.sh --slots              prints N
# N is HEAVY_SLOTS (1 to 999999), else a third of the host's cores (`nproc --all`: every caller
# counts the same slots, whatever its CPU quota or affinity), lowered to one per 4 GiB of
# MemAvailable in HEAVY_MEMINFO (default /proc/meminfo), at least 1, recomputed on every poll.
# A slot is a flock on slot-<k>.lock in HEAVY_LOCK_DIR (default ~/.cache/heavy-slots). The command
# and its children inherit the lock, so the kernel frees the slot when they all exit, killed or not.
# A call inside a slot (HEAVY_SLOT set) runs at once. The wait comes before the command starts, so
# a `timeout` written after heavy.sh does not count it. HEAVY_POLL (seconds, a positive decimal such
# as 0.5, default 2) is the poll interval; after HEAVY_MAX_WAIT seconds (default 1800) it exits 75
# and the command never runs. A bad HEAVY_SLOTS, HEAVY_MAX_WAIT or HEAVY_POLL exits 2 with usage.
set -euo pipefail

usage() {
  echo "usage: heavy.sh <command> [args...]" >&2
  echo "       heavy.sh --slots" >&2
  exit 2
}

# Prints N: HEAVY_SLOTS, or min(cores / 3, MemAvailable / 4 GiB), each at least 1.
slots() {
  local n kb by_mem
  if [ -n "${HEAVY_SLOTS:-}" ]; then
    echo "$HEAVY_SLOTS"
    return
  fi
  n=$(($(nproc --all) / 3))
  [ "$n" -ge 1 ] || n=1
  kb=$(awk '/^MemAvailable:/ { print $2; exit }' "${HEAVY_MEMINFO:-/proc/meminfo}" 2>/dev/null ||
    true)
  if [[ $kb =~ ^[0-9]+$ ]]; then
    by_mem=$((kb / 4194304))
    [ "$by_mem" -ge 1 ] || by_mem=1
    [ "$by_mem" -ge "$n" ] || n=$by_mem
  fi
  echo "$n"
}

# Microseconds since the epoch; EPOCHREALTIME's decimal point follows the locale, so drop it.
now() { echo "${EPOCHREALTIME//[!0-9]/}"; }

[ $# -gt 0 ] || usage
# Six digits at most keeps the slot loop and bash arithmetic far from overflow.
[ -z "${HEAVY_SLOTS:-}" ] || [[ $HEAVY_SLOTS =~ ^[1-9][0-9]{0,5}$ ]] || usage
if [ "$1" = --slots ]; then
  slots
  exit 0
fi
[ -z "${HEAVY_SLOT:-}" ] || exec "$@"
max=${HEAVY_MAX_WAIT:-1800}
[[ $max =~ ^[0-9]+$ ]] || usage
# A positive decimal: digits with at most one point, at least one of them not zero.
poll=${HEAVY_POLL:-2}
[[ $poll =~ ^[0-9]*\.?[0-9]+$ && $poll =~ [1-9] ]] || usage

dir=${HEAVY_LOCK_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/heavy-slots}
mkdir -p "$dir"
start=$(now)
waiting=
while :; do
  n=$(slots)
  # Stops at the first free slot, so a huge N creates lock files only up to the first free one.
  for ((k = 1; k <= n; k++)); do
    exec {fd}>>"$dir/slot-$k.lock"
    if flock -n "$fd"; then
      [ -z "$waiting" ] || echo "heavy: slot $k of $n after $((($(now) - start) / 1000000)) s" >&2
      export HEAVY_SLOT=$k
      exec "$@"
    fi
    exec {fd}>&-
  done
  if [ $(($(now) - start)) -ge $((max * 1000000)) ]; then
    echo "heavy: failed to get a slot in $max s; the machine is overloaded" >&2
    exit 75
  fi
  if [ -z "$waiting" ]; then
    echo "heavy: all $n slots busy, waiting (at most $max s)" >&2
    waiting=1
  fi
  sleep "$poll"
done
