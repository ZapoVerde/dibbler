/**
 * @file orchestrator/src/tools/runSqlTool.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the run_sql tool modules
 * @description
 * The split moved the run_sql implementation into ./runSqlTool/{model,execute,tool}.ts along its
 * role fault line: the pure statement classifier and result bounders, the IO wrapper that runs one
 * statement on the agent connection, and the orchestrator that sequences audit -> checkpoint gate
 * -> execute -> outcome. This file only composes them back into the surface tools/coreTools.ts
 * already imports, so no caller had to change.
 *
 * It deliberately holds no code of its own. Anything added here would re-blend the roles the split
 * separated; put new behaviour in the module that owns it and re-export the name.
 *
 * @api-declaration
 * Same names as before the split: PrepareCheckpointResult / RunSqlDeps and
 * createRunSqlTool({ agentDb, auditDb, prepareCheckpoint })
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */
export type { PrepareCheckpointResult, RunSqlDeps } from './runSqlTool/tool.js';
export { createRunSqlTool } from './runSqlTool/tool.js';
