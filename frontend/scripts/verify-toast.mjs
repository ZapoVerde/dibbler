// Proves the toast queue's rules, independent of React.
//
// The store is deliberately callable outside a component, so these are the contracts a view relies
// on when it raises a notification from an event handler:
//
//   1. Defaults: info tone, 5s; an action gets 9s; duration 0 is sticky.
//   2. The stack caps at three, dropping the oldest.
//   3. Repeating the same message/detail/tone replaces in place instead of stacking duplicates.
//   4. Dismiss removes one entry; an unknown id is a no-op.
//   5. Subscribers hear mutations and stop after unsubscribing.
//
// ui/toastStore.ts imports nothing, so Node 22's type-stripping can load the real source.
//
// Run: node scripts/verify-toast.mjs   (from frontend/)

import {
  dismissToast,
  getToastSnapshot,
  showToast,
  subscribeToasts,
} from '../src/ui/toastStore.ts';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

function clearAll() {
  for (const toast of getToastSnapshot()) dismissToast(toast.id);
}

// --- 1. defaults -------------------------------------------------------------------------------
{
  const infoId = showToast({ message: 'Saved' });
  const info = getToastSnapshot().find((toast) => toast.id === infoId);
  assert(info?.tone === 'info', 'an unspecified tone is info');
  assert(info?.duration === 5000, 'a plain toast lives for five seconds');

  clearAll();

  const actionId = showToast({
    message: 'Added to calendar',
    action: { label: 'Open calendar', onClick: () => {} },
  });
  const withAction = getToastSnapshot().find((toast) => toast.id === actionId);
  assert(withAction?.duration === 9000, 'a toast with an action stays long enough to reach it');

  clearAll();

  const stickyId = showToast({ message: 'Reconnecting', duration: 0 });
  const sticky = getToastSnapshot().find((toast) => toast.id === stickyId);
  assert(sticky?.duration === 0, 'duration 0 is sticky');
  clearAll();
}

// --- 2. the cap ---------------------------------------------------------------------------------
{
  const ids = ['one', 'two', 'three', 'four'].map((message) => showToast({ message }));
  const shown = getToastSnapshot();
  assert(shown.length === 3, 'at most three toasts are visible');
  assert(!shown.some((toast) => toast.id === ids[0]), 'the oldest toast falls off');
  assert(shown[shown.length - 1].id === ids[3], 'the newest toast is last');
  clearAll();
}

// --- 3. duplicate replacement -------------------------------------------------------------------
{
  const first = showToast({ message: 'Copied', tone: 'success', detail: 'note' });
  const before = getToastSnapshot().length;
  const second = showToast({ message: 'Copied', tone: 'success', detail: 'note' });
  const shown = getToastSnapshot();
  assert(shown.length === before, 'an identical toast replaces instead of stacking');
  assert(!shown.some((toast) => toast.id === first), 'the replaced toast is gone');
  assert(shown.some((toast) => toast.id === second), 'the replacement takes its place');

  showToast({ message: 'Copied', tone: 'danger', detail: 'note' });
  assert(getToastSnapshot().length === before + 1, 'a different tone is a different toast');
  clearAll();
}

// --- 4. dismissal -------------------------------------------------------------------------------
{
  const id = showToast({ message: 'Delete failed' });
  dismissToast(id);
  assert(getToastSnapshot().length === 0, 'dismiss removes the toast');

  const revision = getToastSnapshot();
  dismissToast(9999);
  assert(getToastSnapshot() === revision, 'dismissing an unknown id changes nothing');
}

// --- 5. subscriptions ---------------------------------------------------------------------------
{
  let notifications = 0;
  const unsubscribe = subscribeToasts(() => {
    notifications += 1;
  });

  const id = showToast({ message: 'Subscribed' });
  assert(notifications === 1, 'a subscriber hears the first toast');

  dismissToast(id);
  assert(notifications === 2, 'a subscriber hears the dismissal');

  unsubscribe();
  showToast({ message: 'Ignored' });
  assert(notifications === 2, 'an unsubscribed listener stops hearing changes');
  clearAll();
}
