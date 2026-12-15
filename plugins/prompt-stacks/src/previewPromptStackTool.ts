/**
 * @file plugins/prompt-stacks/src/previewPromptStackTool.ts
 * @stamp 2026-10-24
 * @architectural-role IO Wrapper — renders one chat's prompt stack exactly as a live turn would
 * @description
 * The preview is not a second assembler: it loads the chat's stored params/history, then calls the
 * same core resolver (server/promptAssembly/promptStack.ts) the live turn uses. That is the whole
 * point of returning both per-slot items and the joined system prompt from one resolution pass — a
 * preview that disagreed with the runtime would be worse than no preview at all.
 *
 * `stackId` is an optional override so the editor can preview an unsaved selection. Omitted/null
 * means "whatever this chat has selected". A chat with no stack returns fallback:true rather than
 * pretending the stack path ran; the frontend can say the turn is using date + system + memory.
 *
 * @api-declaration
 * createPreviewPromptStackTool(deps) — returns the preview_prompt_stack RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads, settings read)
 *     state_ownership: []
 *     external_io:     [Postgres, settings]
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import type { LlmMessage } from '@dibbler/orchestrator/llm-types';
import { resolvePreStackContext, resolvePromptStackContext } from '@dibbler/orchestrator/prompt-stack';

function isPreviewArgs(value: unknown): value is { chatId: string; stackId?: string | null } {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.chatId !== 'string' || v.chatId === '') return false;
  return v.stackId === undefined || v.stackId === null || (typeof v.stackId === 'string' && v.stackId !== '');
}

interface ChatParams {
  system?: string;
}

interface ChatRow {
  params: ChatParams | null;
  prompt_stack_id: string | null;
}

interface MessageRow {
  role: 'user' | 'assistant';
  content: string;
}

export function createPreviewPromptStackTool(deps: PluginDeps): RegisteredTool {
  return {
    definition: {
      name: 'preview_prompt_stack',
      description: "Render a chat's prompt stack exactly as the next turn will, returning each resolved slot and the joined context.",
      parameters: {
        type: 'object',
        properties: {
          chatId: { type: 'string' },
          stackId: {
            type: ['string', 'null'],
            description: "Optional stack id to preview instead of the chat's current selection.",
          },
        },
        required: ['chatId'],
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!isPreviewArgs(args)) {
        throw new Error('preview_prompt_stack requires chatId: string and an optional stackId');
      }

      const [chat] = await ctx.db.query<ChatRow>(
        'select params, prompt_stack_id from chat_sessions where chat_id = $1 and user_id = $2',
        [args.chatId, ctx.userId],
      );
      if (!chat) return { found: false, reason: 'chat not found' };

      // undefined = use the chat's stored selection; explicit null = preview the no-stack fallback.
      const stackId = args.stackId === undefined ? chat.prompt_stack_id : args.stackId;
      const rows = await ctx.db.query<MessageRow>(
        'select role, content from chat_messages where chat_id = $1 order by created_at, message_id',
        [args.chatId],
      );
      const messages: LlmMessage[] = rows.map((row) => ({ role: row.role, content: row.content }));
      const timezone = (await deps.settings.get('workspace_timezone')) ?? 'UTC';

      if (!stackId) {
        const fallback = await resolvePreStackContext({
          db: deps.db,
          settings: deps.settings,
          userId: ctx.userId,
          chatId: args.chatId,
          sessionParams: chat.params ?? {},
          messagesForLlm: messages,
          timezone,
        });
        return {
          found: true,
          fallback: true,
          stackId: null,
          stackName: null,
          items: fallback.items.map((item) => ({
            role: item.role,
            content: item.content,
            markerKey: item.markerKey ?? null,
            label: item.label ?? null,
          })),
          systemPrompt: fallback.systemPrompt,
          historyInStack: false,
          historyKeptAsMessages: false,
          messages: fallback.messagesForLlm,
        };
      }

      const resolved = await resolvePromptStackContext({
        db: deps.db,
        settings: deps.settings,
        userId: ctx.userId,
        chatId: args.chatId,
        stackId,
        sessionParams: chat.params ?? {},
        messagesForLlm: messages,
        timezone,
      });
      if (!resolved) return { found: false, reason: 'stack not found' };

      return {
        found: true,
        fallback: false,
        stackId: resolved.stackId,
        stackName: resolved.stackName,
        items: resolved.items.map((item) => ({
          role: item.role,
          content: item.content,
          markerKey: item.markerKey ?? null,
          label: item.label ?? null,
        })),
        systemPrompt: resolved.systemPrompt,
        historyInStack: resolved.historyInStack,
        historyKeptAsMessages: resolved.historyKeptAsMessages,
        messages: resolved.messagesForLlm,
      };
    },
  };
}
