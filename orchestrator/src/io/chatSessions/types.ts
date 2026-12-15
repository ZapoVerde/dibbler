/**
 * @file orchestrator/src/io/chatSessions/types.ts
 * @stamp 2026-11-19
 * @architectural-role Pure Function — public shapes of the persisted chat-session store
 * @description
 * Every type the Chat tab's history sidebar is built from, moved verbatim out of
 * io/chatSessions.ts when that file was split to its size budget. The declarations are the public
 * contract: the façade at io/chatSessions.ts re-exports all of them, so importers never learned
 * where they moved.
 *
 * The prose comments carried by each field are the behavioural contract those fields encode —
 * params carries defined keys only (merged over provider defaults at request time by
 * chatTurnPreparation.ts); connectionId names an llm_connections row, profile is its legacy
 * pre-registry name; promptStackId is the selected ordered context stack; canvasNoteId is the
 * Canvas note the document panel is focused on. Reasoning is the provider-native thinking text
 * behind an assistant reply; whether it is replayed into a later turn is the connection's
 * ReasoningHistory policy, with usedTools recording whether the reply's own turn called a tool
 * (the middle policy's condition). Swipes are the alternate versions of a message; the row stays
 * canonical and content/reasoning/usedTools always mirror the active variant. Thumbnails are
 * client-downscaled previews (distinct from the full-resolution originals in io/chatImages.ts)
 * whose 30-day expiry getChat enforces on read.
 *
 * @api-declaration
 * ChatParams, ChatSessionRow, ChatSummary, ChatThumbnail, NewChatMessage, StoredChatMessage,
 * ChatDetail, SwipeCycleResult, FolderRow, ChatSessionStore — the same names and signatures the
 * pre-split io/chatSessions.ts exported.
 *
 * @contract
 *   assertions:
 *     purity:          pure (type declarations only)
 *     state_ownership: []
 *     external_io:     []
 */

import type { NewMessageImage } from '../chatImages.js';

export interface ChatParams {
  system?: string;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  model?: string;
  /** Stable llm_connections id for this chat's own connection override. Unset means "use the
   *  workspace's active connection". */
  connectionId?: string;
  /** Legacy pre-registry name. Kept so existing chats resolve after the cutover; new writes use
   *  connectionId. */
  profile?: string;
}

