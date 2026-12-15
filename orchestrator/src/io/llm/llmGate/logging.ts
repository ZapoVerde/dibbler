/**
 * @file orchestrator/src/io/llm/llmGate/logging.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the three llm_calls row writers for the LLM gate
 * @description
 * One writer per outcome — ok, error, refused — moved verbatim out of io/llm/llmGate.ts when that
 * file was split. Every attempt the gate makes writes exactly one row here, so a fallen-back turn
 * reads as "primary error, fallback ok" with both identities, and a call that never reached a
 * provider still leaves a refused row behind.
 *
 * The shapes are deliberately fixed per outcome rather than one writer with an options bag: a
 * success row carries the usage buckets and a null reason, while error and refused rows write null
 * for every token/cost column and put a human-readable string in reason. That asymmetry is the
 * contract the Usage tab and the cap accounting read; it must not drift. The jobId column comes
 * from ./model.ts's jobIdOf so all three writers agree on what a job is.
 *
 * @api-declaration
 * logSuccess(db, ctx, identity, usage) — the outcome 'ok' row, with every metering bucket from the
 *   finished call's usage (or null when a provider reported none), reason null
 * logError(db, ctx, identity, err) — the outcome 'error' row, all metering null, reason the error's
 *   message (a non-Error is stringified)
 * logRefused(db, ctx, identity, reason) — the outcome 'refused' row, all metering null, reason the
 *   caller's explanation
 *
 * @contract
 *   assertions:
 *     purity:          impure (writes one llm_calls row per call)
 *     state_ownership: []
 *     external_io:     [Postgres (via db, through llmCallLog.logCall)]
 */

import type { PostgresClient } from '../../postgres.js';
import type { LlmCallContext } from '../callContext.js';
import { logCall, type CallIdentity } from '../llmCallLog.js';
import type { LlmUsage } from '../types.js';
import { jobIdOf } from './model.js';

export async function logSuccess(
  db: PostgresClient,
  ctx: LlmCallContext,
  identity: Omit<CallIdentity, 'turnId'>,
  usage: LlmUsage | undefined,
): Promise<void> {
  await logCall(db, {
    ...identity,
    turnId: ctx.turnId ?? null,
    userId: ctx.userId,
    kind: ctx.kind,
    taskId: ctx.taskId,
    jobId: jobIdOf(ctx),
    outcome: 'ok',
    promptTokens: usage?.promptTokens ?? null,
    completionTokens: usage?.completionTokens ?? null,
    totalTokens: usage?.totalTokens ?? null,
    cachedInputTokens: usage?.cachedInputTokens ?? null,
    cacheWriteTokens: usage?.cacheWriteTokens ?? null,
    reasoningTokens: usage?.reasoningTokens ?? null,
    costUsd: usage?.costUsd ?? null,
    reason: null,
  });
}

export async function logError(
  db: PostgresClient,
  ctx: LlmCallContext,
  identity: Omit<CallIdentity, 'turnId'>,
  err: unknown,
): Promise<void> {
  await logCall(db, {
    ...identity,
    turnId: ctx.turnId ?? null,
    userId: ctx.userId,
    kind: ctx.kind,
    taskId: ctx.taskId,
    jobId: jobIdOf(ctx),
    outcome: 'error',
    promptTokens: null,
    completionTokens: null,
    totalTokens: null,
    cachedInputTokens: null,
    cacheWriteTokens: null,
    reasoningTokens: null,
    costUsd: null,
    reason: err instanceof Error ? err.message : String(err),
  });
}

export async function logRefused(
  db: PostgresClient,
  ctx: LlmCallContext,
  identity: Omit<CallIdentity, 'turnId'>,
  reason: string,
): Promise<void> {
  await logCall(db, {
    ...identity,
    turnId: ctx.turnId ?? null,
    userId: ctx.userId,
    kind: ctx.kind,
    taskId: ctx.taskId,
    jobId: jobIdOf(ctx),
    outcome: 'refused',
    promptTokens: null,
    completionTokens: null,
    totalTokens: null,
    cachedInputTokens: null,
    cacheWriteTokens: null,
    reasoningTokens: null,
    costUsd: null,
    reason,
  });
}
