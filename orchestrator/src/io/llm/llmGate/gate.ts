/**
 * @file orchestrator/src/io/llm/llmGate/gate.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the one seam principles.md §14 requires every LLM call to
 * pass through, plus capacity failover
 * @description
 * Wraps a real LlmProvider and returns another one with the identical LlmProvider shape — every
 * existing caller (orchestrator/loop.ts's runTurn, io/llm/generateChatTitle.ts,
 * plugins/lists/src/classifySection.ts, and every other forced-schema helper) keeps calling
 * llm.complete() exactly as before, unaware it's gated. completeStream(), when the wrapped
 * provider offers it, goes through the same single gateCall helper rather than a second copy of
 * the context check, preflight, logging and breach reaction — a streamed turn is metered and
 * capped exactly like a blocking one, with its usage logged only after the stream has finished
 * and an error row (never a success row) written if it rejects or is aborted mid-stream.
 *
 * Every call now has up to two attempts: the primary, then an optional fallback resolved lazily
 * from Settings → Connections → Defaults (orchestrator_settings' fallback_llm_connection_id).
 * The fallback is only consulted when (a) the primary's breaker is already open, or (b) the
 * primary failed in a way providerError.ts classifies as capacity/quota/transport rather than a
 * request-shape error. A request-shape failure is surfaced, not hidden behind a second call. A
 * user abort never fails over. Each attempt writes its own llm_calls row, so a fallen-back turn
 * reads as "primary error, fallback ok" with both identities.
 *
 * A stream can only fail over before its first delta. Once text or reasoning has reached the
 * browser, retrying elsewhere would duplicate output, so the error is surfaced and the breaker
 * opens for the next turn. The fallback's own model is used (a per-request model override is
 * dropped on the second attempt) because the override names a model the fallback may not serve.
 *
 * Only kind === 'agent_routine' calls are ever refused or trip a breach reaction — a live
 * conversation or a system classification call is metered (an llm_calls row is written either
 * way) but never capped, matching send_push_notification's own per-feature-not-per-platform
 * caution: an unattended routine's budget should never be able to interrupt the workspace's own
 * chat.
 *
 * llm_calls is deliberately RLS-exempt, same category as provider_credentials/
 * orchestrator_settings (principles.md §12-13's deployment-wide shape) rather than the usual
 * user_scoped pattern (principles.md §4) — the deployment-wide cap check genuinely needs to sum
 * usage across every user, which a user_id-scoped RLS policy (force row level security) cannot do
 * even from withSystemScope (postgres.ts: an unset app.current_user_id satisfies no user_scoped
 * policy, not "all of them"). This table is never queried with a caller-supplied filter a user
 * could manipulate — only this gate reads or writes it, with userId/jobId always coming from
 * trusted server-side call context, never request content — so RLS isn't defending anything here
 * that this module doesn't already defend itself.
 *
 * Both caps are rolling 24-hour windows, and token caps are inherently soft: llmGateCaps.ts owns
 * that accounting and explains why in its own preamble.
 *
 * The split that produced this module kept the behaviour and moved the parts that were not this
 * role: the option type is ./types.ts, identityOf/jobIdOf are ./model.ts, and the three row
 * writers are ./logging.ts. gateCall stays private to this module — it is the single way in, and
 * nothing outside createGatedLlmProvider should have a second.
 *
 * @api-declaration
 * createGatedLlmProvider(base, db, settings, options?) — returns an LlmProvider wrapping base;
 *   complete() always present, completeStream() present only when base has it
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO, delegates to the wrapped LlmProvider, reads settings)
 *     state_ownership: []
 *     external_io:     [Postgres (via db.withSystemScope), whatever `base`/the fallback does]
 */

import type { PostgresClient } from '../../postgres.js';
import type { OrchestratorSettingsStore } from '../../orchestratorSettings.js';
import type { LlmCompleteOptions, LlmMessage, LlmProvider, LlmTurn, LlmUsage, ToolDefinition } from '../types.js';
import { getCallContext } from '../callContext.js';
import { preflightAgentRoutineCheck, reactToBreach } from '../llmGateCaps.js';
import {
  breakerAllows,
  breakerFailure,
  breakerKeyFor,
  breakerLastError,
  breakerReset,
  breakerSuccess,
} from '../llmBreaker.js';
import { isBreakableProviderError } from '../providerError.js';
import { identityOf } from './model.js';
import { logError, logRefused, logSuccess } from './logging.js';
import type { GatedLlmOptions } from './types.js';

/** The one gate both provider entry points run through. `run(provider, options)` is whichever
 *  base call the caller asked for; `usageOf` reads the finished call's usage for the success row,
 *  so a stream's usage is recorded only after it has actually completed. `canFallback` is false
 *  once a stream has emitted a delta. */
