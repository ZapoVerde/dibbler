/**
 * @file plugins/checklists/src/deleteChecklistTool.ts
 * @stamp 2026-11-04
 * @architectural-role IO Wrapper — the delete_checklist RegisteredTool
 * @description
 * Hard-deletes one checklist; item rows and completion history go with it through the schema's
 * cascade. Pausing (update_checklist active:false) is the reversible option and is deliberately
 * the one the description recommends for "stop showing this for now".
 *
 * @api-declaration
 * createDeleteChecklistTool() — returns the delete_checklist RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';

export function createDeleteChecklistTool(): RegisteredTool {
  return {
    definition: {
      name: 'delete_checklist',
      description:
        'Permanently delete a personal checklist and its items. Use update_checklist with active: false instead when the user only wants it to stop appearing for now.',
      parameters: {
        type: 'object',
        properties: {
          checklist_id: { type: 'string', description: 'The checklist to delete.' },
        },
        required: ['checklist_id'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      const checklistId = (args as { checklist_id?: unknown }).checklist_id;
      if (typeof checklistId !== 'string' || checklistId.trim() === '') {
        throw new Error('delete_checklist requires a checklist_id');
      }
      const rows = await ctx.db.query<{ checklist_id: string }>(
        `delete from checklists where checklist_id = $1 and user_id = $2 returning checklist_id`,
        [checklistId, ctx.userId],
      );
      return { deleted: rows.length > 0, checklistId };
    },
  };
}
