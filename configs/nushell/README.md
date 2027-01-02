# Nushell Config

## Environment Management (`envops`)

Environment loading and live reloading are handled by [`modules/envops.nu`](./modules/envops.nu), imported by default in [`env.nu`](./env.nu) and re-exported under `envops` from [`modules/mod.nu`](./modules/mod.nu).

### `user-env` (global, no overlay)

- Loads machine-local variables from `<repo-root>/.env` (e.g. `~/.configs/.env`) directly into `$env` on shell startup.
- Automatically reloads silently on `pre_prompt` and `pre_execution` whenever `<repo-root>/.env` changes (including edits made in another terminal or via `pc env add/remove`).
- Tracks keys it owns and their previous values so keys deleted from `<repo-root>/.env` are unset (or restored to their pre-existing value) on reload.

### `user-path` (global, no overlay)

- Loads machine-local path entries from `<repo-root>/.path` (e.g. `~/.configs/.path`) into `$env.PATH` on shell startup.
- Automatically reloads silently on `pre_prompt` and `pre_execution` whenever `<repo-root>/.path` changes (including edits made in another terminal or via `pc path add/remove`).
- Tracks paths it added so entries removed from `<repo-root>/.path` are dropped from `$env.PATH` on reload without touching pre-existing or manually added PATH entries.
- Defers syncing while a `local-env` overlay overrides `PATH`, then applies pending `.path` changes once the overlay hides.

### `local-env` (`local-env` overlay)

- Automatically mounts project `.env` files into a dedicated Nushell overlay named `local-env` (similar to `uv`/virtualenv overlays).
- **Discovery rules**:
  - Inside a git repository: walks up from `$env.PWD` to the nearest `.git` root and accumulates every `.env` file top-down, with **lower directories overriding higher ones**. Stays active when navigating subdirectories.
  - Outside a git repository: checks `$env.PWD/.env` only.
  - Always skips `<repo-root>/.env` so `user-env` is never duplicated into `local-env`.
  - Follows symlinked `.env` files.
- **Auto-reload & cleanup**:
  - Triggered on `env_change.PWD`, `pre_prompt`, and `pre_execution` (silent by default), so external edits are picked up immediately on the very next command.
  - Editing, adding, or removing any `.env` file in the active chain reloads the `local-env` overlay automatically.
  - Leaving the directory/repo hides the `local-env` overlay (`overlay hide --keep-custom --keep-env`), cleanly removing local variables and restoring shadowed ones without losing `$env.PWD`, manually set env vars, or custom commands.

### Commands

```nu
# Inspect currently mounted user-env and local-env state
envops status

# List .env files discovered for the current directory (or a given path)
envops local-env-files

# Preview parsed variables and paths without modifying $env
envops local-env
envops user-env
envops user-path
envops parse-env path/to/.env

# List active Nushell overlays (check for `local-env`)
overlay list

# Force-sync user-env / user-path or reinstall hooks (idempotent)
envops sync-user-env --force
envops sync-user-path --force
envops install-hooks
```

> **Tip**: Press `Alt+;` (or run `source $nu.env-path; source $nu.config-path`) to reload `env.nu` and `config.nu` in an already-open shell. `config.nu` preserves hooks registered in `env.nu`.
