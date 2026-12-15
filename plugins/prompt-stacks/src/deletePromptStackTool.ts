/**
 * @file plugins/prompt-stacks/src/deletePromptStackTool.ts
 * @stamp 2026-10-24
 * @architectural-role IO Wrapper — deletes one of the caller's prompt stacks
 * @description
 * A real delete; slots cascade. Chats that selected this stack and a user whose default pointed at
 * it fall back to null via on delete set null, so deleting a configuration row never breaks a chat.
 * Built-ins are owned by the system user, so this tool can never reach one.
 *
 * @api-declaration
 * createDeletePromptStackTool() — returns the delete_prompt_stack RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';

function isDeleteArgs(value: unknown): value is { stackId: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as Record<string, unknown>).stackId === 'string' &&
    (value as Record<string, unknown>).stackId !== ''
  );
}

export function createDeletePromptStackTool(): RegisteredTool {
  return {
    definition: {
      name: 'delete_prompt_stack',
      description: 'Delete one of your prompt stacks by id. Built-in stacks cannot be deleted.',
      parameters: {
        type: 'object',
        properties: { stackId: { type: 'string' } },
        required: ['stackId'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isDeleteArgs(args)) {
        throw new Error('delete_prompt_stack requires a stackId: string argument');
      }
      const rows = await ctx.db.query<{ stack_id: string }>(
        'delete from prompt_stacks where stack_id = $1 and user_id = $2 returning stack_id',
        [args.stackId, ctx.userId],
      );
      return { deleted: rows.length > 0 };
    },
  };
}
