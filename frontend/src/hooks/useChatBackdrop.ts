/**
 * @file frontend/src/hooks/useChatBackdrop.ts
 * @stamp 2026-11-13
 * @architectural-role Stateful Owner — the per-chat backdrop preference and its localStorage key
 * @description
 * A backdrop is a display preference, not household data: it is local to this browser and this
 * chat, exactly like the theme in `useTheme.ts`. That keeps it out of the database, out of RLS and
 * out of the credential/consent surface — and means no server call happens when someone picks one.
 *
 * This hook is the only reader/writer of `bb_chat_backdrop`, a JSON object of chatId -> backdrop
 * id. A stored id that is no longer in the catalogue resolves to none rather than painting a class
 * that no longer exists.
 *
 * The caller owns the chatId; a not-yet-created chat (undefined) has no preference and its picker
 * is disabled. Once the lazy `createChat` assigns an id, the effect loads that chat's value.
 *
 * @api-declaration
 *   useChatBackdrop(chatId) — returns { backdropId, setBackdropId }; setBackdropId(null) clears it.
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state, localStorage)
 *     state_ownership: [the selected backdrop id for the current chat]
 *     external_io:     [localStorage]
 */

import { useCallback, useEffect, useState } from 'react';
import { isChatBackdropId, type ChatBackdropId } from '../theme/backdrops';

const STORAGE_KEY = 'bb_chat_backdrop';

type BackdropMap = Record<string, string>;

function readMap(): BackdropMap {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {};
    const map: BackdropMap = Object.create(null) as BackdropMap;
    for (const [chatId, value] of Object.entries(parsed)) {
      if (typeof value === 'string') map[chatId] = value;
    }
    return map;
  } catch {
    // A blocked/private storage or malformed value must not break the chat.
    return {};
  }
}

function readFor(chatId: string | undefined): ChatBackdropId | null {
  if (!chatId) return null;
  const value = readMap()[chatId];
  return value && isChatBackdropId(value) ? value : null;
}

export function useChatBackdrop(chatId: string | undefined) {
  const [backdropId, setBackdropIdState] = useState<ChatBackdropId | null>(() => readFor(chatId));

  // A tab shows one chat for its lifetime, but the lazy create makes chatId go undefined -> id.
  useEffect(() => {
    setBackdropIdState(readFor(chatId));
  }, [chatId]);

  const setBackdropId = useCallback(
    (next: ChatBackdropId | null) => {
      setBackdropIdState(next);
      if (!chatId) return;
      try {
        const map = readMap();
        if (next) map[chatId] = next;
        else delete map[chatId];
        localStorage.setItem(STORAGE_KEY, JSON.stringify(map));
      } catch {
        // The choice still applies for this session; only persistence failed.
      }
    },
    [chatId],
  );

  return { backdropId, setBackdropId };
}
