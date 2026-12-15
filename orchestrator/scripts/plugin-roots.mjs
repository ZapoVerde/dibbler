// The two roots a package can be installed in, and the one question every check asks about them.
//
// A host-owned package lives in `plugins/<id>`; a drop-in lives in its own repo and is reached
// through a symlink at `plugins-ext/<id>` (docs/external-plugins.md). The loader treats the two
// identically, so a check that hardcodes `plugins/` silently stops covering the packages that
// moved out — which is exactly what happened when Books and School were extracted.
//
// The same rule the loader applies at boot applies here: a checkout that is not present on this
// machine is absent, not broken. A check whose assertion is about that package's own behaviour
// should skip it and say so, rather than fail on a clone that never linked it.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Both roots in loader order: first root wins on a duplicate directory name. */
export const PLUGIN_ROOTS = [
  fileURLToPath(new URL('../../plugins', import.meta.url)),
  fileURLToPath(new URL('../../plugins-ext', import.meta.url)),
];

/**
 * The packages whose checkout is a separate repo, reached through a symlink under `plugins-ext/`.
 *
 * This list exists so a check can tell two absences apart, which it cannot do from the filesystem:
 *
 *   "books" is not installed  → its checkout was never linked here. Normal on a clone; skip aloud.
 *   "library" is not installed → nothing is called that any more. Rot; fail.
 *
 * `.gitignore` excludes `plugins-ext/*` on purpose, so a fresh clone has none of these and a plain
 * `npm run verify` must still pass. An id in neither root and not named here is the `library` case.
 *
 * Moving a package out of `plugins/` into its own repo is a deliberate act (docs/external-plugins.md),
 * and the extraction commit adds its id here — the same way it already touches the verify scripts.
 */
export const DROP_IN_IDS = ['books', 'chess-openings', 'email', 'goals', 'manga', 'postmortems', 'quotes', 'records', 'seqta', 'transit', 'us-expat-tax'];

/** True when this id names a package that lives in its own repo, whether or not it is linked here. */
export function isDropIn(id) {
  return DROP_IN_IDS.includes(id);
}

/** Where this package is installed, or null. A drop-in resolves through its symlink. */
export function packageDir(id) {
  for (const root of PLUGIN_ROOTS) {
    const dir = join(root, id);
    if (existsSync(join(dir, 'src', 'index.ts'))) return { dir, root };
  }
  return null;
}

/** True when the package's own `src/index.ts` is present in either root. */
export function isInstalled(id) {
  return packageDir(id) !== null;
}

/** A skipped assertion, printed so a green run never hides a package it did not check. */
export function skip(id, what) {
  console.log(`skip: ${what} — "${id}" is not linked here (its checkout is absent)`);
}
