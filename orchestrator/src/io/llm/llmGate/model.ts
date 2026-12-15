/**
 * @file orchestrator/src/io/llm/llmGate/model.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the call-identity and job-id derivations the gate logs with
 * @description
 * Two small derivations, moved verbatim out of io/llm/llmGate.ts when that file was split. They are
 * pure: input in, value out, no IO and no state, which is why they are separated from the gate that
 * uses them — every llm_calls row the gate writes is built from these two answers, so having one
 * definition of "which connection answered" and "which job owns this call" keeps the success,
 * error and refused rows consistent with each other.
 *
 * `identityOf` reads the provider's own identity (connection id/name) and the model that is about
 * to be asked for, and returns them without the turn id — the turn id comes from call context, not
 * from the provider, so it is added by the logger. `jobIdOf` narrows the routine's taskId into the
 * jobId column and is null for every non-routine call: only agent_routine calls have a job.
 *
 * @api-declaration
 * identityOf(provider, model) -> Omit<CallIdentity, 'turnId'> — the connection fields every
 *   llm_calls row carries; a provider with no connection reports null rather than undefined
 * jobIdOf(ctx) -> string | null — the routine taskId as the row's jobId, null for every other kind
 *
 * @contract
 *   assertions:
 *     purity:          pure (value derivation only; no IO)
 *     state_ownership: []
 *     external_io:     []
 */

import type { LlmProvider } from '../types.js';
import type { LlmCallContext } from '../callContext.js';
import type { CallIdentity } from '../llmCallLog.js';

export function identityOf(provider: LlmProvider, model: string | null): Omit<CallIdentity, 'turnId'> {
  return {
    model,
    connectionId: provider.connectionId ?? null,
    connectionName: provider.connectionName ?? null,
  };
}

export function jobIdOf(ctx: LlmCallContext): string | null {
  return ctx.kind === 'agent_routine' ? ctx.taskId : null;
}