export interface ChatSessionRow {
  chatId: string;
  title: string;
  folderId: string | null;
  params: ChatParams;
  toolNames: string[] | null;
  /** The prompt stack this chat assembles its context from, if any. Null means the pre-stack
   *  date + system + memory fallback. */
  promptStackId: string | null;
  /** Canvas: the note this chat's document panel is currently focused on, if any. Set by
   *  httpServer.ts at the end of a turn whose tool call(s) surfaced one via focusHint
   *  (toolRegistry.ts), or cleared by the frontend's own close action. */
  canvasNoteId: string | null;
  /** Set only on a forked chat — the chat it branched from (docs/chat-memory.md). Null for an
   *  ordinary chat and for a fork whose parent has since been deleted (on delete set null). */
  parentChatId: string | null;
  /** Set only on a forked chat — the parent's own message_id the fork branched from, kept for
   *  provenance/display ("forked from {parent title} at this point"). Never one of this chat's
   *  own message ids (those are freshly generated at fork time). */
  forkMessageId: string | null;
  /** Set once, explicitly, via archiveChat — the "this chat is done" signal
   *  (docs/principles.md §3) that triggers chatMemorySync.ts's end-of-chat long-term-memory
   *  extraction. Null means still ongoing (eligible for rolling sync). */
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChatSummary {
  chatId: string;
  title: string;
  folderId: string | null;
  updatedAt: string;
}

/** A persisted image preview: mimeType + raw base64 (no data-URL prefix), the same pair
 *  server/openai.ts's IncomingImage carries on the way in. */
export interface ChatThumbnail {
  mimeType: string;
  base64: string;
}

/** What appendMessages writes for one message. thumbnails and images are only meaningful for a
 *  new user message — assistant replies never carry either, and a rerun/edit resend doesn't recreate
 *  a user row at all (server/chatTurnPersistence.ts's dedupe), so nothing is written for an image
 *  that was already persisted. reasoning is only meaningful for an assistant reply.
 *
 *  thumbnails and images are not duplicates of each other: a thumbnail is a 160px preview that the
 *  client renders and the model never sees; an image is the full-resolution original the model is
 *  replayed (io/chatImages.ts). Both expire at 30 days, from the same migration family. */
export interface NewChatMessage {
  role: 'user' | 'assistant';
  content: string;
  /** Provider-native thinking text behind an assistant reply. Omitted/undefined for user rows and
   *  for replies with no reasoning; written as NULL in both cases. Never part of content. */
  reasoning?: string;
  /** Assistant replies only: whether this turn called at least one tool. The 'tool-call-turns'
   *  ReasoningHistory policy replays reasoning only for rows where this is true. */
  usedTools?: boolean;
  thumbnails?: { mimeType: string; bytes: Buffer }[];
  /** Full-resolution attachments, stored to disk and replayed on later turns. */
  images?: NewMessageImage[];
}

export interface StoredChatMessage {
  messageId: string;
  role: 'user' | 'assistant';
  content: string;
  /** Provider-native thinking text for an assistant reply, omitted when the column is NULL (user
   *  rows, replies with no reasoning, rows older than this feature). Never part of content. */
  reasoning?: string;
  /** Present only when an assistant reply's turn called at least one tool. */
  usedTools?: boolean;
  /** Empty for assistant replies, for messages older than this feature, and once the row's
   *  30-day expiry has passed (getChat filters those out before they'd ever reach a client). */
  thumbnails: ChatThumbnail[];
  /** Variant metadata, present only once the message has at least one swipe row: `index` is the
   *  active variant's 0-based position, `count` how many exist. Absent on a canonical message. */
  swipes?: { index: number; count: number };
  /** The swipe row the message's content/reasoning currently mirror. Absent (not null) on a
   *  canonical message that has never been regenerated or edited in place. */
  activeSwipeId?: string;
  createdAt: string;
}

export interface ChatDetail {
  session: ChatSessionRow;
  messages: StoredChatMessage[];
}

/** What cycleSwipe reports. 'switched' carries the full updated message (content, reasoning, swipe
 *  metadata); the two end-of-list statuses are ordinary answers, not errors, and are what the route
 *  passes straight back to the client. `needs_regenerate` deliberately stops here — minting the
 *  next variant needs the LLM, which this store has no access to. */
export type SwipeCycleResult =
  | { status: 'switched'; message: StoredChatMessage }
  | { status: 'no_earlier_swipe' }
  | { status: 'needs_regenerate' };

export interface FolderRow {
  folderId: string;
  name: string;
  parentId: string | null;
}

export interface ChatSessionStore {
  listChats(userId: string, opts?: { search?: string; folderId?: string }): Promise<ChatSummary[]>;
  createChat(userId: string, init?: { title?: string; folderId?: string }): Promise<ChatSessionRow>;
  /** opts.includeThumbnails: false skips the thumbnail query entirely. Internal callers that only
   *  need session params / message count (every chat turn's pre-flight, the agent_routine
   *  dispatcher) use it so a turn's cost doesn't scale with how many photos the chat contains;
   *  the HTTP route that renders history leaves it at the default (true). Messages still come
   *  back with a `thumbnails: []` field either way.
   *
   *  Attachments' identity is deliberately not part of this shape: the turn path loads those rows
   *  itself when deciding what to replay (io/chatImages.ts), and history rendering only needs the
   *  thumbnail. One read of chat_message_images, in the one place that acts on it. */
  getChat(userId: string, chatId: string, opts?: { includeThumbnails?: boolean }): Promise<ChatDetail | undefined>;
  updateChat(
    userId: string,
    chatId: string,
    patch: {
      title?: string;
      folderId?: string | null;
      params?: ChatParams;
      toolNames?: string[] | null;
      promptStackId?: string | null;
      canvasNoteId?: string | null;
    },
  ): Promise<ChatSessionRow | undefined>;
  deleteChat(userId: string, chatId: string): Promise<boolean>;
  appendMessages(userId: string, chatId: string, messages: NewChatMessage[]): Promise<void>;
  /** Removes exactly one message, wherever it falls in the conversation — safe because only
   *  clean user/assistant turns are ever persisted (tool_use/tool_result blocks live only inside
   *  one runTurn round and are never written to chat_messages), so there's no structural pairing
   *  to break. Used by the Chat tab's standalone delete action. Derived chat memory covering this
   *  message or later is invalidated in the same transaction (io/chatMessageVariants.ts), before
   *  the row is removed. */
  deleteMessage(userId: string, chatId: string, messageId: string): Promise<boolean>;
  /** Removes the given message and every message chronologically after it — the shared primitive
   *  behind both "edit" (truncate at the edited user message, then resend with new content) and
   *  "rerun" (truncate at the assistant reply being regenerated, then resend unchanged). Derived
   *  chat memory covering any of those messages is invalidated in the same transaction, before
   *  the delete. Returns false if messageId doesn't exist in this chat (nothing to truncate from). */
  truncateMessagesFrom(userId: string, chatId: string, messageId: string): Promise<boolean>;
  /** Appends a variant to an existing message and makes it the active one. On the first call the
   *  message's current content/reasoning are stashed as swipe #0, so the original is never lost;
   *  later calls just append. Derived chat memory covering this message or later is invalidated in
   *  the same transaction (io/chatMessageVariants.ts), and the chat's updated_at is bumped. Returns
   *  the updated message shape, or undefined when the message isn't in this chat. */
  recordSwipe(
    userId: string,
    chatId: string,
    messageId: string,
    newContent: string,
    reasoning?: string,
    usedTools?: boolean,
  ): Promise<StoredChatMessage | undefined>;
  /** Moves the active variant one step in the given direction. Never writes a new variant and
   *  never touches any other message; `prev` at the first is no_earlier_swipe, `next` at the last
   *  is needs_regenerate (the LLM part of regeneration is a later block, not this store). A
   *  successful switch bumps the chat's updated_at; hitting either end changes nothing. */
  cycleSwipe(
    userId: string,
    chatId: string,
    messageId: string,
    direction: 'prev' | 'next',
  ): Promise<SwipeCycleResult | undefined>;
  /** In-place rewrite of any message, user or assistant, through the same variant path as
   *  recordSwipe: the prior content is preserved as a swipe and the new content becomes active.
   *  No truncation and no changes to later messages. Editing to the exact current content is a
   *  no-op that mints no swipe and does not bump the chat's updated_at. Returns the updated message
   *  shape, or undefined if not found. */
  editMessageContent(
    userId: string,
    chatId: string,
    messageId: string,
    newContent: string,
  ): Promise<StoredChatMessage | undefined>;
  /** Branches a new chat from this one at forkFromMessageId (inclusive) — see this file's own
   *  preamble for exactly what does and doesn't come along. Undefined if forkFromMessageId isn't a
   *  message in this chat. */
  forkChat(userId: string, chatId: string, forkFromMessageId: string, title?: string): Promise<ChatSessionRow | undefined>;
  /** Stamps archived_at (now) — the explicit end-of-chat signal. Undefined if not found. Does not
   *  itself run the long-term-memory extraction; the caller (server/httpServer.ts) does that via
   *  orchestrator/src/orchestrator/chatMemorySync.ts's archiveChatMemory once this returns. */
  archiveChat(userId: string, chatId: string): Promise<ChatSessionRow | undefined>;
  /** Deletes every thumbnail row whose 30-day window has passed, across all users, returning how
   *  many rows went away. The only method on this store that isn't scoped to one caller-supplied
   *  user — a retention sweep has no user to be scoped to — so it enumerates users itself and
   *  deletes inside each one's own RLS scope. Called by
   *  orchestrator/chatThumbnailRetention.ts's loop, never from a request handler. */
  pruneExpiredThumbnails(): Promise<number>;
  listFolders(userId: string): Promise<FolderRow[]>;
  createFolder(userId: string, init: { name: string; parentId?: string }): Promise<FolderRow>;
  updateFolder(userId: string, folderId: string, patch: { name?: string; parentId?: string | null }): Promise<FolderRow | undefined>;
  deleteFolder(userId: string, folderId: string): Promise<boolean>;
}
