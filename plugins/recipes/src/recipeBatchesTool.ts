/**
 * @file plugins/recipes/src/recipeBatchesTool.ts
 * @stamp 2026-12-01
 * @architectural-role IO Wrapper — list, log and delete the makings of a recipe's versions
 * @description
 * A batch is one making of one version: "made the fennel bitters on the 30th, 14 days macerating,
 * cleaner, needs more orange peel". Three tools in one file because they are one subject and each is
 * a few lines — splitting them would be three files that only make sense read together.
 *
 * **Batches are why a recipe page can say "made 3×".** The meal plan records intentions, so nothing
 * before this knew whether a planned meal was actually cooked. The two counts are deliberately not
 * reconciled: a recipe planned six times and made three is a fact about the deployment, and collapsing
 * them (auto-creating a batch when a plan entry passes, say) would invent makings nobody recorded.
 *
 * `plan_entry_id` is optional and unvalidated beyond the foreign key: bitters is never planned, and a
 * curry may be cooked without anyone marking the plan. When it is supplied the view can show which
 * planned meal this was; when it is not, nothing is inferred.
 *
 * A batch belongs to a version, not to the recipe, because which version you made is the interesting
 * part — that is what makes "fennel went down better than star anise" a question the data can answer.
 * Whether that version is current is irrelevant: the whole fennel experiment is making batches from a
 * version nobody has promoted yet.
 *
 * @api-declaration
 *   createListRecipeBatchesTool() — the batches for one version, newest first
 *   createAddRecipeBatchTool() — record one making
 *   createDeleteRecipeBatchTool() — remove a batch recorded in error
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it is given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function createListRecipeBatchesTool(): RegisteredTool {
  return {
    definition: {
      name: 'list_recipe_batches',
      description:
        'List the times one recipe version was actually made, newest first, with each batch\'s date and note. These are makings, not plans: use get_meal_plan for what was planned.',
      parameters: {
        type: 'object',
        properties: {
          version_id: { type: 'string', description: 'The version whose makings to list, from get_recipe_versions.' },
        },
        required: ['version_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      const a = args as Record<string, unknown>;
      if (typeof a.version_id !== 'string' || a.version_id === '') {
        throw new Error('list_recipe_batches requires a non-empty version_id: string');
      }
      const rows = await ctx.db.query<{
        batch_id: string;
        made_on: string;
        note: string | null;
        author_name: string;
        created_on: string;
      }>(
        `select b.batch_id, to_char(b.made_on, 'YYYY-MM-DD') as made_on, b.note,
                author.name as author_name,
                to_char(b.created_at, 'YYYY-MM-DD') as created_on
           from recipe_batches b
           join recipe_versions v on v.version_id = b.version_id
           join recipes_meals rm on rm.recipe_id = v.recipe_id
           join users author on author.user_id = b.created_by
          where b.version_id = $1 and rm.user_id = $2
          order by b.made_on desc, b.created_at desc`,
        [a.version_id, ctx.userId],
      );
      return rows.map((r) => ({
        batchId: r.batch_id,
        madeOn: r.made_on,
        note: r.note,
        authorName: r.author_name,
        loggedOn: r.created_on,
      }));
    },
  };
}

export function createAddRecipeBatchTool(): RegisteredTool {
  return {
    definition: {
      name: 'add_recipe_batch',
      description:
        'Record that a recipe version was actually made, with the date and optionally how it turned out. This is the "made it" record the meal plan cannot provide; the version note is why the version exists, this note is how it went.',
      parameters: {
        type: 'object',
        properties: {
          version_id: { type: 'string', description: 'Which version was made, from get_recipe_versions.' },
          made_on: { type: 'string', description: 'The day it was made, YYYY-MM-DD. Omit for today.' },
          note: { type: 'string', description: 'How it turned out, in your own words. Optional but this is the part worth writing.' },
          plan_entry_id: {
            type: 'string',
            description: 'The planned meal this fulfilled, if it was planned. Optional — most things are made without anyone updating the plan.',
          },
        },
        required: ['version_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      const a = args as Record<string, unknown>;
      if (typeof a.version_id !== 'string' || a.version_id === '') {
        throw new Error('add_recipe_batch requires a non-empty version_id: string');
      }
      if (a.made_on !== undefined && (typeof a.made_on !== 'string' || !DATE.test(a.made_on))) {
        throw new Error('add_recipe_batch: made_on, if given, must be YYYY-MM-DD');
      }
      if (a.note !== undefined && typeof a.note !== 'string') {
        throw new Error('add_recipe_batch: note, if given, must be a string');
      }
      if (a.plan_entry_id !== undefined && (typeof a.plan_entry_id !== 'string' || a.plan_entry_id === '')) {
        throw new Error('add_recipe_batch: plan_entry_id, if given, must be a non-empty string');
      }

      const rows = await ctx.db.query<{ batch_id: string; made_on: string }>(
        `insert into recipe_batches (version_id, made_on, note, plan_entry_id, created_by)
         select v.version_id, coalesce($2::date, current_date), $3, $4, $5
           from recipe_versions v
           join recipes_meals rm on rm.recipe_id = v.recipe_id
          where v.version_id = $1 and rm.user_id = $5
         returning batch_id, to_char(made_on, 'YYYY-MM-DD') as made_on`,
        [a.version_id, (a.made_on as string | undefined) ?? null, (a.note as string | undefined) ?? null, (a.plan_entry_id as string | undefined) ?? null, ctx.userId],
      );

      const batch = rows[0];
      if (!batch) {
        return { added: false as const, reason: 'that version does not exist' };
      }
      return { added: true as const, batchId: batch.batch_id, madeOn: batch.made_on, versionId: a.version_id };
    },
  };
}

export function createDeleteRecipeBatchTool(): RegisteredTool {
  return {
    definition: {
      name: 'delete_recipe_batch',
      description: 'Remove a batch that was recorded in error. Use this for a mistake, not for "I would rather forget it".',
      parameters: {
        type: 'object',
        properties: {
          batch_id: { type: 'string', description: 'The batch to delete, from list_recipe_batches.' },
        },
        required: ['batch_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      const a = args as Record<string, unknown>;
      if (typeof a.batch_id !== 'string' || a.batch_id === '') {
        throw new Error('delete_recipe_batch requires a non-empty batch_id: string');
      }
      const rows = await ctx.db.query<{ batch_id: string }>(
        `delete from recipe_batches b
               using recipe_versions v, recipes_meals rm
               where b.batch_id = $1
                 and v.version_id = b.version_id
                 and rm.recipe_id = v.recipe_id
                 and rm.user_id = $2
             returning b.batch_id`,
        [a.batch_id, ctx.userId],
      );
      return { deleted: rows.length > 0, batchId: a.batch_id };
    },
  };
}
