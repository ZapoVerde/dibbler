/**
 * @file frontend/src/api/types/chat.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — hand-written chat, message, turn and attachment response shapes
 * @description
 * The wire shapes for conversations: the OpenAI-compatible completion envelope, a chat
 * message, the composer's staged attachment/image state, persisted sessions and folders,
 * stored messages with their swipe variants, and the durable/live turn records the streaming
 * client reattaches to. `ChatThumbnail` is deliberately the downscaled preview, never the bytes
 * the model saw; `StagedImage.previewUrl` is a local object URL that never goes to the server.
 *
 * Every shape below is hand-copied from the corresponding plugin tool handler's `return`
 * (the source file is noted above each type). `GET /v1/tools/openapi.json` reports every tool's
 * response schema as `{}` (orchestrator/src/server/openApiToolServer.ts), so there is no
 * machine-readable contract to generate these from: if a handler's return shape changes, this
 * module has to be updated by hand too — nothing else will catch the drift.
 *
 * @api-declaration
 * ChatCompletionResponse, ChatMessage — the completion envelope and one message
 * StagedAttachment, ChatThumbnail, StagedImage — composer-only state while an attachment is
 *   pending, plus the preview persisted with a sent image
 * ChatParams, ChatSummary, ChatSessionRow, Folder — a session's parameters, list row, full
 *   row and folder
 * StoredChatMessage, SwipeDirection, SwipeResult — a persisted message, the swipe requests,
 *   and what one swipe produced
 * ChatTurnStatus, ChatDetail, ChatTurn, ActiveChatTurn, ChatTurnInput — turn status, a chat
 *   plus its messages, and the durable turn record/input
 * ChatStep, ChatTurnLive, ChatTurnLiveFrame, ChatTurnResponse — the live projection, one observed
 *   tool call inside it, its SSE frame, and the turn-status response body
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

// orchestrator/src/server/openai.ts buildChatCompletion()
export interface ChatCompletionResponse {
  id: string;
  object: 'chat.completion';
  created: number;
  model: string;
  choices: { index: number; message: { role: string; content: string }; finish_reason: string }[];
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
}

// orchestrator/src/server/handleUploadAttachment.ts's extractAttachmentUpload() response shape.
// Held only in the composer's local state until sent — never persisted server-side (see
// orchestrator/src/util/attachmentContext.ts's own preamble).
export interface StagedAttachment {
  filename: string;
  mimeType: string;
  markdown: string;
  truncated: boolean;
  meta: { totalChars: number; totalLines: number };
}

// A persisted preview of an attached image (orchestrator/src/io/chatSessions.ts's ChatThumbnail) —
// small, client-downscaled, and never the bytes the model actually saw.
export interface ChatThumbnail {
  mimeType: string;
  base64: string;
}

// A staged image, client-encoded — never goes through POST /v1/attachments/extract (there's
// nothing to extract; see orchestrator/src/io/attachments/dispatchExtraction.ts's own preamble).
// mimeType/base64 are the wire shape orchestrator/src/server/openai.ts's IncomingImage expects;
// previewUrl (an object URL, revoked on removal) is purely local, never sent to the server.
// thumbnail is the downscaled copy that gets persisted with the message so history can show it
// (30-day TTL, db/migrations/0046): the full image still only lives for the turn that carries it.
export interface StagedImage {
  filename: string;
  mimeType: string;
  base64: string;
  previewUrl: string;
  thumbnail: ChatThumbnail;
}

// orchestrator/src/io/chatSessions.ts — persisted chat sessions
export interface ChatParams {
  system?: string;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  model?: string;
  /** Stable connection id for this chat's own override. Unset means the workspace's active one. */
  connectionId?: string;
  /** Legacy pre-registry name, still read so old chats keep working. */
  profile?: string;
}

export interface ChatSummary {
  chatId: string;
  title: string;
  folderId: string | null;
  updatedAt: string;
}

