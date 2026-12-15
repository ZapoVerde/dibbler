/**
 * @file orchestrator/src/server/regenerate/types.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — the public shapes of one chat-message regeneration
 * @description
 * Type-only module: what a caller must hand regenerateChatMessage and what it may get back. These
 * declarations moved here verbatim from server/handleRegenerate.ts so the handler can name them
 * without the compatibility façade having to carry the behaviour, and so RegenerateDeps' own
 * dependencies are visible in one place. No implementation lives here.
 *
 * @api-declaration
 * RegenerateDeps — the turn-preparation surface a fresh turn has, plus the chat store the variant
 *   is written through and the optional image store an attachment replay needs
 * RegenerateArgs — deps, the authenticated user, the chat, the assistant message to add a variant
 *   to, whether SSE was asked for, and the live response
 * RegenerateResult — { streamed: true } once the SSE response was written and ended, otherwise the
 *   { status, body } the caller must still send
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */
import type { ServerResponse } from 'node:http';
import type { ChatSessionStore } from '../../io/chatSessions.js';
import type { ImageStore } from '../../io/vision/imageStore.js';
import type { ChatTurnPreparationDeps } from '../chatTurnPreparation.js';

/** Everything a regeneration needs: the same turn-preparation surface a fresh turn has, plus the
 *  chat store it writes the variant through. HttpServerDeps satisfies this structurally. */
export interface RegenerateDeps extends ChatTurnPreparationDeps {
  chats: ChatSessionStore;
  /** Where chat attachments live (io/chatImages.ts); undefined turns replay off, same as a fresh
   *  turn. A regeneration must see the same image the original turn did. */
  chatImageStore?: ImageStore;
}

export interface RegenerateArgs {
  deps: RegenerateDeps;
  userId: string;
  chatId: string;
  /** The assistant message to add a variant to. Must be the chat's current last message. */
  messageId: string;
  /** Whether the caller asked for SSE. False keeps the whole regeneration a plain JSON request. */
  stream: boolean;
  res: ServerResponse;
}

export type RegenerateResult = { streamed: true } | { status: number; body: unknown };
