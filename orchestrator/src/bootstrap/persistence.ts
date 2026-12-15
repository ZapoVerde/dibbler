/**
 * @file orchestrator/src/bootstrap/persistence.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — opens the Postgres pools and constructs the stores over them
 * @description
 * The third startup phase. It owns the two connections this process opens: the shared app pool and
 * the optional agent SQL identity. Everything below it is a store over that app connection, in the
 * original composition-root order. The agent identity is returned separately and deliberately not
 * added to the store set that plugins receive — only createCoreTools (bootstrap/tooling.ts) sees
 * it, so broad agent data access cannot widen a plugin that didn't ask for it.
 *
 * This module does no credential resolution, connection seeding, or background work. Those are
 * later phases whose ordering is behaviour; keeping the pools here only means the socket is opened
 * at the same point it always was.
 *
 * @api-declaration
 * createPersistence() — constructs the app pool, the optional agent pool (awaiting its probe), and
 * every store that shares the app connection. Throws if a required DIBBLER_PG_* env var is absent.
 *
 * @contract
 *   assertions:
 *     purity:          impure (opens Postgres pools, reads env)
 *     state_ownership: [the app pg.Pool and the optional agent pg.Pool this process owns]
 *     external_io:     [Postgres]
 */

import { Pool } from 'pg';
import { requireEnv } from './environment.js';
import { createPostgresClient } from '../io/postgres.js';
import { startAgentDatabase } from '../io/agentDatabase.js';
import { startMemberOpsDatabase } from '../io/memberOpsDatabase.js';
import { createFieldCipher } from '../io/fieldCipher.js';
import { createProviderCredentialStore } from '../io/providerCredentials.js';
import { createUserCredentialStore } from '../io/userCredentials.js';
import { createUserGithubSettingsStore } from '../io/userGithubSettings.js';
import { createUserIntegrationSettingsStore } from '../io/userIntegrationSettings.js';
import { createOrchestratorSettingsStore } from '../io/orchestratorSettings.js';
import { createUserIntegrationResolver } from '../io/userIntegrations.js';
import { createOAuthStateSigner } from '../io/oauthState.js';
import { createApiKeyStore } from '../server/apiKeyStore.js';
import { createAccessIdentityResolver } from '../io/accessIdentity.js';
import { createUserAdminStore } from '../io/users.js';

export interface PersistenceContext {
  db: ReturnType<typeof createPostgresClient>;
  agentDb: Awaited<ReturnType<typeof startAgentDatabase>>;
  /** The second Postgres identity that may write users.is_admin / private_sections. Undefined when
   *  its secret is unset — the Users panel then lists members but cannot change a role, and says so
   *  (db/migrations/0126_member_role_separation.sh, io/memberOpsDatabase.ts). */
  memberOpsDb: Awaited<ReturnType<typeof startMemberOpsDatabase>>;
  cipher: ReturnType<typeof createFieldCipher>;
  credentials: ReturnType<typeof createProviderCredentialStore>;
  userCredentials: ReturnType<typeof createUserCredentialStore>;
  userGithubSettings: ReturnType<typeof createUserGithubSettingsStore>;
  userIntegrationSettings: ReturnType<typeof createUserIntegrationSettingsStore>;
  settings: ReturnType<typeof createOrchestratorSettingsStore>;
  userIntegrations: ReturnType<typeof createUserIntegrationResolver>;
  oauthState: ReturnType<typeof createOAuthStateSigner>;
  /** The shared key store and the Access resolver. Lifted into this phase, not the chat one,
   *  because they are authentication infrastructure rather than chat state: a package's routes
   *  need them at load time, and plugins load before the chat runtime exists. */
  apiKeys: ReturnType<typeof createApiKeyStore>;
  accessIdentity: ReturnType<typeof createAccessIdentityResolver>;
}

export async function createPersistence(): Promise<PersistenceContext> {
  const pool = new Pool({
    host: requireEnv('DIBBLER_PG_HOST'),
    port: Number(process.env.DIBBLER_PG_PORT ?? 5432),
    database: requireEnv('DIBBLER_PG_DATABASE'),
    user: requireEnv('DIBBLER_PG_APP_USER'),
    password: requireEnv('DIBBLER_APP_PASSWORD'),
  });
  const db = createPostgresClient(pool);

  // The optional second identity the agent's own SQL runs as (docs/agent-sql.md Blocks A/B). It
  // is captured here and used only by createCoreTools — never passed to a plugin. Unset env vars
  // leave it undefined (agent SQL off); a probe failure is logged and the app continues.
  const agentDb = await startAgentDatabase();
  // The role separation from 0126: a package holding `db` must not be able to grant itself admin,
  // so the privileged write lives on its own connection.
  const memberOpsDb = await startMemberOpsDatabase();

  const cipher = createFieldCipher();
  const credentials = createProviderCredentialStore(db, cipher);
  // Per-user secrets (GitHub PAT) live in their own RLS-scoped table, unlike the deployment-wide
  // provider_credentials above — see io/userCredentials.ts.
  const userCredentials = createUserCredentialStore(db, cipher);
  // Per-user, plaintext GitHub write preference — separate from the token above because it is
  // configuration, not a secret (§13), but scoped by the same RLS policy. Defaults to read-only.
  const userGithubSettings = createUserGithubSettingsStore(db);
  // Per-user, non-secret integration configuration (which calendar, which Notion data source).
  // Same RLS boundary; no household fallback.
  const userIntegrationSettings = createUserIntegrationSettingsStore(db);
  const settings = createOrchestratorSettingsStore(db);
  // Resolves each member's own Gmail/Calendar/Notion client from their own credential. One
  // instance for the process so its per-user access-token caches are shared by tools and loops.
  const userIntegrations = createUserIntegrationResolver({
    credentials,
    settings,
    userCredentials,
    userIntegrationSettings,
  });
  // Signs the OAuth state that carries the initiating member through Google's redirect. Derived
  // from the existing deployment secret, so no new required env var on a cold start.
  const oauthState = createOAuthStateSigner(requireEnv('DIBBLER_FIELD_ENCRYPTION_KEY'));
  // SEQTA's three stores are constructed by the School package now, from the db and cipher this phase
  // hands it. Nothing in core holds a reference to them: the School tab's routes and loops all live
  // in that package, which is what makes the capability removable.

  // Authentication is constructed here rather than in the chat phase so a package can authenticate
  // its own routes: plugins load before the chat runtime, and handing them the request identity is
  // the one thing they need from it.
  const usersStore = createUserAdminStore(db, memberOpsDb);
  const apiKeys = createApiKeyStore(requireEnv('DIBBLER_API_KEYS'));
  const accessIdentity = createAccessIdentityResolver(
    process.env,
    (email) => usersStore.emailToUserId(email),
  );

  return {
    db,
    agentDb,
    memberOpsDb,
    cipher,
    credentials,
    userCredentials,
    userGithubSettings,
    userIntegrationSettings,
    settings,
    userIntegrations,
    oauthState,
    apiKeys,
    accessIdentity,
  };
}
