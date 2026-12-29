#!/usr/bin/env nu

# Installs packages, mounts configs and applies tweaks described in the
# manifest of the current platform (`platform/<os>/.manifest.yaml`).

const repo = path self ..
const platform_dir = path self .

# Manifest folder per `$nu.os-info.name`.
const manifest_dirs = {linux: linux, macos: darwin, windows: win32}
const platforms = [linux windows macos]

const manifest_fields = [platform shell prepare path config bin bin_strip systems managers packages mounts tweaks]
const entry_fields = [name repo check run]
const mount_fields = [source target mode check run undo]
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

def info [message: string] {
  print $"(ansi green_bold)==>(ansi reset) (ansi default_bold)($message)(ansi reset)"
}

def warn [message: string] {
  print $"(ansi yellow_bold)warning:(ansi reset) ($message)"
}

def as-list []: any -> list {
  let value = $in
  match ($value | describe) {
    "nothing" => []
    "string" => [$value]
    _ => $value
  }
}

def is-record []: any -> bool {
  $in | describe | str starts-with "record"
}

def is-list []: any -> bool {
  $in | describe | str replace --regex '^table' 'list' | str starts-with "list"
}

# A single item or a list of items, as a list.
def as-items []: any -> list {
  let value = $in
  if ($value | is-list) { $value } else { [$value] }
}

def is-string []: any -> bool {
  ($in | describe) == "string"
}

def index-of [value: any]: list -> int {
  $in | enumerate | where item == $value | get -o 0.index | default (-1)
}

# Replaces `{key}` placeholders with values from the record.
def fill [values: record]: any -> any {
  let template = $in
  if $template == null {
    return null
  }
  $values
    | transpose key value
    | reduce --fold $template {
      |it, acc| $acc | str replace --all $"{($it.key)}" $it.value
    }
}

# Runs a command in the platform shell with its output attached to the terminal.
def run [shell: list<string>, command: string]: nothing -> bool {
  try { ^($shell | first) ...($shell | skip 1) $command; true } catch { false }
}

# Runs a command in the platform shell silently, used for `check` commands.
def succeeds [shell: list<string>, command: string]: nothing -> bool {
  try { (^($shell | first) ...($shell | skip 1) $command | complete).exit_code == 0 } catch { false }
}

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

# Managers without `install` only run commands, so a string entry is the command.
def normalize-entry [package: string, entry: any, command_only: bool]: nothing -> record {
  let spec = match ($entry | describe) {
    "bool" => ({})
    "string" => (if $command_only { {run: $entry} } else { {name: $entry} })
    _ => $entry
  }

  {
    name: ($spec.name? | default $package)
    repos: ($spec.repo? | as-list)
    check: $spec.check?
    run: $spec.run?
  }
}

def unknown-fields [path: string, value: any, allowed: list<string>]: nothing -> list<string> {
  if not ($value | is-record) {
    return [$"($path): expected a mapping"]
  }
  $value | columns | where $it not-in $allowed | each {|field| $"($path): unknown field `($field)`" }
}

def validate-command [path: string, value: any]: nothing -> list<string> {
  if ($value | is-string) and ($value | is-not-empty) { [] } else { [$"($path): expected a command"] }
}

def validate-mount [path: string, name: string, item: any, manifest: record]: nothing -> list<string> {
  let type = $item | describe
  if $type == "bool" and $item != true {
    return [$"($path): only `true` is allowed, remove the entry instead"]
  }
  if $type != "bool" and $type != "string" and not ($item | is-record) {
    return [$"($path): expected `true`, a target path or a mapping"]
  }
  let spec = match $type {
    "bool" => ({})
    "string" => {target: $item}
    _ => $item
  }

  mut errors = unknown-fields $path $spec $mount_fields
  let mode = $spec.mode? | default "link"
  if $mode not-in [link copy] {
    $errors = $errors | append $"($path): unknown mode `($mode)`, expected `link` or `copy`"
  }
  if $spec.run? != null {
    return $errors
  }

  for field in [check undo] {
    if ($spec | get -o $field) != null {
      $errors = $errors | append $"($path): `($field)` only applies together with `run`"
    }
  }
  let source = $repo | path join configs ($spec.source? | default $name)
  if not ($source | path exists) {
    $errors = $errors | append $"($path): source `($source)` does not exist"
  } else if $mode == "copy" and ($source | path type) != "file" {
    $errors = $errors | append $"($path): `copy` mode only supports files"
  }
  if $spec.target? == null and $manifest.config? == null {
    $errors = $errors | append $"($path): the manifest has no `config` directory for the default target"
  }
  $errors
}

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

