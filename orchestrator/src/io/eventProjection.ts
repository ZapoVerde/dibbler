/**
 * @file orchestrator/src/io/eventProjection.ts
 * @stamp 2026-11-11
 * @architectural-role IO Wrapper — runs the deterministic source-to-projection pass
 * @description
 * The transaction boundary for the events + entities spine. Reads the v0 sources (through
 * projectionSources.ts) and upserts canonical entities, exact-match aliases, and timestamped
 * events. Each source pass also deletes its own events whose source row is gone, so the spine
 * mirrors the canonical tables rather than accumulating orphans when an ICS occurrence is pruned
 * or an email/image row is removed. No LLM, no fuzzy matching, no inference: the only identity
 * decision is an exact lookup on a normalised alias key (util/entityIdentity.ts), which is why
 * re-running is safe.
 *
 * **The source list is an argument, not an import chain.** `projectUserEvents` takes the composed
 * list (projectionSources.ts) so a package's source is present exactly when that package is
 * enabled. The default is core's three, which is what every existing caller — the HTTP route, the
 * loop, verify-entities.mjs — gets without changing, and what a deployment with every add-on off
 * runs.
 *
 * Everything for one user runs in one withUserScope transaction, and a per-user transaction-scoped
 * advisory lock serialises a manual POST against the 5-minute background tick. A failure rolls
 * back that user's whole batch; the loop logs it and tries again next tick. Source tables are only
 * ever SELECTed — their rows stay canonical (docs/principles.md §1).
 *
 * @api-declaration
 * projectUserEvents(db, userId, sources?) — project one user's sources, returning processed counts
 * projectAllUsersEvents(db, sources?) — project every user, isolating one user's failure from the rest
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads from sources, writes to entities/aliases/events)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import { log } from './logger.js';
import type { PostgresClient } from './postgres.js';
import { ZERO_COUNTS, type ProjectionCounts } from './eventProjectionStore.js';
import { CORE_PROJECTION_SOURCES, type ProjectionSource } from './projectionSources.js';

export type { ProjectionCounts } from './eventProjectionStore.js';

function addCounts(into: ProjectionCounts, from: ProjectionCounts): void {
  into.entities += from.entities;
  into.aliases += from.aliases;
  into.events += from.events;
}

export async function projectUserEvents(
  db: PostgresClient,
  userId: string,
  sources: readonly ProjectionSource[] = CORE_PROJECTION_SOURCES,
): Promise<ProjectionCounts> {
  return db.withUserScope(userId, async (session) => {
    await session.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [userId]);
    const counts = { ...ZERO_COUNTS };
    for (const source of sources) {
      addCounts(counts, await source.run(session, userId));
    }
    return counts;
  });
}

export async function projectAllUsersEvents(
  db: PostgresClient,
  sources: readonly ProjectionSource[] = CORE_PROJECTION_SOURCES,
): Promise<{ users: number; failed: number }> {
  const users = await db.withSystemScope((session) =>
    session.query<{ user_id: string }>('select user_id from users order by created_at, user_id'),
  );
  let failed = 0;
  for (const { user_id: userId } of users) {
    try {
      const counts = await projectUserEvents(db, userId, sources);
      log.info(
        `event projection ${userId}: ${counts.events} event(s), ${counts.entities} entity touch(es), ${counts.aliases} alias touch(es)`,
      );
    } catch (err) {
      failed += 1;
      log.error(`event projection failed for user ${userId}; rolled back this user's batch`, err);
    }
  }
  return { users: users.length, failed };
}
