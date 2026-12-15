/**
 * @file frontend/src/api/chatTurns.ts
 * @stamp 2026-11-05
 * @architectural-role IO Wrapper — the durable chat-turn HTTP boundary
 * @description
 * The client half of the server-owned turn (orchestrator/src/server/handleChatTurns.ts). Every
 * call here is a short JSON request except `observeChatTurn`, which is an SSE *observer*: closing
 * it detaches this browser and nothing else. That is the entire point of the durable lane, so
 * nothing in this module may treat a closed stream as a cancelled turn.
 *
 * `request_id` is generated here, not server-side, and reused if the same intent is submitted
 * again. It is the idempotency key: a POST whose 202 was lost (a backgrounded mobile tab) can be
 * retried and the server answers with the turn it already accepted rather than starting a second.
 *
 * Frames are the same shape the orchestrator emits (orchestrator/src/orchestrator/
 * turnLiveProjection.ts): `{ seq, type, phase, visibleText, reasoning? }` where visibleText is the
 * whole reply so far, not a fragment. A client therefore does not accumulate text itself — it
 * replaces. That is what makes a reconnect from any seq correct.
 *
 * @api-declaration
 * postChatTurn(input, key) — 202 { turn, live } | 200 replay | 409 { code:'CHAT_TURN_ACTIVE', active }
 * readActiveChatTurn(chatId, key) — { turn, live } with turn null when nothing is running
 * readChatTurn(chatId, turnId, key)
 * stopChatTurn(chatId, turnId, key)
 * observeChatTurn(chatId, turnId, key, afterSeq, signal, onFrame) — resolves when the stream ends
 *
 * @contract
 *   assertions:
 *     purity:          impure (HTTP)
 *     state_ownership: []
 *     external_io:     [HTTP]
 */

import { ApiError, authHeaders, parseErrorBody } from './client';
import type { ActiveChatTurn, ChatTurnResponse, ChatTurnLiveFrame, ChatTurnInput } from './types';

const path = (chatId: string, suffix = '') =>
  `/v1/chat/turns${suffix}?chat_id=${encodeURIComponent(chatId)}`;

async function request<T>(url: string, key: string | null, body?: unknown): Promise<T> {
  const response = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      ...authHeaders(key),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const message = await parseErrorBody(response);
    const error = new ApiError(response.status, message);
    // The busy refusal carries the in-flight turn; callers reattach to it instead of guessing.
    if (response.status === 409) {
      const parsed = (await response.clone().json().catch(() => undefined)) as
        | { code?: string; active?: ActiveChatTurn }
        | undefined;
      if (parsed?.code === 'CHAT_TURN_ACTIVE') {
        (error as ApiError & { activeTurn?: ActiveChatTurn }).activeTurn = parsed.active;
      }
    }
    throw error;
  }
  return response.json() as Promise<T>;
}

export const postChatTurn = (input: ChatTurnInput, key: string | null) =>
  request<ChatTurnResponse>('/v1/chat/turns', key, input);

export const readActiveChatTurn = (chatId: string, key: string | null) =>
  request<ChatTurnResponse>(path(chatId, '/active'), key);

export const readChatTurn = (chatId: string, turnId: string, key: string | null) =>
  request<ChatTurnResponse>(`/v1/chat/turns/${encodeURIComponent(turnId)}?chat_id=${encodeURIComponent(chatId)}`, key);

export const stopChatTurn = (chatId: string, turnId: string, key: string | null) =>
  request<ChatTurnResponse>(
    `/v1/chat/turns/${encodeURIComponent(turnId)}/stop?chat_id=${encodeURIComponent(chatId)}`,
    key,
    {},
  );

/** Observe one turn. Resolves on the terminal frame or when the caller aborts. A dropped
 *  connection simply resolves early — the caller (the durable owner) reconnects from `lastSeq`. */
export async function observeChatTurn(
  chatId: string,
  turnId: string,
  key: string | null,
  afterSeq: number | undefined,
  signal: AbortSignal,
  onFrame: (frame: ChatTurnLiveFrame) => void,
): Promise<void> {
  const url = `/v1/chat/turns/${encodeURIComponent(turnId)}/events?chat_id=${encodeURIComponent(chatId)}${
    afterSeq === undefined ? '' : `&after=${afterSeq}`
  }`;
  const response = await fetch(url, { headers: authHeaders(key), signal });
  if (!response.ok) throw new ApiError(response.status, await parseErrorBody(response));
  if (!response.body) throw new ApiError(0, 'live turn response has no body');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let data = '';
  let terminal = false;

  const dispatch = (): void => {
    if (!data) return;
    const payload = data;
    data = '';
    let frame: ChatTurnLiveFrame;
    try {
      frame = JSON.parse(payload) as ChatTurnLiveFrame;
    } catch {
      return;
    }
    onFrame(frame);
    terminal ||= frame.type === 'settled' || frame.type === 'failed';
  };

  try {
    while (!terminal) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index: number;
      while ((index = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, index).replace(/\r$/, '');
        buffer = buffer.slice(index + 1);
        if (line.startsWith('data:')) data += (data ? '\n' : '') + line.slice(5).trimStart();
        else if (line === '') dispatch();
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}
