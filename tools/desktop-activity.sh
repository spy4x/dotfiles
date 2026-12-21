#!/bin/bash
# Only lift the quota after a complete logind read. A session can vanish mid-poll.
set -eu

quota=1000%
read_desktops() {
  local sessions id properties property remote type locked
  local -a fields
  sessions=$(loginctl show-user "$UID" -p Sessions --all) || return 1
  [[ $sessions =~ ^Sessions=([a-zA-Z0-9]+(\ [a-zA-Z0-9]+)*)?$ ]] || return 1
  for id in ${sessions#Sessions=}; do
    properties=$(loginctl show-session "$id" -p Remote -p Type -p LockedHint --all) || return 1
    mapfile -t fields <<< "$properties"
    [[ ${#fields[@]} == 3 ]] || return 1
    remote='' type='' locked=''
    for property in "${fields[@]}"; do
      case $property in
        Remote=yes|Remote=no) remote=${property#*=} ;;
        Type=*) type=${property#*=} ;;
        LockedHint=yes|LockedHint=no) locked=${property#*=} ;;
        *) return 1 ;;
      esac
    done
    [[ $remote && $locked ]] || return 1
    case $type in
      wayland|x11|mir)
        if [[ $remote == no && $locked == no ]]; then return 0; fi ;;
      tty|unspecified|web) ;;
      *) return 1 ;;
    esac
  done
  quota=
}

status=0
read_desktops || status=1
current=$(systemctl --user show app-issuemill.slice -p CPUQuotaPerSecUSec --value) || current=
if [[ $status == 1 || ( $current != 10s && $current != infinity ) ]]; then
  echo "Cannot determine desktop or quota state. Reserving desktop CPU." >&2
  status=1
  quota=1000%
fi
expected=infinity
if [[ $quota ]]; then expected=10s; fi
if [[ $current != "$expected" ]]; then
  systemctl --user set-property --runtime app-issuemill.slice "CPUQuota=$quota"
fi
exit "$status"
