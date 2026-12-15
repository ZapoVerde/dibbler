// Proves the checklists plugin end to end through info/registerTools (the real loader contract),
// plus the shared read path with an injected clock so "Wednesday morning" is deterministic. Same
// small stateful fake Postgres pool style as the other plugins' verify scripts.

import { createPostgresClient } from '@dibbler/orchestrator/postgres';
import { createToolRegistry } from '@dibbler/orchestrator/tool-registry';
import { info, registerTools } from '../dist/index.js';
import { readChecklists } from '../dist/checklistRead.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

async function expectReject(fn, message) {
  try {
    await fn();
    assert(false, message);
  } catch {
    assert(true, message);
  }
}

function createFakePool() {
  const checklists = [];
  const items = [];
  const completions = [];
  let checklistCounter = 0;
  let itemCounter = 0;

  function cloneChecklist(row) {
    return { ...row, days_of_week: [...row.days_of_week] };
  }

  return {
    checklists,
    items,
    completions,
    async connect() {
      let scopedUserId;
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) {
            scopedUserId = params[0];
            return { rows: [] };
          }

          if (sql.startsWith('insert into checklists')) {
            const [userId, title, days, startMinute, endMinute, timezone, active] = params;
            assert(scopedUserId === userId, 'create_checklist inserts scoped to the requesting user');
            const row = {
              checklist_id: `checklist-${++checklistCounter}`,
              user_id: userId,
              title,
              days_of_week: days,
              start_minute: startMinute,
              end_minute: endMinute,
              timezone,
              active,
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            };
            checklists.push(row);
            return { rows: [{ checklist_id: row.checklist_id }] };
          }

          if (sql.startsWith('select checklist_id, title, days_of_week') && sql.includes('checklist_id = $1')) {
            const [checklistId, userId] = params;
            assert(scopedUserId === userId, 'update_checklist lookup is scoped to the requesting user');
            const row = checklists.find((c) => c.checklist_id === checklistId && c.user_id === userId);
            return { rows: row ? [cloneChecklist(row)] : [] };
          }

          if (sql.startsWith('select checklist_id, title, days_of_week')) {
            const [userId, activeOnly] = params;
            assert(scopedUserId === userId, 'list_checklists is scoped to the requesting user');
            let rows = checklists.filter((row) => row.user_id === userId);
            if (activeOnly === true) rows = rows.filter((row) => row.active);
            return { rows: rows.map(cloneChecklist) };
          }

          if (sql.startsWith('select item_id, checklist_id, label, position')) {
            const [userId, ids] = params;
            assert(scopedUserId === userId, 'checklist items are read scoped to the requesting user');
            const rows = items
              .filter((item) => item.user_id === userId && ids.includes(item.checklist_id))
              .sort((a, b) => a.position - b.position);
            return { rows: rows.map((item) => ({ ...item })) };
          }

          if (sql.startsWith('select item_id, occurrence_date')) {
            const [userId, dates] = params;
            assert(scopedUserId === userId, 'completions are read scoped to the requesting user');
            const rows = completions.filter(
              (row) => row.user_id === userId && dates.includes(row.occurrence_date),
            );
            return { rows: rows.map((row) => ({ ...row })) };
          }

          if (sql.startsWith('insert into checklist_items')) {
            const [checklistId, userId, label, position] = params;
            assert(scopedUserId === userId, 'checklist item insert is scoped to the requesting user');
            const row = {
              item_id: `item-${++itemCounter}`,
              checklist_id: checklistId,
              user_id: userId,
              label,
              position,
            };
            items.push(row);
            return { rows: [{ ...row }] };
          }

          if (sql.startsWith('update checklists')) {
            const [title, days, startMinute, endMinute, timezone, active, checklistId, userId] = params;
            assert(scopedUserId === userId, 'update_checklist is scoped to the requesting user');
            const row = checklists.find((c) => c.checklist_id === checklistId && c.user_id === userId);
            if (!row) return { rows: [] };
            Object.assign(row, {
              title,
              days_of_week: days,
              start_minute: startMinute,
              end_minute: endMinute,
              timezone,
              active,
              updated_at: new Date().toISOString(),
            });
            return { rows: [{ ...row }] };
          }

          if (sql.startsWith('select item_id, label')) {
            const [checklistId, userId] = params;
            assert(scopedUserId === userId, 'checklist item lookup is scoped to the requesting user');
            const rows = items
              .filter((item) => item.checklist_id === checklistId && item.user_id === userId)
              .sort((a, b) => a.position - b.position);
            return { rows: rows.map((item) => ({ item_id: item.item_id, label: item.label })) };
          }

          if (sql.startsWith('update checklist_items set label')) {
            const [label, position, itemId, userId] = params;
            assert(scopedUserId === userId, 'checklist item update is scoped to the requesting user');
            const row = items.find((item) => item.item_id === itemId && item.user_id === userId);
            if (!row) return { rows: [] };
            row.label = label;
            row.position = position;
            return { rows: [{ ...row }] };
          }

          if (sql.startsWith('delete from checklist_items')) {
            const [itemId, userId] = params;
            assert(scopedUserId === userId, 'checklist item delete is scoped to the requesting user');
            const index = items.findIndex((item) => item.item_id === itemId && item.user_id === userId);
            if (index === -1) return { rows: [] };
            const [removed] = items.splice(index, 1);
            for (let i = completions.length - 1; i >= 0; i -= 1) {
              if (completions[i].item_id === removed.item_id) completions.splice(i, 1);
            }
            return { rows: [{ item_id: removed.item_id }] };
          }

          if (sql.startsWith('select i.item_id, c.timezone')) {
            const [itemId, userId] = params;
            assert(scopedUserId === userId, 'complete_checklist_item lookup is scoped to the requesting user');
            const item = items.find((row) => row.item_id === itemId && row.user_id === userId);
            const checklist = item ? checklists.find((row) => row.checklist_id === item.checklist_id) : null;
            return {
              rows: item && checklist ? [{ item_id: item.item_id, timezone: checklist.timezone }] : [],
            };
          }

          if (sql.startsWith('insert into checklist_item_completions')) {
            const [itemId, userId, occurrenceDate] = params;
            assert(scopedUserId === userId, 'completion insert is scoped to the requesting user');
            const existing = completions.find(
              (row) => row.item_id === itemId && row.user_id === userId && row.occurrence_date === occurrenceDate,
            );
            if (existing) {
              existing.completed_at = new Date().toISOString();
            } else {
              completions.push({
                item_id: itemId,
                user_id: userId,
                occurrence_date: occurrenceDate,
                completed_at: new Date().toISOString(),
              });
            }
            return { rows: [] };
          }

          if (sql.startsWith('delete from checklist_item_completions')) {
            const [itemId, userId, occurrenceDate] = params;
            assert(scopedUserId === userId, 'completion delete is scoped to the requesting user');
            const index = completions.findIndex(
              (row) => row.item_id === itemId && row.user_id === userId && row.occurrence_date === occurrenceDate,
            );
            if (index === -1) return { rows: [] };
            completions.splice(index, 1);
            return { rows: [] };
          }

          if (sql.startsWith('delete from checklists')) {
            const [checklistId, userId] = params;
            assert(scopedUserId === userId, 'delete_checklist is scoped to the requesting user');
            const index = checklists.findIndex((c) => c.checklist_id === checklistId && c.user_id === userId);
            if (index === -1) return { rows: [] };
            const [removed] = checklists.splice(index, 1);
            for (let i = items.length - 1; i >= 0; i -= 1) {
              if (items[i].checklist_id === removed.checklist_id) {
                const [item] = items.splice(i, 1);
                for (let j = completions.length - 1; j >= 0; j -= 1) {
                  if (completions[j].item_id === item.item_id) completions.splice(j, 1);
                }
              }
            }
            return { rows: [{ checklist_id: removed.checklist_id }] };
          }

          throw new Error(`fake pool: unhandled query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

assert(info.id === 'checklists' && /^[a-z0-9_-]+$/.test(info.id), 'info.id is present and matches the id format');

const fakeSettings = { get: async (key) => (key === 'workspace_timezone' ? 'UTC' : null) };
const tools = await registerTools({ settings: fakeSettings });
assert(tools.length === 5, 'registerTools returns exactly five tools');
const registry = createToolRegistry(tools);
for (const name of ['list_checklists', 'create_checklist', 'update_checklist', 'delete_checklist', 'complete_checklist_item']) {
  assert(registry.definitions().some((d) => d.name === name), `${name} is registered`);
}

const db = createPostgresClient(createFakePool());
const userId = '11111111-1111-1111-1111-111111111111';
const otherUserId = '22222222-2222-2222-2222-222222222222';

// Wednesday 4 November 2026, 08:00 and 12:00 UTC.
const wednesdayMorning = new Date('2026-11-04T08:00:00.000Z');
const wednesdayNoon = new Date('2026-11-04T12:00:00.000Z');
const thursdayMorning = new Date('2026-11-05T08:00:00.000Z');

// --- create_checklist ---
const created = await db.withUserScope(userId, (session) =>
  registry.get('create_checklist').handler(
    {
      title: 'Wednesday morning',
      days_of_week: ['wed'],
      window: 'morning',
      items: ['Take medication', 'Pack the sports kit and shoes', 'Fill the water bottles'],
    },
    { userId, db: session },
  ),
);
assert(created.title === 'Wednesday morning', 'create_checklist stores the title');
assert(created.timezone === 'UTC', 'create_checklist defaults timezone from household settings');
assert(created.startTime === '06:00' && created.endTime === '12:00', 'morning expands to 06:00-12:00');
assert(JSON.stringify(created.daysOfWeek) === '[3]', 'wednesday is stored as day 3');
assert(created.items.length === 3, 'create_checklist stores every item in order');
const firstItemId = created.items[0].itemId;

// --- wall-clock ranges ---
const wallClock = await db.withUserScope(userId, (session) =>
  registry.get('create_checklist').handler(
    {
      title: 'Afternoon tea run',
      days_of_week: ['wed'],
      between: '0900 and 1400',
      items: ['Pick up afternoon tea'],
    },
    { userId, db: session },
  ),
);
assert(
  wallClock.startTime === '09:00' && wallClock.endTime === '14:00',
  'between "0900 and 1400" becomes a 09:00-14:00 window',
);

const amPm = await db.withUserScope(userId, (session) =>
  registry.get('create_checklist').handler(
    {
      title: 'Late pick-up',
      days_of_week: ['wed'],
      between: '1pm–3pm',
      items: ['Pick up the parcel'],
    },
    { userId, db: session },
  ),
);
assert(amPm.startTime === '13:00' && amPm.endTime === '15:00', 'am/pm wall-clock ranges are accepted');

for (const checklistId of [wallClock.checklistId, amPm.checklistId]) {
  await db.withUserScope(userId, (session) =>
    registry.get('delete_checklist').handler({ checklist_id: checklistId }, { userId, db: session }),
  );
}

// --- schedule read path ---
const active = await db.withUserScope(userId, (session) =>
  readChecklists(session, userId, { now: wednesdayMorning, activeOnly: true }),
);
assert(active.length === 1 && active[0].checklistId === created.checklistId, 'the Wednesday checklist is active Wednesday morning');
assert(active[0].activeNow === true, 'activeNow is true inside the window');
assert(active[0].items.every((item) => item.done === false), 'a new occurrence starts unchecked');

const atNoon = await db.withUserScope(userId, (session) =>
  readChecklists(session, userId, { now: wednesdayNoon, activeOnly: true }),
);
assert(atNoon.length === 0, 'the morning checklist disappears at exactly noon (end is exclusive)');

const thursday = await db.withUserScope(userId, (session) =>
  readChecklists(session, userId, { now: thursdayMorning, activeOnly: true }),
);
assert(thursday.length === 0, 'the Wednesday checklist does not deploy on Thursday');

// --- complete_checklist_item ---
const ticked = await db.withUserScope(userId, (session) =>
  registry.get('complete_checklist_item').handler({ item_id: firstItemId }, { userId, db: session }),
);
assert(ticked.found === true && ticked.completed === true, 'complete_checklist_item ticks an owned item');

const afterTick = await db.withUserScope(userId, (session) => readChecklists(session, userId));
assert(afterTick[0].items[0].done === true, 'the tick is visible on the current occurrence');
assert(afterTick[0].items[1].done === false, 'only the ticked item is done');

const unticked = await db.withUserScope(userId, (session) =>
  registry.get('complete_checklist_item').handler({ item_id: firstItemId, completed: false }, { userId, db: session }),
);
assert(unticked.found === true && unticked.completed === false, 'complete_checklist_item can untick');
const afterUntick = await db.withUserScope(userId, (session) => readChecklists(session, userId));
assert(afterUntick[0].items[0].done === false, 'unticking clears the current occurrence row');

const crossTick = await db.withUserScope(otherUserId, (session) =>
  registry.get('complete_checklist_item').handler({ item_id: firstItemId }, { userId: otherUserId, db: session }),
);
assert(crossTick.found === false, "another user cannot tick someone else's checklist item");

// --- update_checklist ---
const updated = await db.withUserScope(userId, (session) =>
  registry.get('update_checklist').handler(
    {
      checklist_id: created.checklistId,
      title: 'Wednesday school run',
      days_of_week: ['wed', 'thu'],
      between: '0730-0900',
      items: ['Take medication', 'Pack work bag', 'Fill water bottles'],
    },
    { userId, db: session },
  ),
);
assert(updated.title === 'Wednesday school run', 'update_checklist changes supplied fields');
assert(JSON.stringify(updated.daysOfWeek) === '[3,4]', 'update_checklist replaces days');
assert(updated.startTime === '07:30' && updated.endTime === '09:00', 'update_checklist replaces explicit times');
assert(updated.items.length === 3, 'update_checklist replaces the item list');
assert(updated.items[0].itemId === firstItemId, 'an unchanged label keeps its item id (and completion history)');
assert(!updated.items.some((item) => item.label.includes('sports')), 'a removed label disappears');

const replay = await db.withUserScope(userId, (session) =>
  readChecklists(session, userId, { now: new Date('2026-11-04T08:00:00.000Z'), activeOnly: true }),
);
assert(replay.length === 1 && replay[0].title === 'Wednesday school run', 'the updated schedule is active at 08:00');

const paused = await db.withUserScope(userId, (session) =>
  registry.get('update_checklist').handler(
    { checklist_id: created.checklistId, active: false },
    { userId, db: session },
  ),
);
assert(paused.active === false, 'update_checklist can pause a checklist');
const pausedRead = await db.withUserScope(userId, (session) =>
  readChecklists(session, userId, { now: new Date('2026-11-04T08:00:00.000Z'), activeOnly: true }),
);
assert(pausedRead.length === 0, 'a paused checklist never appears on the brief');

const crossUpdate = await db.withUserScope(otherUserId, (session) =>
  registry.get('update_checklist').handler(
    { checklist_id: created.checklistId, title: 'stolen' },
    { userId: otherUserId, db: session },
  ),
);
assert(crossUpdate.found === false, "another user cannot update someone else's checklist");

// --- validation ---
await expectReject(
  () =>
    db.withUserScope(userId, (session) =>
      registry.get('create_checklist').handler(
        { title: 'Bad day', days_of_week: ['funday'], items: ['x'] },
        { userId, db: session },
      ),
    ),
  'an unknown day is rejected',
);
await expectReject(
  () =>
    db.withUserScope(userId, (session) =>
      registry.get('create_checklist').handler(
        { title: 'Bad window', start_time: '12:00', end_time: '09:00', items: ['x'] },
        { userId, db: session },
      ),
    ),
  'a backwards time window is rejected',
);
await expectReject(
  () =>
    db.withUserScope(userId, (session) =>
      registry.get('create_checklist').handler({
        title: 'No items',
        items: ['   ', ''],
      }, { userId, db: session }),
    ),
  'a checklist with no real items is rejected',
);
await expectReject(
  () =>
    db.withUserScope(userId, (session) =>
      registry.get('create_checklist').handler({
        title: 'Bad range',
        between: '0900',
        items: ['x'],
      }, { userId, db: session }),
    ),
  'a between value that is not two wall-clock times is rejected',
);

// --- delete_checklist ---
const crossDelete = await db.withUserScope(otherUserId, (session) =>
  registry.get('delete_checklist').handler({ checklist_id: created.checklistId }, { userId: otherUserId, db: session }),
);
assert(crossDelete.deleted === false, "another user cannot delete someone else's checklist");

const deleted = await db.withUserScope(userId, (session) =>
  registry.get('delete_checklist').handler({ checklist_id: created.checklistId }, { userId, db: session }),
);
assert(deleted.deleted === true, 'delete_checklist removes an owned checklist');
const afterDelete = await db.withUserScope(userId, (session) => readChecklists(session, userId));
assert(afterDelete.length === 0, 'the deleted checklist no longer appears');

if (process.exitCode) {
  console.error('\nchecklists verification FAILED');
  process.exit(1);
}
console.log('\nchecklists verification passed');
