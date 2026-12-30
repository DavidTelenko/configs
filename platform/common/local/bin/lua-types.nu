#!/usr/bin/env nu

# Syncs LuaCATS type definitions for lua-language-server into
# `~/.local/share/lua-types` across Linux, macOS, and Windows.

const repos = [
  {name: wezterm, url: "https://github.com/DrKJeff16/wezterm-types.git", check: "lua"}
  {name: mpv, url: "https://github.com/Yukari0201/mpv-lua-stubs.git", check: "library"}
]

const copy_nvim_lua = '
local dst = assert(vim.env.LUA_TYPES_NVIM_LUA)
local src = vim.env.VIMRUNTIME .. "/lua"
local function copy_dir(from, to)
  vim.fn.mkdir(to, "p")
  for name, kind in vim.fs.dir(from) do
    local s, d = from .. "/" .. name, to .. "/" .. name
    if kind == "directory" then
      copy_dir(s, d)
    elseif kind == "file" then
      assert(vim.uv.fs_copyfile(s, d))
    end
  end
end
vim.fn.delete(dst, "rf")
copy_dir(src, dst)
'

def cache-root []: nothing -> path {
  "~/.local/share/lua-types" | path expand --no-symlink
}

def is-windows []: nothing -> bool {
  $nu.os-info.name == "windows"
}

def remove-dir-link [target: path] {
  if (is-windows) {
    ^cmd /c rmdir $target | complete | ignore
  } else {
    rm -f $target
  }
}

def make-dir-link [source: path, target: path] {
  if ($target | path exists) or (($target | path type) == "symlink") {
    remove-dir-link $target
  }
  if (is-windows) {
    let res = ^cmd /c mklink /J $target $source | complete
    if $res.exit_code != 0 {
      error make --unspanned { msg: $"failed to create junction ($target) -> ($source): ($res.stderr)" }
    }
  } else {
    ^ln -s $source $target
  }
}

def make-file-link [source: path, target: path] {
  if ($target | path exists) or (($target | path type) == "symlink") {
    rm -f $target
  }
  if (is-windows) {
    let res = ^cmd /c mklink /H $target $source | complete
    if $res.exit_code != 0 {
      cp $source $target
    }
  } else {
    ^ln -s $source $target
  }
}

# Safely removes a merged link tree without recursing into symlinked/junctioned
# plugin directories (so target files inside `~/.local/share/nvim/lazy` are never touched).
def remove-link-tree [dir: path] {
  let kind = ($dir | path type)
  if ($kind | is-empty) {
    return
  }
  if $kind == "symlink" {
    remove-dir-link $dir
    return
  }
  if $kind != "dir" {
    rm -f $dir
    return
  }
  if (is-windows) {
    # On Windows, junctions may report as "dir"; `rmdir` removes a junction immediately
    # without deleting its target, and fails harmlessly on a non-empty real directory.
    let res = ^cmd /c rmdir $dir | complete
    if $res.exit_code == 0 {
      return
    }
  }
  for entry in (ls --all --short-names $dir) {
    let child = $dir | path join $entry.name
    if $entry.type == "symlink" {
      if (is-windows) {
        remove-dir-link $child
        if ($child | path exists) { rm -f $child }
      } else {
        rm -f $child
      }
    } else if $entry.type == "dir" {
      remove-link-tree $child
    } else {
      rm -f $child
    }
  }
  if (is-windows) {
    ^cmd /c rmdir $dir | complete | ignore
  } else {
    rm -rf $dir
  }
}

# Recursively merges a source `lua/` directory into `dst` using links, converting
# colliding directory links (e.g. `telescope/`, `lualine/`) into real directories
# so overlay extensions from multiple plugins coexist cleanly.
def merge-lua-dir [src: path, dst: path] {
  mkdir $dst
  for entry in (ls --all --short-names $src) {
    let s = $src | path join $entry.name
    let d = $dst | path join $entry.name
    let d_type = ($d | path type)

    if ($d_type | is-empty) {
      if $entry.type == "dir" {
        make-dir-link $s $d
      } else if $entry.type == "file" {
        make-file-link $s $d
      }
    } else if $entry.type == "dir" {
      if $d_type == "symlink" {
        let existing = ($d | path expand)
        if ($existing | path type) == "dir" {
          remove-dir-link $d
          merge-lua-dir $existing $d
          merge-lua-dir $s $d
        }
      } else if $d_type == "dir" {
        if (is-windows) {
          let existing = ($d | path expand)
          if $existing != ($d | path expand --no-symlink) {
            remove-dir-link $d
            merge-lua-dir $existing $d
            merge-lua-dir $s $d
            continue
          }
        }
        merge-lua-dir $s $d
      }
    }
  }
}

