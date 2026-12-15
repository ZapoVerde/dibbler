/**
 * @file orchestrator/src/server/chatTurnMessages.ts
 * @stamp 2026-11-09
 * @architectural-role Pure Function — derives the two message arrays one chat turn carries
 * @description
 * Given a request body that has already passed shape validation, produces the role-filtered
 * history and the copy of it that is safe to hand the model. It performs no IO and decides no
 * response status: the caller (chatTurnRequest.ts) owns authentication, body reading, and the
 * 400/401/413 answers.
 *
 * The split between `messages` and `messagesForLlm` is deliberate and load-bearing: attachments
 * belong to the model call for this turn only. Chat storage and the auto-generated title keep
 * reading the un-spliced array, so an attached file can never bloat a chat's history. Images are
 * not touched here at all — they are attached later, once the resolved connection's vision
 * capability is known.
 *
 * @api-declaration
 * ChatTurnMessages — the pair of arrays this module returns
 * deriveChatTurnMessages(body) — role-filtered history plus its attachment-spliced copy; the
 *   input body is never mutated
 * storedMessageToLlmMessage(message) — one stored row as the model-facing shape, carrying an
 *   assistant row's reasoning and tool-turn marker so the connection policy can decide at the wire
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { StoredChatMessage } from '../io/chatSessions.js';
import type { LlmMessage } from '../io/llm/types.js';
import { appendAttachmentsToLatestUserMessage } from '../util/attachmentContext.js';
import type { ChatCompletionRequestBody } from './openai.js';

export interface ChatTurnMessages {
  /** Role-filtered history as the client sent it — what gets persisted. */
  messages: LlmMessage[];
  /** The same history with attachment text spliced in, for the model call this turn only. */
  messagesForLlm: LlmMessage[];
}

const ALLOWED_ROLES = new Set(['system', 'user', 'assistant', 'tool']);

export function deriveChatTurnMessages(body: ChatCompletionRequestBody): ChatTurnMessages {
  const messages: LlmMessage[] = body.messages
    .filter((m) => ALLOWED_ROLES.has(m.role))
    .map((m) => ({ role: m.role as LlmMessage['role'], content: m.content }));

  const messagesForLlm = body.attachments?.length
    ? appendAttachmentsToLatestUserMessage(messages, body.attachments)
    : messages;

  return { messages, messagesForLlm };
}

/** One persisted row in the shape the model call takes. Content is always carried; an assistant
 *  row's stored reasoning and its "this turn called a tool" marker travel too, because only the
 *  resolved connection's ReasoningHistory policy knows whether either should reach the wire.
 *  User rows carry neither — the marker has no meaning there, and a user's text is never
 *  provider reasoning. */
export function storedMessageToLlmMessage(message: StoredChatMessage): LlmMessage {
  const assistant = message.role === 'assistant';
  return {
    role: message.role,
    content: message.content,
    ...(assistant && message.reasoning ? { reasoning: message.reasoning } : {}),
    ...(assistant && message.usedTools ? { usedTools: true } : {}),
  };
}
