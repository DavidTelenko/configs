# Config mount and unmount validation, planning, and execution.

use util.nu [repo is-record is-list as-items fill to-native unknown-fields]
use entries.nu

const mount_fields = [source target mode check run undo]

def validate-item [path: string, name: string, item: any, manifest: record]: nothing -> list<string> {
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

export def validate [manifest: record]: nothing -> list<string> {
  mut errors = []
  for mount in ($manifest.mounts? | default {} | transpose name spec) {
    let path = $"mounts.($mount.name)"
    for item in ($mount.spec | as-items | enumerate) {
      let item_path = if ($mount.spec | is-list) { $"($path).($item.index)" } else { $path }
      $errors = $errors ++ (validate-item $item_path $mount.name $item.item $manifest)
    }
  }
  $errors
}

# Expands mounts of the current platform into individual source -> target entries.
export def expand [ctx: record, configs: list<string>]: nothing -> list<record> {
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
        entries make $name command {
          source: $source
          target: $target
          check: ($spec.check? | fill $placeholders)
          run: ($spec.run | fill $placeholders)
          undo: ($spec.undo? | fill $placeholders)
        }
      } else {
        entries make $name ($spec.mode? | default "link") {label: $target, source: $source, target: $target}
      }
    }
  } | flatten
}

export def plan [ctx: record, items: list<record>, --undo] {
  entries plan $ctx $items config (if $undo { "unmount" } else { "mount" }) (not $undo)
}

export def run [ctx: record, items: list<record>, --undo]: nothing -> bool {
  entries run $ctx $items config (if $undo { "unmount" } else { "mount" }) (not $undo)
}
