// Proves io/userGithubSettings.ts's per-user write switch against a fake pool — no real Postgres,
// same style as verify-user-credentials.mjs. The fake models RLS itself: a row is readable only
// through the user_id set by `select set_config('app.current_user_id', ...)`, and a write whose
// explicit user_id disagrees with that scope throws. Default-false is the property that matters
// most here: a user who has never touched the switch must not be able to write.

import { createPostgresClient } from '../dist/io/postgres.js';
import {
  createUserGithubSettingsStore,
  readGithubWriteEnabled,
} from '../dist/io/userGithubSettings.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

function createFakePool() {
  const rowsByUser = new Map(); // user_id -> { write_enabled, updated_at }
  let scopedUser = null;

  return {
    rowsByUser,
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };

          if (sql.includes("set_config('app.current_user_id'")) {
            scopedUser = params[0];
            return { rows: [] };
          }

          if (sql.includes('insert into user_github_settings')) {
            const [userId, enabled] = params;
            if (userId !== scopedUser) throw new Error('RLS: insert user_id does not match the current scope');
            const row = { write_enabled: enabled, updated_at: new Date().toISOString() };
            rowsByUser.set(userId, row);
            return { rows: [row] };
          }

          if (sql.includes('from user_github_settings where user_id = $1')) {
            const [userId] = params;
            if (userId !== scopedUser) throw new Error('RLS: read user_id does not match the current scope');
            const row = rowsByUser.get(scopedUser);
            return { rows: row ? [row] : [] };
          }

          if (sql.includes('select write_enabled from user_github_settings')) {
            const row = rowsByUser.get(scopedUser);
            return { rows: row ? [{ write_enabled: row.write_enabled }] : [] };
          }

          throw new Error(`fake pool got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

const pool = createFakePool();
const db = createPostgresClient(pool);
const store = createUserGithubSettingsStore(db);

const ALICE = '11111111-1111-1111-1111-111111111111';
const BOB = '22222222-2222-2222-2222-222222222222';

// --- a user who never opted in is read-only, through both read paths ---
{
  const settings = await store.get(ALICE);
  assert(settings.writeEnabled === false, 'a missing row reads as writes disabled');
  assert(settings.updatedAt === null, 'a missing row reports no updated time');

  const viaSession = await db.withUserScope(ALICE, (session) => readGithubWriteEnabled(session));
  assert(viaSession === false, 'the session-scoped plugin read path also defaults to false');
}

// --- enabling writes persists and is visible through both paths ---
{
  const enabled = await store.setWriteEnabled(ALICE, true);
  assert(enabled.writeEnabled === true && enabled.updatedAt !== null, 'setWriteEnabled() returns the new state');

  assert((await store.get(ALICE)).writeEnabled === true, 'get() reads the stored opt-in');
  const viaSession = await db.withUserScope(ALICE, (session) => readGithubWriteEnabled(session));
  assert(viaSession === true, 'the session-scoped plugin read path sees the same opt-in');
}

// --- another user is unaffected ---
{
  assert((await store.get(BOB)).writeEnabled === false, 'user B stays read-only after user A opts in');
  const bobViaSession = await db.withUserScope(BOB, (session) => readGithubWriteEnabled(session));
  assert(bobViaSession === false, 'user B cannot inherit user A\'s write switch');
}

// --- disabling works, and updates are per-user ---
{
  await store.setWriteEnabled(BOB, true);
  assert((await store.get(ALICE)).writeEnabled === true, 'user B enabling writes does not change user A');
  assert((await store.get(BOB)).writeEnabled === true, 'user B reads back their own opt-in');

  const disabled = await store.setWriteEnabled(ALICE, false);
  assert(disabled.writeEnabled === false, 'setWriteEnabled(false) turns writes back off');
  assert((await store.get(BOB)).writeEnabled === true, 'disabling user A does not disable user B');
}
