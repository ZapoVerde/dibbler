/**
 * @file orchestrator/src/io/vision/visionProvider.ts
 * @stamp 2026-10-30
 * @architectural-role IO Wrapper — vision provider selection and fallback
 * @description
 * Chooses which connection reads an image, and retries once on a *transport or quota* failure.
 *
 * The fallback exists because the primary (OpenCode Go) meters against a shared monthly pool: when
 * it is exhausted, the failure is a 402/429 from the gateway, not a bad reading. Retrying that on a
 * pay-as-you-go connection keeps the feed working, and it is safe precisely because
 * ingestImage throws before any insert — a retry cannot double-write or leave a partial row.
 *
 * Deliberately NOT retried: a `flagged` receipt. That is a data result ("these lines don't add up
 * to the printed total"), not a transport failure, and re-reading it elsewhere would spend twice to
 * get the same answer. Same for a malformed tool call — a different provider would likely produce
 * the same shape, and silently accepting the second opinion would hide a model problem.
 *
 * @api-declaration
 * createVisionReader(deps) — { read(image) => { reading, usage, modelName, provider, fellBack } }
 * isQuotaOrTransportError(err) — the retry predicate, exported so it can be tested directly
 *
 * @contract
 *   assertions:
 *     purity:          impure (calls LLM providers)
 *     state_ownership: []
 *     external_io:     [LLM]
 */

import type { LlmImageAttachment, LlmProvider, LlmUsage } from '../llm/types.js';
import { readImage, type ImageReading } from './readImage.js';

export interface VisionProviderOption {
  /** Stable id used in settings and recorded on the row, e.g. "opencode-go" or "openrouter". */
  id: string;
  label: string;
}

export interface VisionReaderDeps {
  primary: { id: string; llm: LlmProvider };
  fallback?: { id: string; llm: LlmProvider };
  systemPrompt?: string;
  signal?: AbortSignal;
}

export interface VisionReadResult {
  reading: ImageReading;
  usage?: LlmUsage;
  /** The provider that actually answered — not the configured primary. */
  provider: string;
  modelName: string;
  fellBack: boolean;
  /** The primary's error, kept so the page can explain why it fell back. */
  primaryError?: string;
}

/**
 * Transport/quota failures worth trying elsewhere. Matched on the message because the adapters
 * throw plain Errors built from the HTTP status; the status codes are embedded in that text.
 *
 * 401/403 are excluded on purpose: a bad key is a configuration error that a second provider
 * would mask, and the operator needs to see it.
 */
export function isQuotaOrTransportError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  if (/\b(402|408|409|429|500|502|503|504)\b/.test(message)) return true;
  if (/MissingSessionID|allowance|quota|rate.?limit|temporarily|overloaded|aborted|timeout|fetch failed/i.test(message)) {
    return true;
  }
  return false;
}

export function createVisionReader(deps: VisionReaderDeps) {
  return {
    async read(image: LlmImageAttachment): Promise<VisionReadResult> {
      try {
        const result = await readImage(deps.primary.llm, image, {
          systemPrompt: deps.systemPrompt,
          signal: deps.signal,
        });
        return { ...result, provider: deps.primary.id, fellBack: false };
      } catch (primaryError) {
        if (!deps.fallback || !isQuotaOrTransportError(primaryError)) throw primaryError;

        const result = await readImage(deps.fallback.llm, image, {
          systemPrompt: deps.systemPrompt,
          signal: deps.signal,
        });
        return {
          ...result,
          provider: deps.fallback.id,
          fellBack: true,
          primaryError: primaryError instanceof Error ? primaryError.message : String(primaryError),
        };
      }
    },
  };
}
