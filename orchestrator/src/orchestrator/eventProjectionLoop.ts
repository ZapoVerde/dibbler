/**
 * @file orchestrator/src/orchestrator/eventProjectionLoop.ts
 * @stamp 2026-11-10
 * @architectural-role Stateful Owner — owns the 5-minute setInterval timer that runs the events + entities projection sweep
 * @description
 * The same on-demand projector (io/eventProjection.ts) runs every five minutes for every user.
 * Modelled on the plugin startBackgroundJobs pattern — a long-lived unref'd interval started once at
 * boot — but lives at the composition-root tier because the HTTP routes that also trigger it are
 * core, not plugin-owned. Each tick is a full pass; a tick that overruns simply skips the next one,
 * and per-user failures are logged and retried on the following tick. No partial batch survives a
 * failure (the projector wraps each user in one transaction).
 *
 * **The source list is passed in, not imported.** The loop is composed by the schedulers phase from
 * the boot-composed list (io/projectionSources.ts), so a disabled package's source is simply absent
 * from every tick — the same property the routes have.
 *
 * @api-declaration
 * runEventProjectionSweep(db, sources?) — one full pass, returns { users, failed }
 * startEventProjectionLoop({ db, sources?, intervalMs? }) — immediate pass, then every 5 minutes;
 *   `sources` may be a function, read per pass, so a runtime generation swap applies without a restart
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres IO; owns the interval timer it starts)
 *     state_ownership: [the setInterval timer this starts, and its in-flight guard]
 *     external_io:     [Postgres]
 */

import { log } from '../io/logger.js';
import { projectAllUsersEvents } from '../io/eventProjection.js';
import { CORE_PROJECTION_SOURCES, type ProjectionSource } from '../io/projectionSources.js';
import type { PostgresClient } from '../io/postgres.js';

const DEFAULT_INTERVAL_MS = 5 * 60_000;

export function runEventProjectionSweep(
  db: PostgresClient,
  sources: readonly ProjectionSource[] = CORE_PROJECTION_SOURCES,
) {
  return projectAllUsersEvents(db, sources);
}

export function startEventProjectionLoop({
  db,
  sources = CORE_PROJECTION_SOURCES,
  intervalMs = DEFAULT_INTERVAL_MS,
}: {
  db: PostgresClient;
  /** A function is read per tick, so a plugin enable/disable changes the sources without a restart. */
  sources?: readonly ProjectionSource[] | (() => readonly ProjectionSource[]);
  intervalMs?: number;
}): void {
  let running = false;
  const tick = () => {
    if (running) {
      log.warn('event projection tick skipped: the previous pass is still running');
      return;
    }
    running = true;
    runEventProjectionSweep(db, typeof sources === 'function' ? sources() : sources)
      .then(({ users, failed }) => {
        if (failed > 0) log.warn(`event projection pass finished with ${failed}/${users} user(s) failing`);
      })
      .catch((err) => log.error('event projection pass failed before any user batch completed', err))
      .finally(() => {
        running = false;
      });
  };
  tick();
  setInterval(tick, intervalMs).unref();
}
