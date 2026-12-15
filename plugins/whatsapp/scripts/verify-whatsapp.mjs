// Proves the WhatsApp archive plugin end to end through info/registerTools (the real loader
// contract) against a fake Postgres pool — same approach as shopping-analytics' verify script.
//
// The fake pool is deliberately strict: an unexpected query is a failure, so a new SQL statement
// added to archiveStore.ts without extending this script shows up immediately. It also asserts
// user scoping on every statement (principles.md §4) and that ingest is an upsert rather than
// a plain insert, since webhook retries are the normal case.

import { createPostgresClient } from '@dibbler/orchestrator/postgres';
import { createToolRegistry } from '@dibbler/orchestrator/tool-registry';
import { info, registerTools } from '../dist/index.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const CHAT_ID = '33333333-3333-3333-3333-333333333333';

const searchRows = [
  {
    message_id: 'm-1',
    chat_id: CHAT_ID,
    chat_title: 'Sarah',
    chat_kind: 'dm',
    sender_jid: '61400000000@s.whatsapp.net',
    sender_name: 'Sarah',
    from_me: false,
    sent_at: '2026-10-20T09:00:00.000Z',
    kind: 'text',
    body: 'the plumber quoted 480 all up',
    caption: null,
    deleted_at: null,
    snippet: 'the plumber quoted [480] all up',
    total: '1',
  },
];

const threadRows = [
  {
    message_id: 'm-2',
    wa_message_id: 'wamid.2',
    sender_jid: '61400000000@s.whatsapp.net',
    sender_name: 'Sarah',
    from_me: false,
    sent_at: '2026-10-20T09:30:00.000Z',
    kind: 'text',
    body: 'book him then',
    caption: null,
    quoted_wa_message_id: 'wamid.1',
    deleted_at: null,
  },
  {
    message_id: 'm-1',
    wa_message_id: 'wamid.1',
    sender_jid: '61400000000@s.whatsapp.net',
    sender_name: 'Sarah',
    from_me: false,
    sent_at: '2026-10-20T09:00:00.000Z',
    kind: 'text',
    body: 'the plumber quoted 480 all up',
    caption: null,
    quoted_wa_message_id: null,
    deleted_at: null,
  },
];

function createFakePool() {
  const calls = { chats: [], messages: [], links: [], searches: [], threads: [], chatLookups: [] };
  let scopedUserId;

  return {
    calls,
    async connect() {
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) {
            scopedUserId = params[0];
            return { rows: [] };
          }

          const scoped = () => assert(scopedUserId === params[0], 'statement runs inside the caller\'s user_id scope');

          if (sql.includes('insert into whatsapp_chats')) {
            scoped();
            assert(sql.includes('on conflict (user_id, wa_chat_id)'), 'chat upsert is idempotent');
            calls.chats.push({ scopedUserId, params });
            return { rows: [{ chat_id: `c-${calls.chats.length}` }] };
          }
          if (sql.includes('insert into whatsapp_messages')) {
            scoped();
            assert(sql.includes('on conflict (user_id, wa_message_id)'), 'message upsert is idempotent');
            calls.messages.push({ scopedUserId, params });
            return { rows: [{ message_id: `m-${calls.messages.length}` }] };
          }
          if (sql.includes('insert into whatsapp_links')) {
            scoped();
            calls.links.push({ scopedUserId, params });
            return { rows: [] };
          }
          if (sql.includes('ts_headline')) {
            scoped();
            calls.searches.push({ scopedUserId, params });
            return { rows: searchRows };
          }
          if (sql.includes('from whatsapp_chats')) {
            scoped();
            calls.chatLookups.push({ scopedUserId, params });
            if (params[1] !== CHAT_ID) return { rows: [] };
            return {
              rows: [{
                chat_id: CHAT_ID,
                wa_chat_id: '61400000000@s.whatsapp.net',
                kind: 'dm',
                title: 'Sarah',
                participant_count: null,
                last_message_at: '2026-10-20T09:30:00.000Z',
              }],
            };
          }
          if (sql.includes('from whatsapp_messages m')) {
            scoped();
            calls.threads.push({ scopedUserId, params });
            return { rows: threadRows };
          }
          throw new Error(`fake pool got an unexpected query: ${sql.slice(0, 80)}`);
        },
        release() {},
      };
    },
  };
}

