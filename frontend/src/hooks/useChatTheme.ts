/**
 * @file frontend/src/hooks/useChatTheme.ts
 * @stamp 2026-11-13
 * @architectural-role Stateful Owner — the living-backdrop state, its poll and its image object URL
 * @description
 * Reads `GET /v1/chats/:id/theme` for the active chat, polls only while Living is enabled (the
 * worker ticks every 15s; 5s is enough for the picker to look alive), and refetches immediately
 * when the message count changes. The image is fetched separately as a blob with the caller's auth
 * headers and exposed as an object URL; the hook owns that URL and revokes it when the theme
 * changes or the chat unmounts.
 *
 * The local tint hook (`useChatBackdrop`) stays separate: a fixed tint is a browser preference,
 * while a living theme is server state. The picker turns Living off when a tint is chosen, so the
 * two never fight over the same layer.
 *
 * @api-declaration
 *   useChatTheme(chatId, apiKey, refreshKey) — { state, current, imageUrl, error, refresh, setEnabled }
 *
 * @contract
 *   assertions:
 *     purity:          impure (HTTP polling, object URLs)
 *     state_ownership: [the theme state, the current theme image object URL]
 *     external_io:     [/v1/chats/:id/theme, /v1/chats/:id/themes/:themeId/image]
 */

import { useCallback, useEffect, useState } from 'react';
import { ApiError } from '../api/client';
import { getChatTheme, getChatThemeImage, updateChatTheme } from '../api/clientChat';
import type { ChatThemeState, ChatThemeSummary } from '../api/types';

const POLL_MS = 5_000;

export function useChatTheme(
  chatId: string | undefined,
  apiKey: string | null,
  refreshKey: number,
) {
  const [state, setState] = useState<ChatThemeState | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!chatId) {
      setState(null);
      setError(null);
      return;
    }
    try {
      const next = await getChatTheme(chatId, apiKey);
      setState(next);
      setError(null);
    } catch (caught) {
      if (caught instanceof ApiError && caught.status === 404) {
        setState(null);
        setError(null);
        return;
      }
      setError(caught instanceof Error ? caught.message : String(caught));
    }
  }, [chatId, apiKey]);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  useEffect(() => {
    if (!state?.enabled) return;
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [state?.enabled, load]);

  const current: ChatThemeSummary | undefined = state?.themes.find(
    (theme) => theme.themeId === state.currentThemeId,
  );
  const readyTheme = state?.enabled && current?.status === 'ready' && current.imagePath ? current : undefined;

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setImageUrl(null);
    if (!chatId || !readyTheme) return;

    void (async () => {
      try {
        const blob = await getChatThemeImage(chatId, readyTheme.themeId, apiKey);
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setImageUrl(objectUrl);
      } catch {
        if (!cancelled) setImageUrl(null);
      }
    })();

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [chatId, apiKey, readyTheme?.themeId, readyTheme?.imagePath]);

  const setEnabled = useCallback(
    async (enabled: boolean) => {
      if (!chatId) return;
      try {
        setState(await updateChatTheme(chatId, { enabled }, apiKey));
        setError(null);
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
    },
    [chatId, apiKey],
  );

  return { state, current, imageUrl, error, refresh: load, setEnabled };
}
