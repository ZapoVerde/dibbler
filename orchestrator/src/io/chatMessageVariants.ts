/**
 * @file orchestrator/src/io/chatMessageVariants.ts
 * @stamp 2026-10-22
 * @architectural-role IO Wrapper — message variants (swipes) and the derived-memory invalidation an
 *   in-place content change requires
 * @description
 * The SQL behind chat_messages' variant model (db/migrations/0048_chat_message_swipes.sql). A
 * variant ("swipe") is one alternate content/reasoning pair for a single message row; the row's
 * active_swipe_id names the one its content/reasoning currently mirror. Split out of
 * io/chatSessions.ts because that file is already past its size budget and because this is a
 * coherent seam: every write that can change what a message *says* goes through here, and the
 * invalidation it must trigger lives beside it rather than being something each caller remembers.
 *
 * Callers open the transaction (always db.withUserScope, so RLS scopes every row) and pass the
 * DbSession in. Nothing here interprets message content — it moves rows, in the order the caller
 * asked for.
 *
 * The invariant, enforced by writeMessageVariant only:
 *   - The message row's content/reasoning always mirror the swipe named by active_swipe_id; only
 *     that copy is ever read by getChat, a fork, or prompt history.
 *   - A message with no swipe rows is canonical (its own content is the only version).
 *   - The first write stashes the current content/reasoning as swipe #0, then appends the new
 *     content as the active swipe. Later writes append; nothing is rewritten in place.
 *   - Clock ordering is (created_at, swipe_id) everywhere a variant list is read. Both inserts use
 *     clock_timestamp() rather than now(), which is frozen for the transaction — the stash is
 *     inserted first in its own statement, so it really does sort ahead of the new variant.
 *
 * invalidateDerivedMemoryFrom deletes chat_sync_points whose restore point is at/after the edited
 * message (compared on the same (created_at, message_id) ordering getChat displays). Deleting a
 * sync point cascades to the chat_chunks/chat_memory_entries rows that sync produced, so a
 * summary describing text that no longer exists cannot survive an in-place edit. Sync points whose
 * restore point is before the edited message stay: their derived state is still valid. Normally
 * this is a no-op, since the last assistant reply is after the last sync point.
 *
 * @api-declaration
 * MESSAGE_COLUMNS — the column list every message read shares (getChat and the single-message
 *   response shape), so the two can't drift
 * loadSwipeMeta(session, messages) — message_id -> {index, count} for those with swipe rows;
 *   index is the active swipe's 0-based position in (created_at, swipe_id) order
 * writeMessageVariant(session, userId, chatId, messageId, content, reasoning, {skipIfUnchanged, usedTools})
 *   — locks the message, stashes the original as swipe #0 when needed, appends the new variant,
 *   mirrors content/reasoning/usedTools onto the message row, invalidates derived memory at/after
 *   this message; undefined if the message isn't in this chat. skipIfUnchanged returns
 *   changed:false without minting a swipe when the new content equals the current one.
 * cycleMessageVariant(session, chatId, messageId, 'prev'|'next') — repoints the message at the
 *   neighbouring variant; undefined if the message isn't in this chat. 'prev' at the first
 *   variant (and on a canonical message) is no_earlier_swipe; 'next' at the last is
 *   needs_regenerate, which is deliberately not an LLM call — that belongs to the caller next
 *   block. Cycling does not invalidate derived memory: every variant already existed, and the
 *   write that minted them invalidated then.
 * invalidateDerivedMemoryFrom(session, chatId, messageId) — the delete described above, returning
 *   how many sync points (and thus their chunks/entries) went away
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO on a caller-supplied DbSession)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { DbSession } from './postgres.js';
import { log } from './logger.js';

export interface MessageRow {
  message_id: string;
  role: 'user' | 'assistant';
  content: string;
  reasoning: string | null;
  used_tools: boolean;
  active_swipe_id: string | null;
  created_at: string;
}

export const MESSAGE_COLUMNS = 'message_id, role, content, reasoning, used_tools, active_swipe_id, created_at';

export interface SwipeMeta {
  /** 0-based position of the active swipe within the message's variants, in display order. */
  index: number;
  count: number;
}

