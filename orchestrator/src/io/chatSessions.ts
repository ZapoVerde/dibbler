/**
 * @file orchestrator/src/io/chatSessions.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — compatibility façade re-exporting the chat-session store
 * @description
 * The public import boundary for the Postgres-backed store behind the frontend Chat tab's history
 * sidebar (db/migrations/0009_chat_sessions.sql). Eighteen modules import these names from this
 * path, so it stays a façade rather than forcing them to care where the implementation moved.
 * This file contains no implementation and must not accumulate any again.
 *
 * The store was one 884-line IO Wrapper, three times the §10 budget. It is now split along the
 * seams its own preamble already implied, one role per module under chatSessions/:
 *
 *   types.ts             Pure Function — ChatParams/ChatSessionRow/ChatSummary/ChatThumbnail/
 *                        NewChatMessage/StoredChatMessage/ChatDetail/SwipeCycleResult/FolderRow
 *                        and the ChatSessionStore interface
 *   model.ts             Pure Function — SESSION_COLUMNS and toSessionRow (chat_sessions row shape)
 *   sessions.ts          IO Wrapper — listChats/createChat/getChat/updateChat/deleteChat + touchChat
 *   messages.ts          IO Wrapper — appendMessages/deleteMessage/truncateMessagesFrom and
 *                        shapeMessages
 *   swipes.ts            IO Wrapper — recordSwipe/cycleSwipe/editMessageContent
 *   forks.ts             IO Wrapper — forkChat/archiveChat
 *   thumbnails.ts        IO Wrapper — loadChatThumbnails and pruneExpiredThumbnails
 *   folders.ts           IO Wrapper — listFolders/createFolder/updateFolder/deleteFolder
 *   chatSessionStore.ts  Orchestrator — the composition root returning the ChatSessionStore
 *
 * Behaviour and transaction boundaries are unchanged: every slice method still opens its own
 * db.withUserScope, and the order of writes inside each mutation is the pre-split order. The
 * design notes that used to live here (normalized rows rather than one JSON blob per chat, ILIKE
 * search, params/connectionId resolution, reasoning, swipes, thumbnails, forks) moved with the
 * code they describe.
 *
 * @api-declaration
 * createChatSessionStore(db) -> ChatSessionStore
 *   .listChats(userId, {search?, folderId?}) — summaries, updated_at desc
 *   .createChat(userId, {title?, folderId?}) — full new session row
 *   .getChat(userId, chatId) — {session, messages} or undefined
 *   .updateChat(userId, chatId, patch) — updated row or undefined; bumps updated_at
 *   .deleteChat(userId, chatId) — true if a row was deleted
 *   .appendMessages(userId, chatId, messages) — inserts + bumps session updated_at
 *   .deleteMessage(userId, chatId, messageId) — removes exactly one message, false if not found;
 *     derived memory covering it or later is invalidated in the same transaction, before the delete
 *   .truncateMessagesFrom(userId, chatId, messageId) — removes that message and everything
 *     chronologically after it (edit/rerun's shared primitive), false if not found; derived memory
 *     covering any of them is invalidated in the same transaction, before the delete
 *   .recordSwipe(userId, chatId, messageId, newContent, reasoning?, usedTools?) — appends a variant and makes
 *     it active (stashing the prior content as #0 on the first call); the updated message shape,
 *     or undefined if not in this chat. Bumps the chat's updated_at.
 *   .cycleSwipe(userId, chatId, messageId, 'prev'|'next') — moves to an existing neighbouring
 *     variant; no_earlier_swipe / needs_regenerate at the ends, undefined if not found. A switch
 *     bumps the chat's updated_at.
 *   .editMessageContent(userId, chatId, messageId, newContent) — in-place rewrite through the same
 *     variant path; a no-op edit mints nothing and bumps nothing. Does not truncate or touch later
 *     messages.
 *   .forkChat(userId, chatId, forkFromMessageId, title?) — new session row branched from this
 *     chat at that message, or undefined if forkFromMessageId doesn't belong to it
 *   .archiveChat(userId, chatId) — stamps archived_at (now), or undefined if not found
 *   .listFolders / .createFolder / .updateFolder / .deleteFolder — folder CRUD; deleting a
 *     folder cascades to child folders, chats fall back to no-folder (on delete set null)
 *
 * @contract
 *   assertions:
 *     purity:          pure re-export (the modules it names carry the behaviour)
 *     state_ownership: []
 *     external_io:     []
 */

export type {
  ChatParams,
  ChatSessionRow,
  ChatSummary,
  ChatThumbnail,
  NewChatMessage,
  StoredChatMessage,
  ChatDetail,
  SwipeCycleResult,
  FolderRow,
  ChatSessionStore,
} from './chatSessions/types.js';
export { createChatSessionStore } from './chatSessions/chatSessionStore.js';
