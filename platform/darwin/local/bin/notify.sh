#!/usr/bin/env bash
# Native macOS notification wrapper compatible with notify-send flags.
# Resolves named SVG icons from ~/.configs/platform/.resources/icons/<name>.svg and
# rasterizes them into a user cache directory (outside the configs repo).

set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  notify [OPTIONS] <summary> [body]

Options:
  -i, --icon <name|path>      Icon name (resolved from platform/.resources/icons/*.svg) or path
  -a, --app-name <name>       Subtitle / application name
  -u, --urgency <level>       Accepted for compatibility (low, normal, critical)
  -t, --expire-time <ms>      Accepted for compatibility
  -h, --help                  Show this help message
EOF
}

resolve_self() {
  local target="${BASH_SOURCE[0]}"
  while [[ -L "$target" ]]; do
    local dir
    dir="$(cd -P "$(dirname "$target")" && pwd)"
    target="$(readlink "$target")"
    [[ "$target" != /* ]] && target="$dir/$target"
  done
  local dir
  dir="$(cd -P "$(dirname "$target")" && pwd)"
  printf '%s/%s' "$dir" "$(basename "$target")"
}

resolve_icons_dir() {
  local self
  self="$(resolve_self)"
  local candidate
  candidate="$(cd "$(dirname "$self")/../../.." 2>/dev/null && pwd)/.resources/icons"
  if [[ -d "$candidate" ]]; then
    printf '%s' "$candidate"
  else
    printf '%s' "$HOME/.configs/platform/.resources/icons"
  fi
}

icons_dir="$(resolve_icons_dir)"
cache_dir="${XDG_CACHE_HOME:-$HOME/Library/Caches}/notify-icons"

resolve_icon_png() {
  local icon="$1"
  [[ -z "$icon" ]] && return 0

  local lower
  lower="$(printf '%s' "$icon" | tr '[:upper:]' '[:lower:]')"
  local source=""
  if [[ -f "$icons_dir/$lower.svg" ]]; then
    source="$icons_dir/$lower.svg"
  elif [[ -f "$icon" ]]; then
    source="$icon"
  else
    return 0
  fi

  case "$source" in
  *.svg | *.SVG)
    mkdir -p "$cache_dir"
    local base
    base="$(basename "$source")"
    local stem="${base%.*}"
    local png="$cache_dir/$stem.png"

    if [[ ! -f "$png" || "$source" -nt "$png" ]]; then
      if command -v rsvg-convert >/dev/null 2>&1; then
        rsvg-convert -w 128 -h 128 "$source" -o "$png" 2>/dev/null || true
      elif command -v qlmanage >/dev/null 2>&1; then
        qlmanage -t -s 128 -o "$cache_dir" "$source" >/dev/null 2>&1 || true
        if [[ -f "$cache_dir/$base.png" ]]; then
          mv -f "$cache_dir/$base.png" "$png"
        fi
      fi
    fi

    [[ -f "$png" ]] && printf '%s' "$png"
    ;;
  *)
    printf '%s' "$source"
    ;;
  esac
}

icon=""
app_name=""
positional=()

while (($# > 0)); do
  case "$1" in
  -i | --icon)
    icon="${2:?notify: option '$1' requires an argument}"
    shift 2
    ;;
  --icon=*)
    icon="${1#--icon=}"
    shift
    ;;
  -a | --app-name)
    app_name="${2:?notify: option '$1' requires an argument}"
    shift 2
    ;;
  --app-name=*)
    app_name="${1#--app-name=}"
    shift
    ;;
  -u | --urgency | -t | --expire-time | -c | --category | -h | --hint)
    shift 2
    ;;
  --urgency=* | --expire-time=* | --category=* | --hint=*)
    shift
    ;;
  --help)
    usage
    exit 0
    ;;
  --)
    shift
    positional+=("$@")
    break
    ;;
  -*)
    shift
    ;;
  *)
    positional+=("$1")
    shift
    ;;
  esac
done

if ((${#positional[@]} == 0)); then
  usage >&2
  exit 1
fi

summary="${positional[0]}"
body="${positional[1]:-}"
icon_png="$(resolve_icon_png "$icon")"

NOTIFY_TITLE="$summary" \
NOTIFY_BODY="$body" \
NOTIFY_SUBTITLE="$app_name" \
NOTIFY_ICON="$icon_png" \
osascript -l JavaScript <<'JXA' 2>/dev/null || osascript -e 'on run argv' -e 'display notification (item 2 of argv) with title (item 1 of argv)' -e 'end run' -- "$summary" "$body"
ObjC.import('Foundation');
ObjC.import('AppKit');

const env = $.NSProcessInfo.processInfo.environment;
const readEnv = (key) => {
  const val = env.objectForKey(key);
  return val && !val.isNil() ? ObjC.unwrap(val) : '';
};

const title = readEnv('NOTIFY_TITLE');
const body = readEnv('NOTIFY_BODY');
const subtitle = readEnv('NOTIFY_SUBTITLE');
const iconPath = readEnv('NOTIFY_ICON');

const note = $.NSUserNotification.alloc.init;
note.title = title;
if (body) note.informativeText = body;
if (subtitle) note.subtitle = subtitle;
if (iconPath) {
  const img = $.NSImage.alloc.initWithContentsOfFile(iconPath);
  if (img && !img.isNil()) {
    note.contentImage = img;
  }
}

$.NSUserNotificationCenter.defaultUserNotificationCenter.deliverNotification(note);
JXA
