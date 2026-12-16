#!/usr/bin/env bash
# Thin wrapper around notify-send that resolves named SVG icons from
# ~/.configs/platform/.resources/icons/<name>.svg before forwarding to notify-send.

set -euo pipefail

resolve_icons_dir() {
  local self="${BASH_SOURCE[0]}"
  if command -v readlink >/dev/null 2>&1; then
    self="$(readlink -f "$self" 2>/dev/null || printf '%s' "$self")"
  fi
  local candidate
  candidate="$(cd "$(dirname "$self")/../../.." 2>/dev/null && pwd)/.resources/icons"
  if [[ -d "$candidate" ]]; then
    printf '%s' "$candidate"
  else
    printf '%s' "$HOME/.configs/platform/.resources/icons"
  fi
}

icons_dir="$(resolve_icons_dir)"

resolve_icon() {
  local icon="$1"
  local lower="${icon,,}"
  local svg="$icons_dir/$lower.svg"
  if [[ -f "$svg" ]]; then
    printf '%s' "$svg"
  else
    printf '%s' "$icon"
  fi
}

args=()
while (($# > 0)); do
  case "$1" in
  -i | --icon)
    if (($# < 2)); then
      echo "notify: option '$1' requires an argument" >&2
      exit 2
    fi
    args+=("$1" "$(resolve_icon "$2")")
    shift 2
    ;;
  --icon=*)
    args+=("--icon=$(resolve_icon "${1#--icon=}")")
    shift
    ;;
  --)
    args+=("$@")
    break
    ;;
  *)
    args+=("$1")
    shift
    ;;
  esac
done

exec notify-send "${args[@]}"
