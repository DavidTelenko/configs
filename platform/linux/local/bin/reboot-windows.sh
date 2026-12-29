#!/usr/bin/env bash
# Sets UEFI BootNext to the Windows Boot Manager entry and reboots.

set -euo pipefail

usage() {
  cat <<'EOF'
Usage:
  reboot-windows [OPTIONS]

Sets UEFI BootNext to Windows Boot Manager (one-time boot) and reboots.

Options:
  -n, --dry-run    Show the detected boot entry and commands without running
      --no-reboot  Set BootNext to Windows without rebooting immediately
  -h, --help       Show this help message
EOF
}

dry_run=false
do_reboot=true

while (($# > 0)); do
  case "$1" in
  -n | --dry-run)
    dry_run=true
    shift
    ;;
  --no-reboot)
    do_reboot=false
    shift
    ;;
  -h | --help)
    usage
    exit 0
    ;;
  *)
    echo "reboot-windows: unknown option '$1'" >&2
    usage >&2
    exit 2
    ;;
  esac
done

if [[ ! -d /sys/firmware/efi ]]; then
  echo "reboot-windows: system is not booted in UEFI mode" >&2
  exit 1
fi

if ! command -v efibootmgr >/dev/null 2>&1; then
  echo "reboot-windows: efibootmgr is not installed" >&2
  exit 1
fi

find_windows_entry() {
  local output line id active rest lower
  local active_label="" inactive_label="" active_efi="" inactive_efi=""
  local entry_re='^Boot([0-9A-Fa-f]{4})(\*?)[[:space:]]+(.*)$'
  local win_re='^windows[[:space:]]+boot[[:space:]]+manager([[:space:]]|$)'

  output="$(efibootmgr -v)"

  while IFS= read -r line; do
    if [[ "$line" =~ $entry_re ]]; then
      id="${BASH_REMATCH[1]}"
      active="${BASH_REMATCH[2]}"
      rest="${BASH_REMATCH[3]}"
      lower="${rest,,}"

      if [[ "$lower" =~ $win_re ]]; then
        if [[ -n "$active" ]]; then
          active_label="$id"
          break
        elif [[ -z "$inactive_label" ]]; then
          inactive_label="$id"
        fi
      elif [[ "$lower" == *"bootmgfw.efi"* ]]; then
        if [[ -n "$active" && -z "$active_efi" ]]; then
          active_efi="$id"
        elif [[ -z "$inactive_efi" ]]; then
          inactive_efi="$id"
        fi
      fi
    fi
  done <<<"$output"

  printf '%s' \
    "${active_label:-${active_efi:-${inactive_label:-$inactive_efi}}}"
}

bootnum="$(find_windows_entry)"
if [[ -z "$bootnum" ]]; then
  echo "reboot-windows: could not find a Windows UEFI boot entry" >&2
  exit 1
fi

root_cmd=()
if ((EUID != 0)); then
  root_cmd=(sudo)
fi

reboot_cmd=(systemctl reboot)
if ! command -v systemctl >/dev/null 2>&1; then
  reboot_cmd=(reboot)
fi

if $dry_run; then
  echo "Detected Windows UEFI entry: Boot${bootnum}"
  echo "Would run: ${root_cmd[*]:+${root_cmd[*]} }efibootmgr -q -n ${bootnum}"
  if $do_reboot; then
    echo "Would run: ${root_cmd[*]:+${root_cmd[*]} }${reboot_cmd[*]}"
  fi
  exit 0
fi

echo "Setting UEFI BootNext to Boot${bootnum} (Windows)..."
"${root_cmd[@]}" efibootmgr -q -n "$bootnum"

if $do_reboot; then
  "${root_cmd[@]}" "${reboot_cmd[@]}"
fi
