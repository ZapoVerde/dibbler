/**
 * @file plugins/pc-door/src/tools.ts
 * @stamp 2026-12-02
 * @architectural-role IO Wrapper — one tool per door verb, with the door's bounds stated in the schema
 * @description
 * Nine tools, one per verb, so the model chooses a *verb* rather than composing an HTTP request. The
 * schema repeats the door's own bounds (a root key, a relative path, an optional tail limit) because
 * a tool description is the model's only contract: a model that does not know `path` is relative to
 * a named root will pass an absolute path, be refused, and retry — which is how a permission prompt
 * becomes a loop.
 *
 * `describe` is deliberately a tool as well: it is how the model learns which roots exist and which
 * verbs its grant covers, without a human pasting the answer into the chat.
 *
 * @api-declaration
 * createDoorTools(client) — the RegisteredTool list
 * @contract
 *   assertions:
 *     purity:          impure (constructs tools that call the door)
 *     state_ownership: []
 *     external_io:     []
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import type { DoorClient } from './client.js';

const pathParams = {
  type: 'object',
  properties: {
    root: {
      type: 'string',
      description: 'The granted root to resolve against, as listed by pc_door_describe (for example "docs" or "pictures").',
    },
    path: {
      type: 'string',
      description:
        'Path relative to that root. Defaults to the root itself. Absolute paths and ".." are refused by the door.',
    },
  },
  required: ['root'],
} as const;

const noParams = { type: 'object', properties: {}, required: [] } as const;

export function createDoorTools(client: DoorClient): RegisteredTool[] {
  const tool = (
    name: string,
    description: string,
    parameters: Record<string, unknown>,
    run: (args: Record<string, unknown>) => Promise<unknown>,
  ): RegisteredTool => ({
    definition: { name, description, parameters },
    handler: async (args) => run((args ?? {}) as Record<string, unknown>),
  });

  return [
    tool(
      'pc_door_describe',
      'List the closed verb set and the roots this agent may read from, with the grant currently covering it. Call this first when unsure what the PC door allows.',
      noParams,
      async () => client.describe(),
    ),
    tool(
      'pc_door_meta',
      'Stat one path on the PC: size, modification time, whether it is a directory, and its entry count. Use for "when was this last changed" and "does this exist".',
      pathParams as unknown as Record<string, unknown>,
      (args) => client.call('meta', args),
    ),
    tool(
      'pc_door_list',
      'List one directory on the PC: names, sizes and modification times, capped at 500 entries. Returns no file contents.',
      pathParams as unknown as Record<string, unknown>,
      (args) => client.call('list', args),
    ),
    tool(
      'pc_door_hash',
      'Streaming SHA-256 of one file on the PC, for comparing a copy against the original without transferring it.',
      pathParams as unknown as Record<string, unknown>,
      (args) => client.call('hash', args),
    ),
    tool(
      'pc_door_log_tail',
      'Read the last 64 KiB of one named text file on the PC, for a bounded look at a log. No globs and no shell.',
      pathParams as unknown as Record<string, unknown>,
      (args) => client.call('log', args),
    ),
    tool(
      'pc_door_backup_status',
      'The backup contract for every job: last result, snapshot, bytes, file count and the age of the newest run. Reports age, never intention — a stale timestamp is the signal that something stopped.',
      noParams,
      async () => client.call('backup_status', {}),
    ),
    tool(
      'pc_door_task_status',
      'The mover\'s last overall run, with its age. Use it to answer "did the nightly backup actually run".',
      noParams,
      async () => client.call('task', {}),
    ),
    tool(
      'pc_door_disk',
      'The roots the PC door can read, so a caller can tell which trees are in scope before asking about one.',
      noParams,
      async () => client.call('disk', {}),
    ),
    tool(
      'pc_door_containers',
      'List every container with its image, state and compose project. Read-only.',
      noParams,
      async () => client.call('container_list', {}),
    ),
    tool(
      'pc_door_container_inspect',
      'One declared container\'s state, health, restart count and restart policy. Only names the door declares can be asked about.',
      {
        type: 'object',
        properties: { name: { type: 'string', description: 'Container name, as listed by pc_door_containers.' } },
        required: ['name'],
      },
      (args) => client.call('container_inspect', args),
    ),
    tool(
      'pc_door_container_logs',
      'Bounded tail of one declared container\'s logs (max 500 lines). Use it to find out why something is unhealthy before restarting it.',
      {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Container name.' },
          lines: { type: 'number', description: 'How many lines from the end. Default 100, capped at 500.' },
        },
        required: ['name'],
      },
      (args) => client.call('container_logs', args),
    ),
    tool(
      'pc_door_container_stats',
      'Memory use against its limit for one declared container.',
      {
        type: 'object',
        properties: { name: { type: 'string', description: 'Container name.' } },
        required: ['name'],
      },
      (args) => client.call('container_stats', args),
    ),
    tool(
      'pc_door_container_restart',
      'Restart one declared container. This changes a running service; read its logs first unless you already know why.',
      {
        type: 'object',
        properties: { name: { type: 'string', description: 'Container name from the door\'s declared set.' } },
        required: ['name'],
      },
      (args) => client.call('container_restart', args),
    ),
    tool(
      'pc_door_container_stop',
      'Stop one declared container. Unlike restart, nothing brings it back automatically.',
      {
        type: 'object',
        properties: { name: { type: 'string', description: 'Container name from the door\'s declared set.' } },
        required: ['name'],
      },
      (args) => client.call('container_stop', args),
    ),
    tool(
      'pc_door_service_status',
      'Status of units the door itself supervises. Answers "none" by design: the door does not supervise Windows services, and inventing a green light from a mounted share would be a lie.',
      noParams,
      async () => client.call('svc', {}),
    ),
  ];
}
