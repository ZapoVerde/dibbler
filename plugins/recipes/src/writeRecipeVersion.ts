/**
 * @file plugins/recipes/src/writeRecipeVersion.ts
 * @stamp 2026-12-01
 * @architectural-role IO Wrapper — mints a version row and points the recipe at it
 * @description
 * The one place a version is created, shared by `create_recipe`, `import_recipe`, `update_recipe`
 * and `fork_recipe`. Four callers reaching for one function is deliberate: a version is the record of
 * what a recipe is, so if any writer can change the recipe without minting one, the recipe page and
 * its history disagree — and the disagreement is invisible until someone tries to restore.
 *
 * **The version number is allocated by the database, not by the caller.** Inserting and reading back
 * the max would race: two edits landing in the same millisecond would both compute "v4" and one would
 * fail the unique constraint, turning a harmless concurrent edit into a 500. Instead the insert takes
 * `coalesce(max(version_no), 0) + 1` inside a single statement, so Postgres computes it under the row
 * lock the insert already needs. The unique constraint stays as a backstop rather than as the
 * mechanism.
 *
 * The snapshot is built by `snapshotOf` from the row that was just written, never from the caller's
 * arguments. That way a version records what the database actually holds — including defaults the
 * caller omitted — rather than what the tool thought it was writing.
 *
 * Setting `current_version_id` is the caller's decision, not this module's:
 *
 *   - `create`/`import`/`edit` → yes, this is the recipe now.
 *   - `fork` → yes, the fork starts life as its own version 1.
 *   - a version created to hold an experiment → no, current stays where it is until promoted.
 *
 * @api-declaration
 *   createVersion(db, {recipeId, authorId, snapshot, name?, note?, parentVersionId?, makeCurrent})
 *     — inserts the next version and, when `makeCurrent`, points the recipe at it; returns the row's
 *     id and number.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it is given)]
 */

import type { DbSession } from '@dibbler/orchestrator/postgres';
import type { RecipeSnapshot } from './recipeVersion.js';

export interface NewVersion {
  recipeId: string;
  authorId: string;
  snapshot: RecipeSnapshot;
  /** Opt-in human name beside the number: "Fennel". */
  name?: string | null;
  /** Why this version exists. The commit message, now that there are no commits. */
  note?: string | null;
  /** The version this was forked from, for lineage display. Null for an edit or a first version. */
  parentVersionId?: string | null;
  /** True for create/import/edit/fork — the ordinary case. False for a version minted to hold an
   *  untried change while the current one stays live. */
  makeCurrent: boolean;
}

export interface CreatedVersion {
  versionId: string;
  versionNo: number;
}

export async function createVersion(db: DbSession, input: NewVersion): Promise<CreatedVersion> {
  // One statement: the number is computed from the rows already there, under the same lock as the
  // insert. `returning` gives back what Postgres actually assigned.
  const rows = await db.query<{ version_id: string; version_no: number }>(
    `insert into recipe_versions (recipe_id, version_no, name, note, snapshot, parent_version_id, author_id)
     select $1,
            coalesce(max(version_no), 0) + 1,
            $2, $3, $4, $5, $6
       from recipe_versions
      where recipe_id = $1
     returning version_id, version_no`,
    [
      input.recipeId,
      input.name ?? null,
      input.note ?? null,
      JSON.stringify(input.snapshot),
      input.parentVersionId ?? null,
      input.authorId,
    ],
  );

  const row = rows[0];
  if (!row) {
    // `insert … select` with an aggregate always yields a row, so this is unreachable; throwing
    // rather than returning a fake id keeps a broken invariant loud.
    throw new Error(`createVersion: no row returned for recipe ${input.recipeId}`);
  }

  if (input.makeCurrent) {
    await db.query('update recipes_meals set current_version_id = $1 where recipe_id = $2', [
      row.version_id,
      input.recipeId,
    ]);
  }

  return { versionId: row.version_id, versionNo: row.version_no };
}
