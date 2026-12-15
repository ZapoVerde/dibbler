# plugins-ext — drop-in packages

A package that lives in its own repository is checked out somewhere and **symlinked here**. The
loader scans `plugins/` and `plugins-ext/`, and it follows symlinks, so one source serves the dev
loop, the dev server and the image build.

```bash
scripts/link-dropin.sh ../chess-openings
npm run watch -- chess-openings
```

The link name is the checkout's basename unless you pass one as the second argument. It must equal
the package id when the package ships UI: `scripts/link-dropin.sh ../my-package my-id`.

That creates two links: `plugins-ext/chess-openings` for the loader, Vite and `migrate.sh`, and
`node_modules/@dibbler/orchestrator` inside the checkout so a local compile resolves the host. The
second is only needed because Node resolves a symlink to its real path; a package copied into the
tree resolves from `/app/node_modules` instead.

Why a symlink and not a copy: the repo stays the single source of truth. Why not put it in
`plugins/`: that directory is an npm workspace, so every package there must be in the root
lockfile. A drop-in has its own lockfile and is built in the image **after** the host, by the loop at
the end of the `Dockerfile`.

What still needs a rebuild: the **UI**. `frontend/src/lib/pluginViews.ts` globs
`plugins-ext/*/ui/registry.ts` at Vite build time, so a new tab needs a deploy. A server-only change
does not change the seam; it still ships by the normal rebuild, because server code is installed by
rebuild and never at runtime (`docs/modularity.md` §6).

`scripts/deploy.sh` stages this directory dereferenced into the deploy tree before migrations run.
`db/migrate.sh` scans the same two roots, so a package's `migrations/*.sql` apply under its manifest
id like any host-owned package.

The full contract — entry point, `info`, `apiVersion`, UI imports, migrations and purge — is
`docs/external-plugins.md`.
