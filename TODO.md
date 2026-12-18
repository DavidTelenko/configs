# TODO

- [ ] fix: When the mount script fails it does not result in failure report in bootstrap instead it silently swallows error.
- [ ] fix: Build script for chrome is not portable for win32 platform.
- [ ] fix: Telegram installed from `am` when pinned to taskbar in kde turn into "empty file" icon after reboot. This happens because telegram mounts temporary fuse filesystem so the icon AM provides is different from the icon within the filesystem, when I pin it there's two icons, so I remove the AM icon and move the temp icon in place, but after I close the app, the icon turns into "empty file" because there's no fuse filesystem after the close. I tried KDE window rules and custom desktop entries to no awail. grill-me
- [ ] feat: Rework `youtube-progress-bar` extension. Now it should be `youtube-inline-controls`, remove all controls from the video overlay in minimized view (but leave them in fullscreen). Put them below the video below the thin progress bar. Make the progress bar hoverable (the same as it is in base youtube), and ensure that if the sponsor block extension is installed it shows shows all the highlights and video sections.

- [ ] Resolve issue with ordering: `platform/bootstrap.nu` `main` (or mount `asdf` before `install-run`) so `~/.tool-versions` is mounted before `asdf` packages are installed on a fresh machine.
