/**
 * @file orchestrator/src/server/promptAssembly/promptStack.ts
 * @stamp 2026-10-24
 * @architectural-role IO Wrapper — loads one chat's ordered prompt-stack slots and resolves their
 *   live marker values into the exact context a turn receives
 * @description
 * The runtime counterpart to util/assemblePromptStack.ts's pure function. It reads
 * prompt_stack_slots, resolves the five context sources this version supports, then delegates all
 * ordering, toggling, wrapping, and grouping to the pure assembler. It never reorders slots itself:
 * position is authored once by the user and is stable for every turn.
 *
 * recent_history is rendered from the same live-window-trimmed messages the no-stack fallback
 * would have sent as native messages. When that marker renders, the returned messagesForLlm is
 * empty — the conversation is already in the ordered context block, exactly as BigImagine's proven
 * path does it. If any message carries images, the history marker is skipped and the messages are
 * passed through instead: a text transcript must never silently drop an image the user attached.
 * A reply's reasoning joins that transcript under the resolved connection's ReasoningHistory policy
 * (renderRecentHistory in server/chatContext.ts), using the same predicate as the wire adapter.
 *
 * This module is deliberately also the single source of truth for a preview. It returns per-slot
 * items and the joined system prompt from one resolution pass, so a preview cannot disagree with
 * the live turn about order, wrapping, or which slots were skipped.
 *
 * @api-declaration
 * PromptStackSlotRow — one prompt_stack_slots row as read from Postgres.
 * PromptStackRecord — a stack header plus its ordered slots.
 * loadPromptStack(db, userId, stackId) — the stack, or undefined when invisible/nonexistent.
 * resolvePromptStackContext(input) — resolved system prompt, messages, items, history usage.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads, settings read)
 *     state_ownership: []
 *     external_io:     [Postgres (prompt_stacks, prompt_stack_slots, memory), settings]
 */

import type { LlmMessage, ReasoningHistory } from '../../io/llm/types.js';
import type { OrchestratorSettingsStore } from '../../io/orchestratorSettings.js';
import type { PostgresClient } from '../../io/postgres.js';
import type { ChatParams } from '../../io/chatSessions.js';
import { formatCurrentDateContext } from '../../util/dateContext.js';
import {
  assemblePromptStack,
  type PromptStackFields,
  type PromptStackItem,
  type PromptStackSlot,
} from '../../util/assemblePromptStack.js';
import {
  loadChatMemoryFields,
  renderRecentHistory,
  trimToLiveWindow,
} from '../chatContext.js';

export interface PromptStackSlotRow extends PromptStackSlot {
  slotId: string;
  position: number;
}

export interface PromptStackRecord {
  stackId: string;
  name: string;
  isBuiltin: boolean;
  slots: PromptStackSlotRow[];
}

interface StackDbRow {
  stack_id: string;
  name: string;
  is_builtin: boolean;
}

interface SlotDbRow {
  slot_id: string;
  position: number;
  slot_type: string;
  marker_key: string | null;
  enabled: boolean;
  label: string | null;
  tag_enabled: boolean;
  group_name: string | null;
  custom_content: string | null;
}

export async function loadPromptStack(
  db: PostgresClient,
  userId: string,
  stackId: string,
): Promise<PromptStackRecord | undefined> {
  return db.withUserScope(userId, async (session) => {
    const stacks = await session.query<StackDbRow>(
      'select stack_id, name, is_builtin from prompt_stacks where stack_id = $1',
      [stackId],
    );
    const stack = stacks[0];
    if (!stack) return undefined;

    const rows = await session.query<SlotDbRow>(
      `select slot_id, position, slot_type, marker_key, enabled, label, tag_enabled, group_name, custom_content
       from prompt_stack_slots where stack_id = $1 order by position`,
      [stackId],
    );
    return {
      stackId: stack.stack_id,
      name: stack.name,
      isBuiltin: stack.is_builtin,
      slots: rows.map((row) => ({
        slotId: row.slot_id,
        position: row.position,
        slotType: row.slot_type as 'marker' | 'custom',
        markerKey: row.marker_key ?? undefined,
        enabled: row.enabled,
        label: row.label ?? undefined,
        tagEnabled: row.tag_enabled,
        groupName: row.group_name ?? undefined,
        customContent: row.custom_content ?? undefined,
      })),
    };
  });
}

