// Proves the tab-work registry aggregates instead of overwriting.
//
// The registry used to hold one `{dirty, saving}` per tab. A tab can host two independent owners —
// Chat's composer and the Canvas note editor beside it — so the second hook to run erased the
// first, and closing the tab silently dropped whichever draft lost the race. The rules this
// exercises:
//
//   1. An unknown tab is clean.
//   2. Any one dirty/saving source marks the whole tab dirty.
//   3. A clean source on the same tab cannot hide a dirty one.
//   4. The tab is clean only when every source is clean or removed.
//   5. Re-registering an unchanged state does not redraw the tab strip.
//
// lib/tabWork.ts imports nothing, so Node 22's type-stripping can load the real source — the same
// approach as verify-view-registry.mjs.
//
// Run: node scripts/verify-tab-work.mjs   (from frontend/)

import {
  clearTabWork,
  hasUnsavedTabWork,
  setTabWork,
  subscribeTabWork,
  tabWorkRevision,
} from '../src/lib/tabWork.ts';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const composer = Symbol('composer');
const canvas = Symbol('canvas');

// --- 1. nothing registered means clean ---------------------------------------------------------
{
  assert(!hasUnsavedTabWork('tab-unknown'), 'an unknown tab is clean');

  const unknown = Symbol('unknown');
  const before = tabWorkRevision();
  clearTabWork('tab-unknown', unknown);
  assert(tabWorkRevision() === before, 'clearing an unregistered source is a no-op');
}

// --- 2. one dirty source marks the tab ----------------------------------------------------------
{
  setTabWork('tab-two-owners', composer, { dirty: true, saving: false });
  assert(hasUnsavedTabWork('tab-two-owners'), 'a dirty composer marks the tab dirty');

  // --- 3. a clean second source cannot hide the dirty one ---------------------------------------
  setTabWork('tab-two-owners', canvas, { dirty: false, saving: false });
  assert(
    hasUnsavedTabWork('tab-two-owners'),
    'registering a clean canvas draft does not hide the dirty composer',
  );

  // --- 4. aggregating, then clearing each owner -------------------------------------------------
  setTabWork('tab-two-owners', composer, { dirty: false, saving: false });
  assert(!hasUnsavedTabWork('tab-two-owners'), 'the tab is clean once every owner is clean');

  setTabWork('tab-two-owners', canvas, { dirty: false, saving: true });
  assert(hasUnsavedTabWork('tab-two-owners'), 'an in-flight save counts as unsaved work');

  clearTabWork('tab-two-owners', canvas);
  assert(!hasUnsavedTabWork('tab-two-owners'), 'clearing the saving owner cleans the tab');

  clearTabWork('tab-two-owners', composer);
  assert(!hasUnsavedTabWork('tab-two-owners'), 'clearing the last owner leaves the tab clean');
}

// --- 5. subscribers fire on change, not on an identical re-registration -------------------------
{
  let notifications = 0;
  const unsubscribe = subscribeTabWork(() => {
    notifications += 1;
  });

  setTabWork('tab-subscribe', composer, { dirty: true, saving: false });
  const afterFirst = notifications;
  assert(afterFirst === 1, 'a state change notifies the tab strip');

  const revision = tabWorkRevision();
  setTabWork('tab-subscribe', composer, { dirty: true, saving: false });
  assert(tabWorkRevision() === revision, 'an identical re-registration does not bump the revision');
  assert(notifications === afterFirst, 'an identical re-registration does not notify');

  clearTabWork('tab-subscribe', composer);
  assert(notifications === afterFirst + 1, 'clearing notifies once');

  unsubscribe();
  setTabWork('tab-subscribe', composer, { dirty: true, saving: false });
  assert(notifications === afterFirst + 1, 'an unsubscribed listener stops hearing changes');
  clearTabWork('tab-subscribe', composer);
}
