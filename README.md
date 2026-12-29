# Configs

A single source of all the configuration files for the tools I use, together with a bootstrap that installs the packages and links the configs into place on Linux, macOS and Windows.

It is constantly updating and is not a place familiar with stability.

# Layout

```
configs/             config files, one directory per app
platform/
  .resources/            shared schema and assets (icons)
  .src/                  bootstrap modules (manifest, install, mount, tweak, entries, util)
  bootstrap.nu           installs packages, mounts configs and applies tweaks from a manifest
  common/                cross-platform local/bin scripts
  linux/                 bootstrap.sh entry script, .manifest.yaml, local/bin scripts
  darwin/                bootstrap.sh entry script, .manifest.yaml, local/bin scripts
  win32/                 bootstrap.ps1 entry script, .manifest.yaml, local/bin scripts
```

# Installation

Every platform has a small entry script that does the same thing:

1. installs the package manager (Homebrew on macOS, scoop on Windows) if it is missing
2. installs git and [nushell](https://github.com/nushell/nushell) if they are missing
3. clones the repo to `~/.configs` when the script is run outside of it (e.g. straight from the web)
4. hands over to [bootstrap.nu](platform/bootstrap.nu), forwarding all arguments

| Platform | Entry script                                                 | Package manager  |
| -------- | ------------------------------------------------------------ | ---------------- |
| Linux    | [platform/linux/bootstrap.sh](platform/linux/bootstrap.sh)   | pacman, dnf, apt |
| macOS    | [platform/darwin/bootstrap.sh](platform/darwin/bootstrap.sh) | Homebrew         |
| Windows  | [platform/win32/bootstrap.ps1](platform/win32/bootstrap.ps1) | scoop            |

The repo is expected to live in `~/.configs`, some configs (PowerShell profile, kitty sessions) reference files there directly.

### From scratch

The entry scripts can be fetched and run directly, no git or clone needed:

```sh
# Linux
bash -c "$(curl -fsSL https://raw.githubusercontent.com/davidtelenko/configs/main/platform/linux/bootstrap.sh)"

# macOS
bash -c "$(curl -fsSL https://raw.githubusercontent.com/davidtelenko/configs/main/platform/darwin/bootstrap.sh)"
```

```powershell
# Windows
iex "& { $(iwr -useb https://raw.githubusercontent.com/davidtelenko/configs/main/platform/win32/bootstrap.ps1) }"
```

Arguments go after the script, e.g. `bash -c "$(curl ...)" bootstrap mount nvim` (the first word is the script name) or `iex "& { $(iwr ...) } mount nvim"`.

### From the repo

```sh
git clone https://github.com/davidtelenko/configs ~/.configs
~/.configs/platform/linux/bootstrap.sh
```

Without arguments it installs every package available on the system, mounts all configs and applies all tweaks of the platform. Every step can also be run on its own:

```sh
bootstrap.sh                                       # install, mount and tweak everything
bootstrap.sh install                               # install all packages
bootstrap.sh install neovim tmux                   # install only some packages
bootstrap.sh mount                                 # link all configs
bootstrap.sh mount nvim nushell                    # link only some configs
bootstrap.sh unmount nvim                          # remove links created by mount
bootstrap.sh tweak                                 # apply all tweaks
bootstrap.sh tweak autoload                        # apply a whole tweak category
bootstrap.sh untweak registry.disable-bing-search  # revert a single tweak
bootstrap.sh --help                                # full usage
```

Common flags:

- `-n, --dry-run` - print the plan without changing anything
- `-s, --system <name>` - use a system of the manifest instead of detecting it (`arch`, `fedora`, `ubuntu` on Linux)
- `-p, --prefer <manager>` - try this package manager first for every package
- `-m, --manifest <path>` - read another manifest, e.g. `-m platform/win32/.manifest.yaml -n` previews the Windows plan from any OS

`install`, `mount` and `tweak` are idempotent: already installed packages, mounted configs and applied tweaks are skipped. `mount` and `tweak` replace whatever is at the target location, `unmount` and `untweak` only remove what still matches the manifest.

> [!NOTE]
> Run the bootstrap as a regular user, `sudo` is used where needed. On Windows file symlinks need Developer Mode or an elevated shell, directories are linked with junctions.

# Manifest

Everything the bootstrap does is described in one manifest per platform, [Linux](platform/linux/.manifest.yaml), [macOS](platform/darwin/.manifest.yaml) and [Windows](platform/win32/.manifest.yaml). The bootstrap picks the one of the current OS, the fields are documented in [platform/.resources/.manifest.schema.json](platform/.resources/.manifest.schema.json):

- `platform`, `shell`, `prepare`, `path`, `config`, `bin`, `bin_strip`, `bin_shim` - the platform itself: the shell commands run in, a check run before changing anything, `PATH` additions, the default config directory, the directory scripts are linked into, extensions dropped from their names, and (Windows-only) `<stem>.cmd` shim templates per extension
- `systems` - the ordered list of package managers to use, Linux has several systems detected from `/etc/os-release`
- `managers` - how to set up a manager, install packages with it and enable extra repos (copr, ppa, scoop buckets, ...)
- `packages` - which manager provides each package and under which name, with optional `prefer` and pre/post-install `hooks`
- `mounts` - where each `configs/<name>` goes: `true` for `<config>/<name>`, a path, a `{ source, target, mode }` mapping (`link` or `copy`), or custom `check` / `run` / `undo` commands
- `tweaks` - changes to the system itself, grouped by category:
  - `scripts` - files next to the manifest (`local/bin`) linked one by one into `bin`, without extensions listed in `bin_strip` (`foo.sh` -> `foo`, `foo.config.sh` -> `foo.config`), or written as `<stem>.cmd` shims for extensions configured in `bin_shim`
  - `registry` - named registry changes (Windows only), each setting one or more typed values, `untweak` deletes them
  - `autoload` - every app started on login, keyed by name: a `Run` registry value on Windows, a launch agent on macOS, an XDG autostart entry on Linux. Apps that are not installed are skipped
  - `commands` - named custom tweaks with `check` / `run` / `undo` commands

Supported systems:

- **Arch** (and Endeavour, Manjaro, CachyOS, Garuda, Artix) - pacman, yay, am, cargo, go, asdf, npm
- **Fedora** (and Nobara, Ultramarine) - dnf, am, cargo, go, asdf, npm
- **Ubuntu** (and Pop!\_OS, Mint, elementary, Zorin, Neon) - apt, am, cargo, go, asdf, npm
- **macOS** - brew, cask, cargo, go, asdf, npm
- **Windows** - scoop, winget, npm

# What's inside

Configs mounted by the bootstrap (L - Linux, M - macOS, W - Windows):

### Editors

| Config                                         | L   | M   | W   |
| ---------------------------------------------- | --- | --- | --- |
| [Neovim](https://github.com/neovim/neovim)     | ✓   | ✓   | ✓   |
| [Helix](https://github.com/helix-editor/helix) | ✓   | ✓   | ✓   |

### Shells and multiplexers

| Config                                                 | L   | M   | W   |
| ------------------------------------------------------ | --- | --- | --- |
| [Nushell](https://github.com/nushell/nushell)          | ✓   | ✓   | ✓   |
| [PowerShell](https://github.com/PowerShell/PowerShell) |     |     | ✓   |
| [Tmux](https://github.com/tmux/tmux)                   | ✓   | ✓   |     |
| [Zellij](https://github.com/zellij-org/zellij)         | ✓   | ✓   |     |

### Terminal emulators

| Config                                                    | L   | M   | W   |
| --------------------------------------------------------- | --- | --- | --- |
| [Ghostty](https://github.com/ghostty-org/ghostty)         | ✓   | ✓   |     |
| [Kitty](https://sw.kovidgoyal.net/kitty/)                 | ✓   | ✓   |     |
| [Wezterm](https://wezfurlong.org/wezterm/index.html)      | ✓   | ✓   | ✓   |
| [Alacritty](https://github.com/alacritty/alacritty)       | ✓   |     | ✓   |
| [Foot](https://codeberg.org/dnkl/foot)                    | ✓   |     |     |
| [Rio](https://github.com/raphamorim/rio)                  |     |     | ✓   |
| [Windows Terminal](https://github.com/microsoft/terminal) |     |     | ✓   |

### Desktop (Wayland)

| Config                                          | L   | M   | W   |
| ----------------------------------------------- | --- | --- | --- |
| [Hyprland](https://hyprland.org/)               | ✓   |     |     |
| [Waybar](https://github.com/Alexays/Waybar)     | ✓   |     |     |
| [Rofi](https://github.com/davatorium/rofi)      | ✓   |     |     |
| [Dunst](https://github.com/dunst-project/dunst) | ✓   |     |     |

The Hyprland config also covers hypridle, hyprlock, hyprsunset and a few helper scripts (screenshots, media player, battery, cheatsheet).

### Keyboard

| Config                                                                 | L   | M   | W   |
| ---------------------------------------------------------------------- | --- | --- | --- |
| [Keyd](https://github.com/rvaiya/keyd)                                 | ✓   |     |     |
| [Karabiner-Elements](https://karabiner-elements.pqrs.org/)             |     | ✓   |     |
| [Kanata](https://github.com/jtroo/kanata)                              |     |     | ✓   |
| [Keymapper](https://github.com/houmain/keymapper)                      |     |     | ✓   |
| [PowerToys](https://github.com/microsoft/PowerToys) (keyboard manager) |     |     | ✓   |

### Media

| Config                                            | L   | M   | W   |
| ------------------------------------------------- | --- | --- | --- |
| [Mpv](https://mpv.io/)                            | ✓   | ✓   | ✓   |
| [Cmus](https://github.com/cmus/cmus)              | ✓   | ✓   |     |
| [Musikcube](https://github.com/clangen/musikcube) |     | ✓   | ✓   |

### Tools

| Config                                            | L   | M   | W   |
| ------------------------------------------------- | --- | --- | --- |
| [Git](https://git-scm.com/)                       | ✓   | ✓   | ✓   |
| [OpenCode](https://opencode.ai/)                  | ✓   | ✓   | ✓   |
| [Telegram](https://desktop.telegram.org/)         | ✓   | ✓   | ✓   |
| [Ttyper](https://github.com/max-niederman/ttyper) | ✓   | ✓   | ✓   |
| [Tuicr](https://github.com/agavra/tuicr)          | ✓   | ✓   |     |
| [Broot](https://github.com/Canop/broot)           |     | ✓   | ✓   |
| [Asdf](https://github.com/asdf-vm/asdf)           | ✓   | ✓   |     |
| [VCMI](https://vcmi.eu/)                          | ✓   |     |     |

Configs kept in the repo but not mounted:

- [Oh My Posh](https://github.com/jandedobbeleer/oh-my-posh) theme, loaded from `~/.configs` by the PowerShell profile
- [Vimium C](https://github.com/gdh1995/vimium-c) settings
- GitHub user style
- KeePassXC database

Besides the configs the manifest installs a bunch of cli tools (fzf, zoxide, ripgrep, fd, bat, eza, delta, ...), languages, fonts (Roboto Mono Nerd Font), apps and games. See the `packages` section of each platform manifest for the full list.

# Notes

- **Git** - the config is not linked, `mount` adds `configs/git/.gitconfig` to `include.path` of the global git config, so machine specific settings stay out of the repo.

- **Keyd** - keyd reads its config from `/etc/keyd`, so the config is copied there with `sudo` and the service is restarted instead of linking.

- **Windows Terminal** - the settings are copied rather than linked, the terminal rewrites its config and some stuff tends to diverge between computers, so the repo only keeps the most general settings.

- **PowerToys** - only the keyboard manager mappings are mounted, everything else goes through its own backup system.

- **Vimium** - it does not support any automated backup mechanic, so the settings have to be imported manually.

- **Ghostty** - see [configs/ghostty/README.md](configs/ghostty/README.md) for disabling the GTK input method keybindings on Linux.

- **OpenCode** - the whole `~/.config/opencode` directory is linked (on Windows too, opencode does not use `AppData`). Files opencode writes there at runtime (plugin dependencies, `service.json`, notifier state) are ignored by git.

- **Telegram** - `mount` writes `configs/telegram/gruvbox.tdesktop-theme` and `configs/telegram/bg.png` directly into Telegram Desktop's `tdata` storage for night mode (Linux, macOS and Windows, including Scoop portable). Telegram must be closed when applying or reverting so changes are not overwritten.

- **Windows tray apps** - everything started on login is listed under `tweaks.autoload` and installed by the manifest. MSI Afterburner, RivaTuner and Google Drive come from winget, AutoHideMouseCursor and PureText are unpacked into `C:\Program Files` (one UAC prompt each). Some of these apps can also add themselves to startup from their own settings, so leave that option off to avoid starting them twice.
