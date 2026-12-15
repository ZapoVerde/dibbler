/**
 * @file plugins/lists/src/setListSharesTool.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — owner-controlled per-member sharing for one list
 * @description
 * The write half of db/migrations/0102_list_sharing.sql. A list's owner names the individual
 * household members who may see and use it; an empty array makes it private again. There is
 * deliberately no "whole household" flag: "check all" in the UI is just every current member id,
 * so a member added later does not silently inherit access to something shared before they
 * arrived.
 *
 * Only the owner can call this. The SELECT below is owner-scoped, so a shared member asking to
 * re-share gets a clean `{updated:false}` rather than a policy error, and the UPDATE repeats the
 * owner predicate as the authoritative check (RLS enforces the same thing if this code ever
 * drifts). Member ids are validated against `users` and the owner is filtered out — sharing with
 * yourself is a no-op, not a row to store.
 *
 * @api-declaration
 * createSetListSharesTool() — returns the set_list_shares RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';

const SYSTEM_USER_ID = '00000000-0000-0000-0000-000000000000';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface SetListSharesArgs {
  list_id?: string;
  list_name?: string;
  member_ids: string[];
}

function isSetListSharesArgs(value: unknown): value is SetListSharesArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.list_id !== undefined && (typeof v.list_id !== 'string' || !UUID_PATTERN.test(v.list_id))) return false;
  if (v.list_name !== undefined && (typeof v.list_name !== 'string' || v.list_name === '')) return false;
  if (!v.list_id && !v.list_name) return false;
  if (v.list_id && v.list_name) return false;
  if (!Array.isArray(v.member_ids) || !v.member_ids.every((id) => typeof id === 'string' && UUID_PATTERN.test(id))) {
    return false;
  }
  return true;
}

export function createSetListSharesTool(): RegisteredTool {
  return {
    definition: {
      name: 'set_list_shares',
      description:
        'Set exactly which household members a list is shared with. Only the list owner can do this. Pass an empty member_ids array to make the list private again. Call list_members first to get member ids, and get_lists for the list_id.',
      parameters: {
        type: 'object',
        properties: {
          list_id: { type: 'string', description: 'The list to share (preferred; from get_lists).' },
          list_name: { type: 'string', description: 'The list to share, when its id is not known. Only an owned list matches.' },
          member_ids: {
            type: 'array',
            items: { type: 'string' },
            description: 'The deployment members who should have access. Empty means private.',
          },
        },
        required: ['member_ids'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isSetListSharesArgs(args)) {
        throw new Error(
          'set_list_shares requires exactly one of list_id/list_name and a member_ids: string[] of UUIDs',
        );
      }

      const [list] = args.list_id
        ? await ctx.db.query<{ list_id: string; name: string }>(
            `select list_id, name from lists where list_id = $1 and user_id = $2`,
            [args.list_id, ctx.userId],
          )
        : await ctx.db.query<{ list_id: string; name: string }>(
            `select list_id, name from lists
              where user_id = $2 and lower(name) = lower($1)
              order by created_at
              limit 1`,
            [args.list_name, ctx.userId],
          );

      if (!list) {
        return {
          updated: false,
          reason: args.list_id
            ? 'no list with that id is owned by the caller'
            : `no list named "${args.list_name}" is owned by the caller`,
        };
      }

      const requested = [...new Set(args.member_ids)].filter(
        (id) => id !== ctx.userId && id !== SYSTEM_USER_ID,
      );

      let names: string[] = [];
      if (requested.length > 0) {
        const members = await ctx.db.query<{ user_id: string; name: string }>(
          `select user_id, name from users
            where user_id = any($1::uuid[])
              and user_id <> $2
              and user_id <> $3
            order by lower(name), name`,
          [requested, ctx.userId, SYSTEM_USER_ID],
        );
        const found = new Set(members.map((m) => m.user_id));
        const missing = requested.filter((id) => !found.has(id));
        if (missing.length > 0) {
          return { updated: false, reason: `unknown household member id(s): ${missing.join(', ')}` };
        }
        names = members.map((m) => m.name);
      }

      const [row] = await ctx.db.query<{ shared_with: string[] }>(
        `update lists set shared_with = $2::uuid[]
          where list_id = $1 and user_id = $3
          returning shared_with`,
        [list.list_id, requested, ctx.userId],
      );
      if (!row) {
        return { updated: false, reason: 'only the owner can change who a list is shared with' };
      }

      return {
        updated: true,
        listId: list.list_id,
        name: list.name,
        sharedWith: row.shared_with,
        sharedWithNames: names,
      };
    },
  };
}
