/**
 * @file plugins/chat-muse/src/chatMoodTool.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — the read_chat_mood tool
 * @description
 * The worked example of the current-chat seam: `ctx.chatId` identifies the conversation,
 * `readRecentChatMessages` reads it under the caller's scoped session, and `deps.llm` makes one
 * nested call to turn the transcript into a mood and a visual scene. Because the call happens
 * inside a turn, it inherits that turn's call context and is metered and attributed exactly like
 * the turn's own reasoning — no `runWithCallContext` here.
 *
 * It is an on-request tool, not a per-message hook: the description tells the model to call it only
 * when the user explicitly asks how the chat feels or wants a visual suggestion. Nothing in this
 * package listens to messages, polls, or acts on its own.
 *
 * The prompt refuses private detail on purpose. The model sees the transcript, so the guard is the
 * instruction plus a short output cap: a mood and one atmospheric sentence, not a recap of who
 * said what.
 *
 * @api-declaration
 *   createChatMoodTool(llm) — returns the read_chat_mood RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads chat_messages and calls the LLM)
 *     state_ownership: []
 *     external_io:     [Postgres through the caller's scoped session, the LlmProvider passed in]
 */

import type { LlmProvider, ToolDefinition } from '@dibbler/orchestrator/llm-types';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { readRecentChatMessages } from '@dibbler/orchestrator/chat-messages';

const MAX_MESSAGES = 30;
const DEFAULT_MESSAGES = 16;
const MAX_MESSAGE_CHARS = 1_500;
const MAX_TRANSCRIPT_CHARS = 12_000;

const reportMoodTool: ToolDefinition = {
  name: 'report_chat_mood',
  description: 'Report a short mood and one atmospheric visual scene for the conversation.',
  parameters: {
    type: 'object',
    properties: {
      mood: { type: 'string', description: 'Two or three words, e.g. "warm and unhurried".' },
      scene: {
        type: 'string',
        description: 'One sentence of atmosphere for a background image. No names, addresses, health, money or other private details.',
      },
    },
    required: ['mood', 'scene'],
    additionalProperties: false,
  },
};

interface MoodResult {
  mood: string;
  scene: string;
}

function isMoodResult(value: unknown): value is MoodResult {
  if (typeof value !== 'object' || value === null) return false;
  const result = value as Record<string, unknown>;
  return (
    typeof result.mood === 'string' &&
    result.mood.trim() !== '' &&
    typeof result.scene === 'string' &&
    result.scene.trim() !== ''
  );
}

export function createChatMoodTool(llm: LlmProvider): RegisteredTool {
  return {
    definition: {
      name: 'read_chat_mood',
      description:
        'Read the current chat and suggest a one-line mood and visual scene. Call this only when the user explicitly asks how this conversation feels or wants a visual/mood suggestion; never on an ordinary reply.',
      parameters: {
        type: 'object',
        properties: {
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: MAX_MESSAGES,
            description: 'How many recent messages to read. Defaults to 16.',
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (args, ctx) => {
      if (!ctx.chatId) {
        throw new Error('read_chat_mood is only available inside a chat');
      }

      const body = typeof args === 'object' && args !== null ? (args as Record<string, unknown>) : {};
      const limit = body.limit;
      if (
        limit !== undefined &&
        (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1 || limit > MAX_MESSAGES)
      ) {
        throw new Error(`read_chat_mood limit must be an integer between 1 and ${MAX_MESSAGES}`);
      }

      const messages = await readRecentChatMessages(
        ctx.db,
        ctx.chatId,
        (limit as number | undefined) ?? DEFAULT_MESSAGES,
      );

      if (messages.length === 0) {
        return {
          chatId: ctx.chatId,
          mood: 'unwritten',
          scene: 'A blank page, waiting for the first line.',
          messageCount: 0,
        };
      }

      const transcript = messages
        .map((message) => `${message.role}: ${message.content.slice(0, MAX_MESSAGE_CHARS)}`)
        .join('\n')
        .slice(-MAX_TRANSCRIPT_CHARS);

      const turn = await llm.complete(
        [
          {
            role: 'system',
            content:
              'You choose a mood and one visual scene for a conversation. Describe atmosphere only: '
              + 'do not quote or paraphrase names, addresses, health, money or other private details. '
              + 'Always answer by calling report_chat_mood.',
          },
          { role: 'user', content: `Here is the recent conversation:\n\n${transcript}` },
        ],
        [reportMoodTool],
        { forceTool: 'report_chat_mood', temperature: 0.4 },
      );

      const call = turn.toolCalls.find((candidate) => candidate.name === 'report_chat_mood');
      if (!call) {
        throw new Error('read_chat_mood: the model did not call report_chat_mood');
      }
      if (!isMoodResult(call.arguments)) {
        throw new Error('read_chat_mood: the model returned an unexpected mood shape');
      }

      return {
        chatId: ctx.chatId,
        mood: call.arguments.mood.trim().slice(0, 80),
        scene: call.arguments.scene.trim().slice(0, 300),
        messageCount: messages.length,
      };
    },
  };
}
