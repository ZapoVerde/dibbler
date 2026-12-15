/**
 * @file orchestrator/src/server/chatContext.ts
 * @stamp 2026-10-24
 * @architectural-role IO Wrapper — the shared chat-memory and live-window reads every prompt path
 *   uses
 * @description
 * Extracted from chatTurnPreparation.ts when the prompt-stack resolver needed the same two pieces:
 * the always-injected household/chat memory blocks and the live-window trim. Keeping one copy is
 * what makes the stack path and the no-stack fallback agree on exactly what "household memory" and
 * "the live window" mean.
 *
 * This module moves data; it never decides relevance. Full-turn recall remains an explicit
 * recall_chat_history tool call (docs/chat-memory.md), and no marker here adds retrieval beyond the
 * two blocks chat turns have always injected.
 *
 * @api-declaration
 * ChatMemoryFields — the two independently-orderable memory strings.
 * loadChatMemoryFields(db, userId, chatId) — household + chat-digest blocks.
 * buildChatMemorySystemPrompt(db, userId, chatId) — the same pair joined exactly as the pre-stack
 *   fallback has always joined them.
 * trimToLiveWindow(messages, settings) — the newest `chat_memory_live_window_pairs` turn pairs.
 * renderRecentHistory(messages, reasoningHistory) — a labelled transcript for the recent_history
 *   marker slot, including a reply's stored reasoning when the connection's policy selects it.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads and a settings read)
 *     state_ownership: []
 *     external_io:     [Postgres (read-only: workspace_memory, chat_memory_entries), settings]
 */

import { replaysHistoryReasoning } from '../io/llm/reasoningHistory.js';
import type { LlmMessage, ReasoningHistory } from '../io/llm/types.js';
import type { OrchestratorSettingsStore } from '../io/orchestratorSettings.js';
import type { PostgresClient } from '../io/postgres.js';

export interface ChatMemoryFields {
  /** "What you remember about this workspace: …" — empty when there are no rows. */
  workspaceMemory: string;
  /** The per-chat key-ideas digest — empty when there are no rows. */
  chatMemory: string;
}

export async function loadChatMemoryFields(
  db: PostgresClient,
  userId: string,
  chatId: string,
): Promise<ChatMemoryFields> {
  return db.withUserScope(userId, async (session) => {
    const [household, entries] = await Promise.all([
      session.query<{ content: string }>(
        'select content from workspace_memory where user_id = $1 order by updated_at desc',
        [userId],
      ),
      session.query<{ content: string }>(
        'select content from chat_memory_entries where chat_id = $1 order by updated_at',
        [chatId],
      ),
    ]);
    return {
      workspaceMemory: household.length
        ? `What you remember about this workspace:\n${household.map((r) => `- ${r.content}`).join('\n')}`
        : '',
      chatMemory: entries.length
        ? `Key ideas from earlier in this conversation (no longer in view — call recall_chat_history for exact wording):\n${entries
            .map((r) => `- ${r.content}`)
            .join('\n')}`
        : '',
    };
  });
}

export function combineChatMemoryFields(fields: ChatMemoryFields): string {
  return [fields.workspaceMemory, fields.chatMemory].filter(Boolean).join('\n\n');
}

export async function buildChatMemorySystemPrompt(
  db: PostgresClient,
  userId: string,
  chatId: string,
): Promise<string> {
  return combineChatMemoryFields(await loadChatMemoryFields(db, userId, chatId));
}

export async function trimToLiveWindow(
  messages: LlmMessage[],
  settings: OrchestratorSettingsStore,
): Promise<LlmMessage[]> {
  const raw = await settings.get('chat_memory_live_window_pairs');
  const pairs = raw ? Number(raw) : NaN;
  const liveMessages = (Number.isInteger(pairs) && pairs > 0 ? pairs : 8) * 2;
  return messages.length > liveMessages ? messages.slice(-liveMessages) : messages;
}

/** The recent_history marker's value: a labelled transcript, one turn per block. The current user
 *  turn is included, exactly as BigImagine's proven stack includes it — when the history marker is
 *  present the model receives this block instead of a separate message array.
 *
 *  A rendered transcript has no provider-native reasoning field, so a reply selected by the
 *  connection's ReasoningHistory policy carries its reasoning as a labelled line after its content.
 *  It is the same text the wire adapter would have replayed, and the same policy predicate decides
 *  it (io/llm/reasoningHistory.ts), so the stack path and the native message path cannot disagree
 *  about which replies carry reasoning. */
export function renderRecentHistory(
  messages: LlmMessage[],
  reasoningHistory: ReasoningHistory = 'disabled',
): string {
  return messages
    .map((message) => {
      const label = message.role === 'assistant' ? 'Assistant' : message.role === 'tool' ? 'Tool' : 'User';
      const reasoning =
        message.role === 'assistant' && message.reasoning && replaysHistoryReasoning(message, reasoningHistory)
          ? `\nAssistant reasoning: ${message.reasoning}`
          : '';
      return `${label}: ${message.content}${reasoning}`;
    })
    .join('\n\n');
}
