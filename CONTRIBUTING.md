# Contributing

Dibbler is AGPL-3.0-only. Before you open a pull request, read the two paragraphs below — they
exist to keep the project's licensing simple, not to put you off.

## The contribution grant

By submitting a pull request, patch, or any other change, you agree that:

1. You have the right to submit it — it is your own work, or you have permission from whoever owns
   it.
2. You license it to the project under **AGPL-3.0-only**, the same licence the project uses, and you
   do **not** attach different terms to your contribution.
3. You grant the project maintainer a perpetual, worldwide, non-exclusive, royalty-free,
   irrevocable licence to use, reproduce, modify, and **relicense** your contribution under any
   licence, including licences that are not AGPL.

Point 3 is the one worth understanding. It is what lets the project change its licence in the
future — for example if a permissive licence is wanted later, or if AGPL ever proves to be the wrong
choice. Without it, changing the licence would require tracking down and getting permission from
every person who ever contributed. It does not take any rights away from you: your contribution
stays AGPL to everyone who receives it under the project.

If that is not acceptable to you, that is a legitimate position — please open an issue describing
the change instead of a pull request, and it can still be discussed.

## Practical expectations

- **There is no unit-test framework.** Verification is script-based: `npm run verify` runs every
  `scripts/verify-*.mjs` fixture in the workspace. A change without a fixture that would have caught
  the bug is usually not ready. `docs/verification.md` explains the reasoning.
- **`npm run verify` must pass.** It does not currently ship green if an uncommitted package is
  half-built in your tree; run it before and after your change.
- **Modules carry a preamble** — a `@file`, `@architectural-role` and `@description` block.
  `docs/conventions.md` is the format, and a verify script enforces it.
- **Migrations are append-only.** Do not edit a migration that has already been applied; add a new
  one. `db/migrations/README.md` has the numbering rules and the reasons.
- **A change to the schema needs a regenerated `db/schema.sql`** in the same commit, or the deploy
  refuses to proceed.

## Where to start

- `docs/principles.md` — design intent. Read this first; a patch that contradicts it will need a
  conversation before it can land.
- `docs/development.md` — the local loop and the plugin scaffold.
- `docs/external-plugins.md` — writing a package in its own repository, which is how most of the
  larger capabilities are structured.

## Security

Do not open a public issue for a vulnerability. `SECURITY.md` explains the private advisory flow.
