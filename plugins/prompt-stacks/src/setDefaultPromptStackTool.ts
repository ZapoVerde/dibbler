/**
 * @file plugins/prompt-stacks/src/setDefaultPromptStackTool.ts
 * @stamp 2026-10-24
 * @architectural-role IO Wrapper — records the caller's default prompt stack for new chats
 * @description
 * The default lives on users.default_prompt_stack_id, not as a flag on prompt_stacks, because a
 * built-in is shared: flagging one would make it every user's default. The stack must be visible
 * to this caller (own or built-in), which the RLS-scoped select below proves before the users
 * write. Passing null clears the default.
 *
 * @api-declaration
 * createSetDefaultPromptStackTool() — returns the set_default_prompt_stack RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';

function isSetDefaultArgs(value: unknown): value is { stackId: string | null } {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return v.stackId === null || (typeof v.stackId === 'string' && v.stackId !== '');
}

export function createSetDefaultPromptStackTool(): RegisteredTool {
  return {
    definition: {
      name: 'set_default_prompt_stack',
      description: 'Set the prompt stack new chats should start with. Pass null to clear the default.',
      parameters: {
        type: 'object',
        properties: {
          stackId: { type: ['string', 'null'], description: 'A visible stack id, or null to clear.' },
        },
        required: ['stackId'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isSetDefaultArgs(args)) {
        throw new Error('set_default_prompt_stack requires stackId: string | null');
      }

      if (args.stackId) {
        const [stack] = await ctx.db.query<{ stack_id: string }>(
          'select stack_id from prompt_stacks where stack_id = $1',
          [args.stackId],
        );
        if (!stack) return { found: false, stackId: args.stackId };
      }

      await ctx.db.query('update users set default_prompt_stack_id = $2 where user_id = $1', [
        ctx.userId,
        args.stackId,
      ]);
      return { found: true, stackId: args.stackId };
    },
  };
}
