/**
 * @file plugins/recipes/src/updateRecipeVersionTool.ts
 * @stamp 2026-12-02
 * @architectural-role IO Wrapper — amend a version's note and name
 * @description
 * A version is frozen: its snapshot never changes after creation, which is what makes two versions
 * comparable and a batch reproducible. A **note** is not part of that. It says why the version exists,
 * which is a thing people get wrong first and right later — "Created before versions existed" is the
 * note every backfilled version carries, and there was no way to replace it with the real reason.
 *
 * So this tool changes exactly two fields, both prose:
 *
 *   - `note` — why this version exists. The commit message, now that there are no commits.
 *   - `name` — the short handle beside the number ("Fennel").
 *
 * It deliberately cannot touch the snapshot. Editing ingredients makes a new version through
 * `update_recipe`; reaching in to change a past version's content would break the one guarantee the
 * model rests on — that a version is a record of what was actually cooked from.
 *
 * `note: null` clears it, and the empty string is normalised to null, because "no note" and "an empty
 * note" are the same thing to every reader and two representations of it would show up as a diff
 * somewhere. Setting nothing at all is an error rather than a no-op: a caller who sends `{}` has
 * made a mistake worth telling them about.
 *
 * @api-declaration
 *   createUpdateRecipeVersionTool() — returns the update_recipe_version RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it is given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';

interface UpdateVersionArgs {
  version_id: string;
  note?: string | null;
  name?: string | null;
}

function isArgs(value: unknown): value is UpdateVersionArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.version_id !== 'string' || v.version_id === '') return false;
  if (v.note !== undefined && v.note !== null && typeof v.note !== 'string') return false;
  if (v.name !== undefined && v.name !== null && typeof v.name !== 'string') return false;
  return true;
}

/** Blank means absent, for both fields: a note of "" and no note read the same, so storing both
 *  would be two ways to say nothing. */
function normalise(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

export function createUpdateRecipeVersionTool(): RegisteredTool {
  return {
    definition: {
      name: 'update_recipe_version',
      description:
        "Change a version's note (why it exists) or its name. The version's content is frozen — to change the recipe, use update_recipe, which makes a new version.",
      parameters: {
        type: 'object',
        properties: {
          version_id: { type: 'string', description: 'The version to amend, from get_recipe_versions.' },
          note: {
            type: ['string', 'null'],
            description:
              'Why this version exists. Send null (or an empty string) to clear it. Omit to leave it unchanged.',
          },
          name: {
            type: ['string', 'null'],
            description: 'The short handle beside the version number, e.g. "Fennel". Send null to clear it.',
          },
        },
        required: ['version_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isArgs(args)) {
        throw new Error('update_recipe_version requires a non-empty version_id, and note/name, if given, must be strings or null');
      }

      const note = normalise(args.note);
      const name = normalise(args.name);
      if (note === undefined && name === undefined) {
        throw new Error('update_recipe_version needs at least one of note or name to change');
      }

      const sets: string[] = [];
      const params: unknown[] = [args.version_id, ctx.userId];
      if (note !== undefined) {
        params.push(note);
        sets.push(`note = $${params.length}`);
      }
      if (name !== undefined) {
        params.push(name);
        sets.push(`name = $${params.length}`);
      }

      const rows = await ctx.db.query<{
        version_id: string;
        version_no: number;
        name: string | null;
        note: string | null;
      }>(
        `update recipe_versions v
            set ${sets.join(', ')}
           from recipes_meals rm
          where v.version_id = $1
            and rm.recipe_id = v.recipe_id
            and rm.user_id = $2
        returning v.version_id, v.version_no, v.name, v.note`,
        params,
      );

      const row = rows[0];
      if (!row) {
        return { updated: false as const, versionId: args.version_id };
      }
      return {
        updated: true as const,
        versionId: row.version_id,
        versionNo: row.version_no,
        name: row.name,
        note: row.note,
      };
    },
  };
}
