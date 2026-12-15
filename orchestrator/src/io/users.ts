/**
 * @file orchestrator/src/io/users.ts
 * @stamp 2026-11-19
 * @architectural-role IO Wrapper — workspace membership, the admin flag, and the Access mapping
 * @description
 * `users` is the root of the RLS graph and is itself exempt (0002_schema.sql's own note), so this
 * store reads it through withSystemScope like io/orchestratorSettings.ts does, not withUserScope.
 * dibbler_agent holds nothing (0042_agent_role.sh), so the SQL agent can neither read nor mint a
 * member.
 *
 * --- Two writers, deliberately (db/migrations/0126_member_role_separation.sh) ---
 * `dibbler_app` is the role every package is handed as `deps.db`, and it used to hold `UPDATE` on
 * all of `users` — which meant a plugin could run `update users set is_admin = true` and promote
 * the whole household. RLS cannot fix that (policies are row predicates, and the loop readers run
 * unscoped), so the capability was moved instead of narrowed: `dibbler_app` now has column-level
 * UPDATE on the four columns the app legitimately writes, and the two privileged columns belong to
 * `dibbler_member_ops`, a second role only this module's admin path connects as.
 *
 * So this store takes two clients. `db` is the ordinary app connection: reads, and the four
 * unprivileged columns. `memberOps` is the second pool, used only for `app_member_apply_role`, the
 * security-definer function that writes `is_admin` and `private_sections` and records who did. A
 * caller with no ops client (a fixture, or a deployment whose ops secret is unset) gets a thrown
 * error that says exactly that, rather than a write that quietly did nothing.
 *
 * Three columns carry meaning now (db/migrations/0097_user_admin_email.sql):
 *
 *   - `is_admin` — the workspace's admin role. It decides who may administer the deployment
 *     (server/httpUtils.ts's isAdminAuthorized) and, as it always did, who may read the
 *     deployment-wide usage report. The static admin key is the second, break-glass path into the
 *     same surface, which is what makes flagging the first admin safe: you can always get back in
 *     through the door even if you flag nobody.
 *   - `private_sections` — may open Urge/Quotes. Deliberately NOT part of the admin role: an admin
 *     need not see anyone's private sections, and the person who does need not administer anything.
 *     It was `is_admin`'s literal value before 0097, which is why the two are split rather than
 *     reused.
 *   - `email` — the verified Cloudflare Access identity. It grants nothing on its own: Cloudflare
 *     must also admit the address at the edge. It exists so an already-verified identity can be
 *     resolved to a member without the hand-maintained DIBBLER_ACCESS_EMAILS map, which remains
 *     as bootstrap/break-glass (io/accessIdentity.ts).
 *
 * --- Open until configured ---
 * While nobody is flagged, every member is an admin. That is a bootstrap rule, not a permission
 * ladder: a fresh install needs no data step, and an install can never lock itself out of its own
 * admin surface. Clearing the last flag re-opens administration rather than closing it, so there
 * is deliberately no "last admin" guard — refusing the demotion would make the restriction
 * impossible to switch back off from the UI.
 *
 * The `system` row (0049_prompt_stacks.sql) never authenticates. It is excluded from every list
 * and from the "is anyone flagged" test; counting it would let a stray flag on a non-human row
 * demote every real member.
 *
 * isAdminIn(session, userId) exists so a caller already inside a transaction (a tool handler, which
 * loop.ts runs in one withUserScope) can check the flag without opening a second pooled connection.
 *
 * @api-declaration
 * UserSummary — the wire shape { userId, name, email, isAdmin, privateSections, accessSyncedAt }
 * MAX_MEMBER_NAME_LENGTH — the one display-name cap, shared by the member and admin write paths
 * createUserAdminStore(db) — .list(), .findById(), .create(), .update(), .clearEmail(),
 *   .markEmailSynced(), .isAdmin(), .setAdmin(), .emailToUserId()
 * isAdminIn(session, userId) — true if this member may administer / see deployment-wide usage
 * hasPrivateSectionsIn(session, userId) — the literal private_sections value
 * findUserByEmailIn(session, email) — case-insensitive lookup, inside an existing session
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads/writes)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { DbSession, PostgresClient } from './postgres.js';

export interface UserSummary {
  userId: string;
  name: string;
  email: string | null;
  isAdmin: boolean;
  privateSections: boolean;
  /** When this address was last confirmed present in the Cloudflare Access policy. Null means
   *  never pushed — a manual dashboard edit can make any value here stale, which is what the
   *  Users tab's resync exists to fix. */
  accessSyncedAt: string | null;
}

