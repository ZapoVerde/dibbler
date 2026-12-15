// Proves the vision feed's thumbnail lifecycle, in two halves.
//
// Thumbnails need the auth header, so each one is fetched as bytes and wrapped in an object URL.
// The properties that keep that cheap and leak-free:
//
//   1. Fetching runs through a small fixed pool, not one serial await per image (100 images would
//      otherwise need 100 round-trips before the grid fills) and not all at once either.
//   2. The fetch effect does not list the `thumbs` state it writes in its dependency array. Doing so
//      re-runs the whole effect once per thumbnail, which is O(n) executions for an n-image feed.
//   3. The revoke effect depends on `apiKey`, so lock/unlock-and-rekey revokes the URLs fetched
//      under the old key instead of leaking them until unmount.
//
// The pool itself (frontend/src/views/vision/thumbnailPool.ts) is pure, so Node 22's type-stripping
// loads and runs the real module here — the bound and the cancellation are tested, not grepped.
// The two effect shapes are properties of React source with no render harness in this repo (no
// jsdom/testing-library), so those are read from source and asserted structurally. This does not
// claim the view renders.
//
// Run: node frontend/scripts/verify-vision-thumbnails.mjs

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { THUMBNAIL_CONCURRENCY, runBounded } from '../src/views/vision/thumbnailPool.ts';

const FRONTEND = new URL('..', import.meta.url).pathname;
const view = readFileSync(join(FRONTEND, 'src/views/VisionView.tsx'), 'utf8');

function assert(condition, message) {
  if (!condition) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

// --- the pool: bounded, complete, cancellable ------------------------------------------------

assert(
  Number.isInteger(THUMBNAIL_CONCURRENCY) && THUMBNAIL_CONCURRENCY >= 2 && THUMBNAIL_CONCURRENCY <= 8,
  'the thumbnail pool is small but wider than one',
);

{
  const items = Array.from({ length: 23 }, (_, i) => i);
  const seen = [];
  let inFlight = 0;
  let peak = 0;
  await runBounded(items, THUMBNAIL_CONCURRENCY, async (item) => {
    inFlight += 1;
    peak = Math.max(peak, inFlight);
    await new Promise((resolve) => setTimeout(resolve, 1));
    inFlight -= 1;
    seen.push(item);
  });
  assert(peak <= THUMBNAIL_CONCURRENCY, `at most ${THUMBNAIL_CONCURRENCY} thumbnails are in flight at once`);
  assert(peak > 1, 'thumbnails are fetched in parallel, not serially');
  assert(seen.length === items.length, 'every thumbnail is still fetched exactly once');
  assert(new Set(seen).size === items.length, 'and no thumbnail is fetched twice');
}

{
  let started = 0;
  let cancelled = false;
  await runBounded(
    Array.from({ length: 10 }, (_, i) => i),
    2,
    async () => {
      started += 1;
      cancelled = true; // cancel after the first pair starts
      await new Promise((resolve) => setTimeout(resolve, 1));
    },
    () => cancelled,
  );
  assert(started <= 2, 'cancellation stops the pool from starting further thumbnails');
}

// --- the effects: bounded pool, no thumbs dependency, revoke on rekey -------------------------

const fetchEnd = view.indexOf('}, [apiKey, images]);');
const fetchStart = view.lastIndexOf('useEffect(() => {', fetchEnd);
const fetchEffect = fetchEnd === -1 ? '' : view.slice(fetchStart, fetchEnd);
assert(fetchEffect.includes('runBounded('), 'the fetch effect runs its thumbnails through the bounded pool');
assert(fetchEffect.includes('getVisionThumbnail'), 'the thumbnail fetch effect is still present');
assert(
  !/\[\s*apiKey\s*,\s*images\s*,\s*thumbs\s*\]/.test(view),
  'the thumbnail fetch effect does not depend on the thumbs state it writes',
);
assert(
  /thumbsRef\.current\[image\.imageId\]/.test(fetchEffect),
  'the already-fetched check reads the ref, so a stored thumbnail cannot re-trigger the effect',
);

assert(
  /for \(const url of Object\.values\(thumbsRef\.current\)\) URL\.revokeObjectURL\(url\)/.test(view),
  'the revoke effect walks the live thumbnail map rather than a stale closure',
);
assert(
  /\}, \[apiKey\]\);/.test(view.slice(view.indexOf('URL.revokeObjectURL'))),
  'the revoke effect depends on apiKey, so a rekey revokes the URLs of the previous key',
);
assert(
  !/eslint-disable-next-line react-hooks\/exhaustive-deps/.test(view),
  'the unmount-only dependency escape hatch is gone',
);

if (process.exitCode) {
  console.error('\nvision thumbnails verification FAILED');
  process.exit(1);
}
console.log('\nvision thumbnails verification passed');
