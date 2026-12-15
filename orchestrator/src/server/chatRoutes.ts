/**
 * @file orchestrator/src/server/chatRoutes.ts
 * @stamp 2026-11-19
 * @architectural-role IO Wrapper — the /v1/chats route family
 * @description
 * The Chat tab's persisted-session surface (io/chatSessions.ts): chat CRUD, fork, archive, and the
 * message-mutation family (delete / truncate / edit / swipe, where swipe's "regenerate" branch runs
 * a real turn). The dispatcher resolves the userId first (household-key/Access gate) and passes it
 * in; nothing here trusts a body to say whose chat it is.
 *
 * Three shapes in here are worth knowing before changing them:
 *
 *   * archive fires the end-of-chat memory extraction and does not await it. The archive itself has
 *     already succeeded, and the judgment call can take seconds; a failure is logged rather than
 *     turning a completed archive into an error (principles.md §11).
 *   * swipe only applies to the chat's *last* message, and only when it is an assistant reply.
 *     Checking the last message itself rather than "the last assistant message" is what rejects a
 *     reply followed by a trailing user row — a failed or stopped turn — because that reply is no
 *     longer what the conversation ends on.
 *   * `next` at the newest variant is regeneration, not an end-of-list answer: it is what the
 *     frontend's next button means there. `prev` at the first variant is still nowhere to go.
 *   * the create route's body is optional, so a null or non-object body is read as {} rather than
 *     dereferenced — the read chatThemeRoutes.ts already does. A literal `null` used to throw on the
 *     first property access and surface as a 500.
 *
 * Regeneration itself is server/handleRegenerate.ts, which repeats the tail guard because it is
 * also a public entry point through the swipe route.
 *
 * @api-declaration
 * handleChatRoutes(req, res, deps, userId, url) — every method under /v1/chats
 *
 * @contract
 *   assertions:
 *     purity:          impure (chat store IO, LLM on regeneration, background memory extraction)
 *     state_ownership: []
 *     external_io:     [Postgres (via deps.chats/deps.db), LLM (via regenerateChatMessage)]
 */

import type { IncomingMessage, ServerResponse } from 'node:http';
import { log } from '../io/logger.js';
import type { EmbeddingRuntime } from '../io/embeddingSpaces/types.js';
import type { ChatParams } from '../io/chatSessions.js';
import type { ChatThemeStore } from '../io/chatThemes/store.js';
import type { ImageStore } from '../io/vision/imageStore.js';
import { archiveChatMemory } from '../orchestrator/chatMemorySync.js';
import { regenerateChatMessage } from './handleRegenerate.js';
import type { RegenerateDeps } from './handleRegenerate.js';
import { handleChatThemeRoutes } from './chatThemeRoutes.js';
import { decodePathSegment, readJsonBody, sendJson } from './httpUtils.js';

/** Everything the chat family touches: the chat store and turn-preparation surface regeneration
 *  needs, plus the embeddings provider the end-of-chat memory pass requires. HttpServerDeps
 *  satisfies this structurally. */
export interface ChatRouteDeps extends RegenerateDeps {
  /** Only used by the archive route — chatMemorySync's shared deps shape expects it. */
  embeddings: EmbeddingRuntime;
  /** The living-backdrop library and its image store (db/migrations/0130_chat_themes.sql). */
  chatThemes: ChatThemeStore;
  chatThemeStore?: ImageStore;
}

export function isChatPatchBody(value: unknown): value is {
  title?: string;
  folder_id?: string | null;
  params?: ChatParams;
  tool_names?: string[] | null;
  prompt_stack_id?: string | null;
  canvas_note_id?: string | null;
} {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.title !== undefined && typeof v.title !== 'string') return false;
  if (v.folder_id !== undefined && v.folder_id !== null && typeof v.folder_id !== 'string') return false;
  if (v.params !== undefined && (typeof v.params !== 'object' || v.params === null)) return false;
  if (
    v.tool_names !== undefined &&
    v.tool_names !== null &&
    !(Array.isArray(v.tool_names) && v.tool_names.every((t) => typeof t === 'string'))
  ) {
    return false;
  }
  if (v.prompt_stack_id !== undefined && v.prompt_stack_id !== null && typeof v.prompt_stack_id !== 'string') {
    return false;
  }
  if (v.canvas_note_id !== undefined && v.canvas_note_id !== null && typeof v.canvas_note_id !== 'string') {
    return false;
  }
  return true;
}

