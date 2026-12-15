// Proves io/userCredentials.ts's per-user encryption store against a fake pool — no real
// Postgres, same style as verify-provider-credentials.mjs. The fake models RLS itself: rows are
// keyed by the user_id set through `select set_config('app.current_user_id', ...)`, and a write
// whose explicit user_id disagrees with that scope throws, exactly as the real user_scoped policy
// would. That makes the isolation assertions meaningful rather than tautological.

import { randomBytes } from 'node:crypto';
import { createFieldCipher } from '../dist/io/fieldCipher.js';
import { createPostgresClient } from '../dist/io/postgres.js';
import {
  USER_CREDENTIAL_NAMES,
  createUserCredentialStore,
  readUserCredential,
} from '../dist/io/userCredentials.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

// --- Fake pool: an in-memory user_credentials table with RLS-like scoping, plus the registry and
// consumer rows that now decide what list() returns (db/migrations/0113 + 0125) ---
function createFakePool(options = {}) {
  const rowsByUser = new Map(); // user_id -> Map<name, { ciphertext, label, updated_at }>
  let scopedUser = null;

  /** name -> owner. Seeded with the core vocabulary, which is what a real boot would have. */
  const registry = new Map(
    Object.entries(options.registry ?? Object.fromEntries(USER_CREDENTIAL_NAMES.map((n) => [n, 'core']))),
  );
  /** `${kind}:${name}` -> Set(pluginId) */
  const consumers = new Map(
    Object.entries(options.consumers ?? {}).map(([key, ids]) => [key, new Set(ids)]),
  );
  for (const name of registry.keys()) {
    const key = `user_credential:${name}`;
    if (!consumers.has(key) && registry.get(name) === 'core') consumers.set(key, new Set(['core']));
  }

  function rowsFor(userId) {
    if (!rowsByUser.has(userId)) rowsByUser.set(userId, new Map());
    return rowsByUser.get(userId);
  }

  return {
    rowsByUser,
    registry,
    consumers,
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          const q = sql.replace(/\s+/g, ' ').trim();

          if (q.includes("set_config('app.current_user_id'")) {
            scopedUser = params[0];
            return { rows: [] };
          }

          if (q.includes('insert into user_credentials')) {
            const [userId, name, ciphertext, label] = params;
            if (userId !== scopedUser) throw new Error('RLS: insert user_id does not match the current scope');
            rowsFor(userId).set(name, { ciphertext, label, updated_at: new Date().toISOString() });
            return { rows: [] };
          }

          if (q.includes('select ciphertext from user_credentials')) {
            const row = rowsFor(scopedUser).get(params[0]);
            return { rows: row ? [{ ciphertext: row.ciphertext }] : [] };
          }

          // list(): registry LEFT JOIN the caller's own rows LEFT JOIN consumers.
          if (q.includes('from user_credential_names r') && q.includes('left join key_consumers c')) {
            const [userId] = params;
            if (userId !== scopedUser) throw new Error('RLS: list user_id does not match the current scope');
            const rows = [...registry.entries()]
              .map(([name, owner]) => {
                const ids = [...(consumers.get(`user_credential:${name}`) ?? [])].sort();
                const row = rowsFor(userId).get(name);
                return {
                  name,
                  updated_at: row ? row.updated_at : null,
                  label: row ? row.label : null,
                  used_by: ids,
                  owner,
                };
              })
              .sort((a, b) => a.name.localeCompare(b.name));
            return { rows };
          }

          if (q.includes('delete from user_credentials')) {
            const [userId, name] = params;
            if (userId !== scopedUser) throw new Error('RLS: delete user_id does not match the current scope');
            rowsFor(userId).delete(name);
            return { rows: [] };
          }

          throw new Error(`fake pool got an unexpected query: ${q}`);
        },
        release() {},
      };
    },
  };
}

