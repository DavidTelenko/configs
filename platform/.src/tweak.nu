# Platform tweaks (scripts, registry, autoload, commands) validation, planning, and execution.

use util.nu [repo as-list is-record is-list as-items is-string fill to-native expand-home unknown-fields validate-command]
use entries.nu

const tweak_categories = [scripts registry autoload commands]
const registry_fields = [key name type value]
const autoload_fields = [program args]
const command_fields = [check run undo]

const registry_types = {
  string: String
  expand_string: ExpandString
  dword: DWord
  qword: QWord
  multi_string: MultiString
}
const registry_roots = {
  HKCU: HKEY_CURRENT_USER
  HKLM: HKEY_LOCAL_MACHINE
  HKCR: HKEY_CLASSES_ROOT
  HKU: HKEY_USERS
  HKCC: HKEY_CURRENT_CONFIG
}
const autoload_key = 'HKCU\Software\Microsoft\Windows\CurrentVersion\Run'

# PowerShell templates for registry values, filled with quoted values.
const registry_check = r#'try { $key = Get-Item -LiteralPath {path} -ErrorAction Stop; if ($key.GetValueKind({name}) -ne {kind}) { exit 1 }; if (Compare-Object -CaseSensitive -SyncWindow 0 @($key.GetValue({name}, $null, 'DoNotExpandEnvironmentNames')) @({value})) { exit 1 } } catch { exit 1 }'#
const registry_set = r#'if (-not (Test-Path -LiteralPath {path})) { New-Item -Path {path} -Force | Out-Null }; New-ItemProperty -LiteralPath {path} -Name {name} -PropertyType {kind} -Value {value} -Force -ErrorAction Stop | Out-Null'#
const registry_remove = r#'Remove-ItemProperty -LiteralPath {path} -Name {name} -ErrorAction Stop'#

def validate-registry [path: string, item: any]: nothing -> list<string> {
  if not ($item | is-record) {
    return [$"($path): expected a mapping"]
  }
  mut errors = unknown-fields $path $item $registry_fields
  for field in $registry_fields {
    if ($item | get -o $field) == null {
      $errors = $errors | append $"($path): `($field)` is missing"
    }
  }
  if ($errors | is-not-empty) {
    return $errors
  }

  let root = $item.key | str replace --all '/' '\' | split row '\' | first | str upcase
  if $root not-in (($registry_roots | columns) ++ ($registry_roots | values)) {
    $errors = $errors | append $"($path): unknown registry root `($root)`, expected one of: ($registry_roots | columns | str join ', ')"
  }
  if not ($item.name | is-string) or ($item.name | is-empty) {
    $errors = $errors | append $"($path): `name` must be a non-empty string"
  }
  let value = $item.value
  let valid = match $item.type {
    "string" | "expand_string" => ($value | is-string)
    "dword" | "qword" => (($value | describe) == "int" and $value >= 0)
    "multi_string" => (($value | is-list) and ($value | is-not-empty) and ($value | all { is-string }))
    _ => {
      return ($errors | append $"($path): unknown type `($item.type)`, expected one of: ($registry_types | columns | str join ', ')")
    }
  }
  if not $valid {
    $errors = $errors | append $"($path): value does not match type `($item.type)`"
  }
  $errors
}

def validate-autoload [path: string, item: any]: nothing -> list<string> {
  if not ($item | is-record) {
    return [$"($path): expected a mapping"]
  }
  mut errors = unknown-fields $path $item $autoload_fields
  if not ($item.program? | is-string) or ($item.program? | is-empty) {
    $errors = $errors | append $"($path): `program` must be a non-empty string"
  }
  let args = $item.args? | default []
  if not ($args | is-list) or not ($args | all { is-string }) {
    $errors = $errors | append $"($path): `args` must be a list of strings"
  }
  $errors
}

