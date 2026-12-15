/**
 * @file plugins/prompt-stacks/src/updatePromptStackTool.ts
 * @stamp 2026-10-24
 * @architectural-role IO Wrapper — renames and/or replaces a prompt stack's ordered slots
 * @description
 * Whole-array replacement when slots are supplied (delete-then-reinsert), matching the shape a
 * prompt-stack editor actually produces: order, count, and content can all change in one save. A
 * built-in is unreachable without a special case: update_own RLS only matches the caller's own
 * rows, so editing one simply returns found:false.
 *
 * @api-declaration
 * createUpdatePromptStackTool() — returns the update_prompt_stack RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { isSlotInputArray, slotInputToInsertParams, slotRowToWire, type SlotInput, type SlotRow } from './slotRows.js';

interface StackRow {
  stack_id: string;
  name: string;
  is_builtin: boolean;
  updated_at: string;
}

function isUpdateArgs(value: unknown): value is { stackId: string; name?: string; slots?: SlotInput[] } {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.stackId !== 'string' || v.stackId === '') return false;
  if (v.name !== undefined && (typeof v.name !== 'string' || v.name.trim() === '')) return false;
  if (v.slots !== undefined && (!isSlotInputArray(v.slots) || v.slots.length === 0)) return false;
  return true;
}

export function createUpdatePromptStackTool(): RegisteredTool {
  return {
    definition: {
      name: 'update_prompt_stack',
      description: "Rename a prompt stack and/or replace its ordered slots. Only provided fields change; slots, when provided, replace the whole list.",
      parameters: {
        type: 'object',
        properties: {
          stackId: { type: 'string' },
          name: { type: 'string' },
          slots: {
            type: 'array',
            description: 'If provided, replaces the entire ordered slot list.',
            items: {
              type: 'object',
              properties: {
                slotType: { type: 'string', enum: ['marker', 'custom'] },
                markerKey: {
                  type: 'string',
                  enum: ['date', 'system', 'workspace_memory', 'chat_memory', 'recent_history'],
                },
                enabled: { type: 'boolean' },
                label: { type: ['string', 'null'] },
                tagEnabled: { type: 'boolean' },
                groupName: { type: ['string', 'null'] },
                customContent: { type: 'string' },
              },
              required: ['slotType'],
              additionalProperties: false,
            },
          },
        },
        required: ['stackId'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isUpdateArgs(args)) {
        throw new Error('update_prompt_stack requires stackId and optional name / non-empty valid slots array');
      }

      const sets: string[] = ['updated_at = now()'];
      const params: unknown[] = [args.stackId, ctx.userId];
      if (args.name !== undefined) {
        params.push(args.name.trim());
        sets.push(`name = $${params.length}`);
      }

      const [stack] = await ctx.db.query<StackRow>(
        `update prompt_stacks set ${sets.join(', ')} where stack_id = $1 and user_id = $2
         returning stack_id, name, is_builtin, updated_at`,
        params,
      );
      if (!stack) return { found: false, stackId: args.stackId };

      let slots: SlotRow[];
      if (args.slots !== undefined) {
        await ctx.db.query('delete from prompt_stack_slots where stack_id = $1', [args.stackId]);
        slots = [];
        for (const [position, slot] of args.slots.entries()) {
          const [row] = await ctx.db.query<SlotRow>(
            `insert into prompt_stack_slots
               (stack_id, position, slot_type, marker_key, enabled, label, tag_enabled, group_name, custom_content)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
             returning slot_id, position, slot_type, marker_key, enabled, label, tag_enabled, group_name, custom_content`,
            slotInputToInsertParams(slot, args.stackId, position),
          );
          slots.push(row!);
        }
      } else {
        slots = await ctx.db.query<SlotRow>(
          `select slot_id, position, slot_type, marker_key, enabled, label, tag_enabled, group_name, custom_content
           from prompt_stack_slots where stack_id = $1 order by position`,
          [args.stackId],
        );
      }

      return {
        found: true,
        stackId: stack.stack_id,
        name: stack.name,
        isBuiltin: stack.is_builtin,
        slots: slots.map(slotRowToWire),
        updatedAt: stack.updated_at,
      };
    },
  };
}
