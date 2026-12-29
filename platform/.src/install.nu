# Package installation planning, validation, and execution.

use util.nu [info warn as-list is-record index-of run-shell succeeds unknown-fields validate-command print-errors]

const entry_fields = [name repo check run]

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

export def validate [manifest: record]: nothing -> list<string> {
  let managers = $manifest.managers? | default {} | columns
  let systems = $manifest.systems? | default {} | columns
  let packages = $manifest.packages? | default {} | columns
  mut errors = []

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

  $errors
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
    $results = $results | append (do $result $item (if (run-shell $shell $item.run) { "installed" } else { "failed" }))
  }

  let regular = $items | where run == null
  if ($regular | is-empty) {
    return $results
  }

  let batch = $spec.install | str contains '{pkgs}'
  let batch_ok = $batch and (run-shell $shell ($spec.install | str replace --all '{pkgs}' ($regular | get name | str join ' ')))

  if $batch_ok {
    return ($results ++ ($regular | each {|item| do $result $item installed }))
  }
  if $batch {
    warn "batch install failed, retrying one by one"
  }

  for item in $regular {
    let command = $spec.install | str replace --all '{pkgs}' $item.name | str replace --all '{pkg}' $item.name
    $results = $results | append (do $result $item (if (run-shell $shell $command) { "installed" } else { "failed" }))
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
    if not (run-shell $shell $spec.setup) {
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
    if (run-shell $shell $repo_spec.run) {
      $refresh = true
    } else {
      warn $"failed to enable repo ($repo)"
    }
  }
  if $refresh and $spec.refresh? != null {
    run-shell $shell $spec.refresh | ignore
  }

  let present = $items | where {|item| $item.check != null and (succeeds $shell $item.check) }
  mut results = $present | each {|item| do $result $item present }

  mut ready = []
  for item in ($items | where package not-in ($present | get package)) {
    if $item.hooks.pre != null and not (run-shell $shell $item.hooks.pre) {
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
    } else if (run-shell $shell $post) {
      $row
    } else {
      warn $"post-install hook of ($row.package) failed"
      $row | update status failed
    }
  }
}

export def plan [ctx: record, packages: list<string>]: nothing -> record {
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

export def run [ctx: record, plan: record]: nothing -> bool {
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
