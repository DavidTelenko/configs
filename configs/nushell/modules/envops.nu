use ../dirs.nu [rootDir]

export const LOCAL_ENV_OVERLAY = "local-env"

def read-lines [path: string] {
  open --raw $path
  | lines
  | where {
    let trimmed = ($in | str trim)
    ($trimmed != '') and ($trimmed !~ '^#')
  }
  | uniq
}

def is-env-file [path: string] {
  ($path | path exists) and (($path | path expand | path type) == 'file')
}

def file-hash [path: string] {
  if (is-env-file $path) {
    open --raw $path | hash md5
  } else {
    null
  }
}

def is-local-overlay-active [] {
  $LOCAL_ENV_OVERLAY in (overlay list | where active | get name)
}

def resolve-user-root [root?: string] {
  $root | default ($env.__ENVOPS_USER_ROOT? | default $rootDir) | path expand
}

def find-git-root [dir: string] {
  mut current = ($dir | path expand)
  loop {
    if ([$current '.git'] | path join | path exists) {
      return $current
    }
    let parent = ($current | path dirname)
    if $parent == $current {
      return null
    }
    $current = $parent
  }
}

def local-env-dirs [dir: string] {
  let target = ($dir | path expand)
  let git_root = (find-git-root $target)
  if $git_root == null {
    return [$target]
  }

  mut dirs = []
  mut current = $target
  loop {
    $dirs = ($dirs | prepend $current)
    if $current == $git_root {
      break
    }
    let parent = ($current | path dirname)
    if $parent == $current {
      break
    }
    $current = $parent
  }
  $dirs
}

def strip-quotes [val: string] {
  let len = ($val | str length)
  if $len >= 2 {
    if (($val | str starts-with '"') and ($val | str ends-with '"')) {
      return ($val | str substring 1..<($len - 1))
    }
    if (($val | str starts-with "'") and ($val | str ends-with "'")) {
      return ($val | str substring 1..<($len - 1))
    }
  }
  $val
}

# Parse a .env file into a record of key-value strings.
export def parse-env [path: string] {
  if not (is-env-file $path) {
    return {}
  }

  read-lines $path
  | where { $in =~ '=' }
  | each {
    let parts = ($in | split row --number 2 '=')
    let key = ($parts.0 | str trim | str replace --regex '^export\s+' '')
    let raw_val = ($parts.1 | str trim | str replace --regex ' +#.*$' '' | str trim)
    let val = (strip-quotes $raw_val)
    if ($key | is-not-empty) {
      { $key: $val }
    } else {
      {}
    }
  }
  | reduce --fold {} { |it, acc| $acc | merge $it }
}

# Load machine-local user .env file (git ignored).
export def user-env [root?: string] {
  let base = (resolve-user-root $root)
  [$base '.env'] | path join | parse-env $in
}

def current-path-list [] {
  let val = ($env.PATH? | default [])
  if ($val | describe) =~ '^list' {
    $val
  } else {
    $val | split row (char esep) | where $it != ''
  }
}

def normalize-path [path: string] {
  let trimmed = ($path | str trim)
  if ($trimmed | is-empty) {
    return ''
  }

  let expanded = if (
    ($trimmed == '~')
    or ($trimmed =~ '^~[/\\]')
    or ($trimmed =~ '^[/\\]')
    or ($trimmed =~ '^[A-Za-z]:[/\\]')
  ) {
    $trimmed | path expand --no-symlink
  } else {
    $trimmed
  }

  if ($expanded != '/') and ($expanded !~ '^[A-Za-z]:[/\\]$') {
    $expanded | str trim --right --char (char path_sep)
  } else {
    $expanded
  }
}

def path-key [path: string] {
  let normalized = (normalize-path $path)
  if $nu.os-info.family == 'windows' {
    $normalized | str downcase
  } else {
    $normalized
  }
}

def uniq-paths [paths: list<string>] {
  $paths
  | each { |p| { key: (path-key $p), val: $p } }
  | uniq-by key
  | get val
}

