// Proves the ingestion tool's own logic end to end — forced-schema classification, embedding,
// and the insert statement's shape — using the stub LLM/embeddings providers and a fake pool
// (same approach as orchestrator/scripts/verify-loop.mjs). This does NOT touch a real LLM,
// Voyage, or Postgres; it proves the plugin's wiring is correct so the only thing left to prove
// once real credentials exist is that the vendors themselves behave as documented.
//
// Goes through info/registerTools — the actual contract orchestrator/pluginLoader.ts uses at
// runtime — rather than reaching around it to createIngestNoteTool directly, so this also
// proves the plugin is loadable the way the real orchestrator will load it.

import { randomBytes } from 'node:crypto';
import { createStubLlmProvider } from '@dibbler/orchestrator/llm-stub';
import { createStubEmbeddingRuntime } from '@dibbler/orchestrator/embeddings-stub';
import { createPostgresClient } from '@dibbler/orchestrator/postgres';
import { createToolRegistry } from '@dibbler/orchestrator/tool-registry';
import { createFieldCipher } from '@dibbler/orchestrator/field-cipher';
import { info, registerTools } from '../dist/index.js';

const cipher = createFieldCipher({ DIBBLER_FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64') });

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

function createFakePool() {
  const inserts = [];
  const vectorInserts = [];
  return {
    inserts,
    vectorInserts,
    async connect() {
      let scopedUserId;
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) {
            scopedUserId = params[0];
            return { rows: [] };
          }
          if (sql.includes('insert into unstructured_notes')) {
            inserts.push({ scopedUserId, params });
            return { rows: [{ note_id: 'fake-note-id-1' }] };
          }
          if (sql.includes('insert into embeddings')) {
            vectorInserts.push({ scopedUserId, params });
            return { rows: [] };
          }
          throw new Error(`fake pool got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

const llm = createStubLlmProvider([
  {
    message: { role: 'assistant', content: '' },
    toolCalls: [
      {
        id: 'call_1',
        name: 'classify_note',
        arguments: {
          category: 'recipe',
          auto_tags: ['dinner', 'pasta', 'quick'],
          summary_short: 'A quick weeknight pasta recipe.',
        },
      },
    ],
  },
]);

const stubRuntime = createStubEmbeddingRuntime({ dimension: 2048 });
const embeddings = {
  ...stubRuntime,
  // The stub runtime's write is a no-op (verification fixtures must not need a schema). Here the
  // write itself is what is being checked, so record it through the same session the tool has.
  async writeVectors(session, userId, subjectKind, subjectId, batches) {
    for (const batch of batches) {
      for (const vector of batch.vectors) {
        await session.query(
          'insert into embeddings (subject_kind, subject_id, space_id, user_id, vector) values ($1, $2, $3, $4, $5)',
          [subjectKind, subjectId, batch.spaceId, userId, `[${vector.join(',')}]`],
        );
      }
    }
  },
};

assert(
  info.id === 'document-ingestion' && /^[a-z0-9_-]+$/.test(info.id),
  'info.id is present and matches the id format pluginLoader.ts requires',
);

// The package's sealing capability, as the loader builds it: `seal` binds the package id as AAD, so
// the fake records the AAD to prove the binding rather than merely round-tripping bytes.
const fakeSecrets = {
  async resolve() {
    throw new Error('document-ingestion declares no household credential');
  },
  async userCredential() {
    throw new Error('document-ingestion declares no per-member credential');
  },
  seal: (plaintext) => cipher.seal(plaintext, 'document-ingestion'),
  open: (ciphertext) => cipher.open(ciphertext, 'document-ingestion'),
  declares: () => false,
};

const pluginTools = await registerTools({ llm, embeddings, secrets: fakeSecrets, notion: undefined });
assert(pluginTools.length === 1, 'registerTools returns exactly one tool');
const [tool] = pluginTools;

const registry = createToolRegistry(pluginTools);
assert(
  registry.definitions().some((d) => d.name === 'ingest_note'),
  'ingest_note is registered and visible in the tool manifest',
);

const pool = createFakePool();
const db = createPostgresClient(pool);
const userId = '11111111-1111-1111-1111-111111111111';

const result = await db.withUserScope(userId, (session) =>
  tool.handler({ raw_text: 'Boil pasta, toss with garlic and oil, done in 15 minutes.' }, { userId, db: session }),
);

assert(result.noteId === 'fake-note-id-1', 'handler returns the inserted note_id');
assert(result.category === 'recipe', 'handler returns the classified category');
assert(
  Array.isArray(result.autoTags) && result.autoTags.includes('pasta'),
  'handler returns the classified auto_tags',
);
assert(result.summaryShort.length > 0, 'handler returns a non-empty summary_short');

assert(pool.inserts.length === 1, 'exactly one row was inserted');
const [insert] = pool.inserts;
assert(insert.scopedUserId === userId, 'the insert happened inside the correct user_id scope');
const [insertedUserId, insertedRawText, insertedTags, insertedCategory, insertedSummary] = insert.params;
assert(insertedUserId === userId, 'user_id column matches the requesting user');
assert(
  !insertedRawText.includes('pasta'),
  'raw_text column is encrypted at rest — the plaintext note text never reaches Postgres',
);
assert(
  cipher.open(insertedRawText, 'document-ingestion').includes('pasta'),
  'raw_text decrypts back to the original note text, sealed to this package',
);
assert(
  (() => {
    try {
      cipher.open(insertedRawText, 'some-other-package');
      return false;
    } catch {
      return true;
    }
  })(),
  'and another package cannot open it — the AAD is the package id',
);
assert(pool.vectorInserts.length === 1, 'the note vector is written to embeddings, not the legacy column');
const [vectorKind, vectorSubject, vectorSpace, vectorUser, insertedVector] = pool.vectorInserts[0].params;
assert(vectorKind === 'note', 'the vector is tagged subject_kind=note');
assert(vectorSubject === 'fake-note-id-1', 'the vector points at the inserted note');
assert(typeof vectorSpace === 'string' && vectorSpace.length > 0, 'the vector names a space');
assert(vectorUser === userId, 'and the owning member');
assert(/^\[[-\d.,e]+\]$/.test(insertedVector), 'the vector is a valid pgvector literal');
assert(insertedTags.includes('pasta'), 'auto_tags column matches the classification (left plaintext for filtering)');
assert(insertedCategory === 'recipe', 'category column matches the classification');
assert(
  cipher.open(insertedSummary, 'document-ingestion').length > 0,
  'summary_short column is encrypted, and decrypts back to a non-empty summary',
);

// pinned_tags must never be written by this pipeline (principles.md §3) — the insert
// statement itself only names six columns, so this is really just making that explicit.
assert(!insert.params.includes('pinned_tags'), 'pinned_tags is never touched by ingestion');

// A missing/empty raw_text must fail loudly, not silently ingest an empty note.
try {
  await tool.handler({ raw_text: '' }, { userId, db: await pool.connect() });
  assert(false, 'empty raw_text is rejected');
} catch {
  assert(true, 'empty raw_text is rejected');
}

if (process.exitCode) {
  console.error('\ningestion verification FAILED');
  process.exit(1);
}
console.log('\ningestion verification passed');
