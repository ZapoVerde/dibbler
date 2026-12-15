/**
 * @file orchestrator/src/tools/coreTools.ts
 * @stamp 2026-11-08
 * @architectural-role Orchestrator — assembles the core (non-plugin) tool set
 * @description
 * Core tools live here so index.ts's composition root stays wiring-only. The image-generation tool
 * is always present because it only needs the named connection registry, and the read-only
 * entity/event tools need only the request-scoped DbSession. The agent-schema tools
 * exist ONLY when the agent identity does: with no agentDb there is no run_sql and no
 * introspection — no app-pool fallback, and the model is never offered a capability that would
 * have to error. verify-agent-sql.mjs asserts exactly this.
 *
 * run_sql also writes sql_audit, so it takes the app client as auditDb; the introspection tools are
 * read-only and take only the agent client.
 *
 * @api-declaration
 * createCoreTools({ agentDb, db, recovery, imageConnections, readImage, settings }) — core
 *   RegisteredTool[]. settings is optional and only feeds get_usage's reporting timezone.
 *
 * @contract
 *   assertions:
 *     purity:          pure (constructs tool objects; performs no IO)
 *     state_ownership: []
 *     external_io:     []
 */

import type { PostgresClient } from '../io/postgres.js';
import type { ImageConnectionStore } from '../io/imageConnections/types.js';
import type { ArtifactStore } from '../io/analysis/artifactStore.js';
import type { PythonSandboxClient } from '../io/analysis/pythonSandboxClient.js';
import type { RegisteredTool, ToolDomain } from '../orchestrator/toolRegistry.js';
import { prepareMutationCheckpoint, type RecoveryConfig } from '../io/recoveryCheckpoints.js';
import { createRunSqlTool } from './runSqlTool.js';
import { createListTablesTool } from './listTablesTool.js';
import { createDescribeTableTool } from './describeTableTool.js';
import { createGenerateImageTool } from './generateImageTool.js';
import { createReadImageTool, type ReadImageDeps } from './readImageTool.js';
import { createAnalyzeTool } from './analyzeTool.js';
import { createGetUsageTool } from './getUsageTool.js';
import type { OrchestratorSettingsStore } from '../io/orchestratorSettings.js';
import { getWorkspaceTimezone } from '../server/adminServer.js';
import { createEntityTools } from './entityTools.js';
import { createEntityWriteTools } from './entityWriteTools.js';
import { listMembersTool } from './listMembersTool.js';
import { createGetRecentMessagesTool } from './getRecentMessagesTool.js';

const HOUSEHOLD_DOMAIN: ToolDomain = {
  id: 'household',
  name: 'People',
  description: 'The people in this workspace, by the display name each member set for themself.',
};

const CONVERSATION_DOMAIN: ToolDomain = {
  id: 'conversation',
  name: 'Conversation',
  description: 'The current chat\'s stored messages.',
};

const IMAGE_DOMAIN: ToolDomain = {
  id: 'images',
  name: 'Images',
  description: 'Read a receipt, document or scene from an image, or generate an image.',
};

const ENTITY_DOMAIN: ToolDomain = {
  id: 'entities',
  name: 'Entities & Events',
  description: 'Canonical people and organisations, plus their timestamped events.',
};

const USAGE_DOMAIN: ToolDomain = {
  id: 'usage',
  name: 'Usage',
  description: 'LLM call, token and cost reports for the deployment.',
};

const ANALYSIS_DOMAIN: ToolDomain = {
  id: 'analysis',
  name: 'Database & Analysis',
  description: 'Read-only SQL over household data and sandboxed Python analysis with charts.',
};

function withDomain(tool: RegisteredTool, domain: ToolDomain): RegisteredTool {
  return tool.domain ? tool : { ...tool, domain };
}

