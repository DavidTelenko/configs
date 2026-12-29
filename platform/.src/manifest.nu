# Manifest discovery, OS/system detection, validation, and environment activation.

use util.nu [platform_dir as-list is-record is-list is-string run-shell unknown-fields validate-command print-errors]
use install.nu
use mount.nu
use tweak.nu

# Manifest folder per `$nu.os-info.name`.
const manifest_dirs = {linux: linux, macos: darwin, windows: win32}
const platforms = [linux windows macos]
const manifest_fields = [platform shell prepare path config bin bin_strip bin_shim systems managers packages mounts tweaks]

def os-release []: nothing -> record {
  if not ("/etc/os-release" | path exists) {
    return {}
  }
  open /etc/os-release
  | lines
  | where $it =~ '^[A-Z_]+='
  | parse '{key}={value}'
  | reduce --fold {} {|it, acc| $acc | upsert $it.key ($it.value | str trim --char '"') }
}

def detect-system [manifest: record] {
  let candidates = $manifest.systems | transpose name spec
  if ($candidates | length) == 1 {
    return $candidates.0.name
  }

  let os = os-release
  let ids = [($os.ID? | default "")] ++ ($os.ID_LIKE? | default "" | split row " ") | where $it != ""
  for id in $ids {
    let found = $candidates | where {|system| $id in ($system.spec.match? | as-list) }
    if ($found | is-not-empty) {
      return $found.0.name
    }
  }

  error make --unspanned { msg: $"unsupported ($manifest.platform) system \(ID: ($ids | str join ', ')\), pass --system explicitly" }
}

def validate [manifest: record, dir: string]: nothing -> list<string> {
  let managers = $manifest.managers? | default {} | columns
  let systems = $manifest.systems? | default {} | columns
  mut errors = unknown-fields "manifest" $manifest $manifest_fields

  for field in [platform shell systems managers packages] {
    if ($manifest | get -o $field) == null {
      $errors = $errors | append $"manifest: `($field)` is missing"
    }
  }
  if $manifest.platform? != null and $manifest.platform not-in $platforms {
    $errors = $errors | append $"platform: unknown platform `($manifest.platform)`, expected one of: ($platforms | str join ', ')"
  }
  if $manifest.shell? != null and ($manifest.shell | as-list | is-empty) {
    $errors = $errors | append "shell: is empty"
  }
  let strip = $manifest.bin_strip?
  if $strip != null and (not ($strip | is-list) or not ($strip | all {|ext| ($ext | is-string) and ($ext | str trim --left --char '.' | is-not-empty) })) {
    $errors = $errors | append "bin_strip: expected a list of extensions"
  }
  let shim = $manifest.bin_shim?
  if $shim != null {
    if $manifest.platform? != "windows" {
      $errors = $errors | append "bin_shim: only supported on windows"
    }
    if not ($shim | is-record) or ($shim | is-empty) {
      $errors = $errors | append "bin_shim: expected a non-empty mapping of extensions to commands"
    } else {
      for entry in ($shim | transpose ext cmd) {
        if ($entry.ext | str trim --left --char '.' | is-empty) or ($entry.ext | str trim --left --char '.' | str contains '.') {
          $errors = $errors | append $"bin_shim.($entry.ext): expected a single file extension"
        }
        $errors = $errors ++ (validate-command $"bin_shim.($entry.ext)" $entry.cmd)
      }
    }
  }

  for system in ($manifest.systems? | default {} | transpose name spec) {
    let path = $"systems.($system.name)"
    $errors = $errors ++ (unknown-fields $path $system.spec [match managers])
    if ($systems | length) > 1 and ($system.spec.match? | as-list | is-empty) {
      $errors = $errors | append $"($path): `match` is required when there are several systems"
    }
    for manager in ($system.spec.managers? | as-list) {
      if $manager not-in $managers {
        $errors = $errors | append $"($path): unknown manager `($manager)`"
      }
    }
  }

  $errors
  | append (install validate $manifest)
  | append (mount validate $manifest)
  | append (tweak validate $manifest $dir)
}

# Manifests of every platform found next to the given manifest's folder.
def sibling-manifests [dir: string]: nothing -> list<record> {
  ls ($dir | path dirname)
  | where type == dir
  | get name
  | each { path join .manifest.yaml }
  | where { path exists }
  | each { open }
}

# Checks that names hardcoded in the schema match the ones defined across all manifests.
def validate-schema [manifests: list<record>, schema: record]: nothing -> list<string> {
  [
    [kind key defined known];
    [system systemName ($manifests | each { get systems | columns } | flatten | uniq) $schema.definitions.systemName.enum]
    [manager managerName ($manifests | each { get managers | columns } | flatten | uniq) $schema.definitions.managerName.enum]
  ]
  | each {|names|
    let missing = $names.defined | where $it not-in $names.known | each {|name| $"($names.kind) `($name)` is missing from definitions.($names.key)" }
    let stale = $names.known | where $it not-in $names.defined | each {|name| $"($names.kind) `($name)` in definitions.($names.key) is not defined in any manifest" }
    $missing ++ $stale
  }
  | flatten
  | each {|error| $"schema is out of date: ($error)" }
}

def default-manifest []: nothing -> string {
  let dir = $manifest_dirs | get -o $nu.os-info.name
  if $dir == null {
    error make --unspanned { msg: $"unsupported platform `($nu.os-info.name)`, pass --manifest explicitly" }
  }
  $platform_dir | path join $dir .manifest.yaml
}

# Reads and validates the manifest, then picks the system to work with.
export def load [
  manifest: any,
  system: any
]: nothing -> record {
  let manifest_path = $manifest | default (default-manifest) | path expand
  let manifest = open $manifest_path
  let dir = $manifest_path | path dirname
  let schema_path = $dir | path dirname | path join .resources .manifest.schema.json

  mut errors = validate $manifest $dir
  if ($errors | is-empty) and ($schema_path | path exists) {
    $errors = validate-schema (sibling-manifests $dir) (open $schema_path)
  }
  $errors | print-errors $"invalid manifest ($manifest_path)"

  let system = $system | default (detect-system $manifest)
  if $system not-in ($manifest.systems | columns) {
    error make --unspanned { msg: $"unknown system `($system)`, expected one of: ($manifest.systems | columns | str join ', ')" }
  }

  {
    manifest: $manifest
    dir: $dir
    system: $system
    platform: $manifest.platform
    shell: $manifest.shell
    managers: ($manifest.systems | get $system | get managers)
  }
}

# Runs the `prepare` command and extends `PATH` before changing anything.
export def --env activate [ctx: record] {
  if $ctx.platform != $nu.os-info.name {
    error make --unspanned { msg: $"the manifest is for ($ctx.platform), this is ($nu.os-info.name); only --dry-run works across platforms" }
  }
  let prepare = $ctx.manifest.prepare?
  if $prepare != null and not (run-shell $ctx.shell $prepare) {
    error make --unspanned { msg: "prepare command failed" }
  }
  $env.PATH = $env.PATH | prepend ($ctx.manifest.path? | default [] | path expand) | uniq
}
