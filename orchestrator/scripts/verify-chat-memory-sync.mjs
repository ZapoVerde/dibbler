// Proves the rolling chat-memory sync writes ONE vector per space per chunk.
//
// Why this exists: `writeVectors` is per SUBJECT — its ON CONFLICT key is
// (subject_kind, subject_id, space_id) — but the sync loop passed the whole per-space batch set
// for every chunk, so a chat with two or more chunks inserted N rows sharing one conflict key in
// a single statement. Postgres rejects that as 21000 ("ON CONFLICT DO UPDATE command cannot
// affect row a second time"). Single-chunk chats never failed, so the production symptom was one
// chat retrying forever while every other chat synced.
//
// The regression is the call shape, not the SQL: this drives `runChatMemorySyncTick` against a
// fake scoped pool with 24 messages (16 live-window + 8 archived = 2 chunks) and two embedding
// spaces (the active one plus an open transfer target), then asserts every writeVectors call
// carries exactly one vector per space, for a distinct chunk, with the vector matching that
// chunk's index — not the first chunk's vector repeated.
//
// Run: node orchestrator/scripts/verify-chat-memory-sync.mjs   (after `npm run build`)

import { runChatMemorySyncTick } from '../dist/orchestrator/chatMemorySync/run.js';

const failures = [];
function assert(condition, message) {
  if (condition) {
    console.log(`ok: ${message}`);
  } else {
    failures.push(message);
    console.log(`FAIL: ${message}`);
  }
}

const USER = '11111111-1111-1111-1111-111111111111';
const CHAT = 'chat-1';

// 24 messages: the default live window is 16 messages, leaving 8 to archive at 4 per chunk —
// two chunks, which is the smallest shape that used to mint duplicate conflict keys.
const MESSAGES = Array.from({ length: 24 }, (_, i) => ({
  message_id: `m-${String(i + 1).padStart(3, '0')}`,
  role: i % 2 === 0 ? 'user' : 'assistant',
  content: `message ${i + 1}`,
}));

const writes = [];
const inserts = { syncPoints: 0, chunks: [], entries: 0 };

function createSession() {
  return {
    async query(sql, params) {
      const q = String(sql).replace(/\s+/g, ' ').trim();
      if (q.startsWith('select user_id from users')) return [{ user_id: USER }];
      if (q.includes('from chat_sessions cs')) return [{ chat_id: CHAT }];
      if (q.startsWith('select message_id, role, content from chat_messages')) return MESSAGES;
      if (q.startsWith('select last_message_id, ordinal from chat_sync_points')) return [];
      if (q.startsWith('select count(*)::text as n from chat_chunks')) return [{ n: '0' }];
      if (q.startsWith('insert into chat_sync_points')) {
        inserts.syncPoints += 1;
        return [{ sync_id: 'sync-1' }];
      }
      if (q.startsWith('insert into chat_chunks')) {
        const chunkId = `chunk-${inserts.chunks.length + 1}`;
        inserts.chunks.push(chunkId);
        return [{ chunk_id: chunkId }];
      }
      if (q.startsWith('select topic_key, content from chat_memory_entries')) return [];
      if (q.startsWith('insert into chat_memory_entries')) {
        inserts.entries += 1;
        return [];
      }
      throw new Error(`unexpected query: ${q.slice(0, 90)}`);
    },
  };
}

const session = createSession();
const deps = {
  db: {
    withSystemScope: (fn) => fn(session),
    withUserScope: (_userId, fn) => fn(session),
  },
  settings: {
    async get() {
      return undefined; // application-default path: resolveActive() decides
    },
    async set() {},
  },
  llmConnections: {
    async resolveActive() {
      return null;
    },
    async resolveById() {
      return null;
    },
    async resolveByName() {
      return null;
    },
  },
  llm: {
    async complete(_messages, _tools, options) {
      if (options?.forceTool === 'summarize_chat_chunk') {
        return { content: '', toolCalls: [{ name: 'summarize_chat_chunk', arguments: { summary: 'a chunk summary' } }] };
      }
      if (options?.forceTool === 'distill_chat_memory') {
        return {
          content: '',
          toolCalls: [{ name: 'distill_chat_memory', arguments: { entries: [{ topic_key: 'topic', content: 'distilled' }] } }],
        };
      }
      throw new Error(`unexpected llm call: ${options?.forceTool ?? '(none)'}`);
    },
  },
  embeddings: {
    async activeSpace() {
      return null;
    },
    async embedQuery() {
      return { spaceId: 'space-1', vector: [0, 0] };
    },
    async embedDocuments(texts) {
      // Two spaces, as when a transfer target is open. The vector's first component encodes the
      // text index so a mis-sliced caller is visible rather than merely wrong.
      return [
        { spaceId: 'space-1', vectors: texts.map((_, i) => [i + 1, 2]) },
        { spaceId: 'space-2', vectors: texts.map(() => [9, 9]) },
      ];
    },
    async writeVectors(_session, _userId, subjectKind, subjectId, batches) {
      writes.push({
        subjectKind,
        subjectId,
        batches: batches.map((batch) => ({ spaceId: batch.spaceId, vectors: batch.vectors })),
      });
    },
  },
};

await runChatMemorySyncTick(deps);

assert(inserts.syncPoints === 1, 'one sync point written for the archived range');
assert(inserts.chunks.length === 2, 'eight archived messages become two chunks');
assert(inserts.entries === 1, 'the distilled entry is written once');
assert(writes.length === 2, 'writeVectors is called once per chunk, not once with every chunk');

const spaces = writes.map((write) => write.batches.map((batch) => batch.spaceId).join(','));
assert(spaces.every((list) => list === 'space-1,space-2'), 'every chunk is written to both spaces');

assert(
  writes.every((write) => write.batches.length === 2),
  'each call carries both space batches',
);
assert(
  writes.every((write) => write.batches.every((batch) => batch.vectors.length === 1)),
  'each space batch carries exactly ONE vector for the subject — the 21000 regression',
);
assert(
  writes.every((write) => write.subjectKind === 'chat_chunk'),
  'every write is scoped to a chat_chunk subject',
);
assert(
  new Set(writes.map((write) => write.subjectId)).size === 2 &&
    writes.every((write, i) => write.subjectId === inserts.chunks[i]),
  'each write names a distinct chunk, in insert order',
);
assert(
  writes[0].batches[0].vectors[0][0] === 1 && writes[1].batches[0].vectors[0][0] === 2,
  'each chunk receives its OWN vector, not the first chunk vector repeated',
);
assert(
  writes.every((write) => write.batches[1].vectors[0][0] === 9),
  'the transfer-target space gets its own vector for the same chunk',
);

if (failures.length > 0) {
  console.error(`\nchat memory sync verification FAILED (${failures.length})`);
  process.exit(1);
}
console.log('\nchat memory sync verification passed');