def nvim-version []: nothing -> string {
  ^nvim --version | lines | first | str trim
}

def nvim-lazy-dir []: nothing -> path {
  ^nvim --headless -u NONE -c 'lua io.write(vim.fn.stdpath("data") .. "/lazy")' -c 'qa' | str trim
}

def sync-nvim-plugins [root: path, lazy_src?: path] {
  let src = if ($lazy_src != null) {
    $lazy_src | path expand --no-symlink
  } else if (which nvim | is-not-empty) {
    nvim-lazy-dir
  } else {
    return
  }

  let nvim_root = $root | path join nvim
  mkdir $nvim_root

  # Remove legacy raw `nvim/lazy` link if present
  let legacy_lazy = $nvim_root | path join lazy
  if ($legacy_lazy | path exists) or (($legacy_lazy | path type) == "symlink") {
    remove-dir-link $legacy_lazy
  }

  let plugins_dst = $nvim_root | path join plugins
  remove-link-tree $plugins_dst

  if not ($src | path exists) {
    return
  }

  mkdir $plugins_dst
  let plugin_dirs = (ls --short-names $src | where type == "dir" | sort-by name)
  for p in $plugin_dirs {
    let lua_dir = $src | path join $p.name lua
    if ($lua_dir | path exists) and (($lua_dir | path type) == "dir") {
      merge-lua-dir $lua_dir $plugins_dst
    }
  }
}

def sync-repo [root: path, repo: record] {
  let target = $root | path join $repo.name
  if ($target | path join ".git" | path exists) {
    ^git -C $target pull --ff-only --quiet
  } else {
    if ($target | path exists) {
      rm -rf $target
    }
    ^git clone --depth 1 --quiet $repo.url $target
  }
}

def sync-nvim [root: path] {
  if (which nvim | is-empty) {
    print "warning: nvim not found on PATH, skipping Neovim runtime types"
    return
  }

  let nvim_root = $root | path join nvim
  let lua_dst = $nvim_root | path join lua
  let ver_file = $nvim_root | path join ".nvim-version"
  let current_ver = nvim-version

  mkdir $nvim_root
  let cached_ver = if ($ver_file | path exists) { open $ver_file | str trim } else { "" }
  if $cached_ver != $current_ver or not ($lua_dst | path exists) {
    with-env {LUA_TYPES_NVIM_LUA: $lua_dst} {
      ^nvim --headless -u NONE -c $"lua ($copy_nvim_lua)" -c 'qa'
    }
    $current_ver | save --force $ver_file
  }

  sync-nvim-plugins $root
}

def check-all [root: path]: nothing -> bool {
  for repo in $repos {
    if not ($root | path join $repo.name $repo.check | path exists) {
      return false
    }
  }

  if (which nvim | is-not-empty) {
    let nvim_root = $root | path join nvim
    let ver_file = $nvim_root | path join ".nvim-version"
    if not ($nvim_root | path join lua | path exists) or not ($ver_file | path exists) {
      return false
    }
    if (open $ver_file | str trim) != (nvim-version) {
      return false
    }
    let lazy_src = nvim-lazy-dir
    if ($lazy_src | path exists) {
      let plugins_dst = $nvim_root | path join plugins
      if not ($plugins_dst | path exists) or (ls $plugins_dst | is-empty) {
        return false
      }
    }
  }

  true
}

def clean-all [root: path] {
  if not ($root | path exists) {
    return
  }
  let nvim_root = $root | path join nvim
  let legacy_lazy = $nvim_root | path join lazy
  if ($legacy_lazy | path exists) or (($legacy_lazy | path type) == "symlink") {
    remove-dir-link $legacy_lazy
  }
  remove-link-tree ($nvim_root | path join plugins)
  rm -rf $root
}

def main [
  --check            # exit 0 if all type definitions are present and up to date
  --clean            # remove the managed lua-types cache
  --plugins          # quickly rebuild only the merged Neovim lazy plugins link tree
  --lazy-dir: path   # optional explicit lazy.nvim plugin directory (used with --plugins)
] {
  let root = cache-root
  if $check {
    if not (check-all $root) {
      exit 1
    }
    return
  }
  if $clean {
    clean-all $root
    return
  }
  if $plugins {
    mkdir $root
    sync-nvim-plugins $root $lazy_dir
    return
  }

  mkdir $root
  for repo in $repos {
    sync-repo $root $repo
  }
  sync-nvim $root
}
