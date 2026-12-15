/**
 * @file orchestrator/src/io/chatTurns/store.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the durable record of a server-owned chat turn
 * @description
 * One row per chat turn that has been accepted by the server, independent of any HTTP connection
 * (db/migrations/0080_chat_turns.sql). This is the store half of the durable turn: it answers
 * "was this intent already accepted", "is a turn running for this chat", "what did it settle as",
 * and nothing else. It never runs a turn, never calls a provider, and never writes a message —
 * orchestrator/turnCoordinator.ts owns execution and server/chatTurnPersistence.ts owns the
 * transcript.
 *
 * What this module owns is the *facts*: which turn exists, what status it is in, whether the chat
 * already has an unfinished one. They live in Postgres rather than in this process, which is why
 * they survive a restart — but every write to them passes through here, so this is their single
 * gatekeeper. turnCoordinator.ts owns the complementary half, the executions currently running in
 * memory, and the boot sweep below is the seam between the two.
 *
 * Why acceptance is keyed on (chat_id, request_id) rather than a fresh id every call: a client
 * that loses the 202 — a backgrounded mobile tab whose socket died before the response landed —
 * must be able to retry the identical intent and get the same turn back. `accept` therefore
 * dedupes before inserting, and the unique index is the backstop for two retries racing each
 * other. A second, *different* turn while one is unfinished is refused by
 * chat_turns_one_unfinished; that is the durable form of interactiveTurnLock.ts's in-memory gate,
 * and it is the one that still works after a restart.
 *
 * Terminal transitions are one-way and idempotent. `complete` returns the existing row unchanged
 * when the turn is already terminal, so a worker whose response died mid-write can call it again.
 * Every terminal transition also clears the request payload: content/attachments/images exist only
 * so a retry or a resumed worker can reproduce the turn exactly, and keeping a multi-megabyte
 * image blob after settlement would be an unbounded transcript-adjacent store for no benefit.
 * chat_messages is the record once the turn has happened (principles.md §1).
 *
 * `interruptUnfinished` is the boot sweep. A process that dies mid-turn must not leave rows
 * pretending to be `running` — the UI would show a turn that will never finish. They become
 * `interrupted`, which is a terminal, non-retryable answer: the client may explicitly resend, and
 * nothing is re-run or re-billed automatically.
 *
 * @api-declaration
 * createChatTurnStore(db) — ChatTurnStore over one PostgresClient.
 *   accept(userId, chatId, requestId, intent) — { turn, created }. created=false means the same
 *     request_id was already accepted; the returned turn is the original, never a second one.
 *     Throws ChatTurnBusyError when a different turn is unfinished for this chat.
 *   claim(userId, chatId, turnId) — accepted → running, or undefined when it is not claimable
 *     (already running, already terminal, or gone).
 *   loadIntent(userId, chatId, turnId) — the accepted payload, or undefined once it is cleared.
 *   complete(userId, chatId, turnId, outcome) — terminal transition; idempotent once terminal.
 *   get(userId, chatId, turnId) / active(userId, chatId) — reads; active is the unfinished turn.
 *   interruptUnfinished() — boot sweep across every user; returns how many rows it settled.
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { PostgresClient } from '../postgres.js';
import { TURN_COLUMNS, isUniqueViolation, toRecord, type TurnRow } from './model.js';
import { ChatTurnBusyError, type ChatTurnRecord, type ChatTurnStore } from './types.js';

export function createChatTurnStore(db: PostgresClient): ChatTurnStore {
  async function readUnfinished(userId: string, chatId: string): Promise<ChatTurnRecord | undefined> {
    const rows = await db.withUserScope(userId, (session) =>
      session.query<TurnRow>(
        `select ${TURN_COLUMNS} from chat_turns
          where chat_id = $1 and status in ('accepted','running')
          order by created_at desc limit 1`,
        [chatId],
      ),
    );
    return rows[0] ? toRecord(rows[0]) : undefined;
  }

  return {
    async accept(userId, chatId, requestId, intent) {
      // Dedupe first, in the same scope the insert uses: a retried POST is the common case, not a
      // race, so it must not have to fight the unique index to be answered correctly.
      const existing = await db.withUserScope(userId, (session) =>
        session.query<TurnRow>(
          `select ${TURN_COLUMNS} from chat_turns where chat_id = $1 and request_id = $2`,
          [chatId, requestId],
        ),
      );
      if (existing[0]) return { turn: toRecord(existing[0]), created: false };

      try {
        const rows = await db.withUserScope(userId, (session) =>
          session.query<TurnRow>(
            `insert into chat_turns (chat_id, user_id, request_id, status, content, attachments, images, model)
             values ($1, $2, $3, 'accepted', $4, $5::jsonb, $6::jsonb, $7)
             returning ${TURN_COLUMNS}`,
            [
              chatId,
              userId,
              requestId,
              intent.content,
              intent.attachments === undefined ? null : JSON.stringify(intent.attachments),
              intent.images === undefined ? null : JSON.stringify(intent.images),
              intent.model ?? null,
            ],
          ),
        );
        return { turn: toRecord(rows[0]!), created: true };
      } catch (err) {
        // Either request_id raced another retry (identical intent — answer with that row), or a
        // different turn holds the chat's unfinished slot (refuse, and name it).
        if (!isUniqueViolation(err)) throw err;
        const replay = await db.withUserScope(userId, (session) =>
          session.query<TurnRow>(
            `select ${TURN_COLUMNS} from chat_turns where chat_id = $1 and request_id = $2`,
            [chatId, requestId],
          ),
        );
        if (replay[0]) return { turn: toRecord(replay[0]), created: false };
        throw new ChatTurnBusyError(await readUnfinished(userId, chatId));
      }
    },

    async claim(userId, chatId, turnId) {
      const rows = await db.withUserScope(userId, (session) =>
        session.query<TurnRow>(
          `update chat_turns set status = 'running', started_at = now()
            where turn_id = $1 and chat_id = $2 and status = 'accepted'
            returning ${TURN_COLUMNS}`,
          [turnId, chatId],
        ),
      );
      return rows[0] ? toRecord(rows[0]) : undefined;
    },

    async loadIntent(userId, chatId, turnId) {
      const rows = await db.withUserScope(userId, (session) =>
        session.query<{
          content: string | null;
          attachments: unknown;
          images: unknown;
          model: string | null;
        }>(
          `select content, attachments, images, model from chat_turns where turn_id = $1 and chat_id = $2`,
          [turnId, chatId],
        ),
      );
      const row = rows[0];
      if (!row || row.content === null) return undefined;
      return {
        content: row.content,
        ...(row.attachments ? { attachments: row.attachments } : {}),
        ...(row.images ? { images: row.images } : {}),
        ...(row.model ? { model: row.model } : {}),
      };
    },

    async complete(userId, chatId, turnId, outcome) {
      const rows = await db.withUserScope(userId, (session) =>
        session.query<TurnRow>(
          `update chat_turns
              set status = $3, error = $4, finished_at = now(),
                  content = null, attachments = null, images = null, model = null
            where turn_id = $1 and chat_id = $2 and status in ('accepted','running')
            returning ${TURN_COLUMNS}`,
          [turnId, chatId, outcome.status, outcome.error ?? null],
        ),
      );
      if (rows[0]) return toRecord(rows[0]);
      // Already terminal (or never existed): return whatever is there so a repeated call is a
      // read, not a failure. A worker whose response died mid-write retries exactly this way.
      const existing = await db.withUserScope(userId, (session) =>
        session.query<TurnRow>(
          `select ${TURN_COLUMNS} from chat_turns where turn_id = $1 and chat_id = $2`,
          [turnId, chatId],
        ),
      );
      return existing[0] ? toRecord(existing[0]) : undefined;
    },

    async get(userId, chatId, turnId) {
      const rows = await db.withUserScope(userId, (session) =>
        session.query<TurnRow>(
          `select ${TURN_COLUMNS} from chat_turns where turn_id = $1 and chat_id = $2`,
          [turnId, chatId],
        ),
      );
      return rows[0] ? toRecord(rows[0]) : undefined;
    },

    active(userId, chatId) {
      return readUnfinished(userId, chatId);
    },

    async interruptUnfinished() {
      // Runs before the HTTP server accepts anything, so there is no concurrent writer to fence
      // against — but each user still gets its own scope, because chat_turns is RLS-forced and a
      // system-scoped update would match no rows at all.
      const users = await db.withSystemScope((session) =>
        session.query<{ user_id: string }>('select user_id from users'),
      );
      let settled = 0;
      for (const { user_id: userId } of users) {
        const rows = await db.withUserScope(userId, (session) =>
          session.query<{ turn_id: string }>(
            `update chat_turns
                set status = 'interrupted', error = 'Server restarted while this turn was running',
                    finished_at = now(), content = null, attachments = null, images = null, model = null
              where status in ('accepted','running')
              returning turn_id`,
          ),
        );
        settled += rows.length;
      }
      return settled;
    },
  };
}