export interface ChatSessionRow {
  chatId: string;
  title: string;
  folderId: string | null;
  params: ChatParams;
  toolNames: string[] | null;
  /** The ordered context stack this chat assembles from, if any. */
  promptStackId: string | null;
  /** Canvas: the note this chat's document panel is focused on, if any. */
  canvasNoteId: string | null;
  /** Set only on a forked chat — the chat it branched from. */
  parentChatId: string | null;
  /** Set only on a forked chat — the parent's message id it branched from. */
  forkMessageId: string | null;
  /** Set once, explicitly, via the Archive action — null means still ongoing. */
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StoredChatMessage {
  messageId: string;
  role: 'user' | 'assistant';
  content: string;
  /** Empty for assistant replies, older messages, and thumbnails past their 30-day retention. */
  thumbnails: ChatThumbnail[];
  /** What the model thought while writing an assistant reply. Never part of the visible answer;
   *  absent for user messages, replies with no reasoning, and rows older than this feature. */
  reasoning?: string;
  /** Present only when an assistant reply's turn called at least one tool. The server's
   *  'tool-call-turns' reasoning policy uses it when rebuilding history; the UI does not. */
  usedTools?: boolean;
  /** Present on an assistant reply that has been regenerated at least once: which of its preserved
   *  variants is active and how many there are. Absent for a canonical, never-regenerated message. */
  swipes?: { index: number; count: number };
  /** The variant row the message's content/reasoning currently mirror. Absent on canonical rows. */
  activeSwipeId?: string;
  createdAt: string;
}

/** The three swipe requests POST /v1/chats/:id/messages/:mid/swipe understands. `next` at the
 *  newest stored variant is a regeneration request server-side, so the client never needs a
 *  separate "there is no next variant" state for it. */
export type SwipeDirection = 'prev' | 'next' | 'regenerate';

/** What one swipe request produced (frontend/src/api/client.ts's swipeMessage).
 *
 *  - streamed: a regeneration answered as SSE — the text/reasoning arrived live (or the turn was
 *    stopped before/while it wrote a variant). `aborted` is a Stop, not an error.
 *  - message: a variant switch, or a non-streamed regeneration, with the updated persisted row.
 *  - status: prev at the first variant (`no_earlier_swipe`), or the caller needs to ask for a
 *    regeneration because no newer variant exists yet (`needs_regenerate`).
 */
export type SwipeResult =
  | { kind: 'streamed'; content: string; reasoning: string; aborted: boolean; error?: string }
  | { kind: 'message'; message: StoredChatMessage }
  | { kind: 'status'; status: 'no_earlier_swipe' | 'needs_regenerate' };

/** GET /v1/chat/status — the active turn's current tool description plus whether a turn is still in
 *  flight at all (orchestrator/src/server/httpServer.ts's handleChatTurnStatus). `active` is what
 *  distinguishes "no tool running right now" from "the whole turn is over". */
export interface ChatTurnStatus {
  status: string | null;
  active: boolean;
  /** IRC download ids a tool produced this turn, so the chat can save the file without ever
   *  seeing the tool result (loop.ts feeds that to the model only). Empty when none. */
  downloads?: string[];
}

export interface ChatDetail {
  session: ChatSessionRow;
  messages: StoredChatMessage[];
}

/** The durable turn record (orchestrator/src/io/chatTurns.ts). Deliberately mirrors only what the
 *  client needs: identity, status, and why it ended. The request payload is never sent back. */
export interface ChatTurn {
  turnId: string;
  chatId: string;
  requestId: string;
  status: 'accepted' | 'running' | 'completed' | 'failed' | 'stopped' | 'interrupted';
  error: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** One observed tool call in a live turn (orchestrator/src/orchestrator/streamingTurn.ts's
 *  TurnStep). `status` is the harness's observation, not the model's claim, and `durationMs` is
 *  present once the call finished. Live-only: nothing persists a step after the turn settles. */
export interface ChatStep {
  id: string;
  label: string;
  status: 'running' | 'ok' | 'error';
  durationMs?: number;
}

/** The live projection's current state. `visibleText` is the whole reply so far, never a
 *  fragment — a reconnecting client replaces its buffer rather than appending. `steps` is the
 *  whole observed tool-call list for the same reason. */
export interface ChatTurnLive {
  seq: number;
  phase: string;
  visibleText: string;
  reasoning?: string;
  steps?: ChatStep[];
}

export interface ChatTurnLiveFrame extends ChatTurnLive {
  type: 'snapshot' | 'text' | 'reasoning' | 'discard' | 'step' | 'phase' | 'settled' | 'failed';
  error?: string;
}

export interface ChatTurnResponse {
  turn: ChatTurn | null;
  live?: ChatTurnLive;
}

/** A turn the server already has running for this chat. Also the 409 body's `active`, which is how
 *  a second send learns to reattach instead of failing. */
export type ActiveChatTurn = ChatTurn;

export interface ChatTurnInput {
  chat_id?: string;
  request_id: string;
  content: string;
  attachments?: unknown[];
  images?: { mimeType: string; base64: string; thumbnail?: ChatThumbnail }[];
  model?: string;
}

export interface Folder {
  folderId: string;
  name: string;
  parentId: string | null;
}