/** A display name is one short line; the cap is a guard against a paste, not a schema rule. It is
 *  exported from here because `users.name` is the column it describes: both the member's own
 *  Settings form (server/meRoutes.ts) and the admin Users panel (server/admin/usersParsing.ts)
 *  write that column, and a cap only one of them enforces is a rename the member cannot undo. */
export const MAX_MEMBER_NAME_LENGTH = 120;

interface UserRow {
  user_id: string;
  name: string;
  email: string | null;
  is_admin: boolean;
  private_sections: boolean;
  email_synced_at: string | null;
}

/** The seeded non-human row (db/migrations/0049_prompt_stacks.sql creates it to own builtin
 *  prompt stacks). It never authenticates, so listing it as a member would only invite someone to
 *  grant it access — and counting it in the open-mode test would demote every real member. */
const SYSTEM_USER_ID = '00000000-0000-0000-0000-000000000000';

const COLUMNS = 'user_id, name, email, is_admin, private_sections, email_synced_at';

function toSummary(row: UserRow): UserSummary {
  return {
    userId: row.user_id,
    name: row.name,
    email: row.email,
    isAdmin: row.is_admin,
    privateSections: row.private_sections,
    accessSyncedAt: row.email_synced_at,
  };
}

/** One statement, so the answer cannot be assembled from two reads that disagree: "this user is
 *  flagged, or nobody is flagged". See the file header for why the second clause exists. */
const ADMIN_QUERY = `
  select (
    exists (select 1 from users where user_id = $1::uuid and is_admin)
    or not exists (select 1 from users where is_admin and user_id <> '${SYSTEM_USER_ID}')
  ) as is_admin
`;

/** Whether this user may administer the deployment and see deployment-wide usage, inside a
 *  caller-owned transaction. */
export async function isAdminIn(session: DbSession, userId: string): Promise<boolean> {
  const rows = await session.query<{ is_admin: boolean }>(ADMIN_QUERY, [userId]);
  return rows[0]?.is_admin === true;
}

/** The stored private-sections flag itself, with no open-until-configured fallback. The private
 *  sections belong to a specific account, so "nobody flagged" must not mean "everybody". */
export async function hasPrivateSectionsIn(session: DbSession, userId: string): Promise<boolean> {
  const rows = await session.query<{ private_sections: boolean }>(
    'select private_sections from users where user_id = $1::uuid',
    [userId],
  );
  return rows[0]?.private_sections === true;
}

/** Case-insensitive Access-identity lookup. Returns undefined for the system row and for an
 *  address no member has claimed, which is the ordinary 401 path for a stranger Access admits. */
export async function findUserByEmailIn(session: DbSession, email: string): Promise<string | undefined> {
  const rows = await session.query<{ user_id: string }>(
    'select user_id from users where lower(email) = lower($1) and user_id <> $2::uuid',
    [email, SYSTEM_USER_ID],
  );
  return rows[0]?.user_id;
}

export interface CreateUserInput {
  name: string;
  email?: string | null;
  isAdmin?: boolean;
  privateSections?: boolean;
}

export interface UpdateUserInput {
  name?: string;
  email?: string | null;
  isAdmin?: boolean;
  privateSections?: boolean;
}

export interface UserAdminStore {
  list(): Promise<UserSummary[]>;
  findById(userId: string): Promise<UserSummary | undefined>;
  /** Creates a member. Throws on a duplicate email — the caller maps that to a 409 rather than
   *  silently overlaying one person's access mapping onto another's row. */
  create(input: CreateUserInput): Promise<UserSummary>;
  /** Partial patch; returns undefined for an unknown id. */
  update(userId: string, patch: UpdateUserInput): Promise<UserSummary | undefined>;
  /** Revocation: clears the Access mapping and the sync marker, leaving the row and everything it
   *  owns intact. Deliberately not a delete — 43 of users' foreign keys do not cascade. */
  clearEmail(userId: string): Promise<UserSummary | undefined>;
  markEmailSynced(userId: string, syncedAt: string | null): Promise<void>;
  isAdmin(userId: string): Promise<boolean>;
  /** Returns the updated row, or undefined for an unknown id. Clearing the last flag is allowed:
   *  it puts the deployment back in open mode (see this file's header), not into a lockout. */
  setAdmin(userId: string, isAdmin: boolean): Promise<UserSummary | undefined>;
  /** Resolves a verified Access email to a member; undefined when unclaimed. */
  emailToUserId(email: string): Promise<string | undefined>;
}

