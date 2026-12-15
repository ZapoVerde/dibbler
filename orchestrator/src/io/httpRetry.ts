/**
 * @file orchestrator/src/io/httpRetry.ts
 * @stamp 2026-10-21
 * @architectural-role IO Wrapper — resilient fetch for long-lived outbound HTTP
 * @description
 * Node's built-in fetch (undici) keeps idle keep-alive sockets in a pool inside a long-running
 * process; a socket that goes stale between infrequent requests — exactly Dibbler's traffic
 * pattern, chat messages arrive minutes apart, not back-to-back — can fail on reuse with a bare
 * `TypeError: fetch failed` before any request ever reaches the remote server. Confirmed live
 * against DeepSeek: an isolated fresh-process fetch succeeds immediately every time, but the
 * long-running orchestrator process hit this repeatedly in one session, always after a
 * multi-minute idle gap, always recovering instantly on a second attempt — a stale-socket-reuse
 * bug, not a real network or vendor problem.
 *
 * Retrying is safe here specifically because a thrown fetch error means the request never
 * produced a response — nothing downstream (Postgres writes, the classification pipeline) runs
 * until complete()/listModels() returns successfully, so a retried LLM call can at worst waste
 * one duplicate API call, never a duplicate DB write.
 *
 * retryOnFailure is the general shape underneath fetchWithRetry, pulled out so
 * fetchUntrusted.ts's DNS lookup — a thrown-error-prone step ahead of the fetch itself, not the
 * fetch — can retry on the same policy instead of duplicating the loop. Confirmed live: a
 * transient `getaddrinfo EAI_AGAIN` on that lookup and a bare Voyage `fetch failed` both resolved
 * on a plain retry with no code change, same class of problem as the stale-socket case above.
 *
 * An AbortError is never retried, by either function: an abort is the caller's decision (a Stop
 * button, a dropped client), not a transient failure, and retrying one would re-issue a request
 * the caller just cancelled — with the same already-aborted signal, so it would fail again while
 * delaying the rejection the caller is waiting on. This is checked structurally by `name`, not
 * `instanceof Error`, because a fetch implementation may reject with a DOMException or another
 * abort-shaped object that isn't an Error subclass here.
 *
 * Every logged attempt spells out the cause chain (util/errorSummary.ts) instead of a bare
 * "fetch failed": this one wrapper absorbs both a stale pooled socket (ECONNRESET / "socket hang
 * up") and a resolver blip (EAI_AGAIN), and those want different fixes — naming which one fired is
 * what makes the line actionable. The label is deliberately neutral ("fetch to <url>") rather than
 * asserting a cause, since the cause is now printed rather than guessed.
 *
 * @api-declaration
 * retryOnFailure(label, fn, maxRetries = 1) — retries only a thrown failure, logging each attempt
 *   under `label`; the last error is rethrown once retries are exhausted. An AbortError is
 *   rethrown on the first attempt, never retried.
 * fetchWithRetry(url, init, maxRetries = 1) — retries only a thrown (network-level) failure,
 *   never an HTTP error status (4xx/5xx); those are real responses the caller must handle itself.
 *   Pass init.signal through to cancel a call; an abort rejects on the first attempt.
 *
 * @contract
 *   assertions:
 *     purity:          impure (network call)
 *     state_ownership: []
 *     external_io:     [whatever URL the caller passes]
 */

import { log } from './logger.js';
import { summarizeError } from '../util/errorSummary.js';

export async function retryOnFailure<T>(label: string, fn: () => Promise<T>, maxRetries = 1): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      // The caller cancelled: that is a decision, not a transient failure. Rethrow untouched on
      // the first attempt so the abort surfaces immediately and in its own shape (AbortError),
      // rather than after a pointless retry with an already-aborted signal. Checked structurally
      // by `name` — not `instanceof Error` — because a fetch implementation may reject with a
      // DOMException or another abort-shaped object that isn't an Error subclass here.
      if ((err as { name?: unknown })?.name === 'AbortError') {
        log.info(`${label} aborted by caller — not retrying`);
        throw err;
      }
      lastError = err;
      const willRetry = attempt < maxRetries;
      // The cause chain is spelled out in the message, not just attached as meta: a bare
      // "fetch failed" can't be grepped for a failure class, but "EAI_AGAIN" (a resolver blip,
      // fixed by resolver config) vs "ECONNRESET"/"socket hang up" (a stale pooled socket, fixed
      // by retry) can — and those want opposite responses. See util/errorSummary.ts.
      log.warn(
        `${label} failed (attempt ${attempt + 1}/${maxRetries + 1})${willRetry ? ', retrying' : ', giving up'}: ${summarizeError(err)}`,
        err,
      );
    }
  }
  throw lastError;
}

export function fetchWithRetry(url: string, init: RequestInit, maxRetries = 1): Promise<Response> {
  return retryOnFailure(`fetch to ${url}`, () => fetch(url, init), maxRetries);
}