# Load machine-local user .path file (git ignored).
export def user-path [root?: string] {
  let base = (resolve-user-root $root)
  let path_file = ([$base '.path'] | path join)
  if (is-env-file $path_file) {
    read-lines $path_file
    | each { |line| normalize-path $line }
    | where $it != ''
    | uniq-paths $in
  } else {
    []
  }
}

# Return ordered list of local .env files from nearest .git root down to dir
# (or dir only if outside a git repo), excluding the user .env file.
export def local-env-files [
  dir?: string
  --user-env-root: string
] {
  let target = ($dir | default $env.PWD | path expand)
  let user_env_file = ([(resolve-user-root $user_env_root) '.env'] | path join | path expand)

  local-env-dirs $target
  | each { |d| [$d '.env'] | path join }
  | where { |f|
    (is-env-file $f) and (($f | path expand) != $user_env_file)
  }
}

# Compute accumulated local .env variables (lower in directory tree overrides higher).
export def local-env [
  dir?: string
  --user-env-root: string
] {
  let files = if ($user_env_root != null) {
    local-env-files $dir --user-env-root $user_env_root
  } else {
    local-env-files $dir
  }

  $files
  | each { |f| parse-env $f }
  | reduce --fold {} { |it, acc| $acc | merge $it }
}

def local-env-signature [
  dir?: string
  --user-env-root: string
] {
  let files = if ($user_env_root != null) {
    local-env-files $dir --user-env-root $user_env_root
  } else {
    local-env-files $dir
  }

  $files | each { |f|
    { path: ($f | path expand), hash: (file-hash $f) }
  }
}

# Mount or reload user-env globally without an overlay.
# Tracks loaded keys so removed keys are restored or unset on reload.
export def --env sync-user-env [
  root?: string
  --force
] {
  let base = (resolve-user-root $root)
  let env_file = ([$base '.env'] | path join | path expand)
  let new_hash = (file-hash $env_file)
  let initialized = ($env.__ENVOPS_USER_STATE? != null)
  let state = ($env.__ENVOPS_USER_STATE? | default {
    path: $env_file
    hash: null
    keys: []
    prev: {}
    deferred: false
  })

  let local_keys = if (is-local-overlay-active) {
    $env.__ENVOPS_LOCAL_STATE?.keys? | default []
  } else {
    []
  }

  let unchanged = (
    $initialized
    and (not $force)
    and ($state.path == $env_file)
    and ($state.hash == $new_hash)
    and (not ($state.deferred? | default false))
  )
  if $unchanged {
    return
  }

  let new_vars = (parse-env $env_file)
  let old_keys = $state.keys
  let new_keys = ($new_vars | columns)
  mut prev = $state.prev
  mut deferred = false
  mut kept_removed = []

  # Restore or unset keys removed from user .env
  let removed_keys = ($old_keys | where { |k| $k not-in $new_keys })
  for key in $removed_keys {
    if ($key in $local_keys) {
      # Wait until local-env overlay hides before touching shadowed key
      $deferred = true
      $kept_removed = ($kept_removed | append $key)
    } else if ($key in $prev) {
      load-env { $key: ($prev | get $key) }
      $prev = ($prev | reject $key)
    } else if ($key in $env) {
      hide-env $key
    }
  }

  # Snapshot pre-existing values for newly introduced keys
  for key in $new_keys {
    if ($key not-in $old_keys) and ($key not-in $local_keys) and ($key in $env) {
      $prev = ($prev | upsert $key ($env | get $key))
    }
  }

  # Apply non-shadowed keys
  mut to_load = {}
  for key in $new_keys {
    if ($key in $local_keys) {
      $deferred = true
    } else {
      $to_load = ($to_load | insert $key ($new_vars | get $key))
    }
  }
  if not ($to_load | is-empty) {
    load-env $to_load
  }

  $env.__ENVOPS_USER_STATE = {
    path: $env_file
    hash: $new_hash
    keys: ($new_keys | append $kept_removed | uniq)
    prev: $prev
    deferred: $deferred
  }
}

