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

def remove-link [target: path] {
  if (is-windows) {
    ^cmd /c rmdir $target | complete | ignore
  } else {
    rm -f $target
  }
}

def make-dir-link [source: path, target: path] {
  if ($target | path exists) or (($target | path type) == "symlink") {
    remove-link $target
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

def nvim-version []: nothing -> string {
  ^nvim --version | lines | first | str trim
}

def nvim-lazy-dir []: nothing -> path {
  ^nvim --headless -u NONE -c 'lua io.write(vim.fn.stdpath("data") .. "/lazy")' -c 'qa' | str trim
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

  let lazy_src = nvim-lazy-dir
  if ($lazy_src | path exists) {
    make-dir-link $lazy_src ($nvim_root | path join lazy)
  }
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
    if ($lazy_src | path exists) and not ($nvim_root | path join lazy | path exists) {
      return false
    }
  }

  true
}

def clean-all [root: path] {
  if not ($root | path exists) {
    return
  }
  let lazy_link = $root | path join nvim lazy
  if ($lazy_link | path exists) or (($lazy_link | path type) == "symlink") {
    remove-link $lazy_link
  }
  rm -rf $root
}

def main [
  --check   # exit 0 if all type definitions are present and up to date
  --clean   # remove the managed lua-types cache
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

  mkdir $root
  for repo in $repos {
    sync-repo $root $repo
  }
  sync-nvim $root
}
