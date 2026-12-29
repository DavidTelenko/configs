#!/usr/bin/env nu

# Installs packages, mounts configs and applies tweaks described in the
# manifest of the current platform (`platform/<os>/.manifest.yaml`).

use .src/util.nu [as-list warn]
use .src/manifest.nu
use .src/install.nu
use .src/mount.nu
use .src/tweak.nu

# Install packages from the manifest using the best package manager per system.
def "main install" [
  ...packages: string     # packages to install (all when omitted)
  --manifest (-m): path   # manifest to read (platform/<os>/.manifest.yaml by default)
  --system (-s): string   # system profile to use instead of detecting it
  --prefer (-p): string   # manager to try first for every package
  --dry-run (-n)          # print the install plan without installing anything
] {
  let ctx = manifest load $manifest $system | insert prefer ($prefer | as-list)
  if $prefer != null and $prefer not-in $ctx.managers {
    warn $"`($prefer)` is not available on ($ctx.system), ignoring --prefer"
  }

  let plan = install plan $ctx $packages
  if $dry_run {
    return
  }
  manifest activate $ctx
  if not (install run $ctx $plan) {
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
  let ctx = manifest load $manifest $system
  let items = mount expand $ctx $configs
  mount plan $ctx $items
  if $dry_run {
    return
  }
  manifest activate $ctx
  if not (mount run $ctx $items) {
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
  let ctx = manifest load $manifest $system
  let items = mount expand $ctx $configs
  mount plan $ctx $items --undo
  if $dry_run {
    return
  }
  manifest activate $ctx
  if not (mount run $ctx $items --undo) {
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
  let ctx = manifest load $manifest $system
  let items = tweak expand $ctx $tweaks
  tweak plan $ctx $items
  if $dry_run {
    return
  }
  manifest activate $ctx
  if not (tweak run $ctx $items) {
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
  let ctx = manifest load $manifest $system
  let items = tweak expand $ctx $tweaks
  tweak plan $ctx $items --undo
  if $dry_run {
    return
  }
  manifest activate $ctx
  if not (tweak run $ctx $items --undo) {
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
  let ctx = manifest load $manifest $system | insert prefer ($prefer | as-list)
  let plan = install plan $ctx []
  let mounts = mount expand $ctx []
  mount plan $ctx $mounts
  let tweaks = tweak expand $ctx []
  tweak plan $ctx $tweaks
  if $dry_run {
    return
  }
  manifest activate $ctx
  let installed = install run $ctx $plan
  let mounted = mount run $ctx $mounts
  let tweaked = tweak run $ctx $tweaks
  if not ($installed and $mounted and $tweaked) {
    exit 1
  }
}
