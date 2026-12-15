/**
 * @file frontend/src/api/clientChat.ts
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — stored chats, messages, swipes/edits/truncation/forks, folders
 * @description
 * The /v1/chats and /v1/folders family: session CRUD, per-message operations, variant swipes
 * (streamed or JSON), forking, archiving, and the folder list. The live turn itself is in
 * clientCore.ts; this module only works on what is already persisted.
 *
 * Bodies are the original implementations, unchanged: response parsing, 499-as-aborted, and the
 * content-type switch in swipeMessage are behaviour, not formatting.
 *
 * @api-declaration
 * listChats, createChat, getChat, updateChat, deleteChat, deleteMessage, truncateMessagesFrom,
 * editMessageContent, swipeMessage, forkChat, archiveChat, getChatTheme, updateChatTheme,
 * getChatThemeImage, listFolders, createFolder, deleteFolder
 *
 * @contract
 *   assertions:
 *     purity:          impure — every function performs an HTTP request
 *     state_ownership: []
 *     external_io:     [Dibbler orchestrator /v1 HTTP API via browser fetch]
 */

import { consumeChatCompletionStream, type ChatStreamCallbacks } from './chatStream';
import { ApiError, authHeaders, jsonRequest, parseErrorBody } from './clientHttp';
import type { ChatDetail, ChatParams, ChatSessionRow, ChatSummary, ChatThemeState, Folder, StoredChatMessage, SwipeDirection, SwipeResult } from './types';

export async function listChats(apiKey: string | null, search?: string): Promise<ChatSummary[]> {
  const query = search ? `?search=${encodeURIComponent(search)}` : '';
  const body = await jsonRequest<{ chats: ChatSummary[] }>(`/v1/chats${query}`, apiKey);
  return body.chats;
}

export function createChat(apiKey: string | null, init?: { title?: string; folder_id?: string }): Promise<ChatSessionRow> {
  return jsonRequest<ChatSessionRow>('/v1/chats', apiKey, { method: 'POST', body: init ?? {} });
}

export function getChat(chatId: string, apiKey: string | null): Promise<ChatDetail> {
  return jsonRequest<ChatDetail>(`/v1/chats/${encodeURIComponent(chatId)}`, apiKey);
}

export function updateChat(
  chatId: string,
  patch: {
    title?: string;
    folder_id?: string | null;
    params?: ChatParams;
    tool_names?: string[] | null;
    prompt_stack_id?: string | null;
    canvas_note_id?: string | null;
  },
  apiKey: string | null,
): Promise<ChatSessionRow> {
  return jsonRequest<ChatSessionRow>(`/v1/chats/${encodeURIComponent(chatId)}`, apiKey, { method: 'POST', body: patch });
}

export function deleteChat(chatId: string, apiKey: string | null): Promise<{ deleted: boolean }> {
  return jsonRequest<{ deleted: boolean }>(`/v1/chats/${encodeURIComponent(chatId)}`, apiKey, { method: 'DELETE' });
}

/** Removes exactly one message, wherever it falls in the conversation — the Chat tab's standalone
 *  delete action. Everything else in the chat is untouched. */
export function deleteMessage(chatId: string, messageId: string, apiKey: string | null): Promise<{ deleted: boolean }> {
  return jsonRequest<{ deleted: boolean }>(
    `/v1/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}`,
    apiKey,
    { method: 'DELETE' },
  );
}

/** Removes the given message and everything chronologically after it — the shared step behind
 *  both "edit" (truncate the edited message, then resend with new content) and "rerun" (truncate
 *  the reply being regenerated, then resend the now-shorter history unchanged). Caller is
 *  responsible for the resend; this only clears room for it. */
export function truncateMessagesFrom(
  chatId: string,
  messageId: string,
  apiKey: string | null,
): Promise<{ truncated: boolean }> {
  return jsonRequest<{ truncated: boolean }>(
    `/v1/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/truncate`,
    apiKey,
    { method: 'POST' },
  );
}

/** Rewrites one persisted message in place, preserving its prior content as a swipe server-side
 *  (io/chatSessions.ts's editMessageContent). Works for user and assistant rows, and never touches
 *  later messages — unlike edit-and-resend, which is a truncate followed by a fresh streaming turn.
 *  The updated row is returned so the caller can use it directly, though ChatView refreshes instead
 *  to keep the whole transcript's variant metadata in sync. */
export function editMessageContent(
  chatId: string,
  messageId: string,
  content: string,
  apiKey: string | null,
): Promise<{ message: StoredChatMessage }> {
  return jsonRequest<{ message: StoredChatMessage }>(
    `/v1/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/edit`,
    apiKey,
    { method: 'POST', body: { content } },
  );
}

