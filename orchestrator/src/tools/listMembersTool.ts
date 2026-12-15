/**
 * @file orchestrator/src/tools/listMembersTool.ts
 * @stamp 2026-11-08
 * @architectural-role IO Wrapper — the workspace member picker's names-only read
 * @description
 * Sharing a list needs a list of people to choose from, and every member needs it, not just an
 * admin. The `users` table is the root of the RLS graph and is deliberately exempt from a
 * user_scoped policy, but it also carries `email` (the verified Cloudflare Access identity) and
 * the admin/private-section flags. Returning the whole row to a picker would turn "who is in my
 * household" into a directory leak, so this tool projects only the two values a picker needs:
 * `user_id` and the display name the member set for themself.
 *
 * Never emails, never flags. The synthetic `system` user is excluded because it never
 * authenticates and cannot be shared with.
 *
 * @api-declaration
 * listMembersTool — the list_members RegisteredTool; returns [{userId, name}], name-ordered
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the session it's given)
 *     state_ownership: []
 *     external_io:     [Postgres, via the DbSession passed in]
 */

import type { RegisteredTool } from '../orchestrator/toolRegistry.js';

const SYSTEM_USER_ID = '00000000-0000-0000-0000-000000000000';

export const listMembersTool: RegisteredTool = {
  definition: {
    name: 'list_members',
    description:
      'List the workspace members (user_id and the display name each person chose) so a list can be shared with specific people. Names only — never email addresses.',
    parameters: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  handler: async (_args, ctx) => {
    const rows = await ctx.db.query<{ user_id: string; name: string }>(
      `select user_id, name
         from users
        where user_id <> $1
        order by lower(name), name`,
      [SYSTEM_USER_ID],
    );
    return rows.map((row) => ({ userId: row.user_id, name: row.name }));
  },
};
