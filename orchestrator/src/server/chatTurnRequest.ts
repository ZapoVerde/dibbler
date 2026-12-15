/**
 * @file orchestrator/src/server/chatTurnRequest.ts
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — the front door of one POST /v1/chat/completions request
 * @description
 * Authenticates the request, reads its JSON body, and maps a rejection to the matching status
 * (401 missing key, 413 oversized body, 400 wrong shape). It answers those itself and returns
 * undefined in that case, so a caller can simply return.
 *
 * The history derivation — role filtering and the attachment-spliced copy for the model call —
 * lives in chatTurnMessages.ts, a pure module this one calls once the body is known good. Nothing
 * here interprets the body's contents; it only decides whether the request may proceed and
 * delegates the shaping to that helper.
 *
 * A body that cannot be read is answered here through httpUtils.ts's sendBodyReadError: 413 over
 * the cap, 400 for malformed JSON — the one mapping every route and the server's last resort share.
 * Only a body that parses but is the wrong shape gets this module's own 400.
 *
 * @api-declaration
 * parseChatTurnRequest(req, res, deps) — undefined when it already wrote a response
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads the request body, writes a response on rejection)
 *     state_ownership: []
 *     external_io:     [inbound HTTP, API key store]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AccessIdentityResolver } from '../io/accessIdentity.js';
import type { LlmMessage } from '../io/llm/types.js';
import type { ApiKeyStore } from './apiKeyStore.js';
import { deriveChatTurnMessages } from './chatTurnMessages.js';
import { authenticate, readJsonBody, sendBodyReadError, sendJson } from './httpUtils.js';
import { isChatCompletionRequestBody, type ChatCompletionRequestBody } from './openai.js';

export interface ChatTurnRequestDeps {
  apiKeys: ApiKeyStore;
  accessIdentity: AccessIdentityResolver;
}

export interface ParsedChatTurnRequest {
  /** The resolved identity. Never anything the body says (principles.md §4). */
  userId: string;
  body: ChatCompletionRequestBody;
  /** Role-filtered history as the client sent it — what gets persisted. */
  messages: LlmMessage[];
  /** The same history with attachment text spliced in, for the model call this turn only. */
  messagesForLlm: LlmMessage[];
}

export async function parseChatTurnRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: ChatTurnRequestDeps,
): Promise<ParsedChatTurnRequest | undefined> {
  const userId = await authenticate(req, deps.apiKeys, deps.accessIdentity);
  if (!userId) {
    sendJson(res, 401, { error: 'missing or unrecognized API key' });
    return undefined;
  }

  let body: unknown;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    // 413 over the cap, 400 for malformed JSON — httpUtils.ts's one mapping. This used to special-
    // case only the cap and re-throw everything else, which made the three routes that remembered
    // the class the only honest ones.
    sendBodyReadError(res, err);
    return undefined;
  }
  if (!isChatCompletionRequestBody(body)) {
    sendJson(res, 400, { error: 'expected { messages: [{role, content}, ...] }' });
    return undefined;
  }

  const { messages, messagesForLlm } = deriveChatTurnMessages(body);
  return { userId, body, messages, messagesForLlm };
}
