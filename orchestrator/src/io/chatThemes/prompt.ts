/**
 * @file orchestrator/src/io/chatThemes/prompt.ts
 * @stamp 2026-11-13
 * @architectural-role Pure Function — the fixed style template and the describer's tool schema
 * @description
 * One place for the wording a generated backdrop always carries. The describer returns a scene
 * sentence; `renderThemePrompt` wraps it in the style block and the negative prompt. Keeping the
 * template here rather than in the database means a prompt improvement applies to the next theme
 * without a migration, and a theme row stores the scene it was built from rather than a frozen
 * final prompt.
 *
 * The "no people, no text" line is not decoration: a chat backdrop with faces or legible letters
 * competes with the conversation and can contain accidental private detail. The image provider
 * sees this prompt, so the style is also the privacy fence around the scene sentence.
 *
 * @api-declaration
 *   CHAT_THEME_STYLE — the fixed positive style block
 *   CHAT_THEME_NEGATIVE — the fixed negative prompt
 *   renderThemePrompt(scene) — the full positive prompt
 *   DEFINE_THEME_TOOL — the forced-schema tool the describer must call
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { ToolDefinition } from '../llm/types.js';

export const CHAT_THEME_STYLE =
  'Cinematic wide establishing shot for a private chat background. '
  + 'No people, no readable text, no logos, no watermarks. '
  + 'Soft painterly light, muted palette, low contrast, shallow depth of field, 16:9.';

export const CHAT_THEME_NEGATIVE =
  'people, faces, text, letters, logos, watermark, harsh contrast, neon, busy detail';

export function renderThemePrompt(scene: string): string {
  return `${CHAT_THEME_STYLE}\nScene: ${scene.trim()}`;
}

/**
 * The describer is forced to call this, so the result is structured even on a chatty model. The
 * three fields have different jobs: `name` is the human label, `description` is what the decision
 * model matches future turns against, and `scene` is the one sentence the image template wraps.
 */
export const DEFINE_THEME_TOOL: ToolDefinition = {
  name: 'define_chat_theme',
  description: 'Name and describe the visual setting of the conversation.',
  parameters: {
    type: 'object',
    properties: {
      name: {
        type: 'string',
        description: 'Two to four words naming the visual setting, e.g. "Rainy kitchen morning".',
      },
      description: {
        type: 'string',
        description: 'One sentence that identifies this setting for future matching. No private facts.',
      },
      scene: {
        type: 'string',
        description: 'One atmospheric sentence for an image generator. No names, addresses, health, money or other private details.',
      },
    },
    required: ['name', 'description', 'scene'],
    additionalProperties: false,
  },
};
