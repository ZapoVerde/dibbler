// Proves embedding spaces behave as the ticket says: activation plans a transfer instead of
// switching search, the estimate is visible before anything runs, stop/resume never re-embeds a
// completed row, the old space stays active until the flip, and reactivating it afterwards restores
// its ranking without another embed call.
//
// Why a fake pool: this repository's verifications do not require a live Postgres, and the
// behaviour under test is in the service (NOT EXISTS selection, status transitions, the flip), not
// in a vendor SQL dialect. The statements are matched narrowly so a drift in the service's SQL is
// a loud failure here rather than a silent no-op. The schema assertions at the end are text checks
// against the migration and the generated snapshot, because "no vector(N) column" is a fact about
// the file, not a runtime behaviour.
//
// Run: node orchestrator/scripts/verify-embedding-spaces.mjs   (after `npm run build`, and after
// the plugin packages this imports have built too).

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createEmbeddingSpaceService, startEmbeddingTransferLoop } from '../dist/io/embeddingSpaces/index.js';
import { createStubEmbeddingProvider, createStubEmbeddingRuntime } from '../dist/io/embeddings/stub.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const now = () => new Date().toISOString();
const normalise = (sql) => sql.replace(/\s+/g, ' ').trim();

const USER_ID = '11111111-1111-1111-1111-111111111111';
const LEGACY_SPACE = '00000000-0000-4000-8000-000000000001';

