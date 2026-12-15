// Proves the prompt-stacks plugin's CRUD/selection contract through the real registerTools shape
// with a stateful fake Postgres pool: ordered slot replacement, built-ins read-only, per-user
// default, chat selection/clearing, delete cleanup, and the no-stack preview fallback.
import { createPostgresClient } from '@dibbler/orchestrator/postgres';
import { info, registerTools } from '../dist/index.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

function createFakePool() {
  let counter = 0;
  const stacks = [
    {
      stack_id: 'builtin-standard',
      user_id: 'system',
      name: 'Standard',
      is_builtin: true,
      updated_at: '2026-10-24T00:00:00Z',
    },
  ];
  const slots = [
    {
      slot_id: 'builtin-slot-1',
      stack_id: 'builtin-standard',
      position: 0,
      slot_type: 'marker',
      marker_key: 'date',
      enabled: true,
      label: null,
      tag_enabled: false,
      group_name: null,
      custom_content: null,
    },
  ];
  const users = new Map([
    ['user-a', { default_prompt_stack_id: null }],
    ['user-b', { default_prompt_stack_id: null }],
  ]);
  const chats = new Map([
    ['chat-a', { user_id: 'user-a', prompt_stack_id: null }],
    ['chat-b', { user_id: 'user-b', prompt_stack_id: null }],
  ]);

  const visible = (stackId, userId) => {
    const stack = stacks.find((s) => s.stack_id === stackId);
    return stack && (stack.user_id === userId || stack.is_builtin) ? stack : undefined;
  };

  return {
    stacks,
    slots,
    users,
    chats,
    async connect() {
      let scopedUserId;
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) {
            scopedUserId = params[0];
            return { rows: [] };
          }

          if (sql.startsWith('insert into prompt_stacks')) {
            const [userId, name] = params;
            const stack = {
              stack_id: `stack-${++counter}`,
              user_id: userId,
              name,
              is_builtin: false,
              updated_at: `2026-10-24T00:00:${String(counter).padStart(2, '0')}Z`,
            };
            stacks.push(stack);
            return { rows: [stack] };
          }

          if (sql.startsWith('insert into prompt_stack_slots')) {
            const [stackId, position, slotType, markerKey, enabled, label, tagEnabled, groupName, customContent] = params;
            const slot = {
              slot_id: `slot-${++counter}`,
              stack_id: stackId,
              position,
              slot_type: slotType,
              marker_key: markerKey,
              enabled,
              label,
              tag_enabled: tagEnabled,
              group_name: groupName,
              custom_content: customContent,
            };
            slots.push(slot);
            return { rows: [slot] };
          }

          if (sql.startsWith('select stack_id, name, is_builtin, updated_at from prompt_stacks order by')) {
            const rows = stacks
              .filter((s) => s.user_id === scopedUserId || s.is_builtin)
              .sort((a, b) => Number(b.is_builtin) - Number(a.is_builtin) || (a.updated_at < b.updated_at ? 1 : -1));
            return { rows };
          }

          if (sql.startsWith('select stack_id, name, is_builtin from prompt_stacks where stack_id = $1')) {
            const stack = visible(params[0], scopedUserId);
            return { rows: stack ? [stack] : [] };
          }

          if (sql.startsWith('select stack_id from prompt_stacks where stack_id = $1')) {
            const stack = visible(params[0], scopedUserId);
            return { rows: stack ? [{ stack_id: stack.stack_id }] : [] };
          }

          if (sql.startsWith('select stack_id, slot_id, position, slot_type')) {
            const ids = params[0];
            return {
              rows: slots
                .filter((s) => ids.includes(s.stack_id))
                .sort((a, b) => a.stack_id.localeCompare(b.stack_id) || a.position - b.position),
            };
          }

          if (sql.startsWith('select slot_id, position, slot_type')) {
            return { rows: slots.filter((s) => s.stack_id === params[0]).sort((a, b) => a.position - b.position) };
          }

          if (sql.startsWith('update prompt_stacks set')) {
            const [stackId, userId, ...rest] = params;
            const stack = stacks.find((s) => s.stack_id === stackId && s.user_id === userId && !s.is_builtin);
            if (!stack) return { rows: [] };
            if (sql.includes('name = $')) {
              const idx = Number(sql.match(/name = \$(\d+)/)[1]) - 3;
              stack.name = rest[idx];
            }
            stack.updated_at = `2026-10-24T01:00:${String(++counter).padStart(2, '0')}Z`;
            return { rows: [{ ...stack }] };
          }

          if (sql.startsWith('delete from prompt_stack_slots where stack_id = $1')) {
            for (let i = slots.length - 1; i >= 0; i--) {
              if (slots[i].stack_id === params[0]) slots.splice(i, 1);
            }
            return { rows: [] };
          }

          if (sql.startsWith('delete from prompt_stacks where stack_id = $1 and user_id = $2')) {
            const idx = stacks.findIndex((s) => s.stack_id === params[0] && s.user_id === params[1] && !s.is_builtin);
            if (idx === -1) return { rows: [] };
            const [deleted] = stacks.splice(idx, 1);
            for (let i = slots.length - 1; i >= 0; i--) {
              if (slots[i].stack_id === deleted.stack_id) slots.splice(i, 1);
            }
            for (const user of users.values()) {
              if (user.default_prompt_stack_id === deleted.stack_id) user.default_prompt_stack_id = null;
            }
            for (const chat of chats.values()) {
              if (chat.prompt_stack_id === deleted.stack_id) chat.prompt_stack_id = null;
            }
            return { rows: [{ stack_id: deleted.stack_id }] };
          }

          if (sql.startsWith('select default_prompt_stack_id from users')) {
            const user = users.get(params[0]);
            return { rows: user ? [{ default_prompt_stack_id: user.default_prompt_stack_id }] : [] };
          }

          if (sql.startsWith('update users set default_prompt_stack_id')) {
            const user = users.get(params[0]);
            if (user) user.default_prompt_stack_id = params[1];
            return { rows: [] };
          }

          if (sql.startsWith('update chat_sessions set prompt_stack_id')) {
            const [chatId, stackId, userId] = params;
            const chat = chats.get(chatId);
            if (!chat || chat.user_id !== userId) return { rows: [] };
            chat.prompt_stack_id = stackId;
            return { rows: [{ chat_id: chatId }] };
          }

          if (sql.startsWith('select params, prompt_stack_id from chat_sessions')) {
            const [chatId, userId] = params;
            const chat = chats.get(chatId);
            return { rows: chat && chat.user_id === userId ? [{ params: {}, prompt_stack_id: chat.prompt_stack_id }] : [] };
          }

          if (sql.startsWith('select role, content from chat_messages')) {
            return { rows: [{ role: 'user', content: 'hello' }] };
          }

          if (sql.startsWith('select content from workspace_memory')) {
            return { rows: [{ content: 'We like tea.' }] };
          }

          if (sql.startsWith('select content from chat_memory_entries')) {
            return { rows: [{ content: 'Earlier topic.' }] };
          }

          throw new Error(`fake pool: unhandled query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

const pool = createFakePool();
const db = createPostgresClient(pool);
const settings = { async get() { return 'UTC'; }, async set() {} };
const tools = await registerTools({ db, settings });
const byName = new Map(tools.map((tool) => [tool.definition.name, tool]));
const invoke = (name, args, userId = 'user-a') =>
  db.withUserScope(userId, (session) => byName.get(name).handler(args, { userId, db: session }));

assert(info.id === 'prompt-stacks', 'plugin identity is prompt-stacks');

const created = await invoke('create_prompt_stack', {
  name: 'Mine',
  slots: [
    { slotType: 'marker', markerKey: 'date' },
    { slotType: 'marker', markerKey: 'system', label: 'Rules' },
    { slotType: 'custom', customContent: 'Extra guidance.' },
  ],
});
assert(created.slots.length === 3, 'create inserts every slot');
assert(created.slots[0].markerKey === 'date' && created.slots[1].position === 1, 'array order becomes persisted position');
assert(created.slots[2].customContent === 'Extra guidance.', 'custom content round-trips');

let list = await invoke('get_prompt_stacks', {});
assert(list.length === 2, 'list returns the user stack plus the builtin');
assert(list.find((s) => s.stackId === 'builtin-standard').isBuiltin === true, 'built-ins are marked read-only');
assert(list.find((s) => s.stackId === created.stackId).isDefault === false, 'a new stack is not the default');

const updated = await invoke('update_prompt_stack', {
  stackId: created.stackId,
  slots: [
    { slotType: 'marker', markerKey: 'system', enabled: false },
    { slotType: 'marker', markerKey: 'date' },
  ],
});
assert(updated.found && updated.slots.length === 2, 'update replaces the whole slot array');
assert(updated.slots[0].enabled === false && updated.slots[1].markerKey === 'date', 'updated order and enabled flag persist');

await invoke('set_default_prompt_stack', { stackId: created.stackId });
list = await invoke('get_prompt_stacks', {});
assert(list.find((s) => s.stackId === created.stackId).isDefault === true, 'default stack is reported for its owner');
assert(pool.users.get('user-b').default_prompt_stack_id === null, 'another user does not inherit the default');

const applied = await invoke('apply_prompt_stack_to_chat', { chatId: 'chat-a', stackId: created.stackId });
assert(applied.applied && pool.chats.get('chat-a').prompt_stack_id === created.stackId, 'apply records the chat selection');
await invoke('apply_prompt_stack_to_chat', { chatId: 'chat-a', stackId: null });
assert(pool.chats.get('chat-a').prompt_stack_id === null, 'applying null clears the chat selection');

const fallback = await invoke('preview_prompt_stack', { chatId: 'chat-a' });
assert(fallback.found && fallback.fallback === true, 'preview reports the no-stack fallback honestly');
assert(fallback.items.some((item) => item.markerKey === 'date'), 'the no-stack preview still shows the date item');
assert(fallback.items.some((item) => item.markerKey === 'workspace_memory'), 'the no-stack preview shows household memory');

const builtinUpdate = await invoke('update_prompt_stack', { stackId: 'builtin-standard', name: 'Hacked' });
assert(builtinUpdate.found === false, 'a built-in cannot be edited');
const builtinDelete = await invoke('delete_prompt_stack', { stackId: 'builtin-standard' });
assert(builtinDelete.deleted === false, 'a built-in cannot be deleted');

let threw = false;
try {
  await byName.get('create_prompt_stack').handler(
    { name: 'Bad', slots: [{ slotType: 'marker', markerKey: 'nope' }] },
    { userId: 'user-a', db: { query() { throw new Error('validation should run before SQL'); } } },
  );
} catch {
  threw = true;
}
assert(threw, 'an unknown marker key is rejected before any SQL runs');

let emptyCustomThrew = false;
try {
  await byName.get('create_prompt_stack').handler(
    { name: 'Empty custom', slots: [{ slotType: 'custom', customContent: '   ' }] },
    { userId: 'user-a', db: { query() { throw new Error('validation should run before SQL'); } } },
  );
} catch {
  emptyCustomThrew = true;
}
assert(emptyCustomThrew, 'an empty custom block is rejected before any SQL runs');

let zeroSlotsThrew = false;
try {
  await byName.get('create_prompt_stack').handler(
    { name: 'No slots', slots: [] },
    { userId: 'user-a', db: { query() { throw new Error('validation should run before SQL'); } } },
  );
} catch {
  zeroSlotsThrew = true;
}
assert(zeroSlotsThrew, 'a stack with no slots is rejected');

let emptyUpdateThrew = false;
try {
  await byName.get('update_prompt_stack').handler(
    { stackId: created.stackId, slots: [] },
    { userId: 'user-a', db: { query() { throw new Error('validation should run before SQL'); } } },
  );
} catch {
  emptyUpdateThrew = true;
}
assert(emptyUpdateThrew, 'an update cannot remove every slot');

await invoke('delete_prompt_stack', { stackId: created.stackId });
assert(!pool.stacks.some((s) => s.stack_id === created.stackId), 'deleting a stack removes it');
assert(pool.users.get('user-a').default_prompt_stack_id === null, 'deleting the default clears it');
assert(pool.slots.every((s) => s.stack_id !== created.stackId), 'deleting a stack cascades its slots');

const crossUser = await invoke('apply_prompt_stack_to_chat', { chatId: 'chat-b', stackId: 'builtin-standard' }, 'user-a');
assert(crossUser.applied === false, "a user cannot apply a stack to another user's chat");

if (process.exitCode) {
  console.error('\nprompt-stacks plugin verification FAILED');
  process.exit(1);
}
console.log('\nprompt-stacks plugin verification passed');
