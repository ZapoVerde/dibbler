/**
 * @file orchestrator/src/io/chatSessions/swipes.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — chat message variant (swipe) operations
 * @description
 * recordSwipe/cycleSwipe/editMessageContent, split out of io/chatSessions.ts. The variant SQL
 * itself lives in io/chatMessageVariants.ts (the only writer); this slice owns the transaction
 * boundary and the freshness rule: every in-place write that actually changes what the message
 * says bumps the chat's updated_at, while a cycle that hit an end of the variant list, or an edit
 * to identical content, changes nothing and must not jump the chat to the top of the sidebar.
 *
 * The single-message responses go through messages.ts's shapeMessages so they carry the same
 * content/reasoning/swipe metadata getChat returns.
 *
 * @api-declaration
 * createSwipeSlice(db) -> { recordSwipe, cycleSwipe, editMessageContent } — the ChatSessionStore
 *   slice.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO via db.withUserScope)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { PostgresClient } from '../postgres.js';
import { cycleMessageVariant, writeMessageVariant } from '../chatMessageVariants.js';
import { shapeMessages } from './messages.js';
import { touchChat } from './sessions.js';
import type { ChatSessionStore } from './types.js';

export function createSwipeSlice(
  db: PostgresClient,
): Pick<ChatSessionStore, 'recordSwipe' | 'cycleSwipe' | 'editMessageContent'> {
  return {
    async recordSwipe(userId, chatId, messageId, newContent, reasoning, usedTools) {
      return db.withUserScope(userId, async (session) => {
        const written = await writeMessageVariant(
          session, userId, chatId, messageId, newContent, reasoning, { usedTools },
        );
        if (!written) return undefined;
        await touchChat(session, chatId);
        const [message] = await shapeMessages(session, chatId, [written.message], true);
        return message;
      });
    },

    async cycleSwipe(userId, chatId, messageId, direction) {
      return db.withUserScope(userId, async (session) => {
        const result = await cycleMessageVariant(session, chatId, messageId, direction);
        if (!result) return undefined;
        if (result.status !== 'switched') return result;
        await touchChat(session, chatId);
        const [message] = await shapeMessages(session, chatId, [result.message], true);
        return { status: 'switched', message: message! };
      });
    },

    async editMessageContent(userId, chatId, messageId, newContent) {
      return db.withUserScope(userId, async (session) => {
        // No reasoning for an in-place rewrite: the text is the user's, not a provider's thought
        // about the previous text, so carrying stale reasoning onto it would misattribute it.
        const written = await writeMessageVariant(session, userId, chatId, messageId, newContent, undefined, {
          skipIfUnchanged: true,
        });
        if (!written) return undefined;
        // A no-op edit is not activity — the chat must not jump to the top of the sidebar for a
        // write that didn't change anything.
        if (written.changed) await touchChat(session, chatId);
        const [message] = await shapeMessages(session, chatId, [written.message], true);
        return message;
      });
    },
  };
}
