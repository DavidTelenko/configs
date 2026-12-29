# Shared entry planning and execution engine used by `mount` and `tweak`.

use util.nu [info warn run-shell succeeds]

# A unit of work shared by mounts and tweaks. `mode` is `link` (symlink
# `source` to `target`), `copy` (copy `source` to `target`), `write` (write
# `content` to `target`) or `command` (`check` / `run` / `undo` commands).
# Entries with `requires` are skipped when that path does not exist.
export def make [name: string, mode: string, fields: record]: nothing -> record {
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
    return (if (run-shell $ctx.shell $entry.run) { "done" } else { "failed" })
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
    return (if (run-shell $ctx.shell $entry.undo) { "done" } else { "failed" })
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
export def plan [ctx: record, items: list<record>, kind: string, action: string, apply: bool] {
  let words = if $kind == "config" { {applied: mounted, pending: unmounted} } else { {} }
  info $"($action) plan for ($ctx.platform)"
  print (
    $items
    | each {|entry|
      let state = if $apply and (is-missing $entry) { "missing" } else { entry-state $ctx $entry }
      {$kind: $entry.name, target: $entry.label, mode: $entry.mode, state: ($words | get -o $state | default $state)}
    }
    | table --index false
  )
}

export def run [
  ctx: record,
  items: list<record>,
  kind: string,
  action: string,
  apply: bool
]: nothing -> bool {
  let results = $items | each {|entry|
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
