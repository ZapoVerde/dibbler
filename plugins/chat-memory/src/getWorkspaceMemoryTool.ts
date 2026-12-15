/**
 * @file plugins/chat-memory/src/getWorkspaceMemoryTool.ts
 * @stamp 2026-07-28
 * @architectural-role IO Wrapper — lists the workspace's cross-chat "worth keeping" memory
 * @description
 * workspace_memory (db/migrations/0039_workspace_memory.sql) is small, household-scale data — full
 * content returned directly, same reasoning as get_prompt_presets, no pagination needed.
 *
 * @api-declaration
 * createGetWorkspaceMemoryTool() — returns the get_workspace_memory RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session)
 *     state_ownership: []
 *     external_io:     [Postgres (via the DbSession it's given)]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';

interface MemoryRow {
  memory_id: string;
  content: string;
  source: 'inferred' | 'user';
  updated_at: string;
}

export function createGetWorkspaceMemoryTool(): RegisteredTool {
  return {
    definition: {
      name: 'get_workspace_memory',
      description:
        "Lists everything remembered about this workspace beyond any single conversation — standing preferences, " +
        'corrections, durable facts. Always available as context for any conversation.',
      parameters: { type: 'object', properties: {}, additionalProperties: false },
    },
    handler: async (_args, ctx) => {
      const rows = await ctx.db.query<MemoryRow>(
        'select memory_id, content, source, updated_at from workspace_memory where user_id = $1 order by updated_at desc',
        [ctx.userId],
      );
      return rows.map((r) => ({ memoryId: r.memory_id, content: r.content, source: r.source, updatedAt: r.updated_at }));
    },
  };
}
