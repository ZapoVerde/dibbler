/**
 * @file orchestrator/src/server/connections/test.ts
 * @stamp 2026-11-01
 * @architectural-role IO Wrapper — one real, metered connection probe
 * @description
 * The Connections page's Test button. It resolves the stored connection through the registry,
 * wraps it in the same usage gate every real call uses, and sends one tiny chat request. The
 * probe is deliberately a real provider call: listing models proves the catalog is reachable, not
 * that the credential/model combination can answer. Spend is attributable — the call context uses
 * the workspace's first user because the static admin key has no user identity of its own.
 *
 * @api-declaration testConnection(connections, id, { db, settings }) -> verdict | undefined.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres read, real provider call)
 *     state_ownership: []
 *     external_io:     [Postgres, LLM provider]
 */
import { createLlmProviderForProfile } from '../../io/llm/index.js';
import { createGatedLlmProvider } from '../../io/llm/llmGate.js';
import { breakerReset } from '../../io/llm/llmBreaker.js';
import { runWithCallContext } from '../../io/llm/callContext.js';
import type { LlmConnectionStore } from '../../io/llmConnections/types.js';
import type { OrchestratorSettingsStore } from '../../io/orchestratorSettings.js';
import type { PostgresClient } from '../../io/postgres.js';

export interface ConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  reply?: string;
  error?: string;
}

async function workspaceUserId(db: PostgresClient): Promise<string> {
  const rows = await db.withSystemScope((session) => session.query<{ user_id: string }>(
    'select user_id from users order by created_at limit 1',
  ));
  if (!rows[0]) throw new Error('no household user exists to attribute the test call to');
  return rows[0].user_id;
}

export async function testConnection(
  connections: LlmConnectionStore,
  connectionId: string,
  deps: { db: PostgresClient; settings: OrchestratorSettingsStore },
): Promise<ConnectionTestResult | undefined> {
  const connection = await connections.resolveById(connectionId);
  if (!connection) return undefined;
  const userId = await workspaceUserId(deps.db);
  // The Test button is a deliberate probe: clear any breaker opened by an earlier failure so the
  // verdict describes the provider now, not the cooldown. A failed probe reopens it normally.
  breakerReset(connection.connectionId);
  const llm = createGatedLlmProvider(createLlmProviderForProfile(connection), deps.db, deps.settings);
  const started = Date.now();
  try {
    const turn = await runWithCallContext({ taskId: 'connection-test', kind: 'system', userId }, () =>
      llm.complete(
        [{ role: 'user', content: 'Reply with exactly the word OK and nothing else.' }],
        [],
        { maxTokens: 16 },
      ));
    return {
      ok: true,
      latencyMs: Date.now() - started,
      ...(turn.message.content.trim() ? { reply: turn.message.content.trim().slice(0, 200) } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
