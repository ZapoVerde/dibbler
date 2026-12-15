/**
 * @file plugins/chat-muse/src/index.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — plugin package entry point
 * @description
 * One opt-in tool, `read_chat_mood`. It exists to demonstrate the current-chat seam end to end:
 * the turn passes `ctx.chatId`, the tool reads that chat through
 * `@dibbler/orchestrator/chat-messages`, and `deps.llm` turns it into a mood and a scene. It has
 * no view, no background job and no route, because it never runs unless the model calls it in
 * response to an explicit request.
 *
 * @api-declaration
 *   info — plugin identity
 *   registerTools(deps) — returns [read_chat_mood]
 *
 * @contract
 *   assertions:
 *     purity:          impure (constructs a tool that reads chat and calls the LLM)
 *     state_ownership: []
 *     external_io:     []
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { createChatMoodTool } from './chatMoodTool.js';

export const info = {
  id: 'chat-muse',
  name: 'Chat Muse',
  description: 'Reads the current chat and suggests a mood and a visual scene when asked.',
  version: '0.1.0',
  apiVersion: '1',
  checkbox: true,
  surfaces: {
    tools: true,
  },
};

export async function registerTools(deps: PluginDeps): Promise<RegisteredTool[]> {
  return [createChatMoodTool(deps.llm)];
}
