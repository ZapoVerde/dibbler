/**
 * @file frontend/src/views/vision/thumbnailPool.ts
 * @stamp 2026-11-19
 * @architectural-role Pure Function — runs async work over a list with a fixed in-flight ceiling
 * @description
 * The vision feed keeps up to 100 thumbnails. Awaiting them one at a time makes the grid fill after
 * 100 serial round-trips; firing all 100 at once opens a socket per tile. This runs the work in a
 * bounded pool instead: `limit` lanes pull from a shared cursor until the list is empty.
 *
 * Cancellation is a predicate rather than a return value, so the caller keeps ownership of the
 * `cancelled` flag its effect already needs. No lane starts a new item once the predicate is true;
 * work already in flight is allowed to finish, and the caller discards its result.
 *
 * The worker is expected to handle its own failures. A throw here rejects the whole run without
 * stopping the other lanes, so a caller that cannot tolerate an unhandled rejection must catch
 * inside the worker (VisionView does, because a missing thumbnail is not an error).
 *
 * @api-declaration
 * THUMBNAIL_CONCURRENCY — the pool width the vision feed uses.
 * runBounded(items, limit, worker, isCancelled) — awaits every item's worker, at most `limit` at a
 * time, and stops taking new items once `isCancelled()` returns true.
 * @contract
 *   assertions:
 *     purity:          pure (schedules the given worker; reads and writes nothing else)
 *     state_ownership: []
 *     external_io:     []
 */

export const THUMBNAIL_CONCURRENCY = 4;

export async function runBounded<T>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<void>,
  isCancelled: () => boolean = () => false,
): Promise<void> {
  let cursor = 0;
  const lanes = Math.min(Math.max(1, limit), items.length);
  const run = async () => {
    while (!isCancelled()) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      await worker(items[index]);
    }
  };
  await Promise.all(Array.from({ length: lanes }, run));
}
