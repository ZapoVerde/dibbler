# Drop-in packages

*How a package whose source lives in its own repository is loaded by Dibbler. Companion to
`docs/modularity.md`, which describes the host-owned case.*

---

## The model

A drop-in package is a normal package in a different location. It is checked out in its own repo and
linked into `plugins-ext/`:

```bash
scripts/link-dropin.sh ../chess-openings
npm run watch -- chess-openings
```

The link name defaults to the checkout's directory name. Pass a second argument when they differ —
the loader and the UI verifier key on `plugins-ext/<id>`, so a checkout whose directory differs from
its declared id can be linked under the id the app expects:

```bash
scripts/link-dropin.sh ../my-package my-id
```

Each drop-in keeps its own docs with its code, while the container/schema/deployment facts it depends
on stay host-owned. The two roots are therefore read everywhere a list of packages is read — the
loader, the UI build and verifier, `db/migrate.sh`, the deployed table-metadata check, and the core
verify scripts that used to import a package's source by its `plugins/` path.

The script creates the drop-in link and, inside the checkout, a
`node_modules/@dibbler/orchestrator` link to the host. The second exists because Node resolves a
symlink to its real path; a package copied into the tree resolves from `/app/node_modules` instead.

The loader scans two roots — `plugins/` (host-owned) and `plugins-ext/` (drop-in) — and it uses
`statSync().isDirectory()`, so a symlink is a candidate. That one detail is the whole seam: a linked
checkout and a copied directory are the same thing to the loader.

The distinction is **build ownership**, not trust:

| Root | Owner | Install | Build |
|---|---|---|---|
| `plugins/` | Dibbler | npm workspace, one root lockfile | root `npm run build` |
| `plugins-ext/` | the package's own repo | symlink or copy | its own `npm run build`, after the host |

`plugins-ext/` is `git archive`-invisible, so `scripts/deploy.sh` stages it dereferenced into the
deploy tree before migrations run. That is a mechanical copy from a single source, not a second
place to edit.

## Why not put it in `plugins/`

`package.json` declares `workspaces: ["plugins/*"]`, and `npm ci` validates the lockfile against
every workspace. A new directory there is a workspace the lockfile does not know, so the image build
fails. Making the drop-in its own non-workspace root is the cheap way out; making every host package
self-contained would be the expensive one.

## Why not a submodule

`scripts/deploy.sh` syncs with `git archive HEAD`, which omits submodule contents. The deploy tree
would receive an empty directory. The symlink plus staging has the same effect and no git machinery.

## What the seam actually changes

| # | Change | Where |
|---|---|---|
| 1 | `statSync` instead of `Dirent.isDirectory()`, so a symlink is a package | `orchestrator/src/orchestrator/pluginRoots.ts` |
| 2 | Two roots, `DIBBLER_PLUGINS_DIRS` (comma-separated); the old single-dir variable still wins when it is the only one set | `orchestrator/src/index.ts`, `bootstrap/tooling.ts`, `pluginLoader.ts` |
| 3 | Frontend globs both `ui/` roots and dedupes React, because a linked package's bare `react` import resolves from its real path | `frontend/src/lib/pluginViews.ts`, `frontend/tsconfig.json`, `frontend/vite.config.ts`, `verify-plugin-ui.mjs` |
| 4 | Migrations scan the same roots, deduped by manifest id | `db/migrate.sh` |
| 5 | Build loop for non-workspace packages | `Dockerfile` |
| 6 | Stage dereferenced before migrations | `scripts/deploy.sh` |
| 7 | `watch` resolves a package in either root | `scripts/watch.sh` |
| 8 | Core verify scripts resolve a package in either root instead of importing `plugins/<id>` by path; the ones that assert a package's own behaviour skip it when the checkout is not linked | `orchestrator/scripts/` — `verify-projection-sources.mjs`, `verify-entities.mjs`, `verify-timezone-defaults.mjs`, `verify-plugin-config.mjs`, `verify-key-registry.mjs`, `verify-plugin-manifest.mjs`, `verify-plugin-disable.mjs`, `verify-plugin-api-version.mjs`, `verify-plugin-version.mjs`, `verify-server.mjs`; `frontend/scripts/verify-field-text-size.mjs`, `verify-textarea-sheet.mjs` |

**Still needs a rebuild:** the UI. `pluginViews.ts` globs at Vite build time, so a new tab ships with
a deploy. A server entry could be changed only by rebuild too — server code is never installed at
runtime (`docs/modularity.md` §6). The seam removes the *core edits* and the *lockfile* work, not the
deploy.

## What a package must honour

Unchanged from a host-owned package:

- `info.apiVersion` must equal `HOST_PLUGIN_API_VERSION` (`'1'` today); a mismatch is refused.
- `info.id` must be unique across both roots. The loader is first-wins and logs the skipped duplicate;
  `verify-plugin-ui.mjs` fails on a duplicate that ships UI.
- `migrations/*.sql` run as the superuser after core, recorded under the manifest id, and run even
  when the package is disabled.
- Every table it creates gets a `table_ownership` row naming its id, in the same migration.
- Declare every setting, credential and table on `info`.
- `ui/` imports only `ui/`, `api/client`, `api/types`, `lib/`, `hooks/`, its own files and npm
  packages — never `components/`, `views/` or `orchestrator/`.

## Deliberately not built

These were considered for a Windows-exe distribution and dropped when the container deployment was
kept as the only target:

- **Runtime UI bundles.** Would remove the UI rebuild, at the cost of shared-React machinery and
  moving type-checking out of `npm run verify`.
- **Injected `deps.log` / `deps.http` / `deps.paths`.** Removes the `@dibbler/orchestrator` import,
  which only matters when the host is not a checkout on disk.
- **`plugin_kv` / `plugin_files`.** A generic store would let a drop-in avoid DDL; today a package
  owns its tables like any other.
- **A packed `@dibbler/plugin-sdk`.** Types are resolved from the host tree, which is present in
  dev and in the image.

Revisit the first two only if a real out-of-process or offline target appears.
