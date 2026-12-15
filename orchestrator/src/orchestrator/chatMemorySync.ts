/**
 * @file orchestrator/src/orchestrator/chatMemorySync.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the chat memory sync modules
 * @description
 * The split moved the implementation into ./chatMemorySync/{types,model,run,loop}.ts along its role
 * fault line: the public dependency shape, the pure window parsing, the IO wrapper that resolves
 * settings and runs a pass, and the stateful owner of the poll timer. This file only composes them
 * back into the surface bootstrap/schedulers.ts and server/chatRoutes.ts already import, so no
 * caller had to change.
 *
 * It deliberately holds no code of its own. Anything added here would re-blend the roles the split
 * separated; put new behaviour in the module that owns it and re-export the name.
 *
 * @api-declaration
 * Same names as before the split: ChatMemorySyncDeps, runChatMemorySyncTick,
 * startChatMemorySyncLoop, archiveChatMemory
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */
export type { ChatMemorySyncDeps } from './chatMemorySync/types.js';
export { runChatMemorySyncTick, archiveChatMemory } from './chatMemorySync/run.js';
export { startChatMemorySyncLoop } from './chatMemorySync/loop.js';
