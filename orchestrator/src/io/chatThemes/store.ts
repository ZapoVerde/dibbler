/**
 * @file orchestrator/src/io/chatThemes/store.ts
 * @stamp 2026-11-13
 * @architectural-role IO Wrapper — one chat's visual-theme library and cursor
 * @description
 * Every user-scoped read and write for `chat_themes` and the four theme columns on `chat_sessions`.
 * The worker scans enabled sessions with system scope only to learn *which* (user, chat) pairs to
 * process; every content read and every write then runs through `withUserScope`, so RLS is the
 * same boundary the chat routes use. A theme id belonging to another member is invisible, not
 * forbidden.
 *
 * The cursor is an assistant-message timestamp, not an id: the worker asks "is there a newer
 * assistant row than the last one I considered?", which survives edits and regenerations without a
 * join. `recordRun` advances it, and the current theme/error are updated in the same call so the UI
 * has one row to read.
 *
 * @api-declaration
 * createChatThemeStore(db) -> {
 *   state, snapshot, enabledSessions, latestAssistant,
 *   setEnabled, setCurrent, recordRun,
 *   insertTheme, markReady, markFailed, theme
 * }
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { PostgresClient } from '../postgres.js';
import type {
  ChatTheme,
  ChatThemeInput,
  ChatThemeSession,
  ChatThemeSnapshot,
  ChatThemeState,
} from './types.js';

interface ThemeRow {
  theme_id: string;
  chat_id: string;
  theme_key: string;
  name: string;
  description: string;
  scene: string;
  image_path: string | null;
  status: ChatTheme['status'];
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

interface SessionRow {
  theme_enabled: boolean;
  theme_id: string | null;
  theme_last_message_at: string | null;
  theme_error: string | null;
}

const THEME_COLUMNS =
  'theme_id, chat_id, theme_key, name, description, scene, image_path, status, last_error, created_at, updated_at';

function toTheme(row: ThemeRow): ChatTheme {
  return {
    themeId: row.theme_id,
    chatId: row.chat_id,
    themeKey: row.theme_key,
    name: row.name,
    description: row.description,
    scene: row.scene,
    imagePath: row.image_path,
    status: row.status,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createChatThemeStore(db: PostgresClient) {
  async function load(userId: string, chatId: string): Promise<ChatThemeSnapshot | undefined> {
    return db.withUserScope(userId, async (session) => {
      const sessions = await session.query<SessionRow>(
        'select theme_enabled, theme_id, theme_last_message_at, theme_error from chat_sessions where chat_id = $1',
        [chatId],
      );
      const row = sessions[0];
      if (!row) return undefined;
      const themes = await session.query<ThemeRow>(
        `select ${THEME_COLUMNS} from chat_themes where chat_id = $1 order by created_at desc, theme_id desc`,
        [chatId],
      );
      return {
        chatId,
        userId,
        enabled: row.theme_enabled,
        currentThemeId: row.theme_id,
        lastMessageAt: row.theme_last_message_at,
        error: row.theme_error,
        themes: themes.map(toTheme),
      };
    });
  }

  return {
    async state(userId: string, chatId: string): Promise<ChatThemeState | undefined> {
      const snapshot = await load(userId, chatId);
      if (!snapshot) return undefined;
      return {
        enabled: snapshot.enabled,
        currentThemeId: snapshot.currentThemeId,
        error: snapshot.error,
        themes: snapshot.themes,
      };
    },

    snapshot: load,

    /** The worker's only cross-user read: which chats opted in and where their cursor is.
     *
     *  `withSystemScope` deliberately cannot be used for `chat_sessions`: it does not set
     *  `app.current_user_id`, so the user_scoped policy would silently return no rows (the warning
     *  at the top of io/postgres.ts). The scan therefore takes the (RLS-exempt) user list and opens
     *  one user scope per member — a handful of indexed queries, and the same policy every other
     *  chat read uses. */
    async enabledSessions(): Promise<ChatThemeSession[]> {
      const users = await db.withSystemScope((session) =>
        session.query<{ user_id: string }>('select user_id from users order by user_id'),
      );
      const sessions: ChatThemeSession[] = [];
      for (const { user_id: userId } of users) {
        const rows = await db.withUserScope(userId, (session) => session.query<{
          chat_id: string;
          theme_last_message_at: string | null;
        }>(
          `select chat_id, theme_last_message_at
             from chat_sessions
            where theme_enabled
            order by theme_last_message_at nulls first, chat_id`,
        ));
        for (const row of rows) {
          sessions.push({ chatId: row.chat_id, userId, lastMessageAt: row.theme_last_message_at });
        }
      }
      return sessions.sort((a, b) => {
        const left = a.lastMessageAt ?? '';
        const right = b.lastMessageAt ?? '';
        return left.localeCompare(right) || a.chatId.localeCompare(b.chatId);
      });
    },

    /** The newest assistant message newer than the cursor, if any. Content is returned so the
     *  worker does not pay a second read for the message that triggered it. */
    async latestAssistant(
      userId: string,
      chatId: string,
      after: string | null,
    ): Promise<{ messageId: string; content: string; createdAt: string } | undefined> {
      const rows = await db.withUserScope(userId, (session) => session.query<{
        message_id: string;
        content: string;
        created_at: string;
      }>(
        `select message_id, content, created_at
           from chat_messages
          where chat_id = $1
            and role = 'assistant'
            and ($2::timestamptz is null or created_at > $2::timestamptz)
          order by created_at desc, message_id desc
          limit 1`,
        [chatId, after],
      ));
      const row = rows[0];
      return row ? { messageId: row.message_id, content: row.content, createdAt: row.created_at } : undefined;
    },

    /** Enabling resets the cursor so the next tick looks at the chat's latest assistant message;
     *  disabling leaves the cursor and the current theme in place, so a re-enable is cheap. */
    async setEnabled(userId: string, chatId: string, enabled: boolean): Promise<boolean> {
      const rows = await db.withUserScope(userId, (session) => session.query<{ chat_id: string }>(
        `update chat_sessions
            set theme_enabled = $2,
                theme_last_message_at = case when $2 and not theme_enabled then null else theme_last_message_at end,
                theme_error = case when $2 then null else theme_error end
          where chat_id = $1
          returning chat_id`,
        [chatId, enabled],
      ));
      return rows.length > 0;
    },

    async setCurrent(userId: string, chatId: string, themeId: string | null): Promise<boolean> {
      const rows = await db.withUserScope(userId, (session) => session.query<{ chat_id: string }>(
        'update chat_sessions set theme_id = $2 where chat_id = $1 returning chat_id',
        [chatId, themeId],
      ));
      return rows.length > 0;
    },

    async recordRun(
      userId: string,
      chatId: string,
      lastMessageAt: string,
      error: string | null,
    ): Promise<void> {
      await db.withUserScope(userId, (session) => session.query(
        'update chat_sessions set theme_last_message_at = $2, theme_error = $3 where chat_id = $1',
        [chatId, lastMessageAt, error],
      ));
    },

    /** `on conflict do nothing` makes a duplicate key a no-op rather than a second theme; the
     *  pipeline chooses a unique key from the current library before calling. */
    async insertTheme(userId: string, chatId: string, input: ChatThemeInput): Promise<ChatTheme | undefined> {
      return db.withUserScope(userId, async (session) => {
        const rows = await session.query<ThemeRow>(
          `insert into chat_themes (chat_id, user_id, theme_key, name, description, scene)
           values ($1, $2, $3, $4, $5, $6)
           on conflict (chat_id, theme_key) do nothing
           returning ${THEME_COLUMNS}`,
          [chatId, userId, input.themeKey, input.name, input.description, input.scene],
        );
        return rows[0] ? toTheme(rows[0]) : undefined;
      });
    },

    async markReady(userId: string, themeId: string, imagePath: string): Promise<ChatTheme | undefined> {
      return db.withUserScope(userId, async (session) => {
        const rows = await session.query<ThemeRow>(
          `update chat_themes
              set status = 'ready', image_path = $3, last_error = null, updated_at = now()
            where theme_id = $1 and user_id = $2
            returning ${THEME_COLUMNS}`,
          [themeId, userId, imagePath],
        );
        return rows[0] ? toTheme(rows[0]) : undefined;
      });
    },

    async markFailed(userId: string, themeId: string, error: string): Promise<void> {
      await db.withUserScope(userId, (session) => session.query(
        `update chat_themes
            set status = 'failed', last_error = $3, updated_at = now()
          where theme_id = $1 and user_id = $2`,
        [themeId, userId, error.slice(0, 500)],
      ));
    },

    async theme(userId: string, chatId: string, themeId: string): Promise<ChatTheme | undefined> {
      return db.withUserScope(userId, async (session) => {
        const rows = await session.query<ThemeRow>(
          `select ${THEME_COLUMNS} from chat_themes where theme_id = $1 and chat_id = $2`,
          [themeId, chatId],
        );
        return rows[0] ? toTheme(rows[0]) : undefined;
      });
    },
  };
}

export type ChatThemeStore = ReturnType<typeof createChatThemeStore>;
