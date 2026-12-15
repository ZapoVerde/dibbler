/**
 * @file plugins/checklists/src/listChecklistsTool.ts
 * @stamp 2026-11-04
 * @architectural-role IO Wrapper — the list_checklists RegisteredTool
 * @description
 * active_only is the daily-brief read: only checklists whose local weekday and clock currently
 * match. Without it the management view sees every checklist, paused ones included, with activeNow
 * still computed so the card can show "Active now" at a glance.
 *
 * @api-declaration
 * createListChecklistsTool() — returns the list_checklists RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { readChecklists } from './checklistRead.js';

function isListChecklistsArgs(value: unknown): value is { active_only?: boolean } {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return v.active_only === undefined || typeof v.active_only === 'boolean';
}

export function createListChecklistsTool(): RegisteredTool {
  return {
    definition: {
      name: 'list_checklists',
      description:
        'List the user\'s personal checklists. Pass active_only: true to get only the checklists currently deployed on the daily brief (matching weekday and time window); omit it to see every checklist, including paused and out-of-window ones.',
      parameters: {
        type: 'object',
        properties: {
          active_only: {
            type: 'boolean',
            description: 'Only checklists active right now (their scheduled day and time window).',
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isListChecklistsArgs(args)) {
        throw new Error('list_checklists: active_only, if given, must be a boolean');
      }
      return readChecklists(ctx.db, ctx.userId, { activeOnly: args.active_only ?? false });
    },
  };
}
