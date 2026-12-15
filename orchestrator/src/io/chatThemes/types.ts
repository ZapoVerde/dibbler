/**
 * @file orchestrator/src/io/chatThemes/types.ts
 * @stamp 2026-11-13
 * @architectural-role Pure Function — the living-backdrop shapes shared by the store, the worker and routes
 * @description
 * The vocabulary for one chat's visual-theme library. A theme is a name, a one-sentence description
 * used by the decision model to recognise it again, and a scene sentence the fixed image style is
 * wrapped around. `imagePath` is store-relative and null until the bytes are on disk.
 *
 * Nothing here reads Postgres or calls a model; the store, pipeline and routes share these shapes
 * so the row, the wire response and the test fixtures cannot drift.
 *
 * @api-declaration
 *   ChatThemeStatus — pending | ready | failed
 *   ChatTheme — one stored theme
 *   ChatThemeState — the session's enabled/current/error plus its library
 *   ChatThemeInput — what the describer hands the store for a new theme
 *   ChatThemeSession — the cursor rows the worker scans
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export type ChatThemeStatus = 'pending' | 'ready' | 'failed';

export interface ChatTheme {
  themeId: string;
  chatId: string;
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
  themes: ChatTheme[];
}

export interface ChatThemeInput {
  themeKey: string;
  name: string;
  description: string;
  scene: string;
}

/** What the worker scans with system scope: the opt-in flag and the last assistant timestamp it
 *  considered. It deliberately carries no content. */
export interface ChatThemeSession {
  chatId: string;
  userId: string;
  lastMessageAt: string | null;
}

export interface ChatThemeSnapshot extends ChatThemeSession {
  enabled: boolean;
  currentThemeId: string | null;
  error: string | null;
  themes: ChatTheme[];
}
