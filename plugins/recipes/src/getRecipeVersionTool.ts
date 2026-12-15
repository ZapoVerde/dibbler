/**
 * @file plugins/recipes/src/getRecipeVersionTool.ts
 * @stamp 2026-12-01
 * @architectural-role IO Wrapper — one version's full snapshot, plus the one it was forked from
 * @description
 * The read behind "compare this version with the one before it", so it returns **two** snapshots
 * when a parent exists: the version asked for, and its parent. That pairing is deliberate — the diff
 * a person wants is against the thing this version came from, and a tool that returned one snapshot
 * would force the view to make a second call, guess which one to compare, and get it wrong for a
 * version whose parent is not simply the previous number (a fork off v2 while v4 is current).
 *
 * Ingredient lines are already text in the snapshot (see `snapshotOf`), so nothing is normalised
 * here and the view receives exactly what was written.
 *
 * `isCurrent` and the recipe's name come along so a view can render "Viewing Fennel · Orange Bitters
 * is current" in one round trip.
 *
 * @api-declaration
 *   createGetRecipeVersionTool() — returns the get_recipe_version RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it is given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import type { RecipeSnapshot } from './recipeVersion.js';

function isArgs(value: unknown): value is { version_id: string } {
  const v = value as Record<string, unknown>;
  return typeof value === 'object' && value !== null && typeof v.version_id === 'string' && v.version_id !== '';
}

interface VersionRow {
  version_id: string;
  version_no: number;
  name: string | null;
  note: string | null;
  snapshot: RecipeSnapshot;
  created_on: string;
  parent_version_id: string | null;
}

export function createGetRecipeVersionTool(): RegisteredTool {
  return {
    definition: {
      name: 'get_recipe_version',
      description:
        "Read one recipe version's full content (ingredient lines, instructions, tags, times). Also returns the version it was forked from, when there is one, so the two can be compared without a second call.",
      parameters: {
        type: 'object',
        properties: {
          version_id: { type: 'string', description: 'The version to read, from get_recipe_versions.' },
        },
        required: ['version_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isArgs(args)) {
        throw new Error('get_recipe_version requires a non-empty version_id: string');
      }

      const rows = await ctx.db.query<
        VersionRow & {
          recipe_id: string;
          meal_name: string;
          is_current: boolean;
          author_name: string;
          batch_count: number;
        }
      >(
        `select v.version_id, v.version_no, v.name, v.note, v.snapshot,
                to_char(v.created_at, 'YYYY-MM-DD') as created_on,
                v.parent_version_id,
                v.recipe_id, rm.meal_name,
                (rm.current_version_id = v.version_id) as is_current,
                author.name as author_name,
                (select count(*)::int from recipe_batches b where b.version_id = v.version_id) as batch_count
           from recipe_versions v
           join recipes_meals rm on rm.recipe_id = v.recipe_id
           join users author on author.user_id = v.author_id
          where v.version_id = $1 and rm.user_id = $2
          limit 1`,
        [args.version_id, ctx.userId],
      );

      const v = rows[0];
      if (!v) {
        return { found: false as const, versionId: args.version_id };
      }

      // What is current, so the banner can name it: "Viewing v3 · Fennel — v2 · Star anise is current"
      // is a sentence; "the current version is unchanged" makes the reader go and find it.
      const current = await ctx.db.query<{ version_no: number; name: string | null }>(
        `select cv.version_no, cv.name
           from recipes_meals rm
           join recipe_versions cv on cv.version_id = rm.current_version_id
          where rm.recipe_id = $1`,
        [v.recipe_id],
      );

      const parents = v.parent_version_id
        ? await ctx.db.query<VersionRow>(
            `select version_id, version_no, name, note, snapshot,
                    to_char(created_at, 'YYYY-MM-DD') as created_on, parent_version_id
               from recipe_versions where version_id = $1`,
            [v.parent_version_id],
          )
        : [];

      return {
        found: true as const,
        versionId: v.version_id,
        versionNo: v.version_no,
        name: v.name,
        note: v.note,
        createdAt: v.created_on,
        authorName: v.author_name,
        isCurrent: v.is_current,
        batchCount: v.batch_count,
        recipeId: v.recipe_id,
        mealName: v.meal_name,
        snapshot: v.snapshot,
        /** The version the recipe actually is, so a view can name it rather than say "unchanged". */
        currentVersionNo: current[0]?.version_no ?? null,
        currentVersionName: current[0]?.name ?? null,
        // The version this was forked from, fully, so a diff needs no second call. Null for a first
        // version or one made by editing rather than forking.
        parent: parents[0]
          ? {
              versionId: parents[0].version_id,
              versionNo: parents[0].version_no,
              name: parents[0].name,
              note: parents[0].note,
              createdAt: parents[0].created_on,
              snapshot: parents[0].snapshot,
            }
          : null,
      };
    },
  };
}
