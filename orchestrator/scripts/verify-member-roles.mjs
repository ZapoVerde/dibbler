// Proves io/memberOpsDatabase.ts and the role-separation wiring in io/users.ts — the shape that
// replaced the failing RLS design (db/migrations/0126_member_role_separation.sh).
//
// What is asserted is deliberately about *wiring*, not privilege: whether Postgres actually refuses
// a column write is a property of the grants, and the deployment's table-metadata check asserts
// that against the live database. This suite checks the two things a fake can see and a review would
// otherwise miss:
//
//   1. A role write goes through the ops connection and the `app_member_apply_role` door — never a
//      plain `update users set is_admin`. If a future edit puts the column back into update(), the
//      real database would reject it and this catches it before that.
//   2. A deployment with no ops connection fails loudly with a message naming the missing secret,
//      instead of a write that appears to work and does nothing.
//
// Run: node orchestrator/scripts/verify-member-roles.mjs   (after `npm run build`)

import { createPostgresClient } from '../dist/io/postgres.js';
import { startMemberOpsDatabase } from '../dist/io/memberOpsDatabase.js';
import { createUserAdminStore } from '../dist/io/users.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const MEMBER = 'aaaa0000-0000-0000-0000-000000000001';
const COLUMNS = 'user_id, name, email, is_admin, private_sections, email_synced_at';

/** Both pools, recording every statement so the test can assert on what was sent where. */
function createFakePools() {
  const row = {
    user_id: MEMBER,
    name: 'Dana',
    email: 'dana@example.com',
    is_admin: false,
    private_sections: false,
    email_synced_at: null,
  };
  const appSql = [];
  const opsSql = [];

  function handler(recorded) {
    return async (sql, params = []) => {
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
      const q = sql.replace(/\s+/g, ' ').trim();
      recorded.push({ q, params });

      if (q.startsWith('select') && q.includes('from users where user_id')) return { rows: [row] };
      if (q.includes('app_member_apply_role')) {
        // Model the door: flag writes land on the row, and a null means "leave as it is".
        const [, admin, priv] = params;
        if (admin !== null && admin !== undefined) row.is_admin = admin;
        if (priv !== null && priv !== undefined) row.private_sections = priv;
        return { rows: [{}] };
      }
      if (q.startsWith('update users set')) {
        // A real database would refuse is_admin here (no column grant). If the store ever sends it,
        // this fake fails the assertion rather than pretending it worked.
        //
        // Only the SET clause counts: `returning user_id, name, … is_admin …` legitimately names the
        // column, and reading it back is allowed — writing it is not.
        const assignment = q.slice(0, q.indexOf(' where '));
        if (assignment.includes('is_admin') || assignment.includes('private_sections')) {
          throw new Error(`insufficient_privilege: the app role may not write ${assignment}`);
        }
        return { rows: [row] };
      }
      if (q.startsWith('insert into users')) {
        const columnList = q.slice(0, q.indexOf(' returning '));
        if (columnList.includes('is_admin') || columnList.includes('private_sections')) {
          throw new Error('insufficient_privilege: the app role may not insert is_admin');
        }
        return { rows: [row] };
      }
      throw new Error(`unexpected SQL: ${q}`);
    };
  }

  return {
    row,
    appSql,
    opsSql,
    appPool: {
      async connect() {
        return { query: handler(appSql), release() {} };
      },
    },
    opsPool: {
      async connect() {
        return { query: handler(opsSql), release() {} };
      },
    },
  };
}

// --- 1. granting admin goes through the door, on the ops connection ------------------------
{
  const { appPool, opsPool, appSql, opsSql, row } = createFakePools();
  const store = createUserAdminStore(createPostgresClient(appPool), createPostgresClient(opsPool));

  const updated = await store.update(MEMBER, { isAdmin: true });

  assert(updated?.isAdmin === true, 'granting admin returns the updated member');
  assert(
    opsSql.some((entry) => entry.q.includes('app_member_apply_role')),
    'the role write went through the ops connection and the door',
  );
  assert(
    !appSql.some((entry) => entry.q.includes('is_admin') && entry.q.includes('set is_admin')),
    'and never as a plain `set is_admin` on the app connection — which the real database would refuse',
  );
  assert(
    opsSql.some((entry) => entry.params[1] === true),
    'the door received the new flag as its own parameter',
  );
  assert(row.is_admin === true, 'and the row reflects it');
}

// --- 2. a rename stays on the app connection -----------------------------------------------
{
  const { appPool, opsPool, appSql, opsSql } = createFakePools();
  const store = createUserAdminStore(createPostgresClient(appPool), createPostgresClient(opsPool));

  await store.update(MEMBER, { name: 'Renamed' });

  assert(
    appSql.some((entry) => entry.q.startsWith('update users set') && entry.q.includes('name')),
    'a rename is a column the app role may write, so it stays on the app connection',
  );
  assert(
    !opsSql.some((entry) => entry.q.includes('app_member_apply_role')),
    'and it does not touch the ops connection at all',
  );
}

