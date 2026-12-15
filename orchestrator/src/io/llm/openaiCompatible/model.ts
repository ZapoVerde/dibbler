/**
 * @file orchestrator/src/io/llm/openaiCompatible/model.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — blank-turn, abort, and error-message judgements
 * @description
 * The three small decisions the adapter's fallback path makes, kept free of transport so they can
 * be read (and trusted) without following a fetch: whether a turn is blank enough to retry on the
 * fallback provider, whether an error is the caller's abort, and how to log an unknown thrown
 * value. provider.ts is their only caller.
 *
 * @api-declaration
 * isBlankLlmTurn(turn) — no tool calls and no visible content or reasoning
 * isAbortError(err) — fetch's own AbortError, by name, never a provider failure
 * errorMessage(err) — an Error's message, or String() for anything else
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { LlmTurn } from '../types.js';

/** A blank final reply — no tool calls and no visible content or reasoning — is a primary failure
 *  eligible for the configured fallback retry, same judgement the turn loop applies. */
export function isBlankLlmTurn(turn: LlmTurn): boolean {
  return turn.toolCalls.length === 0 && turn.message.content.trim() === '' && !turn.reasoning?.trim();
}

/** An abort is the caller's decision, never a provider failure; it must never trigger a retry. */
export function isAbortError(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { name?: unknown }).name === 'AbortError';
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
