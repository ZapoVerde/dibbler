/**
 * @file plugins/prompt-stacks/src/applyPromptStackToChatTool.ts
 * @stamp 2026-10-24
 * @architectural-role IO Wrapper — selects a prompt stack for one chat
 * @description
 * The live turn resolves the stack on every request, so applying one is just recording the chat's
 * selection; there is no snapshot to write into params.system. Passing null clears the selection
 * and returns the chat to the pre-stack date + system + memory path. Both the chat and the stack
 * are RLS-scoped, so an invisible id is a not-found result, never an unauthorized write.
 *
 * @api-declaration
 * createApplyPromptStackToChatTool() — returns the apply_prompt_stack_to_chat RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';

function isApplyArgs(value: unknown): value is { chatId: string; stackId: string | null } {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.chatId !== 'string' || v.chatId === '') return false;
  return v.stackId === null || (typeof v.stackId === 'string' && v.stackId !== '');
}

export function createApplyPromptStackToChatTool(): RegisteredTool {
  return {
    definition: {
      name: 'apply_prompt_stack_to_chat',
      description: "Select the prompt stack a chat assembles its context from. Pass null to return to the default context assembly.",
      parameters: {
        type: 'object',
        properties: {
          chatId: { type: 'string' },
          stackId: { type: ['string', 'null'] },
        },
        required: ['chatId', 'stackId'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isApplyArgs(args)) {
        throw new Error('apply_prompt_stack_to_chat requires chatId: string and stackId: string | null');
      }

      if (args.stackId) {
        const [stack] = await ctx.db.query<{ stack_id: string }>(
          'select stack_id from prompt_stacks where stack_id = $1',
          [args.stackId],
        );
        if (!stack) return { applied: false, reason: 'stack not found' };
      }

      const rows = await ctx.db.query<{ chat_id: string }>(
        `update chat_sessions set prompt_stack_id = $2, updated_at = now()
         where chat_id = $1 and user_id = $3 returning chat_id`,
        [args.chatId, args.stackId, ctx.userId],
      );
      return rows.length > 0 ? { applied: true, chatId: args.chatId, stackId: args.stackId } : { applied: false, reason: 'chat not found' };
    },
  };
}