export type CycleSwipeResult =
  | { status: 'switched'; message: MessageRow }
  | { status: 'no_earlier_swipe' }
  | { status: 'needs_regenerate' };

interface SwipeDbRow {
  swipe_id: string;
  message_id: string;
  content: string;
  reasoning: string | null;
  used_tools: boolean;
}

/** One query for every message's variants, in the same order every reader uses. A message with
 *  no rows gets no entry — "canonical, no variants" is represented by absence, not by empty
 *  metadata that a client would have to interpret. */
export async function loadSwipeMeta(
  session: DbSession,
  messages: readonly Pick<MessageRow, 'message_id' | 'active_swipe_id'>[],
): Promise<Map<string, SwipeMeta>> {
  const meta = new Map<string, SwipeMeta>();
  if (messages.length === 0) return meta;

  const rows = await session.query<{ swipe_id: string; message_id: string }>(
    `select swipe_id, message_id from chat_message_swipes
     where message_id = any($1) order by message_id, created_at, swipe_id`,
    [messages.map((m) => m.message_id)],
  );
  const idsByMessage = new Map<string, string[]>();
  for (const row of rows) {
    const ids = idsByMessage.get(row.message_id) ?? [];
    ids.push(row.swipe_id);
    idsByMessage.set(row.message_id, ids);
  }

  for (const message of messages) {
    const ids = idsByMessage.get(message.message_id);
    if (!ids || ids.length === 0) continue;
    const index = message.active_swipe_id ? ids.indexOf(message.active_swipe_id) : -1;
    if (index === -1) {
      // Can't happen through this file (active_swipe_id is set in the same statement that mints a
      // variant); logged rather than silently reported as canonical, per principles.md §11.
      log.error('message has swipe rows but no resolvable active_swipe_id', {
        messageId: message.message_id,
        activeSwipeId: message.active_swipe_id,
        swipeCount: ids.length,
      });
      continue;
    }
    meta.set(message.message_id, { index, count: ids.length });
  }
  return meta;
}

async function lockMessage(session: DbSession, chatId: string, messageId: string): Promise<MessageRow | undefined> {
  const rows = await session.query<MessageRow>(
    `select ${MESSAGE_COLUMNS} from chat_messages where message_id = $1 and chat_id = $2 for update`,
    [messageId, chatId],
  );
  return rows[0];
}

async function insertSwipe(
  session: DbSession,
  userId: string,
  messageId: string,
  content: string,
  reasoning: string | null,
  usedTools: boolean,
): Promise<string> {
  const rows = await session.query<{ swipe_id: string }>(
    `insert into chat_message_swipes (message_id, user_id, content, reasoning, used_tools, created_at)
     values ($1, $2, $3, $4, $5, clock_timestamp()) returning swipe_id`,
    [messageId, userId, content, reasoning, usedTools],
  );
  return rows[0]!.swipe_id;
}

async function mirrorActiveSwipe(
  session: DbSession,
  messageId: string,
  content: string,
  reasoning: string | null,
  usedTools: boolean,
  swipeId: string,
): Promise<MessageRow> {
  const rows = await session.query<MessageRow>(
    `update chat_messages set content = $2, reasoning = $3, used_tools = $4, active_swipe_id = $5
     where message_id = $1 returning ${MESSAGE_COLUMNS}`,
    [messageId, content, reasoning, usedTools, swipeId],
  );
  return rows[0]!;
}

/**
 * The single write path behind regeneration, editing, and (later) the first variant of a
 * canonical message: lock, stash the original if this is the first variant, append, mirror,
 * invalidate. The lock is what makes two concurrent edits of the same message serialize instead
 * of both reading "no active swipe" and each minting a duplicate #0.
 */
