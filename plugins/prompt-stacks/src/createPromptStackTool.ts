/**
 * @file plugins/prompt-stacks/src/createPromptStackTool.ts
 * @stamp 2026-10-24
 * @architectural-role IO Wrapper — creates a named prompt stack and its ordered slots
 * @description
 * One transaction (the DbSession the handler is given already is one): insert the stack header,
 * then insert each slot at its array index. Slots may be omitted, which creates an empty stack the
 * editor can fill in.
 *
 * @api-declaration
 * createCreatePromptStackTool() — returns the create_prompt_stack RegisteredTool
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

function isCreateArgs(value: unknown): value is { name: string; slots: SlotInput[] } {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.name !== 'string' || v.name.trim() === '') return false;
  if (!isSlotInputArray(v.slots) || v.slots.length === 0) return false;
  return true;
}

export function createCreatePromptStackTool(): RegisteredTool {
  return {
    definition: {
      name: 'create_prompt_stack',
      description: 'Create an ordered prompt stack. At least one slot is required.',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'A short name, e.g. "Workspace default".' },
          slots: {
            type: 'array',
            description: 'The ordered slots. Position is the array index; at least one is required.',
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
        required: ['name', 'slots'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isCreateArgs(args)) {
        throw new Error('create_prompt_stack requires name: string and at least one valid slot');
      }

      const [stack] = await ctx.db.query<StackRow>(
        'insert into prompt_stacks (user_id, name) values ($1, $2) returning stack_id, name, is_builtin, updated_at',
        [ctx.userId, args.name.trim()],
      );

      const slots: SlotRow[] = [];
      for (const [position, slot] of args.slots.entries()) {
        const [row] = await ctx.db.query<SlotRow>(
          `insert into prompt_stack_slots
             (stack_id, position, slot_type, marker_key, enabled, label, tag_enabled, group_name, custom_content)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           returning slot_id, position, slot_type, marker_key, enabled, label, tag_enabled, group_name, custom_content`,
          slotInputToInsertParams(slot, stack!.stack_id, position),
        );
        slots.push(row!);
      }

      return {
        stackId: stack!.stack_id,
        name: stack!.name,
        isBuiltin: stack!.is_builtin,
        isDefault: false,
        slots: slots.map(slotRowToWire),
        updatedAt: stack!.updated_at,
      };
    },
  };
}