export interface ResolvePromptStackInput {
  db: PostgresClient;
  settings: OrchestratorSettingsStore;
  userId: string;
  chatId: string;
  stackId: string;
  sessionParams: ChatParams;
  messagesForLlm: LlmMessage[];
  timezone: string;
  /** The resolved connection's reasoning-carry policy. Absent means no reasoning is rendered —
   *  the safe default for a caller that has not resolved a connection (e.g. an agent routine). */
  reasoningHistory?: ReasoningHistory;
}

export interface ResolvedPromptStack {
  stackId: string;
  stackName: string;
  /** The joined ordered context block, ready for runTurn's single systemPrompt string. */
  systemPrompt: string;
  /** Empty when recent_history rendered; otherwise the live-window-trimmed conversation. */
  messagesForLlm: LlmMessage[];
  /** Per-slot resolved items, in stack order, for the editor/preview. */
  items: PromptStackItem[];
  /** True when the history marker actually rendered and messagesForLlm was suppressed. */
  historyInStack: boolean;
  /** True when an image attachment forced history back to native messages. */
  historyKeptAsMessages: boolean;
}

export async function resolvePromptStackContext(
  input: ResolvePromptStackInput,
): Promise<ResolvedPromptStack | undefined> {
  const stack = await loadPromptStack(input.db, input.userId, input.stackId);
  if (!stack) return undefined;

  const [memory, trimmed] = await Promise.all([
    loadChatMemoryFields(input.db, input.userId, input.chatId),
    trimToLiveWindow(input.messagesForLlm, input.settings),
  ]);

  // A text transcript cannot carry images. If the live turn has any, leave history as native
  // messages instead of rendering it into the block — the stack still owns every other slot.
  const historyHasImages = trimmed.some((message) => (message.images?.length ?? 0) > 0);

  const recentHistory = historyHasImages ? '' : renderRecentHistory(trimmed, input.reasoningHistory);
  const fields: PromptStackFields = {
    date: formatCurrentDateContext(input.timezone),
    system: input.sessionParams.system || undefined,
    workspace_memory: memory.workspaceMemory || undefined,
    chat_memory: memory.chatMemory || undefined,
    recent_history: recentHistory || undefined,
  };

  const items = assemblePromptStack(fields, stack.slots);
  const historyInStack = items.some((item) => item.markerKey === 'recent_history');

  return {
    stackId: stack.stackId,
    stackName: stack.name,
    systemPrompt: items.map((item) => item.content).join('\n\n'),
    messagesForLlm: historyInStack ? [] : trimmed,
    items,
    historyInStack,
    historyKeptAsMessages:
      historyHasImages && stack.slots.some((slot) => slot.enabled && slot.markerKey === 'recent_history'),
  };
}

export interface PreStackContextInput {
  db: PostgresClient;
  settings: OrchestratorSettingsStore;
  userId: string;
  chatId: string;
  sessionParams: ChatParams;
  messagesForLlm: LlmMessage[];
  timezone: string;
}

export interface ResolvedPreStackContext {
  systemPrompt: string;
  messagesForLlm: LlmMessage[];
  items: PromptStackItem[];
}

/** The no-stack path, kept in the same module as the stack resolver so a preview can render it
 *  with exactly the same pieces the live turn uses. */
export async function resolvePreStackContext(input: PreStackContextInput): Promise<ResolvedPreStackContext> {
  const [memory, trimmed] = await Promise.all([
    loadChatMemoryFields(input.db, input.userId, input.chatId),
    trimToLiveWindow(input.messagesForLlm, input.settings),
  ]);
  const items: PromptStackItem[] = [
    { role: 'system' as const, content: formatCurrentDateContext(input.timezone), markerKey: 'date' as const },
    ...(input.sessionParams.system
      ? [{ role: 'system' as const, content: input.sessionParams.system, markerKey: 'system' as const }]
      : []),
    ...(memory.workspaceMemory
      ? [{ role: 'system' as const, content: memory.workspaceMemory, markerKey: 'workspace_memory' as const }]
      : []),
    ...(memory.chatMemory
      ? [{ role: 'system' as const, content: memory.chatMemory, markerKey: 'chat_memory' as const }]
      : []),
  ];
  return {
    systemPrompt: items.map((item) => item.content).join('\n\n'),
    messagesForLlm: trimmed,
    items,
  };
}
