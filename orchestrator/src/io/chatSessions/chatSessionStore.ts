/**
 * @file orchestrator/src/io/chatSessions/chatSessionStore.ts
 * @stamp 2026-11-10
 * @architectural-role Orchestrator — composition root for the chat-session store slices
 * @description
 * Wires the five IO-wrapper slices into the single ChatSessionStore the public type declares.
 * This file holds no SQL and no state: every method is implemented by its family module, and each
 * slice keeps its own db.withUserScope transaction boundary exactly where the pre-split
 * createChatSessionStore had it. It exists so io/chatSessions.ts can remain a pure re-export
 * façade at that path after the size split.
 *
 * `store` is threaded only to the message slice, which uses it for full-resolution attachments
 * (io/chatImages.ts). It is optional only so the verification scripts that construct a store
 * against a fake pool need not own a filesystem; a real deployment always supplies one.
 *
 * @api-declaration
 * createChatSessionStore(db, store?) -> ChatSessionStore — the composed store, identical in shape
 *   and behaviour to the pre-split function of the same name.
 *
 * @contract
 *   assertions:
 *     purity:          pure composition; the slices it returns are impure (Postgres IO)
 *     state_ownership: []
 *     external_io:     []
 */

import type { PostgresClient } from '../postgres.js';
import type { ImageStore } from '../vision/imageStore.js';
import { createFolderSlice } from './folders.js';
import { createForkSlice } from './forks.js';
import { createMessageSlice } from './messages.js';
import { createSessionSlice } from './sessions.js';
import { createSwipeSlice } from './swipes.js';
import { createThumbnailSlice } from './thumbnails.js';
import type { ChatSessionStore } from './types.js';

/** `store` is where a message's full-resolution attachments are written (io/chatImages.ts). It is
 *  optional only so the verification scripts that construct a store against a fake pool need not
 *  own a filesystem; a real deployment always supplies one, and appendMessages refuses to accept
 *  images without it rather than silently dropping them. */
export function createChatSessionStore(db: PostgresClient, store?: ImageStore): ChatSessionStore {
  return {
    ...createSessionSlice(db),
    ...createMessageSlice(db, store),
    ...createSwipeSlice(db),
    ...createForkSlice(db),
    ...createThumbnailSlice(db),
    ...createFolderSlice(db),
  };
}