# Mount or reload user .path entries into $env.PATH without an overlay.
# Tracks paths it added so removed entries are dropped on reload without
# touching pre-existing or manually added PATH entries.
export def --env sync-user-path [
  root?: string
  --force
] {
  let base = (resolve-user-root $root)
  let path_file = ([$base '.path'] | path join | path expand)
  let new_hash = (file-hash $path_file)
  let initialized = ($env.__ENVOPS_USER_PATH_STATE? != null)
  let state = ($env.__ENVOPS_USER_PATH_STATE? | default {
    path: $path_file
    hash: null
    paths: []
    deferred: false
  })

  let unchanged = (
    $initialized
    and (not $force)
    and ($state.path == $path_file)
    and ($state.hash == $new_hash)
    and (not ($state.deferred? | default false))
  )
  if $unchanged {
    return
  }

  let local_keys = if (is-local-overlay-active) {
    $env.__ENVOPS_LOCAL_STATE?.keys? | default []
  } else {
    []
  }
  let path_shadowed = ($local_keys | any { ($in | str downcase) == 'path' })
  if $path_shadowed {
    $env.__ENVOPS_USER_PATH_STATE = ($state | upsert deferred true)
    return
  }

  let new_paths = (user-path $base)
  let new_keys = ($new_paths | each { |p| path-key $p })
  let old_owned = ($state.paths? | default [])
  let old_owned_keys = ($old_owned | each { |p| path-key $p })

  let removed_keys = ($old_owned_keys | where { |k| $k not-in $new_keys })

  mut updated = (
    current-path-list
    | where { |p| (path-key $p) not-in $removed_keys }
  )
  mut existing_keys = ($updated | each { |p| path-key $p })

  mut next_owned = ($old_owned | where { |p| (path-key $p) in $new_keys })

  for entry in $new_paths {
    let key = (path-key $entry)
    if $key not-in $existing_keys {
      $updated = ($updated | append $entry)
      $existing_keys = ($existing_keys | append $key)
      $next_owned = ($next_owned | append $entry)
    }
  }

  $env.PATH = $updated

  $env.__ENVOPS_USER_PATH_STATE = {
    path: $path_file
    hash: $new_hash
    paths: (uniq-paths $next_owned)
    deferred: false
  }
}

# True when the local-env overlay is active and needs to be hidden (left dir or files changed).
export def local-needs-hide [
  dir?: string
  --user-env-root: string
] {
  if not (is-local-overlay-active) {
    return false
  }
  let sig = if ($user_env_root != null) {
    local-env-signature $dir --user-env-root $user_env_root
  } else {
    local-env-signature $dir
  }
  let current = ($env.__ENVOPS_LOCAL_STATE?.files? | default [])
  $sig != $current
}

# True when the local-env overlay is inactive and local .env files exist.
export def local-needs-mount [
  dir?: string
  --user-env-root: string
] {
  if (is-local-overlay-active) {
    return false
  }
  let files = if ($user_env_root != null) {
    local-env-files $dir --user-env-root $user_env_root
  } else {
    local-env-files $dir
  }
  $files | is-not-empty
}

# Return the list of $env variable names to keep when hiding the local-env overlay.
export def local-keep-env [] {
  let owned = (
    $env.__ENVOPS_LOCAL_STATE?.keys?
    | default []
    | where { |k| not ($k | str starts-with '__ENVOPS_') }
  )
  $env | columns | where { |k| $k not-in $owned }
}

# Apply accumulated local-env variables into the active local-env overlay and record state.
export def --env apply-local-env [
  dir?: string
  --user-env-root: string
] {
  let sig = if ($user_env_root != null) {
    local-env-signature $dir --user-env-root $user_env_root
  } else {
    local-env-signature $dir
  }

  let vars = (
    $sig
    | each { |entry| parse-env $entry.path }
    | reduce --fold {} { |it, acc| $acc | merge $it }
  )

  let filtered = (
    $vars
    | transpose k v
    | where { |row| not ($row.k | str starts-with '__ENVOPS_') }
    | reduce --fold {} { |row, acc| $acc | insert $row.k $row.v }
  )

  if not ($filtered | is-empty) {
    load-env $filtered
  }

  $env.__ENVOPS_LOCAL_STATE = {
    files: $sig
    keys: ($filtered | columns)
  }
}

