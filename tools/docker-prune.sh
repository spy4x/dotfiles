#!/usr/bin/env bash
# Prune Docker data that finished test runs leave behind:
# - unused anonymous volumes older than LEFTOVER_AGE_HOURS
# - unused custom networks older than LEFTOVER_AGE_HOURS
# - unused build cache older than CACHE_AGE_HOURS
#
# Never removes named volumes, built-in networks, containers, images, or anything referenced by a
# running or stopped container. Runs nightly from docker-prune.timer. Setup: docs/docker-prune.md.
set -euo pipefail
shopt -s extglob

# Age limits (hours), defined in one place so every check and prune uses the same cutoffs.
LEFTOVER_AGE_HOURS=24
CACHE_AGE_HOURS=168
LEFTOVER_AGE_SECONDS=$((LEFTOVER_AGE_HOURS * 3600))

if (($# > 0)); then
  echo "docker-prune: unknown argument: $1" >&2
  exit 2
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "docker-prune: docker command not found" >&2
  exit 1
fi

NOW=$(date +%s)
FAILED=0

# 1. Unused anonymous volumes older than LEFTOVER_AGE_HOURS.
# `--filter dangling=true` excludes any volume attached to a container (running or stopped).
# `--filter label=com.docker.volume.anonymous` excludes every named volume.
vols_ok=1
vol_ids=""
if ! vol_ids=$(docker volume ls -q --filter dangling=true --filter label=com.docker.volume.anonymous); then
  echo "docker-prune: could not list Docker volumes" >&2
  FAILED=1
  vols_ok=0
fi

vol_info=""
if ((vols_ok)) && [[ -n $vol_ids ]]; then
  if ! vol_info=$(xargs -r docker volume inspect --format '{{.Name}} {{.CreatedAt}}' <<<"$vol_ids"); then
    echo "docker-prune: could not inspect Docker volumes" >&2
    FAILED=1
    vols_ok=0
  fi
fi

OLD_VOLS=()
if ((vols_ok)) && [[ -n $vol_info ]]; then
  while read -r name created; do
    [[ -n $name ]] || continue
    # `date -d ""` reads an empty date as today's midnight, so reject empty dates explicitly.
    if [[ -z $created ]] || ! created_ts=$(date -d "$created" +%s 2>/dev/null); then
      echo "docker-prune: cannot read creation date of Docker volume $name" >&2
      FAILED=1
      vols_ok=0
      break
    fi
    ((NOW - created_ts >= LEFTOVER_AGE_SECONDS)) || continue
    OLD_VOLS+=("$name")
  done <<<"$vol_info"
fi

if ((vols_ok && ${#OLD_VOLS[@]})); then
  # No `--force`: a volume claimed by a container meanwhile refuses removal and stays.
  if removed=$(printf '%s\n' "${OLD_VOLS[@]}" | xargs -r docker volume rm); then
    count=0
    if [[ -n $removed ]]; then
      count=$(wc -l <<<"$removed")
    fi
    echo "docker-prune: removed $count unused anonymous volume(s)"
  else
    echo "docker-prune: failed to remove some unused anonymous volumes" >&2
    FAILED=1
  fi
fi

# 2. Unused custom networks older than LEFTOVER_AGE_HOURS.
# `--filter type=custom` keeps built-in networks (`bridge`, `host`, `none`). Checking both
# `docker ps -a` and `len .Containers` keeps networks referenced by running or stopped containers.
nets_ok=1
net_names=""
if ! net_names=$(docker network ls --filter type=custom --format '{{.Name}}'); then
  echo "docker-prune: could not list Docker networks" >&2
  FAILED=1
  nets_ok=0
fi

used_raw=""
net_info=""
if ((nets_ok)) && [[ -n $net_names ]]; then
  if ! used_raw=$(docker ps -a --format '{{.Networks}}'); then
    echo "docker-prune: could not list container networks" >&2
    FAILED=1
    nets_ok=0
  elif ! net_info=$(xargs -r docker network inspect \
    --format '{{.Name}} {{.Created.Unix}} {{len .Containers}}' <<<"$net_names"); then
    echo "docker-prune: could not inspect Docker networks" >&2
    FAILED=1
    nets_ok=0
  fi
fi

OLD_NETS=()
if ((nets_ok)) && [[ -n $net_info ]]; then
  used=" $(tr ',\n' '  ' <<<"$used_raw") "
  while read -r name created containers extra; do
    [[ -n $name ]] || continue
    if [[ -n ${extra:-} || $created != +([0-9]) || $containers != +([0-9]) ]]; then
      echo "docker-prune: cannot read metadata of Docker network $name" >&2
      FAILED=1
      nets_ok=0
      break
    fi
    ((10#$containers == 0)) || continue
    [[ $used != *" $name "* ]] || continue
    ((NOW - 10#$created >= LEFTOVER_AGE_SECONDS)) || continue
    OLD_NETS+=("$name")
  done <<<"$net_info"
fi

if ((nets_ok && ${#OLD_NETS[@]})); then
  if removed=$(printf '%s\n' "${OLD_NETS[@]}" | xargs -r docker network rm); then
    count=0
    if [[ -n $removed ]]; then
      count=$(wc -l <<<"$removed")
    fi
    echo "docker-prune: removed $count unused custom network(s)"
  else
    echo "docker-prune: failed to remove some unused custom networks" >&2
    FAILED=1
  fi
fi

# 3. Unused build cache older than CACHE_AGE_HOURS.
if ! docker builder prune --force --filter "until=${CACHE_AGE_HOURS}h"; then
  echo "docker-prune: could not prune Docker build cache" >&2
  FAILED=1
fi

exit "$FAILED"
