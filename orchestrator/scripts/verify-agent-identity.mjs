// Proves Block A's agent-identity wiring (docs/agent-sql.md): the optional second Postgres
// identity is constructed correctly from env, is scoped per-request on its own pool, and stays
// off without disturbing the app pool. The fake sits at the boundary only — a pg-shaped pool
// factory (docs/verification.md), never a stub of the module under test. The permission boundary
// itself is proven separately, against the real database, by db/checks/verify_agent_boundary.sql.

import { startAgentDatabase } from '../dist/io/agentDatabase.js';
import { createPostgresClient } from '../dist/io/postgres.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

function createFakePool() {
  const setConfigCalls = [];
  let closed = false;
  return {
    setConfigCalls,
    get closed() {
      return closed;
    },
    async connect() {
      let scopedUserId;
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) {
            scopedUserId = params[0];
            setConfigCalls.push(scopedUserId);
            return { rows: [] };
          }
          throw new Error(`fake client got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
    async query(sql) {
      if (sql.includes('current_user')) {
        return { rows: [{ who: 'dibbler_agent', statement_timeout: '30s' }] };
      }
      throw new Error(`fake pool got an unexpected probe query: ${sql}`);
    },
    async end() {
      closed = true;
    },
  };
}

const baseEnv = { DIBBLER_PG_HOST: 'postgres', DIBBLER_PG_DATABASE: 'dibbler' };
const agentEnv = { ...baseEnv, DIBBLER_PG_AGENT_USER: 'dibbler_agent', DIBBLER_AGENT_APP_PASSWORD: 'secret' };

// 1. OFF when the env vars are absent — no pool constructed, undefined returned.
{
  let constructed = 0;
  const client = await startAgentDatabase(baseEnv, () => {
    constructed++;
    return createFakePool();
  });
  assert(client === undefined, 'no agent vars -> startAgentDatabase returns undefined');
  assert(constructed === 0, 'no agent vars -> no pool is constructed');
}

// 2. Constructed with the agent identity when the vars are present; 3. scoped on its own pool.
{
  let config;
  const fake = createFakePool();
  const client = await startAgentDatabase(agentEnv, (c) => {
    config = c;
    return fake;
  });
  assert(client !== undefined, 'agent vars present -> a client is returned');
  assert(config.user === 'dibbler_agent', 'pool is built with the agent role');
  assert(config.password === 'secret', 'pool is built with the agent password');
  assert(config.max === 3, 'agent pool is connection-bounded (max 3)');
  assert(config.application_name === 'dibbler-agent', 'agent pool is tagged for pg_stat_activity');

  await client.withUserScope('11111111-1111-1111-1111-111111111111', async () => undefined);
  assert(
    fake.setConfigCalls.length === 1 && fake.setConfigCalls[0] === '11111111-1111-1111-1111-111111111111',
    'withUserScope scopes the request on the agent pool',
  );
}

// 4. Two clients, two pools, no cross-talk between their scoping.
{
  const appPool = createFakePool();
  const agentFake = createFakePool();
  const app = createPostgresClient(appPool);
  const agent = await startAgentDatabase(agentEnv, () => agentFake);
  await app.withUserScope('app-user', async () => undefined);
  await agent.withUserScope('agent-user', async () => undefined);
  assert(appPool.setConfigCalls.length === 1 && appPool.setConfigCalls[0] === 'app-user', 'app client scopes on the app pool');
  assert(
    agentFake.setConfigCalls.length === 1 && agentFake.setConfigCalls[0] === 'agent-user',
    'agent client scopes on the agent pool, never the app pool',
  );
}

// 5. A failed identity probe disables agent SQL and closes the pool instead of throwing.
{
  const fake = createFakePool();
  fake.query = async () => {
    throw new Error('role "dibbler_agent" does not exist');
  };
  const client = await startAgentDatabase(agentEnv, () => fake);
  assert(client === undefined, 'a failed identity probe disables agent SQL instead of throwing');
  assert(fake.closed === true, 'a failed probe closes the unused pool');
}

if (process.exitCode) {
  console.error('\nagent identity verification FAILED');
  process.exit(1);
}
console.log('\nagent identity verification passed');