assert(info.id === 'whatsapp' && /^[a-z0-9_-]+$/.test(info.id), 'info.id is present and matches the id format');

const pluginTools = await registerTools();
assert(pluginTools.length === 3, 'registerTools returns exactly three tools');

const registry = createToolRegistry(pluginTools);
for (const name of ['search_whatsapp', 'get_whatsapp_thread']) {
  assert(registry.definitions().some((d) => d.name === name), `${name} is registered and visible`);
}
const ingestEntry = registry.get('ingest_whatsapp_messages');
assert(Boolean(ingestEntry), 'ingest_whatsapp_messages is registered and invocable by name');
assert(ingestEntry.hidden === true, 'ingest_whatsapp_messages is hidden from the model manifest');
assert(
  !registry.definitions().some((d) => d.name === 'ingest_whatsapp_messages'),
  'ingest_whatsapp_messages is absent from the visible tool surface',
);

const pool = createFakePool();
const db = createPostgresClient(pool);
const userId = '11111111-1111-1111-1111-111111111111';
const ingest = registry.get('ingest_whatsapp_messages');
const search = registry.get('search_whatsapp');
const thread = registry.get('get_whatsapp_thread');

const baseMessage = (overrides = {}) => ({
  wa_message_id: 'wamid.1',
  chat: { wa_chat_id: '61400000000@s.whatsapp.net', kind: 'dm', title: 'Sarah' },
  sender_jid: '61400000000@s.whatsapp.net',
  sender_name: 'Sarah',
  sent_at: '2026-10-20T09:00:00.000Z',
  kind: 'text',
  body: 'the plumber quoted 480 all up',
  ...overrides,
});

// --- ingest: two chats, three messages, one link, one tombstone ---
const result = await db.withUserScope(userId, (session) =>
  ingest.handler(
    {
      messages: [
        baseMessage(),
        baseMessage({ wa_message_id: 'wamid.2', body: 'book him then', sent_at: '2026-10-20T09:30:00.000Z' }),
        baseMessage({
          wa_message_id: 'wamid.3',
          chat: { wa_chat_id: '120363000000000000@g.us', kind: 'group', title: 'School parents' },
          sender_name: 'Priya',
          body: null,
          caption: 'form attached',
          kind: 'document',
          media: { mime: 'application/pdf', file_name: 'form.pdf', size_bytes: 10240, state: 'skipped' },
          link: { url: 'https://example.test/form', title: 'Permission form', description: 'Year 4 camp' },
        }),
      ],
    },
    { userId, db: session },
  ),
);

assert(result.stored === 3 && result.chats === 2, 'three messages across two chats are stored');
assert(pool.calls.chats.length === 2, 'each distinct chat is upserted once');
assert(pool.calls.messages.length === 3, 'every message is upserted');
assert(pool.calls.links.length === 1, 'the one link preview is stored');
assert(pool.calls.messages.every((c) => c.params[0] === userId), 'every message row carries the caller\'s user_id');
assert(pool.calls.messages[0].params[7] === 'text', 'kind is passed through');
assert(pool.calls.messages[0].params[17] === false, 'a normal message is not marked deleted');
assert(pool.calls.messages[1].params[6] === '2026-10-20T09:30:00.000Z', 'sent_at is normalised to ISO');