// --- 3. a patch touching both uses both, and neither leaks into the other ------------------
{
  const { appPool, opsPool, appSql, opsSql } = createFakePools();
  const store = createUserAdminStore(createPostgresClient(appPool), createPostgresClient(opsPool));

  await store.update(MEMBER, { name: 'Both', isAdmin: true });

  assert(
    opsSql.some((entry) => entry.q.includes('app_member_apply_role')) &&
      appSql.some((entry) => entry.q.startsWith('update users set') && entry.q.includes('name')),
    'a patch with a rename and a flag splits across the two connections, each doing what it may',
  );
  assert(
    !appSql.some((entry) => {
      // `returning is_admin` is a read and is allowed; the SET clause is what must not name it.
      const where = entry.q.indexOf(' where ');
      const assignment = where === -1 ? entry.q : entry.q.slice(0, where);
      return assignment.includes('is_admin');
    }),
    'and the app connection still never carries the privileged column in a SET clause',
  );
}

// --- 4. no ops connection means a loud failure, not a silent no-op -------------------------
{
  const { appPool } = createFakePools();
  const store = createUserAdminStore(createPostgresClient(appPool));

  let message = '';
  try {
    await store.update(MEMBER, { isAdmin: true });
  } catch (err) {
    message = err instanceof Error ? err.message : String(err);
  }
  assert(message.length > 0, 'a role write without an ops connection throws');
  assert(
    message.includes('DIBBLER_MEMBER_OPS_PASSWORD'),
    'and the message names the secret to set, rather than describing a database error',
  );

  // A rename still works, so an unconfigured deployment keeps the panel it can still use.
  const renamed = await store.update(MEMBER, { name: 'Still works' });
  assert(renamed !== undefined, 'while a rename on the same deployment still succeeds');
}

// --- 5. create() writes only the columns the app role holds, then uses the door -----------
{
  const { appPool, opsPool, appSql, opsSql } = createFakePools();
  // The insert returns a row without flags; the ops pool's findById re-read supplies the update.
  const store = createUserAdminStore(createPostgresClient(appPool), createPostgresClient(opsPool));

  await store.create({ name: 'New member', email: 'new@example.com', isAdmin: true });

  const insert = appSql.find((entry) => entry.q.startsWith('insert into users'));
  assert(insert !== undefined, 'the member row is inserted');
  const columnList = insert.q.slice(0, insert.q.indexOf(' returning '));
  assert(
    !columnList.includes('is_admin') && !columnList.includes('private_sections'),
    'the insert names only the columns dibbler_app may write — inserting is_admin is refused now',
  );
  assert(
    opsSql.some((entry) => entry.q.includes('app_member_apply_role')),
    'and the admin flag is granted afterwards through the door, which is what puts it in the audit trail',
  );
}

// --- 6. startMemberOpsDatabase: optional, and it proves which role it landed as -----------
{
  const disabled = await startMemberOpsDatabase({});
  assert(disabled === undefined, 'no password means no ops pool — the app still boots');

  const created = [];
  const fakeFactory = (config) => {
    created.push(config);
    return {
      async query() {
        return { rows: [{ role: 'dibbler_member_ops' }] };
      },
      async connect() {
        return { query: async () => ({ rows: [] }), release() {} };
      },
      async end() {},
    };
  };

  const pool = await startMemberOpsDatabase(
    {
      DIBBLER_MEMBER_OPS_PASSWORD: 'secret',
      DIBBLER_PG_HOST: 'postgres',
      DIBBLER_PG_DATABASE: 'dibbler',
    },
    fakeFactory,
  );
  assert(pool !== undefined, 'with a password it connects');
  assert(
    created[0].user === 'dibbler_member_ops',
    'always as the ops role, never as the app role',
  );

  // A password that lands as the wrong role is a misconfiguration, not a working connection: the
  // probe exists so it is reported at boot rather than at the first grant.
  const wrongRole = await startMemberOpsDatabase(
    { DIBBLER_MEMBER_OPS_PASSWORD: 'secret', DIBBLER_PG_HOST: 'p', DIBBLER_PG_DATABASE: 'd' },
    () => ({
      async query() {
        return { rows: [{ role: 'dibbler_app' }] };
      },
      async connect() {
        return { query: async () => ({ rows: [] }), release() {} };
      },
      async end() {},
    }),
  );
  assert(wrongRole === undefined, 'landing as the wrong role is refused rather than used');
}

if (process.exitCode) {
  console.error('\nmember role separation verification FAILED');
  process.exit(1);
}
console.log('\nmember role separation verification passed');
