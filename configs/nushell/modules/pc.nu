# PC cross-platform layer.
#
# This is simple multi-platform layer to make pc functions like: power
# management, player management, and other misc non cross-platform features easy
# to port and use via global nushell commands.
#
# Supported platforms: windows, linux (systemd) and macos. On linux and macos
# env variables and paths are persisted to git ignored .env and .path files in
# the repo root, which are loaded by env.nu on startup.

use ../dirs.nu [nushellDir rootDir]
use ./envops.nu

const env_file = [$rootDir, '.env'] | path join
const path_file = [$rootDir, '.path'] | path join

def has [command: string] {
  which $command | is-not-empty
}

def unsupported [operation: string, help: string = ''] {
  let error = {msg: $"pc: ($operation) is not supported on ($nu.os-info.name)"}

  error make (if ($help | is-empty) { $error } else { $error | insert help $help })
}

# Runs arbitury powershell command assuming it's installed on the system and
# mounted into Path env variable
def powershell_run [command: string] {
  powershell -NoProfile -NonInteractive -Command $command
}

def load_win_impl [moduleName: string] {
  [$nushellDir, modules, impl, windows, $moduleName]
  | path join
  | open --raw $in
  | into string
}

# Runs windows implementation script followed by command using it
def win_impl_run [moduleName: string, command: string] {
  [(load_win_impl $moduleName) $command] | str join (char nl) | powershell_run $in
}

# Changes audio sessions of the process, fails if process has none
def win_app_volume [pid: int, call: string] {
  let sessions = win_impl_run app-volume.ps1 $"[AppAudio]::($call)" | str trim | into int

  if $sessions == 0 {
    error make {msg: $"pc: no audio sessions found for pid ($pid)"}
  }
}

