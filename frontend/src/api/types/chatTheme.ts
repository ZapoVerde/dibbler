/**
 * @file frontend/src/api/types/chatTheme.ts
 * @stamp 2026-11-13
 * @architectural-role Pure Function — the living-backdrop wire shapes
 * @description
 * Mirrors `orchestrator/src/io/chatThemes/types.ts` for the two routes the native chat reads:
 * `GET /v1/chats/:id/theme` and its POST sibling. The image itself is a separate blob request
 * (`GET /v1/chats/:id/themes/:themeId/image`), not a field here, so a poll never carries bytes.
 *
 * @api-declaration
 *   ChatThemeStatus — pending | ready | failed
 *   ChatThemeSummary — one theme row the picker can name
 *   ChatThemeState — enabled/current/error plus the library
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export type ChatThemeStatus = 'pending' | 'ready' | 'failed';

export interface ChatThemeSummary {
  themeId: string;
  themeKey: string;
  name: string;
  description: string;
  scene: string;
  imagePath: string | null;
  status: ChatThemeStatus;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ChatThemeState {
  enabled: boolean;
  currentThemeId: string | null;
  error: string | null;
  themes: ChatThemeSummary[];
}
