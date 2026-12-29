# TODO

## Medium

- [ ] fix: Telegram installed from `am` when pinned to taskbar in kde turn into "empty file" icon after reboot. This happens because telegram mounts temporary fuse filesystem so the icon AM provides is different from the icon within the filesystem, when I pin it there's two icons, so I remove the AM icon and move the temp icon in place, but after I close the app, the icon turns into "empty file" because there's no fuse filesystem after the close. I tried KDE window rules and custom desktop entries to no avail. grill-me
- [ ] fix: When the mount script fails it does not result in failure report in bootstrap instead it silently swallows error.

- [ ] Resolve issue with ordering: `platform/bootstrap.nu` `main` (or mount `asdf` before `install-run`) so `~/.tool-versions` is mounted before `asdf` packages are installed on a fresh machine.

# YouTube sub-extensions based monolith instead of separate extensions

- [x] fix: Adjust youtube extensions, instead of three different extensions make it a single one with customizable options in one place.
- [x] feat: Add new sub extension to block shorts and playables entirely (add this in a separate settings section, with it's own icon).
- [x] feat: The settings themselves should each contain that nice icons you generated, first when you open settings it opens a popup with this toolbar of different sub extensions, then inside you can peruse all the settings related to that extension, make sure the style of the ui is uniform across all extensions.
- [x] fix: controls timeline bug where the gradient is displayed for each fragment instead of the whole timeline.
- [x] feat: implement logarithmic volume controls, this should be a separate extension, ensure controls integrate with it properly.