/** POST /v1/chats/:id/messages/:mid/swipe — one variant request. `prev`/`next` switch between
 *  stored variants (and `next` at the newest one regenerates); `regenerate` always asks the model
 *  for a new variant.
 *
 *  With `callbacks`, the request asks for `stream: true` and consumes the reply exactly like a turn
 *  (frontend/src/api/chatStream.ts's text/reasoning/discard/error frames), returning it as
 *  {kind:'streamed'} so the caller can render the reply in place while it is written. Without
 *  callbacks it asks for the plain JSON response: {message} for a switch/regeneration, or
 *  {status} for the two ordinary end-of-list answers.
 *
 *  A 499 means a Stop beat the first SSE frame — a decision, not an error, returned as an aborted
 *  streamed result. Every other non-ok status is an ApiError. */
export async function swipeMessage(
  chatId: string,
  messageId: string,
  direction: SwipeDirection,
  apiKey: string | null,
  callbacks?: ChatStreamCallbacks,
): Promise<SwipeResult> {
  const streaming = callbacks !== undefined;
  const res = await fetch(
    `/v1/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/swipe`,
    {
      method: 'POST',
      headers: {
        ...authHeaders(apiKey),
        'content-type': 'application/json',
        accept: streaming ? 'text/event-stream' : 'application/json',
      },
      body: JSON.stringify({ direction, stream: streaming }),
    },
  );
  if (res.status === 499) return { kind: 'streamed', content: '', reasoning: '', aborted: true };
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));

  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('text/event-stream')) {
    const result = await consumeChatCompletionStream(res, callbacks);
    return {
      kind: 'streamed',
      content: result.content,
      reasoning: result.reasoning,
      aborted: result.aborted,
      ...(result.error !== undefined ? { error: result.error } : {}),
    };
  }

  const body = (await res.json()) as Partial<{
    message: StoredChatMessage;
    status: 'no_earlier_swipe' | 'needs_regenerate';
  }>;
  if (body.message) return { kind: 'message', message: body.message };
  if (body.status === 'no_earlier_swipe' || body.status === 'needs_regenerate') {
    return { kind: 'status', status: body.status };
  }
  throw new ApiError(res.status, 'unexpected swipe response');
}

/** Branches a new chat from this one at fromMessageId (inclusive) — docs/chat-memory.md. Returns
 *  the new chat's session row; the caller is responsible for switching a tab/view to it. */
export function forkChat(
  chatId: string,
  fromMessageId: string,
  apiKey: string | null,
  title?: string,
): Promise<ChatSessionRow> {
  return jsonRequest<ChatSessionRow>(`/v1/chats/${encodeURIComponent(chatId)}/fork`, apiKey, {
    method: 'POST',
    body: { from_message_id: fromMessageId, ...(title ? { title } : {}) },
  });
}

/** Marks a chat as done — the explicit signal that triggers its end-of-chat long-term-memory
 *  extraction (docs/chat-memory.md, docs/principles.md §3). The extraction itself runs
 *  server-side after this returns; there's nothing further for the caller to await. */
export function archiveChat(chatId: string, apiKey: string | null): Promise<ChatSessionRow> {
  return jsonRequest<ChatSessionRow>(`/v1/chats/${encodeURIComponent(chatId)}/archive`, apiKey, { method: 'POST' });
}

export async function listFolders(apiKey: string | null): Promise<Folder[]> {
  const body = await jsonRequest<{ folders: Folder[] }>('/v1/folders', apiKey);
  return body.folders;
}

export function createFolder(name: string, apiKey: string | null): Promise<Folder> {
  return jsonRequest<Folder>('/v1/folders', apiKey, { method: 'POST', body: { name } });
}

export function deleteFolder(folderId: string, apiKey: string | null): Promise<{ deleted: boolean }> {
  return jsonRequest<{ deleted: boolean }>(`/v1/folders/${encodeURIComponent(folderId)}`, apiKey, { method: 'DELETE' });
}

/** The living-backdrop state: enabled/current/error plus the theme library. The image is a
 *  separate blob request so this poll never carries bytes. */
export function getChatTheme(chatId: string, apiKey: string | null): Promise<ChatThemeState> {
  return jsonRequest<ChatThemeState>(`/v1/chats/${encodeURIComponent(chatId)}/theme`, apiKey);
}

export function updateChatTheme(
  chatId: string,
  patch: { enabled?: boolean; themeId?: string | null },
  apiKey: string | null,
): Promise<ChatThemeState> {
  return jsonRequest<ChatThemeState>(`/v1/chats/${encodeURIComponent(chatId)}/theme`, apiKey, {
    method: 'POST',
    body: patch,
  });
}

/** Fetched as a blob rather than put in an `<img src>`: the image route is user-scoped, so the
 *  request needs the same auth headers every other call carries. The caller owns the object URL
 *  and revokes it when the theme changes. */
export async function getChatThemeImage(
  chatId: string,
  themeId: string,
  apiKey: string | null,
): Promise<Blob> {
  const res = await fetch(
    `/v1/chats/${encodeURIComponent(chatId)}/themes/${encodeURIComponent(themeId)}/image`,
    { headers: authHeaders(apiKey) },
  );
  if (!res.ok) throw new ApiError(res.status, await parseErrorBody(res));
  return res.blob();
}
