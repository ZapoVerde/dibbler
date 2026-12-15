/**
 * @file plugins/prompt-stacks/src/getPromptStacksTool.ts
 * @stamp 2026-10-24
 * @architectural-role IO Wrapper — lists the caller's prompt stacks plus the shipped built-ins
 * @description
 * No explicit user_id filter on the stack query: prompt_stacks' select_own_or_builtin RLS policy
 * already returns exactly "this caller's own rows, plus every is_builtin row". Adding a filter
 * would AND against that policy and hide the built-ins, which is the one thing this tool exists to
 * avoid.
 *
 * Slots are a second query over the returned batch (`= any(...)`), grouped back in JS — same shape
 * the chat store uses for related-row reads, and cheaper than repeating every stack column once per
 * slot with a join.
 *
 * @api-declaration
 * createGetPromptStacksTool() — returns the get_prompt_stacks RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { slotRowToWire, type SlotRow } from './slotRows.js';

interface StackRow {
  stack_id: string;
  name: string;
  is_builtin: boolean;
  updated_at: string;
}

export function createGetPromptStacksTool(): RegisteredTool {
  return {
    definition: {
      name: 'get_prompt_stacks',
      description: "List the user's own prompt stacks plus the shipped built-in stacks, each with its full ordered slot list.",
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
    handler: async (_args, ctx) => {
      const stacks = await ctx.db.query<StackRow>(
        'select stack_id, name, is_builtin, updated_at from prompt_stacks order by is_builtin desc, updated_at desc',
      );
      if (stacks.length === 0) return [];

      const stackIds = stacks.map((s) => s.stack_id);
      const slotRows = await ctx.db.query<SlotRow & { stack_id: string }>(
        `select stack_id, slot_id, position, slot_type, marker_key, enabled, label, tag_enabled, group_name, custom_content
         from prompt_stack_slots where stack_id = any($1) order by stack_id, position`,
        [stackIds],
      );

      const slotsByStack = new Map<string, SlotRow[]>();
      for (const row of slotRows) {
        const existing = slotsByStack.get(row.stack_id);
        if (existing) existing.push(row);
        else slotsByStack.set(row.stack_id, [row]);
      }

      const [user] = await ctx.db.query<{ default_prompt_stack_id: string | null }>(
        'select default_prompt_stack_id from users where user_id = $1',
        [ctx.userId],
      );
      const defaultId = user?.default_prompt_stack_id ?? null;

      return stacks.map((stack) => ({
        stackId: stack.stack_id,
        name: stack.name,
        isBuiltin: stack.is_builtin,
        isDefault: stack.stack_id === defaultId,
        slots: (slotsByStack.get(stack.stack_id) ?? []).map(slotRowToWire),
        updatedAt: stack.updated_at,
      }));
    },
  };
}
