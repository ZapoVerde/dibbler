// Proves the pure classification used by the recovery restore helper (docs/agent-sql.md D.11):
// unchanged rows are omitted; every actual difference is classified and flagged as a conflict
// needing review; a key present only on one side is reported as missing-in-live or
// created-after-checkpoint; and an empty key set is refused rather than guessed. The docker/psql
// orchestration around this is proven against the live stack by
// the deployment's recovery-restore check.

import { classifyRowDiff } from '../dist/util/recoveryDiff.js';

let failures = 0;
function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    failures++;
  } else {
    console.log(`ok: ${message}`);
  }
}

const PK = ['id'];

// 1. A changed row is reported with its differing column and a conflict flag; an unchanged row is omitted.
{
  const cp = [{ id: 1, value: 'original' }, { id: 2, value: 'same' }];
  const live = [{ id: 1, value: 'DAMAGED' }, { id: 2, value: 'same' }];
  const diffs = classifyRowDiff(cp, live, PK);
  assert(diffs.length === 1 && diffs[0].key.id === 1, 'only the differing row is reported');
  assert(diffs[0].status === 'changed' && diffs[0].changedColumns.join() === 'value', 'the changed column is identified');
  assert(diffs[0].checkpoint.value === 'original' && diffs[0].live.value === 'DAMAGED', 'both checkpoint and live values are shown');
  assert(diffs[0].conflict === true, 'a difference is flagged as a conflict for review');
}

// 2. A row deleted after the checkpoint and a row created after it are distinguished.
{
  const cp = [{ id: 1, value: 'a' }, { id: 2, value: 'b' }];
  const live = [{ id: 1, value: 'a' }, { id: 3, value: 'c' }];
  const diffs = classifyRowDiff(cp, live, PK);
  const byKey = Object.fromEntries(diffs.map((d) => [d.key.id, d]));
  assert(byKey[2]?.status === 'missing_in_live' && byKey[2].live === null, 'a deleted row is missing_in_live');
  assert(byKey[3]?.status === 'created_after_checkpoint' && byKey[3].checkpoint === null, 'an inserted row is created_after_checkpoint');
  assert(byKey[1] === undefined, 'an unchanged row is not reported');
}

// 3. NULL handling: a column going from a value to null is a change; null -> null is not.
{
  const cp = [{ id: 1, value: 'x', note: null }, { id: 2, note: null }];
  const live = [{ id: 1, value: 'x', note: null }, { id: 2, note: 'now set' }];
  const diffs = classifyRowDiff(cp, live, PK);
  assert(diffs.length === 1 && diffs[0].key.id === 2 && diffs[0].changedColumns.join() === 'note', 'null transitions are handled');
}

// 4. Composite keys.
{
  const cp = [{ a: 1, b: 2, v: 'old' }];
  const live = [{ a: 1, b: 2, v: 'new' }];
  const diffs = classifyRowDiff(cp, live, ['a', 'b']);
  assert(diffs.length === 1 && diffs[0].key.a === 1 && diffs[0].key.b === 2, 'composite keys are keyed correctly');
}

// 5. No key columns -> refuse rather than guess.
{
  let threw = false;
  try {
    classifyRowDiff([{ v: 1 }], [{ v: 2 }], []);
  } catch {
    threw = true;
  }
  assert(threw, 'an empty key set is refused');
}

if (failures > 0) {
  console.error(`\nrecovery diff verification FAILED (${failures})`);
  process.exit(1);
}
console.log('\nrecovery diff verification passed');