export interface CoreToolDeps {
  /** The agent identity's client, or undefined when agent SQL is disabled/unreachable. */
  agentDb: PostgresClient | undefined;
  /** The app client, used by run_sql to audit and to drive the checkpoint protocol. */
  db: PostgresClient;
  /** Recovery budgets/timings for run_sql's pre-mutation checkpoint gate (Block D). */
  recovery: RecoveryConfig;
  /** Named image-generation connections the generate_image tool resolves against. */
  imageConnections: ImageConnectionStore;
  /** Vision pipeline dependencies for read_image (io/vision + io/chatImages). */
  readImage: ReadImageDeps;
  /** The Python sandbox client — optional so an environment without the sidecar simply does not
   *  offer analyze_data. `configured` is checked, not just presence. */
  python?: PythonSandboxClient;
  /** Where analyze_data persists output files. Required for the tool to be offered; there is no
   *  useful analyze_data without a place to put a chart. */
  artifacts?: ArtifactStore;
  /** Deployment settings, needed by get_usage only for the reporting timezone. Optional so the
   *  existing verification fixtures (which construct core tools without it) keep compiling; when
   *  absent, get_usage is still registered and its reports bucket in UTC. */
  settings?: OrchestratorSettingsStore;
}

export function createCoreTools({
  agentDb,
  db,
  recovery,
  imageConnections,
  readImage,
  python,
  artifacts,
  settings,
}: CoreToolDeps): RegisteredTool[] {
  // read_image is always available, like generate_image: it needs only the connection registry and
  // the settings store, never the agent identity. It is also the one tool that makes a receipt
  // usable on a text-only chat connection, so it must not be conditional on anything else.
  const tools: RegisteredTool[] = [
    withDomain(createGenerateImageTool(imageConnections), IMAGE_DOMAIN),
    withDomain(createReadImageTool(readImage), IMAGE_DOMAIN),
    ...createEntityTools().map((tool) => withDomain(tool, ENTITY_DOMAIN)),
    // The correction path. Same domain as the reads because it is the same concept; deliberately
    // not in the everyday set, since creating and merging entities is a fix, not a conversational
    // move (defaultToolSet.ts).
    ...createEntityWriteTools().map((tool) => withDomain(tool, ENTITY_DOMAIN)),
    // No dependency of any kind: the member picker is a names-only projection over `users`.
    withDomain(listMembersTool, HOUSEHOLD_DOMAIN),
    // Reads the current chat through the caller's scoped DbSession; no chat id is accepted as an
    // argument, so a turn cannot reach another conversation.
    withDomain(createGetRecentMessagesTool(), CONVERSATION_DOMAIN),
  ];
  // get_usage sits beside them rather than behind the agent identity: it is a read model over
  // llm_calls (io/usage.ts), not agent SQL, and it must not require the dibbler_agent role —
  // giving the agent a Postgres grant on llm_calls is exactly what this tool replaces.
  tools.push(
    withDomain(
      createGetUsageTool(
        settings ? { timezone: () => getWorkspaceTimezone(settings) } : {},
      ),
      USAGE_DOMAIN,
    ),
  );
  if (!agentDb) return tools;
  const core: RegisteredTool[] = [
    ...tools,
    withDomain(
      createRunSqlTool({
        agentDb,
        auditDb: db,
        prepareCheckpoint: (sqlAuditId, userId) => prepareMutationCheckpoint(db, recovery, { sqlAuditId, userId }),
      }),
      ANALYSIS_DOMAIN,
    ),
    withDomain(createListTablesTool(agentDb), ANALYSIS_DOMAIN),
    withDomain(createDescribeTableTool(agentDb), ANALYSIS_DOMAIN),
  ];
  // analyze_data needs all three: a read-only identity for the dataset, a sandbox to run the
  // program, and an artifact store for anything it produces. Offering it with any piece missing
  // would be a capability that can only fail — the same fail-closed shape as run_sql.
  if (python?.configured && artifacts) {
    core.push(withDomain(createAnalyzeTool({ agentDb, db, python, artifacts }), ANALYSIS_DOMAIN));
  }
  return core;
}