export def validate [manifest: record, dir: string]: nothing -> list<string> {
  let tweaks = $manifest.tweaks?
  if $tweaks == null {
    return []
  }
  mut errors = unknown-fields "tweaks" $tweaks $tweak_categories
  if not ($tweaks | is-record) {
    return $errors
  }
  for category in ($tweaks | columns | where $it in $tweak_categories and $it != scripts) {
    if not ($tweaks | get $category | is-record) {
      $errors = $errors | append $"tweaks.($category): expected a mapping of names"
    }
  }
  if ($errors | any { str contains "expected a mapping" }) {
    return $errors
  }

  if $tweaks.scripts? != null {
    let scripts = $tweaks.scripts | as-list
    if not ($scripts | is-list) or not ($scripts | all { is-string }) {
      $errors = $errors | append "tweaks.scripts: expected a path or a list of paths"
    } else {
      for script in $scripts {
        if not ($dir | path join $script | path exists) {
          $errors = $errors | append $"tweaks.scripts: `($script)` does not exist next to the manifest"
        }
      }
    }
    if $manifest.bin? == null {
      $errors = $errors | append "tweaks.scripts: the manifest has no `bin` directory"
    }
  }

  let registry = $tweaks.registry? | default {}
  if ($registry | is-not-empty) and $manifest.platform? != "windows" {
    $errors = $errors | append "tweaks.registry: only supported on windows"
  }
  for tweak in ($registry | transpose name spec) {
    let values = $tweak.spec | as-items
    for value in ($values | enumerate) {
      let path = if ($tweak.spec | is-list) { $"tweaks.registry.($tweak.name).($value.index)" } else { $"tweaks.registry.($tweak.name)" }
      $errors = $errors ++ (validate-registry $path $value.item)
    }
  }

  for tweak in ($tweaks.autoload? | default {} | transpose name spec) {
    $errors = $errors ++ (validate-autoload $"tweaks.autoload.($tweak.name)" $tweak.spec)
  }

  for tweak in ($tweaks.commands? | default {} | transpose name spec) {
    let path = $"tweaks.commands.($tweak.name)"
    $errors = $errors ++ (unknown-fields $path $tweak.spec $command_fields)
    if ($tweak.spec | is-record) {
      if $tweak.spec.run? == null {
        $errors = $errors | append $"($path): `run` is missing"
      }
      for field in ($tweak.spec | columns | where $it in $command_fields) {
        $errors = $errors ++ (validate-command $"($path).($field)" ($tweak.spec | get $field))
      }
    }
  }
  $errors
}

def ps-quote []: string -> string {
  "'" + ($in | str replace --all "'" "''") + "'"
}

def ps-value [type: string]: any -> string {
  let value = $in
  match $type {
    "dword" | "qword" => ($value | into string)
    "multi_string" => ("@(" + ($value | each { ps-quote } | str join ', ') + ")")
    _ => ($value | ps-quote)
  }
}