const tombstone = await db.withUserScope(userId, (session) =>
  ingest.handler(
    { messages: [baseMessage({ wa_message_id: 'wamid.1', body: null, deleted: true })] },
    { userId, db: session },
  ),
);
assert(tombstone.stored === 1, 'a tombstone is accepted');
const tombstoneParams = pool.calls.messages.at(-1).params;
assert(tombstoneParams[8] === null && tombstoneParams[9] === null, 'a tombstone clears body and caption');
assert(tombstoneParams[17] === true, 'a tombstone is marked deleted');

// --- ingest validation ---
for (const [label, args] of [
  ['an empty batch', { messages: [] }],
  ['a missing wa_message_id', { messages: [baseMessage({ wa_message_id: undefined })] }],
  ['a missing chat', { messages: [{ ...baseMessage(), chat: undefined }] }],
  ['an invalid timestamp', { messages: [baseMessage({ sent_at: 'yesterday' })] }],
  ['an unknown kind', { messages: [baseMessage({ kind: 'hologram' })] }],
  ['an oversized batch', { messages: Array.from({ length: 201 }, (_, i) => baseMessage({ wa_message_id: `w-${i}` })) }],
]) {
  try {
    await ingest.handler(args, { userId, db: await pool.connect() });
    assert(false, `${label} is rejected`);
  } catch {
    assert(true, `${label} is rejected`);
  }
}

// --- search ---
const found = await db.withUserScope(userId, (session) =>
  search.handler({ query: 'plumber quoted' }, { userId, db: session }),
);
assert(found.total === 1, 'search reports the window count');
assert(found.results[0].messageId === 'm-1', 'search maps message_id to camelCase');
assert(found.results[0].chatTitle === 'Sarah', 'search carries the chat title for citation');
assert(found.results[0].snippet.includes('[480]'), 'search returns the highlighted snippet');
assert(pool.calls.searches[0].params[1] === 'plumber quoted', 'the query reaches SQL unchanged');
assert(pool.calls.searches[0].params[5] === 20, 'limit defaults to 20');

const browsed = await db.withUserScope(userId, (session) => search.handler({}, { userId, db: session }));
assert(browsed.results.length === 1, 'an empty query browses recent messages rather than failing');
assert(pool.calls.searches[1].params[1] === '', 'an empty query reaches SQL as an empty string');

const capped = await db.withUserScope(userId, (session) =>
  search.handler({ limit: 999 }, { userId, db: session }),
);
assert(pool.calls.searches[2].params[5] === 50, 'limit is capped at 50');
assert(capped.total === 1, 'capping the limit does not change the reported total');

try {
  await search.handler({ chat_id: 'not-a-uuid' }, { userId, db: await pool.connect() });
  assert(false, 'a malformed chat_id is rejected');
} catch {
  assert(true, 'a malformed chat_id is rejected');
}

// --- thread ---
const page = await db.withUserScope(userId, (session) =>
  thread.handler({ chat_id: CHAT_ID }, { userId, db: session }),
);
assert(page.found === true, 'a known chat is found');
assert(page.messages.length === 2, 'the thread returns its messages');
assert(page.messages[0].messageId === 'm-1', 'messages are returned oldest-first');
assert(page.messages[1].quotedWaMessageId === 'wamid.1', 'reply linkage is preserved');
assert(pool.calls.threads[0].params[3] === 30, 'thread limit defaults to 30');

const missing = await db.withUserScope(userId, (session) =>
  thread.handler({ chat_id: '22222222-2222-2222-2222-222222222222' }, { userId, db: session }),
);
assert(missing.found === false, 'an unknown chat returns found:false rather than throwing');

try {
  await thread.handler({ chat_id: 'not-a-uuid' }, { userId, db: await pool.connect() });
  assert(false, 'a malformed chat_id is rejected before it reaches Postgres');
} catch {
  assert(true, 'a malformed chat_id is rejected before it reaches Postgres');
}

if (process.exitCode) {
  console.error('\nWhatsApp archive verification FAILED');
  process.exit(1);
}
console.log('\nWhatsApp archive verification passed');
