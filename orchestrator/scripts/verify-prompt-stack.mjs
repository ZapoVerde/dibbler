// Proves util/assemblePromptStack.ts's pure assembly contract: saved slot order is the output
// order, disabled/empty slots are skipped, marker and custom slots render the same way, tag/group
// wrappers attach to what actually ships, and recent_history is just another marker item.
import { assemblePromptStack, assemblePromptStackText } from '../dist/util/assemblePromptStack.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const slots = [
  { slotType: 'marker', markerKey: 'date', enabled: true },
  { slotType: 'marker', markerKey: 'system', enabled: true, label: 'House rules' },
  { slotType: 'marker', markerKey: 'workspace_memory', enabled: false },
  { slotType: 'custom', customContent: 'Literal guidance.', enabled: true },
  { slotType: 'marker', markerKey: 'recent_history', enabled: true },
];

const fields = {
  date: 'Today is Friday.',
  system: 'Be concise.',
  workspace_memory: 'We like tea.',
  recent_history: 'User: hi\n\nAssistant: hello',
};

const items = assemblePromptStack(fields, slots);
assert(items.length === 4, 'disabled and empty slots are skipped');
assert(items[0].content === 'Today is Friday.', 'date keeps its authored position');
assert(items[1].content === 'Be concise.', 'system marker renders its resolved value');
assert(items[2].content === 'Literal guidance.', 'custom slot renders literal text');
assert(items[3].markerKey === 'recent_history', 'recent_history is an ordinary marker item');
assert(assemblePromptStackText(fields, slots) === items.map((i) => i.content).join('\n\n'), 'text form is the same ordered items joined with blank lines');

const reordered = assemblePromptStack(fields, [
  { slotType: 'marker', markerKey: 'recent_history', enabled: true },
  { slotType: 'marker', markerKey: 'date', enabled: true },
]);
assert(
  reordered[0].markerKey === 'recent_history' && reordered[1].markerKey === 'date',
  'saved slot order wins even when history comes before date',
);

const wrapped = assemblePromptStack(
  { system: 'inside' },
  [{ slotType: 'marker', markerKey: 'system', enabled: true, tagEnabled: true, label: 'Rules' }],
);
assert(wrapped[0].content === '<Rules>\ninside\n</Rules>', 'tagEnabled wraps a slot in its friendly-name tag');

const grouped = assemblePromptStack(
  { system: 'one', workspace_memory: 'two', chat_memory: 'three' },
  [
    { slotType: 'marker', markerKey: 'system', enabled: true, groupName: 'Context' },
    { slotType: 'marker', markerKey: 'workspace_memory', enabled: false, groupName: 'Context' },
    { slotType: 'marker', markerKey: 'chat_memory', enabled: true, groupName: 'Context' },
  ],
);
assert(grouped[0].content === '<Context>\none', 'group opener lands on the first rendered member');
assert(grouped[1].content === 'three\n</Context>', 'group closer lands on the last rendered member');
assert(grouped.length === 2, 'the disabled middle member stays inside the run positionally');

const unknown = assemblePromptStack({ system: 'x' }, [
  { slotType: 'marker', markerKey: 'not_a_marker', enabled: true },
]);
assert(unknown.length === 0, 'an unknown marker key emits nothing instead of throwing');

if (process.exitCode) {
  console.error('\nprompt-stack assembly verification FAILED');
  process.exit(1);
}
console.log('\nprompt-stack assembly verification passed');

// --- runtime resolver: history is a slot, and its presence suppresses separate messages ---
import { createPostgresClient } from '../dist/io/postgres.js';
import { resolvePreStackContext, resolvePromptStackContext } from '../dist/server/promptAssembly/promptStack.js';