async function gateCall<T>(
  callName: 'complete' | 'completeStream',
  db: PostgresClient,
  settings: OrchestratorSettingsStore,
  primary: LlmProvider,
  resolveFallback: (() => Promise<LlmProvider | undefined>) | undefined,
  options: LlmCompleteOptions | undefined,
  run: (provider: LlmProvider, options: LlmCompleteOptions | undefined) => Promise<T>,
  usageOf: (value: T) => LlmUsage | undefined,
  canFallback: () => boolean,
): Promise<T> {
  const ctx = getCallContext();
  if (!ctx) {
    throw new Error(
      `llmGate: ${callName}() called with no call context set — every LLM call must run inside runWithCallContext (principles.md §14)`,
    );
  }

  if (ctx.kind === 'agent_routine') {
    try {
      await preflightAgentRoutineCheck(db, settings, ctx.taskId);
    } catch (err) {
      await logRefused(db, ctx, identityOf(primary, options?.model ?? primary.model ?? null), err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  const primaryKey = breakerKeyFor(primary);
  let primaryError: unknown;
  let primarySkipped = false;

  if (breakerAllows(primaryKey)) {
    const row = identityOf(primary, options?.model ?? primary.model ?? null);
    try {
      const value = await run(primary, options);
      breakerSuccess(primaryKey);
      await logSuccess(db, ctx, row, usageOf(value));
      if (ctx.kind === 'agent_routine') await reactToBreach(db, settings, ctx.taskId);
      return value;
    } catch (err) {
      await logError(db, ctx, row, err);
      if (!isBreakableProviderError(err)) {
        // The provider answered with a request-shape error; it is reachable, so the breaker is
        // not a capacity signal. Surface the error rather than hiding it behind a second call.
        breakerReset(primaryKey);
        throw err;
      }
      breakerFailure(primaryKey, err);
      primaryError = err;
      if (!canFallback()) throw err;
    }
  } else {
    primarySkipped = true;
  }

  const fallback = resolveFallback ? await resolveFallback().catch(() => undefined) : undefined;
  const sameConnection = Boolean(fallback && primary.connectionId && fallback.connectionId === primary.connectionId);
  const streamIncapable = callName === 'completeStream' && !fallback?.completeStream;

  if (!fallback || sameConnection || streamIncapable) {
    if (primarySkipped) {
      const last = breakerLastError(primaryKey) ?? 'recent provider failure';
      const reason = `every configured LLM provider is circuit-open (${last}) — check Settings → Connections or wait for the cooldown`;
      await logRefused(db, ctx, identityOf(primary, primary.model ?? null), reason);
      throw new Error(reason);
    }
    throw primaryError;
  }

  const fallbackKey = breakerKeyFor(fallback);
  if (!breakerAllows(fallbackKey)) {
    if (primarySkipped) {
      const reason = 'both the primary and fallback LLM connections are circuit-open — check Settings → Connections or wait for the cooldown';
      await logRefused(db, ctx, identityOf(fallback, fallback.model ?? null), reason);
      throw new Error(reason);
    }
    throw primaryError;
  }

  // The fallback uses its own configured model: a per-request override names a model the fallback
  // may not serve, and sending it there would be a request-shape error.
  const fallbackOptions = options ? { ...options, model: undefined } : undefined;
  const fallbackRow = identityOf(fallback, fallback.model ?? null);
  try {
    const value = await run(fallback, fallbackOptions);
    breakerSuccess(fallbackKey);
    await logSuccess(db, ctx, fallbackRow, usageOf(value));
    if (ctx.kind === 'agent_routine') await reactToBreach(db, settings, ctx.taskId);
    return value;
  } catch (err) {
    await logError(db, ctx, fallbackRow, err);
    if (isBreakableProviderError(err)) breakerFailure(fallbackKey, err);
    else breakerReset(fallbackKey);
    throw err;
  }
}

export function createGatedLlmProvider(
  base: LlmProvider,
  db: PostgresClient,
  settings: OrchestratorSettingsStore,
  options?: GatedLlmOptions,
): LlmProvider {
  const resolveFallback = options?.resolveFallback;
  const gated: LlmProvider = {
    name: base.name,
    supportsVision: base.supportsVision,
    model: base.model,
    connectionId: base.connectionId,
    connectionName: base.connectionName,
    listModels: base.listModels,
    async complete(messages: LlmMessage[], tools: ToolDefinition[], completeOptions?: LlmCompleteOptions): Promise<LlmTurn> {
      return gateCall(
        'complete',
        db,
        settings,
        base,
        resolveFallback,
        completeOptions,
        (provider, attemptOptions) => provider.complete(messages, tools, attemptOptions),
        (turn) => turn.usage,
        () => true,
      );
    },
  };

  // Only advertise streaming when the wrapped provider can actually stream; a caller checking
  // `llm.completeStream` must get the same answer from the gate as from the provider underneath.
  const stream = base.completeStream;
  if (stream) {
    gated.completeStream = async (
      messages: LlmMessage[],
      tools: ToolDefinition[],
      onDelta: (text: string) => void,
      completeOptions?: LlmCompleteOptions,
      onReasoningDelta?: (text: string) => void,
    ): Promise<LlmTurn> => {
      let emitted = false;
      const deliverDelta = (text: string): void => {
        emitted = true;
        onDelta(text);
      };
      const deliverReasoning = onReasoningDelta
        ? (text: string): void => {
            emitted = true;
            onReasoningDelta(text);
          }
        : undefined;
      return gateCall(
        'completeStream',
        db,
        settings,
        base,
        resolveFallback,
        completeOptions,
        (provider, attemptOptions) => {
          const attemptStream = provider.completeStream;
          if (!attemptStream) throw new Error(`LLM provider "${provider.name}" cannot stream`);
          return attemptStream(messages, tools, deliverDelta, attemptOptions, deliverReasoning);
        },
        (turn) => turn.usage,
        () => !emitted,
      );
    };
  }

  return gated;
}