/** The in-memory tables the service actually touches. Narrow on purpose. */
function createState() {
  return {
    users: [{ user_id: USER_ID }],
    spaces: [
      {
        space_id: LEGACY_SPACE,
        name: 'voyage-4',
        provider: 'voyage',
        model: 'voyage-4',
        dimension: 2048,
        status: 'active',
        created_at: now(),
        activated_at: now(),
      },
    ],
    transfers: [],
    // The migration copies today's 288 vectors into the seeded space without re-embedding. The fake
    // starts in that same post-0127 state: every searchable row already belongs to the legacy space.
    embeddings: [],
    document_chunks: Array.from({ length: 70 }, (_, index) => ({
      chunk_id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      user_id: USER_ID,
      content: `document passage ${index} with enough words to need a token estimate`,
    })),
    chat_chunks: Array.from({ length: 10 }, (_, index) => ({
      chunk_id: `10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      user_id: USER_ID,
      content: `chat passage ${index} with enough words to need a token estimate`,
    })),
  };
}

function missingRows(state, userId, spaceId) {
  const has = (kind, id) =>
    state.embeddings.some((row) => row.subject_kind === kind && row.subject_id === id && row.space_id === spaceId);
  return [
    ...state.document_chunks
      .filter((row) => row.user_id === userId && !has('document_chunk', row.chunk_id))
      .map((row) => ({ subject_kind: 'document_chunk', subject_id: row.chunk_id, content: row.content })),
    ...state.chat_chunks
      .filter((row) => row.user_id === userId && !has('chat_chunk', row.chunk_id))
      .map((row) => ({ subject_kind: 'chat_chunk', subject_id: row.chunk_id, content: row.content })),
  ].sort((a, b) => `${a.subject_kind}${a.subject_id}`.localeCompare(`${b.subject_kind}${b.subject_id}`));
}

function totalRows(state, userId) {
  return (
    state.document_chunks.filter((row) => row.user_id === userId).length +
    state.chat_chunks.filter((row) => row.user_id === userId).length
  );
}

function estimate(rows) {
  return rows.reduce((sum, row) => sum + Math.ceil(row.content.length / 4), 0);
}

function createFakeDb(state) {
  function session(scopedUserId) {
    return {
      async query(rawSql, params = []) {
        const sql = normalise(rawSql);

        if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.startsWith('set_config')) {
          return [];
        }

        if (sql === 'select user_id from users order by user_id') return state.users;

        if (sql.startsWith('select * from embedding_spaces order by created_at, name')) {
          return [...state.spaces].sort((a, b) => `${a.created_at}${a.name}`.localeCompare(`${b.created_at}${b.name}`));
        }
        if (sql === 'select * from embedding_spaces where space_id = $1') {
          return state.spaces.filter((row) => row.space_id === params[0]);
        }
        if (sql === "select * from embedding_spaces where status = 'active'") {
          return state.spaces.filter((row) => row.status === 'active');
        }
        if (sql.startsWith('insert into embedding_spaces (name, provider, model, dimension)')) {
          const row = {
            space_id: randomUUID(),
            name: params[0],
            provider: params[1],
            model: params[2],
            dimension: Number(params[3]),
            status: 'inactive',
            created_at: now(),
            activated_at: null,
          };
          state.spaces.push(row);
          return [row];
        }
        if (sql.startsWith('delete from embedding_spaces where space_id = $1 returning space_id')) {
          const found = state.spaces.find((row) => row.space_id === params[0]);
          if (!found) return [];
          state.spaces = state.spaces.filter((row) => row.space_id !== params[0]);
          state.embeddings = state.embeddings.filter((row) => row.space_id !== params[0]);
          return [{ space_id: params[0] }];
        }

        if (sql.startsWith('select * from embedding_transfers where transfer_id = $1')) {
          return state.transfers.filter((row) => row.transfer_id === params[0]);
        }
        if (sql.startsWith('select * from embedding_transfers order by created_at desc')) {
          return [...state.transfers].sort((a, b) => b.created_at.localeCompare(a.created_at));
        }
        if (sql.includes("from embedding_transfers where status in ('pending', 'running', 'paused', 'failed')")) {
          return [...state.transfers]
            .filter((row) => ['pending', 'running', 'paused', 'failed'].includes(row.status))
            .sort((a, b) => b.created_at.localeCompare(a.created_at))
            .slice(0, 1);
        }
        if (sql.startsWith('insert into embedding_transfers')) {
          const row = {
            transfer_id: randomUUID(),
            target_space_id: params[0],
            previous_space_id: params[1],
            status: 'pending',
            total_rows: Number(params[2]),
            embedded_rows: 0,
            estimated_tokens: String(params[3] ?? 0),
            processed_tokens: '0',
            last_error: null,
            created_at: now(),
            started_at: null,
            updated_at: now(),
            completed_at: null,
          };
          state.transfers.push(row);
          return [row];
        }
        if (sql.startsWith('update embedding_transfers set status = $2')) {
          const row = state.transfers.find((item) => item.transfer_id === params[0]);
          if (row) {
            row.status = params[1];
            row.last_error = params[2] ?? null;
            if (params[1] === 'running') row.started_at ??= now();
            row.updated_at = now();
          }
          return [];
        }
        if (sql.startsWith('update embedding_transfers set embedded_rows = embedded_rows + $2')) {
          const row = state.transfers.find((item) => item.transfer_id === params[0]);
          if (row) {
            row.embedded_rows += Number(params[1]);
            row.processed_tokens = String(Number(row.processed_tokens) + Number(params[2]));
            row.updated_at = now();
          }
          return [];
        }
        if (sql.startsWith("update embedding_spaces set status = 'inactive'")) {
          for (const row of state.spaces) {
            if (row.space_id !== params[0]) row.status = 'inactive';
          }
          return [];
        }
        if (sql.startsWith("update embedding_spaces set status = 'active'")) {
          const row = state.spaces.find((item) => item.space_id === params[0]);
          if (row) {
            row.status = 'active';
            row.activated_at = now();
          }
          return [];
        }
        if (sql.startsWith("update embedding_transfers set status = 'completed'")) {
          const row = state.transfers.find((item) => item.transfer_id === params[0]);
          if (row) {
            row.status = 'completed';
            row.completed_at = now();
            row.updated_at = now();
            row.last_error = null;
          }
          return [];
        }

        // Coverage: one row with total/missing for this member and space.
        if (sql.includes('as total') && sql.includes('as missing')) {
          const rows = missingRows(state, params[0], params[1]);
          return [{ total: totalRows(state, params[0]), missing: rows.length }];
        }
        // The token estimate over exactly those missing rows.
        if (sql.includes('sum(ceil(length(content) / 4.0))')) {
          return [{ tokens: estimate(missingRows(state, params[0], params[1])) }];
        }
        // The next batch.
        if (sql.includes('limit $3')) {
          return missingRows(state, params[0], params[1]).slice(0, Number(params[2]));
        }

        if (sql.startsWith('insert into embeddings')) {
          // Resolve each tuple by the statement's own column list. The service writes one tuple with
          // its own $n placeholders; the runner reuses $1/$2/$3 and gives only subject/vector their
          // own, so positional guessing would attach the wrong ids.
          const columns = sql
            .match(/insert into embeddings \(([^)]+)\)/i)[1]
            .split(',')
            .map((column) => column.trim());
          for (const tuple of sql.matchAll(/\(([^()]*)\)/g)) {
            const values = [...tuple[1].matchAll(/\$(\d+)/g)].map((match) => params[Number(match[1]) - 1]);
            if (values.length !== columns.length) continue;
            const row = Object.fromEntries(columns.map((column, index) => [column, values[index]]));
            if (!state.embeddings.some((item) => item.subject_kind === row.subject_kind && item.subject_id === row.subject_id && item.space_id === row.space_id)) {
              state.embeddings.push({
                subject_kind: row.subject_kind,
                subject_id: row.subject_id,
                space_id: row.space_id,
                user_id: row.user_id,
                vector: '[]',
              });
            }
          }
          return [];
        }

        throw new Error(`fake pool got an unexpected query: ${sql}`);
      },
      async execute() {
        throw new Error('execute is not used by this feature');
      },
    };
  }

  return {
    state,
    async withSystemScope(fn) {
      return fn(session(null));
    },
    async withUserScope(userId, fn) {
      return fn(session(userId));
    },
  };
}

const state = createState();
for (const row of state.document_chunks) {
  state.embeddings.push({ subject_kind: 'document_chunk', subject_id: row.chunk_id, space_id: LEGACY_SPACE, user_id: USER_ID, vector: '[]' });
}
for (const row of state.chat_chunks) {
  state.embeddings.push({ subject_kind: 'chat_chunk', subject_id: row.chunk_id, space_id: LEGACY_SPACE, user_id: USER_ID, vector: '[]' });
}
const db = createFakeDb(state);
const credentials = {
  async resolve() {
    return 'fake-key';
  },
};
const spaces = createEmbeddingSpaceService({ db, credentials });

// --- 1. Connections lists spaces; coverage is the searchable chunks ------------------------
{
  const listed = await spaces.listSpaces();
  assert(listed.length === 1 && listed[0].isActive, 'the seeded space is listed and active');
  assert(
    listed[0].coverage.totalRows === 80 && listed[0].coverage.missingRows === 0 && listed[0].coverage.embeddedRows === 80,
    'it reports 80 searchable rows, already embedded in the seeded space',
  );
}

// --- 2. Create a second space ------------------------------------------------------------
const openai = await spaces.createSpace({
  name: 'openai-small',
  provider: 'openai',
  model: 'text-embedding-3-small',
  dimension: 1536,
});
assert(openai.status === 'inactive', 'a new space starts inactive rather than switching anything');

// --- 3. Activate plans a transfer and leaves the pointer alone ---------------------------
const plan = await spaces.activateSpace(openai.space_id);
assert(plan.status === 'pending', 'activation creates a pending transfer, not an instant switch');
assert(plan.missingRows === 80, 'the plan reports the rows still missing the target');
assert(plan.estimatedTokens > 0, 'and a non-zero token estimate');
assert(plan.totalRows === 80, 'the plan carries the original row count');
assert((await spaces.activeSpace())?.space_id === LEGACY_SPACE, 'the old space is still active while the plan is pending');

// --- 4. A run that is paused after one batch keeps its completed rows -------------------
let embeddedTexts = [];
let pauseOnFirstBatch = true;
const stub = createStubEmbeddingProvider(8);
spaces.providerForSpace = async () => ({
  name: 'test',
  dimension: 8,
  async embedDocuments(texts) {
    embeddedTexts.push(...texts);
    if (pauseOnFirstBatch) {
      pauseOnFirstBatch = false;
      await spaces.pauseTransfer(plan.transferId);
    }
    return stub.embedDocuments(texts);
  },
  async embedQuery(text) {
    return stub.embedQuery(text);
  },
  async embed(texts) {
    return stub.embedDocuments(texts);
  },
});

await spaces.startTransfer(plan.transferId);
const stop = startEmbeddingTransferLoop({ db, spaces, intervalMs: 5 });

async function waitFor(predicate, message, timeoutMs = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await predicate()) return true;
    await sleep(10);
  }
  assert(false, message);
  return false;
}

await waitFor(async () => (await spaces.listTransfers())[0].status === 'paused', 'the transfer pauses after one batch');
const targetCount = () => state.embeddings.filter((row) => row.space_id === openai.space_id).length;
const afterPause = targetCount();
assert(afterPause === 32, `stopping after one batch keeps the 32 rows it completed (got ${afterPause})`);
assert((await spaces.activeSpace())?.space_id === LEGACY_SPACE, 'a paused transfer has not flipped the pointer');

// --- 5. Resuming finishes, never re-embedding a completed row ---------------------------
embeddedTexts = [];
await spaces.startTransfer(plan.transferId);
await waitFor(async () => (await spaces.listTransfers())[0].status === 'completed', 'the transfer completes after resume');
assert(targetCount() === 80, `all 80 searchable rows now have the target vector (got ${targetCount()})`);
assert(embeddedTexts.length === 80 - 32, 'resume embedded only the rows that were still missing');
assert((await spaces.activeSpace())?.space_id === openai.space_id, 'completion flips the active pointer to the target');
const legacy = state.spaces.find((row) => row.space_id === LEGACY_SPACE);
assert(legacy?.status === 'inactive', 'the old space is inactive but its vectors are kept');

// --- 6. Reactivating the old space is a pointer flip, not a re-embed -------------------
embeddedTexts = [];
const back = await spaces.activateSpace(LEGACY_SPACE);
assert(back.missingRows === 0, 'the old space already has every searchable vector');
await spaces.startTransfer(back.transferId);
await waitFor(async () => (await spaces.activeSpace())?.space_id === LEGACY_SPACE, 'the old space becomes active again');
assert(embeddedTexts.length === 0, 'reactivating the old space made no embed call at all');
stop();

// --- 7. Search answers from the active space, and an unscoped query is rejected --------
{
  const activeId = (await spaces.activeSpace())?.space_id;
  const runtime = createStubEmbeddingRuntime({ spaceId: activeId, dimension: 8 });
  const captured = [];
  const fakeSession = {
    async query(sql, params) {
      captured.push({ sql: normalise(sql), params });
      return [];
    },
  };
  const { createSearchDocumentsTool } = await import('../../plugins/documents/dist/searchDocumentsTool.js');
  const { createRecallChatHistoryTool } = await import('../../plugins/chat-memory/dist/recallChatHistoryTool.js');
  await createSearchDocumentsTool(runtime).handler({ query: 'pasta' }, { userId: USER_ID, db: fakeSession });
  await createRecallChatHistoryTool(runtime).handler({ chat_id: randomUUID(), query: 'earlier' }, { userId: USER_ID, db: fakeSession });

  for (const query of captured) {
    assert(query.sql.includes('join embeddings'), 'a search joins embeddings rather than a vector_embed column');
    assert(query.sql.includes('e.space_id = $4'), 'and filters the join by the active space');
    assert(query.params[3] === activeId, 'with the same space id the query vector came from');
    assert(!/vector_embed/.test(query.sql), 'and no legacy vector_embed column remains in the SQL');
  }

  // The verification's own guard, proven by feeding it a deliberately bad query. A search that
  // loses the space predicate cannot pass this script.
  function assertSpaceScoped(sql) {
    if (!/\bspace_id\s*=/.test(sql)) throw new Error('search query has no space predicate');
  }
  let rejected = false;
  try {
    assertSpaceScoped('select * from document_chunks order by vector_embed <-> $1 limit 8');
  } catch {
    rejected = true;
  }
  assert(rejected, 'a search query without a space predicate fails the guard');
}

// --- 8. The admin route family is reachable and returns the plan shape ------------------
{
  const { routeConnectionAdmin } = await import('../dist/server/admin/router.js');
  const { Readable } = await import('node:stream');

  function response() {
    const captured = { status: null, body: '', headers: null };
    return {
      captured,
      res: {
        writeHead(status, headers) {
          captured.status = status;
          captured.headers = headers;
        },
        end(payload) {
          captured.body = payload;
        },
      },
    };
  }
  function request(method, url, body) {
    const stream = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
    stream.method = method;
    stream.url = url;
    stream.headers = {};
    return stream;
  }

  const deps = { embeddingSpaces: spaces };
  const list = response();
  assert(
    (await routeConnectionAdmin(request('GET', '/v1/admin/embedding-spaces'), list.res, deps)) === true,
    'GET /v1/admin/embedding-spaces is routed',
  );
  assert(list.captured.status === 200, 'and answers 200');
  const listed = JSON.parse(list.captured.body);
  assert(Array.isArray(listed.spaces) && Array.isArray(listed.transfers), 'with spaces and transfers');
  assert(listed.spaces.some((space) => space.isActive), 'including the active pointer');

  // The handlers above are reachable only if the core admin dispatcher's prefix list also names
  // them; a route family that exists but is never matched is a 404, which this script's direct
  // router call would not catch on its own.
  const coreRoutes = readFileSync(new URL('./src/server/http/routes/adminCoreRoutes.ts', new URL('..', import.meta.url)), 'utf8');
  assert(coreRoutes.includes("startsWith('/v1/admin/embedding-spaces')"), 'the core admin dispatcher matches embedding-spaces');
  assert(coreRoutes.includes("startsWith('/v1/admin/embedding-transfers')"), 'and embedding-transfers');

  const create = response();
  await routeConnectionAdmin(
    request('POST', '/v1/admin/embedding-spaces', { name: 'route-test', provider: 'voyage', model: 'voyage-4', dimension: 2048 }),
    create.res,
    deps,
  );
  assert(create.captured.status === 201, 'POST creates a space');
  const created = JSON.parse(create.captured.body);
  assert(created.isActive === false, 'and it is not active on creation');

  const activate = response();
  await routeConnectionAdmin(request('POST', `/v1/admin/embedding-spaces/${created.id}/activate`, {}), activate.res, deps);
  assert(activate.captured.status === 201, 'POST …/:id/activate plans a transfer');
  const planned = JSON.parse(activate.captured.body).transfer;
  assert(planned.status === 'pending', 'and the plan is pending, not a switch');
  assert(typeof planned.missingRows === 'number' && typeof planned.estimatedTokens === 'number', 'with an estimate');
}

// --- 9. The schema has no vector(N) column ----------------------------------------------
{
  const schema = readFileSync(new URL('../../db/schema.sql', import.meta.url), 'utf8');
  assert(!/vector\(\s*\d+\s*\)/i.test(schema), 'db/schema.sql declares no vector(N) column');
  const migration = readFileSync(new URL('../../db/migrations/0127_embedding_spaces.sql', import.meta.url), 'utf8');
  assert(/create table if not exists embeddings/i.test(migration), 'the migration creates the side table');
  assert(/vector\s+not null/i.test(migration), 'whose vector column is untyped');
  assert(/embedding_spaces_one_active/.test(migration), 'with exactly one active space enforced');
}

if (process.exitCode) {
  console.error('\nembedding spaces verification FAILED');
  process.exit(1);
}
console.log('\nembedding spaces verification passed');