const cipher = createFieldCipher({ DIBBLER_FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64') });
const pool = createFakePool();
const db = createPostgresClient(pool);
const store = createUserCredentialStore(db, cipher);

const ALICE = '11111111-1111-1111-1111-111111111111';
const BOB = '22222222-2222-2222-2222-222222222222';

// --- vocabulary + initial state ---
{
  assert(USER_CREDENTIAL_NAMES.includes('github_token'), 'github_token is in the closed per-user vocabulary');
  const summaries = await store.list(ALICE);
  assert(summaries.length === USER_CREDENTIAL_NAMES.length, 'list() returns every registered per-user name');
  assert(summaries.every((s) => s.configured === false), 'every per-user credential starts unconfigured');
  assert(
    summaries.every((s) => Array.isArray(s.usedBy) && s.usedBy.length > 0),
    'every listed per-user credential names the packages that consume it',
  );
}

// --- list() is registry-driven, and stays inside the caller's own rows ---
{
  const pkgPool = createFakePool({
    registry: { github_token: 'github', hotmail_token: 'mailbox', ex_package_token: 'gone' },
    consumers: {
      'user_credential:github_token': ['github'],
      'user_credential:hotmail_token': ['mailbox'],
      // ex_package_token is registered but nothing consumes it: its package is gone.
    },
  });
  const pkgStore = createUserCredentialStore(createPostgresClient(pkgPool), cipher);
  const names = (await pkgStore.list(ALICE)).map((row) => row.name);

  assert(names.includes('hotmail_token'), "a package-declared per-member credential appears in the caller's list");
  assert(
    names.includes('ex_package_token'),
    'a registered name is listed even when nothing consumes it, so a leftover value is findable rather than hidden',
  );
  assert(
    (await pkgStore.list(ALICE)).find((row) => row.name === 'ex_package_token').usedBy.length === 0,
    'and its empty used-by column is what shows the declaring package is gone',
  );
  assert(
    !USER_CREDENTIAL_NAMES.includes('hotmail_token'),
    'the test is meaningful: that name is genuinely absent from the core constant',
  );
}

// --- set() encrypts at rest and resolve() round-trips ---
{
  await store.set(ALICE, 'github_token', 'ghp_alice_secret', 'octocat');
  const row = pool.rowsByUser.get(ALICE).get('github_token');
  assert(row.ciphertext !== 'ghp_alice_secret', 'set() stores ciphertext, not plaintext');
  assert(row.label === 'octocat', 'set() records the non-secret display label');

  const resolved = await store.resolve(ALICE, 'github_token');
  assert(resolved === 'ghp_alice_secret', 'resolve() decrypts the caller\'s own token');

  const [summary] = await store.list(ALICE);
  assert(summary.configured === true && summary.label === 'octocat', 'list() reports configured + label');
  assert(summary.updatedAt !== null, 'list() reports updatedAt');
}

// --- another user cannot see or overwrite it ---
{
  const bobResolved = await store.resolve(BOB, 'github_token');
  assert(bobResolved === undefined, 'user B cannot resolve user A\'s token');
  const bobSummary = (await store.list(BOB)).find((s) => s.name === 'github_token');
  assert(bobSummary.configured === false, 'user B sees the credential as unconfigured');

  await store.set(BOB, 'github_token', 'ghp_bob_secret', 'hubot');
  assert((await store.resolve(ALICE, 'github_token')) === 'ghp_alice_secret', 'user B\'s set() does not overwrite user A');
  assert((await store.resolve(BOB, 'github_token')) === 'ghp_bob_secret', 'user B reads back their own token');
}

// --- readUserCredential() uses an already-scoped session (the tool-handler path) ---
{
  const viaSession = await db.withUserScope(ALICE, (session) =>
    readUserCredential(session, 'github_token', cipher),
  );
  assert(viaSession === 'ghp_alice_secret', 'readUserCredential() reads through the caller\'s scoped session');
}

// --- list() never leaks plaintext or ciphertext ---
{
  const serialized = JSON.stringify(await store.list(ALICE));
  assert(!serialized.includes('ghp_alice_secret'), 'list() output never contains plaintext');
  assert(
    !serialized.includes(pool.rowsByUser.get(ALICE).get('github_token').ciphertext),
    'list() output never contains ciphertext',
  );
}

// --- delete() disconnects only that user ---
{
  await store.delete(ALICE, 'github_token');
  assert((await store.resolve(ALICE, 'github_token')) === undefined, 'delete() removes the caller\'s token');
  assert((await store.resolve(BOB, 'github_token')) === 'ghp_bob_secret', 'delete() leaves another user\'s token intact');
}

if (process.exitCode) {
  console.error('\nuser credentials verification FAILED');
  process.exit(1);
}
console.log('\nuser credentials verification passed');