# Registry values are set and checked with generated PowerShell commands.
def registry-entry [name: string, item: record]: nothing -> record {
  let parts = $item.key | str replace --all '/' '\' | split row '\' | where $it != ""
  let root = $parts | first | str upcase
  let key = [($registry_roots | get -o $root | default $root)] ++ ($parts | skip 1) | str join '\'
  let values = {
    path: ("Registry::" + $key | ps-quote)
    name: ($item.name | ps-quote)
    kind: ($registry_types | get $item.type | ps-quote)
    value: ($item.value | ps-value $item.type)
  }
  entries make $name command {
    label: ([$item.key $item.name] | str join '\')
    check: ($registry_check | fill $values)
    run: ($registry_set | fill $values)
    undo: ($registry_remove | fill $values)
  }
}

def quote-command [program: string, args: list<string>]: nothing -> string {
  [$'"($program)"'] ++ ($args | each {|arg| if ($arg =~ '\s') { $'"($arg)"' } else { $arg } }) | str join ' '
}

def slug []: string -> string {
  $in | str downcase | str replace --all --regex '[^a-z0-9]+' '-' | str trim --char '-'
}

def xml-escape []: string -> string {
  $in | str replace --all '&' '&amp;' | str replace --all '<' '&lt;' | str replace --all '>' '&gt;'
}

# Starts a program on login: a `Run` registry value on windows, a launch agent
# on macos and an XDG autostart entry on linux.
def autoload-entry [ctx: record, id: string, name: string, item: record]: nothing -> record {
  let program = $item.program | expand-home | to-native $ctx
  let args = $item.args? | default []

  match $ctx.platform {
    "windows" => {
      let value = {key: $autoload_key, name: $name, type: string, value: (quote-command $program $args)}
      registry-entry $id $value | merge {requires: $program}
    }
    "macos" => {
      let label = $"configs.($name | slug)"
      let target = $"~/Library/LaunchAgents/($label).plist" | path expand --no-symlink
      let arguments = [$program ...$args] | each {|arg| $"    <string>($arg | xml-escape)</string>" }
      let content = [
        '<?xml version="1.0" encoding="UTF-8"?>'
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">'
        '<plist version="1.0">'
        '<dict>'
        '  <key>Label</key>'
        $"  <string>($label)</string>"
        '  <key>ProgramArguments</key>'
        '  <array>'
        ...$arguments
        '  </array>'
        '  <key>RunAtLoad</key>'
        '  <true/>'
        '</dict>'
        '</plist>'
        ''
      ] | str join "\n"
      entries make $id write {label: $target, target: $target, content: $content, requires: $program}
    }
    _ => {
      let target = $"~/.config/autostart/($name | slug).desktop" | path expand --no-symlink
      let content = [
        '[Desktop Entry]'
        'Type=Application'
        $"Name=($name)"
        $"Exec=(quote-command $program $args)"
        'X-GNOME-Autostart-enabled=true'
        ''
      ] | str join "\n"
      entries make $id write {label: $target, target: $target, content: $content, requires: $program}
    }
  }
}

# Expands tweaks into individual entries named `<category>` or `<category>.<name>`.
# `selectors` pick whole categories or single entries, everything when empty.
export def expand [ctx: record, selectors: list<string>]: nothing -> list<record> {
  let tweaks = $ctx.manifest.tweaks? | default {}
  let bin = $ctx.manifest.bin? | default "" | path expand --no-symlink | to-native $ctx
  let placeholders = {repo: $repo, dir: $ctx.dir, bin: $bin}
  let strip = $ctx.manifest.bin_strip? | default [] | each { str trim --left --char '.' }
  let shims = $ctx.manifest.bin_shim? | default {} | transpose ext cmd | reduce --fold {} {|it, acc|
    $acc | upsert ($it.ext | str trim --left --char '.') $it.cmd
  }

  let scripts = $tweaks.scripts? | as-list | each {|path|
    let source = $ctx.dir | path join $path | path expand --no-symlink
    if ($source | path type) == "dir" { ls $source | where type != dir | get name } else { [$source] }
  } | flatten | each {|source|
    let parts = $source | path parse
    let native_source = $source | to-native $ctx
    let shim = $shims | get -o $parts.extension
    if $shim != null {
      let target = $bin | path join $"($parts.stem).cmd" | to-native $ctx
      let line = $shim | fill {source: $native_source}
      entries make scripts write {label: $target, target: $target, content: $"@echo off\r\n($line)\r\n"}
    } else {
      let name = if $parts.extension in $strip { $parts.stem } else { $source | path basename }
      let target = $bin | path join $name | to-native $ctx
      entries make scripts link {label: $target, source: $native_source, target: $target}
    }
  }
  let registry = $tweaks.registry? | default {} | transpose name spec | each {|tweak|
    $tweak.spec | as-items | each {|value| registry-entry $"registry.($tweak.name)" $value }
  } | flatten
  let autoload = $tweaks.autoload? | default {} | transpose name spec | each {|tweak|
    autoload-entry $ctx $"autoload.($tweak.name)" $tweak.name $tweak.spec
  }
  let commands = $tweaks.commands? | default {} | transpose name spec | each {|tweak|
    entries make $"commands.($tweak.name)" command {
      check: ($tweak.spec.check? | fill $placeholders)
      run: ($tweak.spec.run | fill $placeholders)
      undo: ($tweak.spec.undo? | fill $placeholders)
    }
  }
  let items = $scripts ++ $registry ++ $autoload ++ $commands

  if ($selectors | is-empty) {
    return $items
  }
  # nu passes script arguments that contain spaces with their quotes attached
  let selectors = $selectors | each { str trim --char '"' }
  let category = {|entry| $entry.name | split row '.' | first }
  let known = ($items | get name) ++ ($items | each {|entry| do $category $entry })
  let unknown = $selectors | where $it not-in $known
  if ($unknown | is-not-empty) {
    error make --unspanned { msg: $"unknown tweaks: ($unknown | str join ', '), expected a category \(($tweak_categories | str join ', ')\) or <category>.<name>" }
  }
  $items | where {|entry| $entry.name in $selectors or (do $category $entry) in $selectors }
}

export def plan [ctx: record, items: list<record>, --undo] {
  entries plan $ctx $items tweak (if $undo { "untweak" } else { "tweak" }) (not $undo)
}

export def run [ctx: record, items: list<record>, --undo]: nothing -> bool {
  entries run $ctx $items tweak (if $undo { "untweak" } else { "tweak" }) (not $undo)
}
