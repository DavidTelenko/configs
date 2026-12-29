# Shared paths, helpers, shell execution, and validation utilities for bootstrap.

export const platform_dir = path self ..
export const repo = path self ../..

export def info [message: string] {
  print $"(ansi green_bold)==>(ansi reset) (ansi default_bold)($message)(ansi reset)"
}

export def warn [message: string] {
  print $"(ansi yellow_bold)warning:(ansi reset) ($message)"
}

export def as-list []: any -> list {
  let value = $in
  match ($value | describe) {
    "nothing" => []
    "string" => [$value]
    _ => $value
  }
}

export def is-record []: any -> bool {
  $in | describe | str starts-with "record"
}

export def is-list []: any -> bool {
  $in | describe | str replace --regex '^table' 'list' | str starts-with "list"
}

# A single item or a list of items, as a list.
export def as-items []: any -> list {
  let value = $in
  if ($value | is-list) { $value } else { [$value] }
}

export def is-string []: any -> bool {
  ($in | describe) == "string"
}

export def index-of [value: any]: list -> int {
  $in | enumerate | where item == $value | get -o 0.index | default (-1)
}

# Replaces `{key}` placeholders with values from the record.
export def fill [values: record]: any -> any {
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
export def run-shell [shell: list<string>, command: string]: nothing -> bool {
  try { ^($shell | first) ...($shell | skip 1) $command; true } catch { false }
}

# Runs a command in the platform shell silently, used for `check` commands.
export def succeeds [shell: list<string>, command: string]: nothing -> bool {
  try { (^($shell | first) ...($shell | skip 1) $command | complete).exit_code == 0 } catch { false }
}

export def to-native [ctx: record]: string -> string {
  if $ctx.platform == "windows" { $in | str replace --all '/' '\' } else { $in }
}

export def expand-home []: string -> string {
  let path = $in
  if ($path | str starts-with '~') { $path | path expand --no-symlink } else { $path }
}

export def unknown-fields [path: string, value: any, allowed: list<string>]: nothing -> list<string> {
  if not ($value | is-record) {
    return [$"($path): expected a mapping"]
  }
  $value | columns | where $it not-in $allowed | each {|field| $"($path): unknown field `($field)`" }
}

export def validate-command [path: string, value: any]: nothing -> list<string> {
  if ($value | is-string) and ($value | is-not-empty) { [] } else { [$"($path): expected a command"] }
}

export def print-errors [message: string]: list<string> -> nothing {
  let errors = $in
  if ($errors | is-not-empty) {
    $errors | each {|error| print $"(ansi red_bold)error:(ansi reset) ($error)" }
    error make --unspanned { msg: $message }
  }
}