def powershell_pc_impl [] {{
  # rundll32 SetSuspendState can't tell sleep from hibernation and hibernates
  # whenever hibernation is enabled, so use explicit api for both
  hibernate: {
    shutdown.exe -h
  }
  sleep: {
    powershell_run r#'
      Add-Type -AssemblyName System.Windows.Forms
      [void][System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)
    '#
  }
  reboot: {
    shutdown.exe -r -t 00
  }
  soft-reboot: {
    shutdown.exe -r -soft -t 00
  }
  bios: {
    shutdown.exe -r -fw -t 00
  }
  shutdown: {
    shutdown.exe -s -t 00
  }
  snooze: {
    load_win_impl snooze.ps1 | powershell_run $in | ignore
  }
  volume_set: { |value, pid|
    if $pid != null {
      win_app_volume $pid $"SetVolume\(($pid), ($value)\)"
      return
    }

    win_impl_run volume.ps1 $"[Audio]::Volume = ($value)"
  }
  volume_mute: { |pid|
    if $pid != null {
      win_app_volume $pid $"SetMute\(($pid), $true\)"
      return
    }

    win_impl_run volume.ps1 '[Audio]::Mute = $true'
  }
  volume_unmute: { |pid|
    if $pid != null {
      win_app_volume $pid $"SetMute\(($pid), $false\)"
      return
    }

    win_impl_run volume.ps1 '[Audio]::Mute = $false'
  }
  # Values are passed through env variables to avoid quoting issues
  env_add: { |name, value|
    with-env {PC_NAME: $name, PC_VALUE: $value} {
      powershell_run r#'
        [Environment]::SetEnvironmentVariable($env:PC_NAME, $env:PC_VALUE, 'User')
      '#
    }
  }
  env_remove: { |name|
    with-env {PC_NAME: $name} {
      powershell_run r#'
        if ($null -eq [Environment]::GetEnvironmentVariable($env:PC_NAME, 'User')) {
          return $false
        }

        [Environment]::SetEnvironmentVariable($env:PC_NAME, $null, 'User')
        $true
      '#
    } | str trim | $in == 'True'
  }
  path_add: { |path|
    with-env {PC_PATH: $path} {
      powershell_run r#'
        $current = [Environment]::GetEnvironmentVariable('Path', 'User')
        $paths = @($current -split ';' | Where-Object { $_ })

        if ($paths -contains $env:PC_PATH) {
          return $false
        }

        [Environment]::SetEnvironmentVariable(
          'Path',
          (($paths + $env:PC_PATH) -join ';'),
          'User'
        )
        $true
      '#
    } | str trim | $in == 'True'
  }
  path_remove: { |path|
    with-env {PC_PATH: $path} {
      powershell_run r#'
        $current = [Environment]::GetEnvironmentVariable('Path', 'User')
        $paths = @($current -split ';' | Where-Object { $_ })
        $updated = @($paths | Where-Object {
          $_.TrimEnd('\') -ne $env:PC_PATH.TrimEnd('\')
        })

        if ($updated.Count -eq $paths.Count) {
          return $false
        }

        [Environment]::SetEnvironmentVariable('Path', ($updated -join ';'), 'User')
        $true
      '#
    } | str trim | $in == 'True'
  }
  path_list: {
    powershell_run "[Environment]::GetEnvironmentVariable('Path', 'User')"
    | str trim
    | split row ';'
    | compact --empty
  }
  # This is by far the simples way to achieve this in windows
  notify: { |message|
    use speak.nu;

    speak $message

    (
      ffplay
      -autoexit
      -fs
      -loglevel quiet
      -loop 10
      -nodisp
      -volume 30
      $env.NOTIFICATION_AUDIO
    )
  }
}}

def read_file_lines [file: path] {
  if ($file | path exists) { open --raw $file | lines } else { [] }
}

def write_file_lines [file: path] {
  each { $in + (char nl) } | str join | save --force $file
}

def env_entry_pattern [name: string] {
  $'^\s*($name)\s*='
}

# Env and path implementation shared by unix platforms, values are persisted
# to .env and .path files (see user-env and user-path in envops.nu)
def unix_pc_impl [] {{
  env_add: { |name, value|
    if $value =~ '[\r\n]' {
      error make {msg: 'pc: multiline values are not supported in .env file'}
    }

    let entry = $"($name)=($value)"
    let pattern = env_entry_pattern $name
    let lines = read_file_lines $env_file
    let existing = $lines | enumerate | where { $in.item =~ $pattern }

    # override first existing definition in place, drop the duplicates
    if ($existing | is-empty) {
      $lines | append $entry
    } else {
      $lines | where { $in !~ $pattern } | insert $existing.0.index $entry
    } | write_file_lines $env_file
  }
  env_remove: { |name|
    let pattern = env_entry_pattern $name
    let lines = read_file_lines $env_file
    let kept = $lines | where { $in !~ $pattern }

    if ($kept | length) == ($lines | length) {
      return false
    }

    $kept | write_file_lines $env_file
    true
  }
  path_add: { |path|
    let lines = read_file_lines $path_file

    if $path in ($lines | str trim) {
      return false
    }

    $lines | append $path | write_file_lines $path_file
    true
  }
  path_remove: { |path|
    let lines = read_file_lines $path_file
    let kept = $lines | where {
      ($in | str trim) != $path and ($in | str trim | path expand --no-symlink) != $path
    }

    if ($kept | length) == ($lines | length) {
      return false
    }

    $kept | write_file_lines $path_file
    true
  }
  path_list: {
    read_file_lines $path_file
    | str trim
    | where { $in != '' and $in !~ '^#' }
  }
}}

# Picks first available audio cli, pactl is preferred for per process changes
# since it's able to tell if process has no audio streams
def linux_audio_backend [pid?: int] {
  let backend = (
    if $pid == null { [wpctl pactl amixer] } else { [pactl wpctl] }
    | where { has $in }
    | get 0?
  )

  if $backend == null {
    unsupported (if $pid == null { 'volume control' } else { 'per process volume control' }) (
      'install wireplumber (wpctl), pulseaudio-utils (pactl) or alsa-utils (amixer)'
    )
  }

  $backend
}

def wpctl_target [pid?: int] {
  if $pid == null { ['@DEFAULT_AUDIO_SINK@'] } else { ['--pid' $pid] }
}

def pactl_sink_inputs [pid: int] {
  let inputs = (
    pactl --format=json list sink-inputs
    | from json
    | where { $in.properties."application.process.id"? == ($pid | into string) }
    | each { $in.index }
  )

  if ($inputs | is-empty) {
    error make {msg: $"pc: no audio streams found for pid ($pid)"}
  }

  $inputs
}

def linux_volume_set [value: float, pid?: int] {
  let percent = $"($value * 100 | math round)%"

  match (linux_audio_backend $pid) {
    'wpctl' => { wpctl set-volume ...(wpctl_target $pid) $value }
    'pactl' => {
      if $pid == null {
        pactl set-sink-volume '@DEFAULT_SINK@' $percent
      } else {
        pactl_sink_inputs $pid | each { |index|
          pactl set-sink-input-volume $index $percent
        } | ignore
      }
    }
    'amixer' => { amixer -q set Master $percent }
  }
}

def linux_volume_mute [mute: bool, pid?: int] {
  let state = if $mute { '1' } else { '0' }

  match (linux_audio_backend $pid) {
    'wpctl' => { wpctl set-mute ...(wpctl_target $pid) $state }
    'pactl' => {
      if $pid == null {
        pactl set-sink-mute '@DEFAULT_SINK@' $state
      } else {
        pactl_sink_inputs $pid | each { |index|
          pactl set-sink-input-mute $index $state
        } | ignore
      }
    }
    'amixer' => { amixer -q set Master (if $mute { 'mute' } else { 'unmute' }) }
  }
}

# Turns monitors off until next user input
def linux_snooze [] {
  let desktop = $env.XDG_CURRENT_DESKTOP? | default '' | str downcase | split row ':'
  let wayland = 'WAYLAND_DISPLAY' in $env

  # Let the key release of the enter that started the command pass, otherwise
  # it wakes monitors right back up
  ^sleep 0.5

  if $wayland and 'kde' in $desktop and (has kscreen-doctor) {
    kscreen-doctor --dpms off | ignore
  } else if $wayland and 'gnome' in $desktop and (has busctl) {
    (
      busctl --user set-property
      org.gnome.Mutter.DisplayConfig
      /org/gnome/Mutter/DisplayConfig
      org.gnome.Mutter.DisplayConfig
      PowerSaveMode i 1
    )
  } else if 'NIRI_SOCKET' in $env {
    niri msg action power-off-monitors
  } else if 'DISPLAY' in $env and not $wayland and (has xset) {
    xset dpms force off
  } else {
    unsupported snooze 'supported sessions: KDE and GNOME on wayland, niri, X11 with xset'
  }
}

def systemd_pc_impl [] {{
  hibernate: { systemctl hibernate }
  sleep: { systemctl suspend }
  reboot: { systemctl reboot }
  soft-reboot: { systemctl soft-reboot }
  bios: { systemctl reboot --firmware-setup }
  shutdown: { systemctl poweroff }
  snooze: { linux_snooze }
  volume_set: { |value, pid| linux_volume_set $value $pid }
  volume_mute: { |pid| linux_volume_mute true $pid }
  volume_unmute: { |pid| linux_volume_mute false $pid }
  notify: { |message| notify-send $message }
}}

def macos_no_pid [pid?: int] {
  if $pid != null {
    unsupported 'per process volume control'
  }
}

def macos_pc_impl [] {{
  hibernate: {
    unsupported hibernate 'macos hibernates on its own when needed, see hibernatemode in `man pmset`'
  }
  sleep: { pmset sleepnow | ignore }
  reboot: { osascript -e 'tell application "System Events" to restart' }
  soft-reboot: { sudo launchctl reboot userspace }
  bios: {
    if $nu.os-info.arch == 'aarch64' {
      unsupported bios 'on apple silicon hold the power button while turning the mac on to get startup options'
    }

    # intel macs only, boots into recovery
    sudo nvram 'internet-recovery-mode=RecoveryModeDisk'
    sudo shutdown -r now
  }
  shutdown: { osascript -e 'tell application "System Events" to shut down' }
  snooze: { pmset displaysleepnow }
  volume_set: { |value, pid|
    macos_no_pid $pid
    osascript -e $"set volume output volume ($value * 100 | math round)"
  }
  volume_mute: { |pid|
    macos_no_pid $pid
    osascript -e 'set volume output muted true'
  }
  volume_unmute: { |pid|
    macos_no_pid $pid
    osascript -e 'set volume output muted false'
  }
  # message is passed as an argument to avoid applescript quoting issues
  notify: { |message|
    (
      osascript
      -e 'on run argv'
      -e 'display notification (item 1 of argv) with title "Nushell"'
      -e 'end run'
      $message
    )
  }
}}

# Implementation detail, acts like a switch between platform functions, it's
# not recommended to use this function outside the module
def impl [operation: string, ...rest] {
  let platform = match $nu.os-info.name {
    'windows' => (powershell_pc_impl)
    'macos' => (unix_pc_impl | merge (macos_pc_impl))
    _ => (unix_pc_impl | merge (systemd_pc_impl))
  }

  if $operation not-in $platform {
    unsupported $operation
  }

  do ($platform | get $operation) ...$rest
}

def validate_env_name [name: string] {
  if $name !~ '^[A-Za-z_][A-Za-z0-9_]*$' {
    error make {msg: $"pc: invalid env variable name '($name)'"}
  }
}

def validate_volume [value: float] {
  if $value < 0 or $value > 1 {
    error make {
      msg: 'pc: volume must be between 0.0 and 1.0'
      labels: [{text: 'out of range', span: (metadata $value).span}]
    }
  }
}

# Expands relative paths and ~, keeps paths using windows %VARIABLES% intact
def normalize_path [path: string] {
  if $path =~ '%' { $path } else { $path | path expand --no-symlink }
}

def path_env_name [] {
  $env | columns | where { ($in | str downcase) == 'path' } | get 0? | default 'PATH'
}

def session_paths [] {
  let name = path_env_name

  if $name not-in $env {
    return []
  }

  $env | get $name | if ($in | describe) =~ '^list' { $in } else {
    split row (char esep)
  }
}

def --env set_session_paths [paths: list<string>] {
  load-env {(path_env_name): $paths}
}

# Puts computer to hibernation state if possible
export def hibernate [] { impl hibernate }

# Puts computer to sleep state if possible
export def sleep [] { impl sleep }

# Reboots computer
export def reboot [] { impl reboot }

# Restarts userspace keeping the kernel running (graceful restart on windows)
export def soft-reboot [] { impl soft-reboot }

# Reboot alias
export def restart [] { impl reboot }

# Turns off computer
export def shutdown [] { impl shutdown }

# Turns off monitor(s)
export def snooze [] { impl snooze }

# Restarts computer to bios (recovery on intel macs)
export def bios [] { impl bios }

# Sends notification
export def notify [message: string] { impl notify $message }

# Sets volume to desired value
export def "volume set" [
  value: float, # volume level from 0.0 to 1.0
  --pid: int,   # change volume of the process audio streams only
] {
  validate_volume $value
  impl volume_set $value $pid
}

# Mutes volume
export def "volume mute" [
  --pid: int, # mute the process audio streams only
] {
  impl volume_mute $pid
}

# Un-mutes volume
export def "volume unmute" [
  --pid: int, # un-mute the process audio streams only
] {
  impl volume_unmute $pid
}

# Adds env variable permanently and to the current session
export def --env "env add" [
  name: string,
  value: string,
] {
  validate_env_name $name
  impl env_add $name $value
  load-env {($name): $value}
}

# Removes env variable permanently and from the current session
export def --env "env remove" [name: string] {
  validate_env_name $name

  if not (impl env_remove $name) {
    print $"(ansi red)Env variable '($name)' is not set(ansi reset)"
  }

  hide-env --ignore-errors $name
}

# Adds value to PATH env variable permanently and to the current session
export def --env "path add" [path: string] {
  let path = normalize_path $path

  if (impl path_add $path) {
    print $"(ansi green)Path successfully added(ansi reset)"
  } else {
    print $"(ansi red)Path already present(ansi reset)"
  }

  if $nu.os-info.name == 'windows' {
    set_session_paths (session_paths | append $path | uniq)
  } else {
    envops sync-user-path --force
  }
}

# Removes value from PATH env variable permanently and from the current session
export def --env "path remove" [path: string] {
  let path = normalize_path $path

  if (impl path_remove $path) {
    print $"(ansi green)Path successfully removed(ansi reset)"
  } else {
    print $"(ansi red)Path not present(ansi reset)"
  }

  if $nu.os-info.name != 'windows' {
    envops sync-user-path
  }

  set_session_paths (session_paths | where { (normalize_path $in) != $path })
}

# Lists paths added to PATH env variable (user scope on windows, .path file
# on linux and macos)
export def "path list" [] { impl path_list }

# Shows system information
export def main [] {
  {
    host: (sys host)
    cpu: (sys cpu)
    mem: (sys mem)
    disks: (sys disks)
    net: (sys net)
    temp: (sys temp)
  }
}