function createFakePool() {
  const stacks = [{ stack_id: 'stack-standard', name: 'Standard', is_builtin: true }];
  const slots = [
    { slot_id: 's0', position: 0, slot_type: 'marker', marker_key: 'date', enabled: true, label: null, tag_enabled: false, group_name: null, custom_content: null },
    { slot_id: 's1', position: 1, slot_type: 'marker', marker_key: 'system', enabled: true, label: null, tag_enabled: false, group_name: null, custom_content: null },
    { slot_id: 's2', position: 2, slot_type: 'marker', marker_key: 'workspace_memory', enabled: true, label: null, tag_enabled: false, group_name: null, custom_content: null },
    { slot_id: 's3', position: 3, slot_type: 'marker', marker_key: 'chat_memory', enabled: true, label: null, tag_enabled: false, group_name: null, custom_content: null },
    { slot_id: 's4', position: 4, slot_type: 'marker', marker_key: 'recent_history', enabled: true, label: null, tag_enabled: false, group_name: null, custom_content: null },
  ];
  return {
    async connect() {
      return {
        async query(sql, params = []) {
          if (['BEGIN', 'COMMIT', 'ROLLBACK'].includes(sql) || sql.includes('set_config')) return { rows: [] };
          if (sql.startsWith('select stack_id, name, is_builtin from prompt_stacks')) {
            const stack = stacks.find((s) => s.stack_id === params[0]);
            return { rows: stack ? [stack] : [] };
          }
          if (sql.startsWith('select slot_id, position, slot_type')) {
            return { rows: slots.sort((a, b) => a.position - b.position) };
          }
          if (sql.startsWith('select content from workspace_memory')) {
            return { rows: [{ content: 'We like tea.' }] };
          }
          if (sql.startsWith('select content from chat_memory_entries')) {
            return { rows: [{ content: 'They planned a trip.' }] };
          }
          throw new Error(`fake resolver pool: unhandled query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

const resolverDb = createPostgresClient(createFakePool());
const resolverSettings = { async get() { return '8'; }, async set() {} };
const messages = [
  { role: 'user', content: 'hi' },
  { role: 'assistant', content: 'hello' },
  { role: 'user', content: 'new question' },
];
const resolved = await resolvePromptStackContext({
  db: resolverDb,
  settings: resolverSettings,
  userId: 'user-a',
  chatId: 'chat-a',
  stackId: 'stack-standard',
  sessionParams: { system: 'Be concise.' },
  messagesForLlm: messages,
  timezone: 'UTC',
});
assert(resolved?.items.length === 5, 'resolver renders every configured marker');
assert(resolved?.historyInStack === true, 'resolver reports history as a rendered slot');
assert(resolved?.messagesForLlm.length === 0, 'a rendered history slot suppresses separate messages');
assert(resolved?.systemPrompt.includes('User: new question'), 'history slot contains the current user turn');
assert(resolved?.systemPrompt.includes('Be concise.'), 'system marker resolves from chat params');
assert(resolved?.systemPrompt.includes('We like tea.'), 'household memory resolves from its own row');
assert(resolved?.systemPrompt.includes('They planned a trip.'), 'chat memory resolves from its own row');

const reasoningMessages = [
  { role: 'user', content: 'hi' },
  { role: 'assistant', content: 'hello', reasoning: 'why hello', usedTools: true },
  { role: 'user', content: 'new question' },
];
const withReasoning = await resolvePromptStackContext({
  db: resolverDb,
  settings: resolverSettings,
  userId: 'user-a',
  chatId: 'chat-a',
  stackId: 'stack-standard',
  sessionParams: { system: 'Be concise.' },
  messagesForLlm: reasoningMessages,
  timezone: 'UTC',
  reasoningHistory: 'enabled',
});
assert(
  withReasoning?.systemPrompt.includes('Assistant reasoning: why hello'),
  'recent_history renders a reply reasoning when the connection policy selects it',
);
const withoutReasoning = await resolvePromptStackContext({
  db: resolverDb,
  settings: resolverSettings,
  userId: 'user-a',
  chatId: 'chat-a',
  stackId: 'stack-standard',
  sessionParams: { system: 'Be concise.' },
  messagesForLlm: reasoningMessages,
  timezone: 'UTC',
  reasoningHistory: 'disabled',
});
assert(
  withoutReasoning?.systemPrompt.includes('Assistant reasoning:') === false,
  'recent_history omits reasoning when the connection policy does not select it',
);

const withImage = await resolvePromptStackContext({
  db: resolverDb,
  settings: resolverSettings,
  userId: 'user-a',
  chatId: 'chat-a',
  stackId: 'stack-standard',
  sessionParams: { system: 'Be concise.' },
  messagesForLlm: messages.map((m, i) => (i === 2 ? { ...m, images: [{ mimeType: 'image/png', base64: 'AA==' }] } : m)),
  timezone: 'UTC',
});
assert(withImage?.historyInStack === false, 'an image-bearing turn keeps history out of the text slot');
assert(withImage?.historyKeptAsMessages === true, 'the resolver reports the image fallback');
assert(withImage?.messagesForLlm.length === 3, 'image-bearing history is passed as native messages instead of dropped');

const missing = await resolvePromptStackContext({
  db: resolverDb,
  settings: resolverSettings,
  userId: 'user-a',
  chatId: 'chat-a',
  stackId: 'missing',
  sessionParams: {},
  messagesForLlm: messages,
  timezone: 'UTC',
});
assert(missing === undefined, 'a missing stack resolves to undefined so the caller can fall back');

const preStack = await resolvePreStackContext({
  db: resolverDb,
  settings: resolverSettings,
  userId: 'user-a',
  chatId: 'chat-a',
  sessionParams: { system: 'Be concise.' },
  messagesForLlm: messages,
  timezone: 'UTC',
});
assert(preStack.items.map((item) => item.markerKey).join(',') === 'date,system,workspace_memory,chat_memory', 'the no-stack preview has the same fixed pieces as the fallback turn');
assert(preStack.messagesForLlm.length === 3, 'the no-stack path keeps history as native messages');
assert(preStack.systemPrompt.includes('User: new question') === false, 'the fallback system prompt does not duplicate history');