def validate-tweaks [manifest: record, dir: string]: nothing -> list<string> {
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

def validate [manifest: record, dir: string]: nothing -> list<string> {
  let managers = $manifest.managers? | default {} | columns
  let systems = $manifest.systems? | default {} | columns
  let packages = $manifest.packages? | default {} | columns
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

  for manager in ($manifest.managers? | default {} | transpose name spec) {
    $errors = $errors ++ (unknown-fields $"managers.($manager.name)" $manager.spec [install requires check setup refresh repos])
    for required in ($manager.spec.requires? | as-list) {
      if $required not-in $packages {
        $errors = $errors | append $"managers.($manager.name): requires unknown package `($required)`"
      }
    }
    for repo in ($manager.spec.repos? | default {} | transpose name spec) {
      $errors = $errors ++ (unknown-fields $"managers.($manager.name).repos.($repo.name)" $repo.spec [run check])
      if $repo.spec.run? == null {
        $errors = $errors | append $"managers.($manager.name).repos.($repo.name): `run` is missing"
      }
    }
  }

  for package in ($manifest.packages? | default {} | transpose name spec) {
    let path = $"packages.($package.name)"

    if not ($package.spec | is-record) {
      $errors = $errors | append $"($path): must be a mapping of managers"
      continue
    }
    if ($package.spec | columns | where $it in $managers | is-empty) {
      $errors = $errors | append $"($path): no manager provides it"
    }

    for key in ($package.spec | columns) {
      let value = $package.spec | get $key

      if $key == "prefer" {
        let preferred = if ($value | is-record) {
          for system in ($value | columns) {
            if $system not-in $systems {
              $errors = $errors | append $"($path).prefer: unknown system `($system)`"
            }
          }
          $value | values | each { as-list } | flatten
        } else {
          $value | as-list
        }
        for manager in $preferred {
          if $manager not-in $managers {
            $errors = $errors | append $"($path).prefer: unknown manager `($manager)`"
          }
        }
        continue
      }

      if $key == "hooks" {
        $errors = $errors ++ (unknown-fields $"($path).hooks" $value [pre post])
        if ($value | is-record) {
          for hook in ($value | transpose name command) {
            $errors = $errors ++ (validate-command $"($path).hooks.($hook.name)" $hook.command)
          }
        }
        continue
      }

      if $key not-in $managers {
        $errors = $errors | append $"($path): unknown manager `($key)`"
        continue
      }

      let type = $value | describe
      if $type == "bool" and $value != true {
        $errors = $errors | append $"($path).($key): only `true` is allowed, remove the entry instead"
        continue
      }
      if $type != "bool" and $type != "string" and not ($value | is-record) {
        $errors = $errors | append $"($path).($key): expected `true`, a string or a mapping"
        continue
      }
      if ($value | is-record) {
        for field in ($value | columns) {
          if $field not-in $entry_fields {
            $errors = $errors | append $"($path).($key): unknown field `($field)`"
          }
        }
      }

      let manager = $manifest.managers | get $key
      let entry = normalize-entry $package.name $value ($manager.install? == null)
      let repos = $manager.repos? | default {} | columns
      for repo in $entry.repos {
        if $repo not-in $repos {
          $errors = $errors | append $"($path).($key): unknown repo `($repo)` for `($key)`"
        }
      }
      if $manager.install? == null and $entry.run == null {
        $errors = $errors | append $"($path).($key): command is missing, `($key)` has no install command"
      }
    }
  }

  for mount in ($manifest.mounts? | default {} | transpose name spec) {
    let path = $"mounts.($mount.name)"
    for item in ($mount.spec | as-items | enumerate) {
      let item_path = if ($mount.spec | is-list) { $"($path).($item.index)" } else { $path }
      $errors = $errors ++ (validate-mount $item_path $mount.name $item.item $manifest)
    }
  }

  $errors ++ (validate-tweaks $manifest $dir)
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

def print-errors [message: string]: list<string> -> nothing {
  let errors = $in
  if ($errors | is-not-empty) {
    $errors | each {|error| print $"(ansi red_bold)error:(ansi reset) ($error)" }
    error make --unspanned { msg: $message }
  }
}

def default-manifest []: nothing -> string {
  let dir = $manifest_dirs | get -o $nu.os-info.name
  if $dir == null {
    error make --unspanned { msg: $"unsupported platform `($nu.os-info.name)`, pass --manifest explicitly" }
  }
  $platform_dir | path join $dir .manifest.yaml
}

# Reads and validates the manifest, then picks the system to work with.
def load [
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
def --env activate [ctx: record] {
  if $ctx.platform != $nu.os-info.name {
    error make --unspanned { msg: $"the manifest is for ($ctx.platform), this is ($nu.os-info.name); only --dry-run works across platforms" }
  }
  let prepare = $ctx.manifest.prepare?
  if $prepare != null and not (run $ctx.shell $prepare) {
    error make --unspanned { msg: "prepare command failed" }
  }
  $env.PATH = $env.PATH | prepend ($ctx.manifest.path? | default [] | path expand) | uniq
}

def priority [system: string, managers: list<string>, package: record, global: list<string>]: nothing -> list<string> {
  let prefer = $package.prefer?
  let preferred = if ($prefer | is-record) { $prefer | get -o $system | as-list } else { $prefer | as-list }

  $global ++ $preferred ++ $managers | uniq | where $it in $managers
}

def resolve [ctx: record, package: string]: nothing -> record {
  let spec = $ctx.manifest.packages | get $package
  let available = $spec | columns
  let manager = priority $ctx.system $ctx.managers $spec $ctx.prefer | where $it in $available | get -o 0
  let hooks = {pre: $spec.hooks?.pre?, post: $spec.hooks?.post?}

  if $manager == null {
    return {package: $package, manager: null, name: null, repos: [], check: null, run: null, hooks: $hooks}
  }

  let command_only = ($ctx.manifest.managers | get $manager | get -o install) == null
  {package: $package, manager: $manager} | merge (normalize-entry $package ($spec | get $manager) $command_only) | insert hooks $hooks
}

# Resolves requested packages together with packages required by their managers.
def build-plan [ctx: record, requested: list<string>]: nothing -> list<record> {
  mut pending = $requested
  mut seen = []
  mut plan = []

  while ($pending | is-not-empty) {
    let package = $pending | first
    $pending = $pending | skip 1
    if $package in $seen {
      continue
    }
    $seen = $seen | append $package

    let resolved = resolve $ctx $package
    $plan = $plan | append $resolved
    if $resolved.manager != null {
      let requires = $ctx.manifest.managers | get $resolved.manager | get -o requires | as-list
      $pending = $pending ++ $requires
    }
  }

  $plan
}

def check-plan [ctx: record, plan: list<record>]: nothing -> list<string> {
  let used = $plan | where manager != null | get manager | uniq
  mut errors = []

  for manager in $used {
    let position = $ctx.managers | index-of $manager
    for required in ($ctx.manifest.managers | get $manager | get -o requires | as-list) {
      let source = $plan | where package == $required | get -o 0.manager
      if $source == null {
        $errors = $errors | append $"`($manager)` requires `($required)`, which has no source on ($ctx.system)"
      } else if ($ctx.managers | index-of $source) >= $position {
        $errors = $errors | append $"`($manager)` requires `($required)`, which resolves to `($source)`; it must come from a manager listed before `($manager)`"
      }
    }
  }

  $errors
}

def install-items [shell: list<string>, spec: record, items: list<record>, result: closure]: nothing -> list<record> {
  mut results = []

  for item in ($items | where run != null) {
    $results = $results | append (do $result $item (if (run $shell $item.run) { "installed" } else { "failed" }))
  }

  let regular = $items | where run == null
  if ($regular | is-empty) {
    return $results
  }

  let batch = $spec.install | str contains '{pkgs}'
  let batch_ok = $batch and (run $shell ($spec.install | str replace --all '{pkgs}' ($regular | get name | str join ' ')))

  if $batch_ok {
    return ($results ++ ($regular | each {|item| do $result $item installed }))
  }
  if $batch {
    warn "batch install failed, retrying one by one"
  }

  for item in $regular {
    let command = $spec.install | str replace --all '{pkgs}' $item.name | str replace --all '{pkg}' $item.name
    $results = $results | append (do $result $item (if (run $shell $command) { "installed" } else { "failed" }))
  }

  $results
}

def install-with [ctx: record, manager: string, items: list<record>, done: list<record>]: nothing -> list<record> {
  let spec = $ctx.manifest.managers | get $manager
  let shell = $ctx.shell
  let result = {|item, status| {package: $item.package, manager: $manager, name: $item.name, status: $status} }

  info $"($manager): ($items | get package | str join ' ')"

  let blocked = $spec.requires? | as-list | where {|required|
    $done | where package == $required and status in [failed unavailable] | is-not-empty
  }
  if ($blocked | is-not-empty) {
    warn $"($manager) is unusable, missing: ($blocked | str join ', ')"
    return ($items | each {|item| do $result $item skipped })
  }

  let needs_setup = if $spec.check? != null { not (succeeds $shell $spec.check) } else { $spec.setup? != null }
  if $needs_setup {
    if $spec.setup? == null {
      warn $"($manager) is not available and has no setup command"
      return ($items | each {|item| do $result $item failed })
    }
    info $"setting up ($manager)"
    if not (run $shell $spec.setup) {
      warn $"failed to set up ($manager)"
      return ($items | each {|item| do $result $item failed })
    }
  }

  mut refresh = false
  for repo in ($items | get repos | flatten | uniq) {
    let repo_spec = $spec.repos | get $repo
    if $repo_spec.check? != null and (succeeds $shell $repo_spec.check) {
      continue
    }
    info $"enabling ($manager) repo ($repo)"
    if (run $shell $repo_spec.run) {
      $refresh = true
    } else {
      warn $"failed to enable repo ($repo)"
    }
  }
  if $refresh and $spec.refresh? != null {
    run $shell $spec.refresh | ignore
  }

  let present = $items | where {|item| $item.check != null and (succeeds $shell $item.check) }
  mut results = $present | each {|item| do $result $item present }

  mut ready = []
  for item in ($items | where package not-in ($present | get package)) {
    if $item.hooks.pre != null and not (run $shell $item.hooks.pre) {
      warn $"pre-install hook of ($item.package) failed"
      $results = $results | append (do $result $item failed)
    } else {
      $ready = $ready | append $item
    }
  }
  $results = $results ++ (install-items $shell $spec $ready $result)

  $results | each {|row|
    let post = $items | where package == $row.package | get -o 0.hooks.post
    if $post == null or $row.status not-in [installed present] {
      $row
    } else if (run $shell $post) {
      $row
    } else {
      warn $"post-install hook of ($row.package) failed"
      $row | update status failed
    }
  }
}

def install-plan [ctx: record, packages: list<string>]: nothing -> record {
  let manifest = $ctx.manifest
  let unknown = $packages | where $it not-in ($manifest.packages | columns)
  if ($unknown | is-not-empty) {
    error make --unspanned { msg: $"unknown packages: ($unknown | str join ', ')" }
  }

  let requested = if ($packages | is-empty) { $manifest.packages | columns } else { $packages }
  let plan = build-plan $ctx $requested
  check-plan $ctx $plan | print-errors "cannot build install plan"

  let available = $plan | where manager != null
  let unavailable = $plan | where manager == null

  info $"install plan for ($ctx.system)"
  print (
    $available
    | select package manager name repos
    | update repos { str join ' ' }
    | sort-by {|row| $ctx.managers | index-of $row.manager } package
    | table --index false
  )
  for item in $unavailable {
    warn $"($item.package) has no source on ($ctx.system), skipping"
  }
  if ($packages | is-empty) {
    print $"($available | length) to install, ($unavailable | length) unavailable"
  }

  {available: $available, unavailable: $unavailable}
}

def install-run [ctx: record, plan: record]: nothing -> bool {
  mut results = $plan.unavailable | each {|item| {package: $item.package, manager: null, name: null, status: unavailable} }
  for manager in $ctx.managers {
    let items = $plan.available | where manager == $manager
    if ($items | is-not-empty) {
      $results = $results ++ (install-with $ctx $manager $items $results)
    }
  }
  let results = $results

  info "install summary"
  print ($results | where status != "installed" | sort-by status package)
  let count = {|status| $results | where status == $status | length }
  print $"(do $count installed) installed, (do $count present) already present, (do $count failed) failed, (do $count unavailable) unavailable"

  (do $count failed) == 0
}

# A unit of work shared by mounts and tweaks. `mode` is `link` (symlink
# `source` to `target`), `copy` (copy `source` to `target`), `write` (write
# `content` to `target`) or `command` (`check` / `run` / `undo` commands).
# Entries with `requires` are skipped when that path does not exist.
def entry [name: string, mode: string, fields: record]: nothing -> record {
  {
    name: $name
    mode: $mode
    label: ""
    source: null
    target: null
    content: null
    requires: null
    check: null
    run: null
    undo: null
  } | merge $fields
}

def to-native [ctx: record]: string -> string {
  if $ctx.platform == "windows" { $in | str replace --all '/' '\' } else { $in }
}

def expand-home []: string -> string {
  let path = $in
  if ($path | str starts-with '~') { $path | path expand --no-symlink } else { $path }
}

# Expands mounts of the current platform into individual source -> target entries.
def mount-entries [ctx: record, configs: list<string>]: nothing -> list<record> {
  let mounts = $ctx.manifest.mounts? | default {}
  let unknown = $configs | where $it not-in ($mounts | columns)
  if ($unknown | is-not-empty) {
    error make --unspanned { msg: $"unknown mounts: ($unknown | str join ', ')" }
  }

  let names = if ($configs | is-empty) { $mounts | columns } else { $configs }

  $names | each {|name|
    $mounts | get $name | as-items | each {|item|
      let spec = match ($item | describe) {
        "bool" => ({})
        "string" => {target: $item}
        _ => $item
      }
      let source = $repo | path join configs ($spec.source? | default $name) | to-native $ctx
      let target = $spec.target? | default ($ctx.manifest.config? | default "" | path join $name) | path expand --no-symlink | to-native $ctx
      if $spec.run? != null {
        let placeholders = {source: $source, target: $target, repo: $repo}
        entry $name command {
          source: $source
          target: $target
          check: ($spec.check? | fill $placeholders)
          run: ($spec.run | fill $placeholders)
          undo: ($spec.undo? | fill $placeholders)
        }
      } else {
        entry $name ($spec.mode? | default "link") {label: $target, source: $source, target: $target}
      }
    }
  } | flatten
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
  entry $name command {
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
      entry $id write {label: $target, target: $target, content: $content, requires: $program}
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
      entry $id write {label: $target, target: $target, content: $content, requires: $program}
    }
  }
}

# Expands tweaks into individual entries named `<category>` or `<category>.<name>`.
# `selectors` pick whole categories or single entries, everything when empty.
def tweak-entries [ctx: record, selectors: list<string>]: nothing -> list<record> {
  let tweaks = $ctx.manifest.tweaks? | default {}
  let bin = $ctx.manifest.bin? | default "" | path expand --no-symlink | to-native $ctx
  let placeholders = {repo: $repo, dir: $ctx.dir, bin: $bin}
  let strip = $ctx.manifest.bin_strip? | default [] | each { str trim --left --char '.' }

  let scripts = $tweaks.scripts? | as-list | each {|path|
    let source = $ctx.dir | path join $path | path expand --no-symlink
    if ($source | path type) == "dir" { ls $source | where type != dir | get name } else { [$source] }
  } | flatten | each {|source|
    let parts = $source | path parse
    if $ctx.platform == "windows" and $parts.extension == "nu" {
      let target = $bin | path join $"($parts.stem).cmd" | to-native $ctx
      let content = $"@echo off\r\nnu \"($source | to-native $ctx)\" %*\r\n"
      entry scripts write {label: $target, target: $target, content: $content}
    } else {
      let name = if $parts.extension in $strip { $parts.stem } else { $source | path basename }
      let target = $bin | path join $name | to-native $ctx
      entry scripts link {label: $target, source: ($source | to-native $ctx), target: $target}
    }
  }
  let registry = $tweaks.registry? | default {} | transpose name spec | each {|tweak|
    $tweak.spec | as-items | each {|value| registry-entry $"registry.($tweak.name)" $value }
  } | flatten
  let autoload = $tweaks.autoload? | default {} | transpose name spec | each {|tweak|
    autoload-entry $ctx $"autoload.($tweak.name)" $tweak.name $tweak.spec
  }
  let commands = $tweaks.commands? | default {} | transpose name spec | each {|tweak|
    entry $"commands.($tweak.name)" command {
      check: ($tweak.spec.check? | fill $placeholders)
      run: ($tweak.spec.run | fill $placeholders)
      undo: ($tweak.spec.undo? | fill $placeholders)
    }
  }
  let entries = $scripts ++ $registry ++ $autoload ++ $commands

  if ($selectors | is-empty) {
    return $entries
  }
  # nu passes script arguments that contain spaces with their quotes attached
  let selectors = $selectors | each { str trim --char '"' }
  let category = {|entry| $entry.name | split row '.' | first }
  let known = ($entries | get name) ++ ($entries | each {|entry| do $category $entry })
  let unknown = $selectors | where $it not-in $known
  if ($unknown | is-not-empty) {
    error make --unspanned { msg: $"unknown tweaks: ($unknown | str join ', '), expected a category \(($tweak_categories | str join ', ')\) or <category>.<name>" }
  }
  $entries | where {|entry| $entry.name in $selectors or (do $category $entry) in $selectors }
}

def link-of [path: string]: nothing -> any {
  if ($path | path type) == "symlink" { ls --long --directory $path | get 0.target } else { null }
}

def same-path [left: string, right: string]: nothing -> bool {
  let clean = {|path| $path | str replace --regex '^\\\\\?\\' '' | path expand --no-symlink }
  (do $clean $left) == (do $clean $right)
}

def is-missing [entry: record]: nothing -> bool {
  $entry.requires != null and not ($entry.requires | path exists)
}

# State of an entry: applied, pending, conflict (something else is there) or unknown.
def entry-state [ctx: record, entry: record]: nothing -> string {
  if $entry.mode == "command" {
    if $entry.check == null { return "unknown" }
    return (if (succeeds $ctx.shell $entry.check) { "applied" } else { "pending" })
  }

  if not ($entry.target | path exists --no-symlink) {
    return "pending"
  }
  if $entry.mode in [copy write] {
    let expected = if $entry.mode == "copy" { open --raw $entry.source } else { $entry.content }
    let same = ($entry.target | path type) == "file" and (open --raw $entry.target) == $expected
    return (if $same { "applied" } else { "conflict" })
  }
  let link = link-of $entry.target
  if $link != null and (same-path $link $entry.source) { "applied" } else { "conflict" }
}

def remove-link [ctx: record, path: string] {
  # junctions are removed with rmdir, which keeps the linked directory intact
  if $ctx.platform == "windows" and (^cmd /c rmdir $path | complete).exit_code == 0 {
    return
  }
  rm $path
}

def make-link [ctx: record, source: string, target: string]: nothing -> bool {
  let result = if $ctx.platform != "windows" {
    ^ln -s $source $target | complete
  } else if ($source | path type) == "dir" {
    ^cmd /c mklink /J $target $source | complete
  } else {
    ^cmd /c mklink $target $source | complete
  }
  if $result.exit_code != 0 {
    warn ($result.stderr + $result.stdout | str trim)
    if $ctx.platform == "windows" {
      warn "file symlinks on windows need Developer Mode or an elevated shell"
    }
  }
  $result.exit_code == 0
}

def apply-one [ctx: record, entry: record]: nothing -> string {
  if (is-missing $entry) {
    warn $"($entry.name): `($entry.requires)` not found, skipping"
    return "skipped"
  }
  let state = entry-state $ctx $entry
  if $state == "applied" {
    return "present"
  }
  if $entry.mode == "command" {
    return (if (run $ctx.shell $entry.run) { "done" } else { "failed" })
  }

  try {
    if $state == "conflict" {
      if ($entry.target | path type) == "symlink" { remove-link $ctx $entry.target } else { rm --recursive --force $entry.target }
    }
    mkdir ($entry.target | path dirname)
    match $entry.mode {
      "copy" => { cp $entry.source $entry.target; "done" }
      "write" => { $entry.content | save --raw --force $entry.target; "done" }
      _ => (if (make-link $ctx $entry.source $entry.target) { "done" } else { "failed" })
    }
  } catch {|error|
    warn $"($entry.name): ($error.msg)"
    "failed"
  }
}

def undo-one [ctx: record, entry: record]: nothing -> string {
  if $entry.mode == "command" {
    if $entry.undo == null {
      warn $"($entry.name) has no undo command"
      return "skipped"
    }
    if $entry.check != null and not (succeeds $ctx.shell $entry.check) {
      return "absent"
    }
    return (if (run $ctx.shell $entry.undo) { "done" } else { "failed" })
  }

  match (entry-state $ctx $entry) {
    "pending" => "absent"
    "conflict" => {
      warn $"($entry.target) is not managed by this repo, leaving it alone"
      "skipped"
    }
    _ => {
      try {
        if $entry.mode == "link" { remove-link $ctx $entry.target } else { rm $entry.target }
        "done"
      } catch {|error|
        warn $"($entry.name): ($error.msg)"
        "failed"
      }
    }
  }
}

# `kind` names the first column (config or tweak), `apply` selects apply or undo.
def entries-plan [ctx: record, entries: list<record>, kind: string, action: string, apply: bool] {
  let words = if $kind == "config" { {applied: mounted, pending: unmounted} } else { {} }
  info $"($action) plan for ($ctx.platform)"
  print (
    $entries
    | each {|entry|
      let state = if $apply and (is-missing $entry) { "missing" } else { entry-state $ctx $entry }
      {$kind: $entry.name, target: $entry.label, mode: $entry.mode, state: ($words | get -o $state | default $state)}
    }
    | table --index false
  )
}

def entries-run [
  ctx: record,
  entries: list<record>,
  kind: string,
  action: string,
  apply: bool
]: nothing -> bool {
  let results = $entries | each {|entry|
    let status = if $apply { apply-one $ctx $entry } else { undo-one $ctx $entry }
    {$kind: $entry.name, target: $entry.label, status: $status}
  }
  let done = {mount: mounted, unmount: unmounted, tweak: applied, untweak: reverted} | get $action

  info $"($action) summary"
  print ($results | where status != done | sort-by status {|row| $row | get $kind })
  let count = {|status| $results | where status == $status | length }
  print $"(do $count done) ($done), (do $count present) already present, (do $count absent) absent, (do $count skipped) skipped, (do $count failed) failed"

  (do $count failed) == 0
}

# Install packages from the manifest using the best package manager per system.
def "main install" [
  ...packages: string     # packages to install (all when omitted)
  --manifest (-m): path   # manifest to read (platform/<os>/.manifest.yaml by default)
  --system (-s): string   # system profile to use instead of detecting it
  --prefer (-p): string   # manager to try first for every package
  --dry-run (-n)          # print the install plan without installing anything
] {
  let ctx = load $manifest $system | insert prefer ($prefer | as-list)
  if $prefer != null and $prefer not-in $ctx.managers {
    warn $"`($prefer)` is not available on ($ctx.system), ignoring --prefer"
  }

  let plan = install-plan $ctx $packages
  if $dry_run {
    return
  }
  activate $ctx
  if not (install-run $ctx $plan) {
    exit 1
  }
}

# Link configs from the repo to the locations the apps read them from.
def "main mount" [
  ...configs: string      # configs to mount (all when omitted)
  --manifest (-m): path   # manifest to read (platform/<os>/.manifest.yaml by default)
  --system (-s): string   # system profile to use instead of detecting it
  --dry-run (-n)          # print the mount plan without changing anything
] {
  let ctx = load $manifest $system
  let entries = mount-entries $ctx $configs
  entries-plan $ctx $entries config mount true
  if $dry_run {
    return
  }
  activate $ctx
  if not (entries-run $ctx $entries config mount true) {
    exit 1
  }
}

# Remove config links created by `mount`, leaving anything else untouched.
def "main unmount" [
  ...configs: string      # configs to unmount (all when omitted)
  --manifest (-m): path   # manifest to read (platform/<os>/.manifest.yaml by default)
  --system (-s): string   # system profile to use instead of detecting it
  --dry-run (-n)          # print the unmount plan without changing anything
] {
  let ctx = load $manifest $system
  let entries = mount-entries $ctx $configs
  entries-plan $ctx $entries config unmount false
  if $dry_run {
    return
  }
  activate $ctx
  if not (entries-run $ctx $entries config unmount false) {
    exit 1
  }
}

# Apply platform tweaks: local scripts, registry values and apps started on login.
def "main tweak" [
  ...tweaks: string       # categories or <category>.<name> to apply (all when omitted)
  --manifest (-m): path   # manifest to read (platform/<os>/.manifest.yaml by default)
  --system (-s): string   # system profile to use instead of detecting it
  --dry-run (-n)          # print the tweak plan without changing anything
] {
  let ctx = load $manifest $system
  let entries = tweak-entries $ctx $tweaks
  entries-plan $ctx $entries tweak tweak true
  if $dry_run {
    return
  }
  activate $ctx
  if not (entries-run $ctx $entries tweak tweak true) {
    exit 1
  }
}

# Revert tweaks applied by `tweak`, leaving anything changed since untouched.
def "main untweak" [
  ...tweaks: string       # categories or <category>.<name> to revert (all when omitted)
  --manifest (-m): path   # manifest to read (platform/<os>/.manifest.yaml by default)
  --system (-s): string   # system profile to use instead of detecting it
  --dry-run (-n)          # print the untweak plan without changing anything
] {
  let ctx = load $manifest $system
  let entries = tweak-entries $ctx $tweaks
  entries-plan $ctx $entries tweak untweak false
  if $dry_run {
    return
  }
  activate $ctx
  if not (entries-run $ctx $entries tweak untweak false) {
    exit 1
  }
}

# Bootstrap the system: install all packages, mount all configs, then apply all tweaks.
def main [
  --manifest (-m): path   # manifest to read (platform/<os>/.manifest.yaml by default)
  --system (-s): string   # system profile to use instead of detecting it
  --prefer (-p): string   # manager to try first for every package
  --dry-run (-n)          # print the plans without changing anything
] {
  let ctx = load $manifest $system | insert prefer ($prefer | as-list)
  let plan = install-plan $ctx []
  let mounts = mount-entries $ctx []
  entries-plan $ctx $mounts config mount true
  let tweaks = tweak-entries $ctx []
  entries-plan $ctx $tweaks tweak tweak true
  if $dry_run {
    return
  }
  activate $ctx
  let installed = install-run $ctx $plan
  let mounted = entries-run $ctx $mounts config mount true
  let tweaked = entries-run $ctx $tweaks tweak tweak true
  if not ($installed and $mounted and $tweaked) {
    exit 1
  }
}