export async function handleChatRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  deps: ChatRouteDeps,
  userId: string,
  url: URL,
): Promise<void> {
  // '' -> [] (list/create); '/<id>' -> ['<id>']; '/<id>/messages/<msgId>[/truncate]' -> [...].
  // Split-on-'/' rather than the old naive rest.slice(1) (which took everything past the first
  // slash verbatim, so a nested message path would've been misread as one giant, never-matching
  // chatId) — needed once routes could nest below a chat id at all.
  const segments = url.pathname.slice('/v1/chats'.length).split('/').filter(Boolean);

  if (segments.length === 0) {
    if (req.method === 'GET') {
      const search = url.searchParams.get('search') ?? undefined;
      const folderId = url.searchParams.get('folder_id') ?? undefined;
      sendJson(res, 200, { chats: await deps.chats.listChats(userId, { search, folderId }) });
      return;
    }
    if (req.method === 'POST') {
      // A chat needs no body at all (the store's defaults make an untitled chat), so a null or
      // non-object body is read as {} rather than dereferenced — the same read chatThemeRoutes.ts
      // does. Without this, `await readJsonBody(req)` returning null for a literal `null` body threw
      // a TypeError here and surfaced as a 500.
      const raw = await readJsonBody(req);
      const body = (typeof raw === 'object' && raw !== null ? raw : {}) as { title?: unknown; folder_id?: unknown };
      const session = await deps.chats.createChat(userId, {
        title: typeof body.title === 'string' ? body.title : undefined,
        folderId: typeof body.folder_id === 'string' ? body.folder_id : undefined,
      });
      sendJson(res, 201, session);
      return;
    }
    sendJson(res, 404, { error: 'not found' });
    return;
  }

  const chatId = decodePathSegment(segments[0]!);
  if (chatId === undefined) {
    sendJson(res, 404, { error: 'not found' });
    return;
  }

  if (segments.length === 1) {
    if (req.method === 'GET') {
      const detail = await deps.chats.getChat(userId, chatId);
      if (!detail) {
        sendJson(res, 404, { error: 'not found' });
        return;
      }
      sendJson(res, 200, detail);
      return;
    }
    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      if (!isChatPatchBody(body)) {
        sendJson(res, 400, { error: 'expected { title?, folder_id?, params?, tool_names?, prompt_stack_id?, canvas_note_id? }' });
        return;
      }
      const updated = await deps.chats.updateChat(userId, chatId, {
        title: body.title,
        folderId: body.folder_id,
        params: body.params,
        toolNames: body.tool_names,
        promptStackId: body.prompt_stack_id,
        canvasNoteId: body.canvas_note_id,
      });
      if (!updated) {
        sendJson(res, 404, { error: 'not found' });
        return;
      }
      sendJson(res, 200, updated);
      return;
    }
    if (req.method === 'DELETE') {
      const deleted = await deps.chats.deleteChat(userId, chatId);
      sendJson(res, deleted ? 200 : 404, deleted ? { deleted: true } : { error: 'not found' });
      return;
    }
    sendJson(res, 404, { error: 'not found' });
    return;
  }

  if (await handleChatThemeRoutes(req, res, deps, userId, chatId, segments.slice(1))) return;

  if (segments[1] === 'fork' && segments.length === 2 && req.method === 'POST') {
    const body = await readJsonBody(req);
    const fromMessageId = typeof (body as Record<string, unknown>)?.from_message_id === 'string'
      ? (body as { from_message_id: string }).from_message_id
      : undefined;
    const title = typeof (body as Record<string, unknown>)?.title === 'string' ? (body as { title: string }).title : undefined;
    if (!fromMessageId) {
      sendJson(res, 400, { error: 'expected { from_message_id: string, title?: string }' });
      return;
    }
    const forked = await deps.chats.forkChat(userId, chatId, fromMessageId, title);
    if (!forked) {
      sendJson(res, 404, { error: 'not found — chatId or from_message_id does not exist in this chat' });
      return;
    }
    sendJson(res, 201, forked);
    return;
  }

  if (segments[1] === 'archive' && segments.length === 2 && req.method === 'POST') {
    const archived = await deps.chats.archiveChat(userId, chatId);
    if (!archived) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }
    // Fire-and-forget: the end-of-chat memory judgment call can take a few seconds and the archive
    // action itself has already fully succeeded (archived_at is stamped) — a failure here is
    // logged, not surfaced as a failed archive (principles.md §11: a discarded path is logged
    // with why, not silently swallowed, but it doesn't need to block the caller either).
    archiveChatMemory(
      { db: deps.db, llm: deps.llm, embeddings: deps.embeddings, settings: deps.settings, llmConnections: deps.llmConnections },
      userId,
      chatId,
      archived.title,
    ).catch((err) => log.error('archive_chat: long-term-memory extraction failed', { chatId, err }));
    sendJson(res, 200, archived);
    return;
  }

  if (segments[1] === 'messages' && segments.length >= 3) {
    const messageId = decodePathSegment(segments[2]!);
    if (messageId === undefined) {
      sendJson(res, 404, { error: 'not found' });
      return;
    }

    if (segments.length === 3 && req.method === 'DELETE') {
      const deleted = await deps.chats.deleteMessage(userId, chatId, messageId);
      sendJson(res, deleted ? 200 : 404, deleted ? { deleted: true } : { error: 'not found' });
      return;
    }
    if (segments.length === 4 && segments[3] === 'truncate' && req.method === 'POST') {
      const truncated = await deps.chats.truncateMessagesFrom(userId, chatId, messageId);
      sendJson(res, truncated ? 200 : 404, truncated ? { truncated: true } : { error: 'not found' });
      return;
    }
    // In-place rewrite: the message row itself changes, the prior content is preserved as a swipe
    // by the store, and no other message is touched. Distinct from truncate+resend above — that
    // stays as it is for callers that still use it.
    if (segments.length === 4 && segments[3] === 'edit' && req.method === 'POST') {
      const body = (await readJsonBody(req)) as { content?: unknown };
      if (typeof body?.content !== 'string' || body.content.trim().length === 0) {
        sendJson(res, 400, { error: 'expected { content: non-empty string }' });
        return;
      }
      const message = await deps.chats.editMessageContent(userId, chatId, messageId, body.content);
      if (!message) {
        sendJson(res, 404, { error: 'not found' });
        return;
      }
      sendJson(res, 200, { message });
      return;
    }
    if (segments.length === 4 && segments[3] === 'swipe' && req.method === 'POST') {
      const body = (await readJsonBody(req)) as { direction?: unknown; stream?: unknown };
      const direction = body?.direction;
      if (direction !== 'prev' && direction !== 'next' && direction !== 'regenerate') {
        sendJson(res, 400, { error: "expected { direction: 'prev' | 'next' | 'regenerate' }" });
        return;
      }
      // Optional, default false: regeneration can be delivered live over SSE, exactly like a new
      // turn, so the frontend's "next" button can show the answer as it is written. prev/next
      // ignore it — they write one stored variant, not a stream.
      const stream = body?.stream === true;
      // Variants belong to the conversation the user is looking at, so only an assistant reply
      // that is still the chat's tail may be swiped or regenerated. Checking the last message
      // itself — not "the last assistant message" — is what rejects a reply followed by a trailing
      // user row (a failed or stopped turn): that reply is no longer what the conversation ends on.
      // handleRegenerate.ts repeats this guard on its own (it is also a public entry point).
      const detail = await deps.chats.getChat(userId, chatId, { includeThumbnails: false });
      const last = detail?.messages.at(-1);
      if (!last || last.role !== 'assistant' || last.messageId !== messageId) {
        sendJson(res, 404, { error: "not found — swipes apply only to the chat's current last assistant message" });
        return;
      }
      // prev/next move between variants that already exist. `next` at the newest one is not an
      // end-of-list answer any more: it is the request to ask the model for another, which is what
      // the frontend's "next" button actually means there — so it falls through to regeneration
      // below rather than returning needs_regenerate. `prev` at the first still has nowhere to go.
      let regenerate = direction === 'regenerate';
      if (direction === 'prev' || direction === 'next') {
        const result = await deps.chats.cycleSwipe(userId, chatId, messageId, direction);
        if (!result) {
          sendJson(res, 404, { error: 'not found' });
          return;
        }
        if (result.status === 'needs_regenerate' && direction === 'next') {
          regenerate = true;
        } else {
          // no_earlier_swipe is an ordinary answer to a well-formed request (there is simply
          // nothing that way), not a client error — 200 with the status, as the frontend expects
          // to branch on. A switch returns the updated message so no second read is needed.
          sendJson(res, 200, result.status === 'switched' ? { message: result.message } : { status: result.status });
          return;
        }
      }
      if (regenerate) {
        // The handler owns the response when streaming; otherwise it returns the one JSON
        // response to write. It repeats the tail guard above and can still answer 404/409/499,
        // none of which touch `res` before returning.
        const regenerated = await regenerateChatMessage({
          deps,
          userId,
          chatId,
          messageId,
          stream,
          res,
        });
        if ('streamed' in regenerated) return;
        sendJson(res, regenerated.status, regenerated.body);
        return;
      }
    }
  }

  sendJson(res, 404, { error: 'not found' });
}