# Clear tracked local-env state after hiding the overlay.
export def --env clear-local-state [] {
  $env.__ENVOPS_LOCAL_STATE = {
    files: []
    keys: []
  }
}

# Inspect current envops state for user-env, user-path, and local-env.
export def status [] {
  {
    user_env: {
      path: ($env.__ENVOPS_USER_STATE?.path? | default ([(resolve-user-root) '.env'] | path join))
      loaded: ($env.__ENVOPS_USER_STATE?.hash? != null)
      keys: ($env.__ENVOPS_USER_STATE?.keys? | default [])
    }
    user_path: {
      path: ($env.__ENVOPS_USER_PATH_STATE?.path? | default ([(resolve-user-root) '.path'] | path join))
      loaded: ($env.__ENVOPS_USER_PATH_STATE?.hash? != null)
      paths: ($env.__ENVOPS_USER_PATH_STATE?.paths? | default [])
    }
    local_env: {
      overlay: $LOCAL_ENV_OVERLAY
      active: (is-local-overlay-active)
      files: ($env.__ENVOPS_LOCAL_STATE?.files? | default [] | get path)
      keys: ($env.__ENVOPS_LOCAL_STATE?.keys? | default [])
    }
  }
}

def is-envops-hook [hook] {
  let t = ($hook | describe)
  if ($t | str starts-with 'record') {
    let code = ($hook.code? | default '')
    if (($code | describe) == 'string') {
      return ($code | str contains 'envops ')
    }
  }
  false
}

# Idempotently install envops auto-mount and auto-reload hooks into $env.config.hooks.
export def --env install-hooks [root?: string] {
  let base = (resolve-user-root $root)
  $env.__ENVOPS_USER_ROOT = $base

  $env.config = (
    $env.config?
    | default {}
    | upsert hooks { default {} }
    | upsert hooks.pre_prompt { default [] }
    | upsert hooks.pre_execution { default [] }
    | upsert hooks.env_change { default {} }
    | upsert hooks.env_change.PWD { default [] }
  )

  let hide_code = $"let __envops_keep = \(envops local-keep-env\); overlay hide ($LOCAL_ENV_OVERLAY) --keep-custom --keep-env $__envops_keep; envops clear-local-state; envops sync-user-env; envops sync-user-path"
  let mount_code = $"module __envops_local_overlay { export-env {} }; overlay use --reload __envops_local_overlay as ($LOCAL_ENV_OVERLAY); envops apply-local-env"

  let sync_hooks = [
    {
      condition: {|| true }
      code: "envops sync-user-env"
    }
    {
      condition: {|| true }
      code: "envops sync-user-path"
    }
    {
      condition: {|| local-needs-hide }
      code: $hide_code
    }
    {
      condition: {|| local-needs-mount }
      code: $mount_code
    }
  ]

  let existing_pre = ($env.config.hooks.pre_prompt | where { |h| not (is-envops-hook $h) })
  $env.config.hooks.pre_prompt = ($existing_pre | append $sync_hooks)

  let existing_pre_exec = ($env.config.hooks.pre_execution | where { |h| not (is-envops-hook $h) })
  $env.config.hooks.pre_execution = ($existing_pre_exec | append $sync_hooks)

  let existing_pwd = ($env.config.hooks.env_change.PWD | where { |h| not (is-envops-hook $h) })
  $env.config.hooks.env_change.PWD = ($existing_pwd | append [
    {
      condition: { |_, _| local-needs-hide }
      code: $hide_code
    }
    {
      condition: { |_, _| local-needs-mount }
      code: $mount_code
    }
  ])
}