export async function writeMessageVariant(
  session: DbSession,
  userId: string,
  chatId: string,
  messageId: string,
  content: string,
  reasoning: string | undefined,
  opts: { skipIfUnchanged?: boolean; usedTools?: boolean } = {},
): Promise<{ message: MessageRow; changed: boolean } | undefined> {
  const current = await lockMessage(session, chatId, messageId);
  if (!current) return undefined;
  if (opts.skipIfUnchanged && current.content === content) return { message: current, changed: false };

  if (!current.active_swipe_id) {
    // Swipe #0 is the version that was there before anyone asked for a variant. Its reasoning and
    // tool-turn marker travel with it — an assistant reply's thinking belongs to the text it
    // produced, not to the message row, or cycling back would show the wrong reasoning beside the
    // right answer.
    await insertSwipe(session, userId, messageId, current.content, current.reasoning, current.used_tools);
  }
  const usedTools = opts.usedTools === true;
  const swipeId = await insertSwipe(session, userId, messageId, content, reasoning ?? null, usedTools);
  const message = await mirrorActiveSwipe(session, messageId, content, reasoning ?? null, usedTools, swipeId);

  const invalidated = await invalidateDerivedMemoryFrom(session, chatId, messageId);
  if (invalidated > 0) {
    log.info('invalidated derived chat memory after an in-place message change', { chatId, messageId, invalidated });
  }
  return { message, changed: true };
}

/** Neighbour-only movement: no swipe is written, so a cycle can never change the variant count. */
export async function cycleMessageVariant(
  session: DbSession,
  chatId: string,
  messageId: string,
  direction: 'prev' | 'next',
): Promise<CycleSwipeResult | undefined> {
  const current = await lockMessage(session, chatId, messageId);
  if (!current) return undefined;

  const swipes = await session.query<SwipeDbRow>(
    `select swipe_id, message_id, content, reasoning, used_tools from chat_message_swipes
     where message_id = $1 order by created_at, swipe_id`,
    [messageId],
  );
  // A canonical message is a one-variant message whose variant is the row itself. prev therefore
  // has nothing earlier, and next is exactly the regeneration case.
  const index = current.active_swipe_id ? swipes.findIndex((s) => s.swipe_id === current.active_swipe_id) : -1;

  if (direction === 'prev') {
    if (index <= 0) return { status: 'no_earlier_swipe' };
    const target = swipes[index - 1]!;
    const message = await mirrorActiveSwipe(
      session, messageId, target.content, target.reasoning, target.used_tools, target.swipe_id,
    );
    return { status: 'switched', message };
  }

  if (index === -1 || index === swipes.length - 1) return { status: 'needs_regenerate' };
  const target = swipes[index + 1]!;
  const message = await mirrorActiveSwipe(
    session, messageId, target.content, target.reasoning, target.used_tools, target.swipe_id,
  );
  return { status: 'switched', message };
}

/**
 * Derived state covering the edited message or anything after it is no longer describing the
 * transcript. Row-value comparison against the edited message's own (created_at, message_id) is
 * the same ordering getChat and truncateMessagesFrom use, so "at or after" means what the UI
 * showed. Restore points before it are untouched — those summaries are still accurate.
 */
export async function invalidateDerivedMemoryFrom(
  session: DbSession,
  chatId: string,
  messageId: string,
): Promise<number> {
  const rows = await session.query<{ sync_id: string }>(
    `delete from chat_sync_points
     where chat_id = $1
       and last_message_id in (
         select m.message_id from chat_messages m
         where m.chat_id = $1
           and (m.created_at, m.message_id) >= (
             select t.created_at, t.message_id from chat_messages t
             where t.message_id = $2 and t.chat_id = $1
           )
       )
     returning sync_id`,
    [chatId, messageId],
  );
  return rows.length;
}