export function createUserAdminStore(
  db: PostgresClient,
  /** The member-ops connection: the only one that may write `is_admin` / `private_sections`.
   *  Optional so a fixture can construct the store for reads; any role write without it throws
   *  with a message naming the missing wiring rather than appearing to succeed. */
  memberOps?: PostgresClient,
): UserAdminStore {
  /** Shared by update() and setAdmin() so neither depends on `this` binding. */
  async function findById(userId: string): Promise<UserSummary | undefined> {
    const rows = await db.withSystemScope((session) =>
      session.query<UserRow>(`select ${COLUMNS} from users where user_id = $1::uuid`, [userId]),
    );
    return rows[0] ? toSummary(rows[0]) : undefined;
  }

  /** The one statement that may touch the two privileged columns. It runs as the ops role, through
   *  the security-definer function that also writes the audit row — so "who granted this" is
   *  answerable afterwards, and the app role cannot call it at all. */
  async function applyRole(
    userId: string,
    patch: { isAdmin?: boolean; privateSections?: boolean },
  ): Promise<void> {
    if (!memberOps) {
      throw new Error(
        'this deployment has no member-ops database connection, so the admin and private-sections ' +
          'flags cannot be written. Set DIBBLER_MEMBER_OPS_PASSWORD (db/migrations/' +
          '0126_member_role_separation.sh creates the role) and restart.',
      );
    }
    await memberOps.withSystemScope((session) =>
      session.query('select app_member_apply_role($1::uuid, $2, $3)', [
        userId,
        patch.isAdmin ?? null,
        patch.privateSections ?? null,
      ]),
    );
  }

  async function update(userId: string, patch: UpdateUserInput): Promise<UserSummary | undefined> {
    const sets: string[] = [];
    const params: unknown[] = [userId];
    const add = (column: string, value: unknown) => {
      params.push(value);
      sets.push(`${column} = $${params.length}`);
    };
    if (patch.name !== undefined) add('name', patch.name);
    if (patch.email !== undefined) add('email', patch.email);
    // An email change invalidates the sync marker.
    if (patch.email !== undefined) add('email_synced_at', null);

    // The privileged flags are not part of this UPDATE: they would be refused by the column grant
    // even if they were, and routing them through the function is what records the change.
    if (patch.isAdmin !== undefined || patch.privateSections !== undefined) {
      await applyRole(userId, patch);
    }
    if (sets.length === 0) return findById(userId);

    const rows = await db.withSystemScope((session) =>
      session.query<UserRow>(
        `update users set ${sets.join(', ')} where user_id = $1::uuid returning ${COLUMNS}`,
        params,
      ),
    );
    return rows[0] ? toSummary(rows[0]) : undefined;
  }

  return {
    async list() {
      const rows = await db.withSystemScope((session) =>
        session.query<UserRow>(
          `select ${COLUMNS} from users
            where user_id <> $1::uuid
            order by created_at`,
          [SYSTEM_USER_ID],
        ),
      );
      return rows.map(toSummary);
    },

    findById,

    async create(input) {
      // Insert the two columns dibbler_app is allowed to write, then let the door set the flags:
      // `insert (name, email, is_admin, …)` is refused now, because is_admin is not granted for
      // INSERT. Creating a member with admin already ticked therefore takes both steps, which is
      // also what puts the grant in the audit trail.
      const rows = await db.withSystemScope((session) =>
        session.query<UserRow>(
          `insert into users (name, email) values ($1, $2) returning ${COLUMNS}`,
          [input.name, input.email ?? null],
        ),
      );
      const created = rows[0];
      if (!created) throw new Error('insert into users returned no row');
      if (input.isAdmin !== undefined || input.privateSections !== undefined) {
        await applyRole(created.user_id, {
          isAdmin: input.isAdmin ?? false,
          privateSections: input.privateSections ?? false,
        });
        // Re-read so the returned summary carries the flags that were just set.
        return (await findById(created.user_id)) ?? toSummary(created);
      }
      return toSummary(created);
    },

    update,

    async clearEmail(userId) {
      const rows = await db.withSystemScope((session) =>
        session.query<UserRow>(
          `update users set email = null, email_synced_at = null
            where user_id = $1::uuid returning ${COLUMNS}`,
          [userId],
        ),
      );
      return rows[0] ? toSummary(rows[0]) : undefined;
    },

    async markEmailSynced(userId, syncedAt) {
      await db.withSystemScope((session) =>
        session.query('update users set email_synced_at = $2 where user_id = $1::uuid', [userId, syncedAt]),
      );
    },

    async isAdmin(userId) {
      return db.withSystemScope((session) => isAdminIn(session, userId));
    },

    async setAdmin(userId, isAdmin) {
      return update(userId, { isAdmin });
    },

    async emailToUserId(email) {
      return db.withSystemScope((session) => findUserByEmailIn(session, email));
    },
  };
}
