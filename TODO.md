# TODO

## Medium

- [ ] fix: Telegram installed from `am` when pinned to taskbar in kde turn into "empty file" icon after reboot. This happens because telegram mounts temporary fuse filesystem so the icon AM provides is different from the icon within the filesystem, when I pin it there's two icons, so I remove the AM icon and move the temp icon in place, but after I close the app, the icon turns into "empty file" because there's no fuse filesystem after the close. I tried KDE window rules and custom desktop entries to no avail. grill-me
- [ ] fix: When the mount script fails it does not result in failure report in bootstrap instead it silently swallows error.

- [ ] fix?: Resolve issue with ordering: `platform/bootstrap.nu` `main` (or mount `asdf` before `install-run`) so `~/.tool-versions` is mounted before `asdf` packages are installed on a fresh machine.
- [ ] fix: In foot and ghostty terminal emulator tmux status line displays text underlined (this is probably related to recent focused/unfocused commit touching `tmux.conf`).
- [ ] feat: Implement exact one to one similar session selector as in tmux for wezterm.
