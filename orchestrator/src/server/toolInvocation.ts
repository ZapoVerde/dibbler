/**
 * @file orchestrator/src/server/toolInvocation.ts
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — runs one registered tool for an external caller, scoped and metered
 * @description
 * One half of the OpenAPI tool surface (the spec derivation is pure and lives in openApiSpec.ts,
 * re-exported through openApiToolServer.ts). An *external* caller's own model decides when to call
 * a tool directly, bypassing runTurn entirely: the caller already decided which tool and with what
 * arguments, so there's no reasoning left for Dibbler to do — just authenticate, scope, execute,
 * per principles.md §4 same as ever. This module contains no reasoning or derivation of its own:
 * it moves a call to the handler and maps the result.
 *
 * invokeTool reuses PostgresClient.withUserScope exactly like the orchestrator loop's own tool
 * dispatch does — RLS scoping is identical regardless of which front door a call came through.
 *
 * Bypassing runTurn also bypasses the one place a call context is normally set (loop.ts's
 * runTurnInner), so invokeTool establishes its own — a tool reached this way can still make its
 * own LLM call (recipes' ingredient structuring, lists' section classification), and
 * principles.md §14's gate throws on any call that arrives without a context. kind 'system'
 * with a `tool:<name>` task id: metered like every other call, never capped, the same standalone
 * shape generateChatTitle's own call already uses.
 *
 * @api-declaration
 * invokeTool(db, tools, userId, name, args) — looks up the tool, runs it scoped to userId inside a
 *   runWithCallContext (principles.md §14), and never throws — failures (unknown tool, a thrown
 *   handler) come back as a {status, body} pair for the caller to translate into an HTTP response
 * ToolInvocationResult — that {status, body} pair
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via the injected session, runs whatever the resolved
 *                      tool's handler does)
 *     state_ownership: []
 *     external_io:     [Postgres (via the PostgresClient it's given), whatever the invoked tool's
 *                      own handler does]
 */

import { log } from '../io/logger.js';
import { runWithCallContext } from '../io/llm/callContext.js';
import { logToolCall } from '../io/toolUsageLog.js';
import type { PostgresClient } from '../io/postgres.js';
import type { ToolRegistry } from '../orchestrator/toolRegistry.js';

export interface ToolInvocationResult {
  status: number;
  body: unknown;
}

export async function invokeTool(
  db: PostgresClient,
  tools: ToolRegistry,
  userId: string,
  name: string,
  args: unknown,
): Promise<ToolInvocationResult> {
  const tool = tools.get(name);
  if (!tool) {
    return { status: 404, body: { error: `unknown tool: ${name}` } };
  }

  const startedAt = Date.now();
  try {
    const result = await db.withUserScope(userId, (session) =>
      runWithCallContext({ taskId: `tool:${name}`, kind: 'system', userId }, () =>
        tool.handler(args, { userId, db: session }),
      ),
    );
    await logToolCall(db, { userId, toolName: name, domainId: tool.domain?.id, startedAt, outcome: 'ok', error: null });
    return { status: 200, body: result ?? {} };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await logToolCall(db, { userId, toolName: name, domainId: tool.domain?.id, startedAt, outcome: 'error', error: message });
    log.error(`OpenAPI tool invocation failed for "${name}" (user ${userId})`, err);
    return { status: 500, body: { error: message } };
  }
}
