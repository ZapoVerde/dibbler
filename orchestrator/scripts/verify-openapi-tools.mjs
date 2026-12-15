// Proves the OpenAPI tool surface (openApiToolServer.ts + httpServer.ts's two new routes) against
// a real HTTP server, same style as verify-server.mjs's Part 3 — real fetch() calls, not a
// simulated request object, since routing/parsing/auth are exactly what's under test here.
//
// Includes one tool (`llm_tool`) that itself reaches the model through the real llmGate — the
// exact shape that broke the direct path for recipes' ingredient structuring: runTurn never runs
// here, so invokeTool must establish its own call context or principles.md §14's gate throws.

import { createToolRegistry } from '../dist/orchestrator/toolRegistry.js';
import { createApiKeyStore } from '../dist/server/apiKeyStore.js';
import { startHttpServer } from '../dist/server/httpServer.js';
import { createPostgresClient } from '../dist/io/postgres.js';
import { buildOpenApiSpec } from '../dist/server/openApiToolServer.js';
import { createGatedLlmProvider } from '../dist/io/llm/llmGate.js';
import { getCallContext } from '../dist/io/llm/callContext.js';
import { composeRoutes } from '../dist/orchestrator/pluginRoutes.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

function createFakePool() {
  const scopedCalls = [];
  const llmCalls = [];
  return {
    scopedCalls,
    llmCalls,
    async connect() {
      let scopedUserId;
      return {
        async query(sql, params = []) {
          if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] };
          if (sql.includes('set_config')) {
            scopedUserId = params[0];
            scopedCalls.push(scopedUserId);
            return { rows: [] };
          }
          // llmGate.ts's own audit insert (logCall) — a 'system'-kind call writes exactly one row.
          if (sql.includes('insert into llm_calls')) {
            llmCalls.push(params);
            return { rows: [] };
          }
          throw new Error(`fake pool got an unexpected query: ${sql}`);
        },
        release() {},
      };
    },
  };
}

// --- buildOpenApiSpec: pure, no server needed ---
{
  // A hidden tool is a real endpoint the page uses, not a model capability: the registry's
  // definitions() (which feeds both the OpenAPI spec and the LLM's manifest) must omit it, while
  // get() still resolves it.
  const hiddenRegistry = createToolRegistry([
    { definition: { name: 'visible_tool', description: 'x', parameters: { type: 'object', properties: {} } }, handler: async () => ({}) },
    {
      definition: { name: 'page_only_tool', description: 'x', parameters: { type: 'object', properties: {} } },
      handler: async () => ({}),
      hidden: true,
    },
  ]);
  assert(
    hiddenRegistry.definitions().map((d) => d.name).join(',') === 'visible_tool',
    'definitions() omits a tool marked hidden, so it is not offered to the model',
  );
  assert(hiddenRegistry.get('page_only_tool') !== undefined, 'a hidden tool is still resolvable by name for its page');

  const spec = buildOpenApiSpec(
    [
      { name: 'add_list_item', description: 'Add an item.', parameters: { type: 'object', properties: { item_name: { type: 'string' } } } },
      { name: 'get_list_items', description: 'List items.', parameters: { type: 'object', properties: {} } },
    ],
    'http://dibbler-orchestrator:8787/v1/tools',
  );
  assert(spec.openapi === '3.1.0', 'the spec declares OpenAPI 3.1.0');
  assert(spec.servers[0].url === 'http://dibbler-orchestrator:8787/v1/tools', 'the servers entry carries the given base URL');
  assert(Object.keys(spec.paths).length === 2, 'one path was generated per tool definition');
  assert(spec.paths['/add_list_item'].post.operationId === 'add_list_item', "a tool's operationId matches its name");
  assert(
    spec.paths['/add_list_item'].post.requestBody.content['application/json'].schema.properties.item_name.type === 'string',
    "a tool's JSON-Schema parameters are carried through verbatim as the request body schema",
  );
  assert(
    spec.paths['/add_list_item'].post.security[0].bearerAuth !== undefined,
    'each operation declares the bearerAuth security requirement',
  );
  assert(spec.components.securitySchemes.bearerAuth.scheme === 'bearer', 'the spec declares a bearer security scheme');
}

// --- the real HTTP server, end to end ---
const echoTool = {
  definition: {
    name: 'echo_tool',
    description: 'Echoes its arguments back.',
    parameters: { type: 'object', properties: { x: { type: 'number' } } },
  },
  handler: async (args) => ({ echoed: args }),
};
const throwingTool = {
  definition: { name: 'throwing_tool', description: 'Always throws.', parameters: { type: 'object', properties: {} } },
  handler: async () => {
    throw new Error('simulated tool failure');
  },
};

// The real gate over a stub base — this is the seam recipes' structuring call hits when invoked
// through /v1/tools/:name rather than a chat turn.
const baseStub = {
  name: 'verify-stub',
  supportsVision: false,
  async complete() {
    return {
      message: { role: 'assistant', content: 'structured!' },
      toolCalls: [],
      usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5 },
    };
  },
};
const fakeSettings = { async get() { return undefined; }, async set() {} };

let seenCallContext;
const llmTool = {
  definition: { name: 'llm_tool', description: 'Reaches the model.', parameters: { type: 'object', properties: {} } },
  handler: async () => {
    seenCallContext = getCallContext();
    const turn = await gatedLlm.complete([{ role: 'user', content: 'structure this' }], []);
    return { reply: turn.message.content };
  },
};

const pool = createFakePool();
const db = createPostgresClient(pool);
const gatedLlm = createGatedLlmProvider(baseStub, db, fakeSettings);
const tools = createToolRegistry([echoTool, throwingTool, llmTool]);
const apiKeys = createApiKeyStore('good-key:11111111-1111-1111-1111-111111111111');

const server = startHttpServer({
    routes: composeRoutes(),
  llm: { name: 'unused', async complete() { throw new Error('should not be called by this surface'); } },
  db,
  tools,
  apiKeys,
  modelName: 'dibbler',
  port: 0,
  publicBaseUrl: 'http://dibbler-orchestrator:8787',
});
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

// --- GET /v1/tools: discovery metadata for the frontend picker ---
const catalogAnon = await fetch(`${base}/v1/tools`);
assert(catalogAnon.status === 401, 'GET /v1/tools requires the same auth as the rest of the tool surface');
const catalogRes = await fetch(`${base}/v1/tools`, { headers: { authorization: 'Bearer good-key' } });
const catalogBody = await catalogRes.json();
assert(catalogRes.status === 200, 'GET /v1/tools returns the catalog to an authenticated caller');
assert(
  catalogBody.tools.map((tool) => tool.name).sort().join(',') === 'echo_tool,llm_tool,throwing_tool',
  'the catalog lists every non-hidden tool',
);
assert(
  catalogBody.tools.every((tool) => tool.domain && typeof tool.defaultEnabled === 'boolean'),
  'each catalog entry carries its domain and default-set flag',
);

// --- GET /v1/tools/openapi.json ---
const specRes = await fetch(`${base}/v1/tools/openapi.json`);
const specBody = await specRes.json();
assert(specRes.status === 200, 'GET /v1/tools/openapi.json returns 200');
assert(specBody.servers[0].url === 'http://dibbler-orchestrator:8787/v1/tools', 'the live spec uses the configured publicBaseUrl');
assert(
  Object.keys(specBody.paths).sort().join(',') === '/echo_tool,/llm_tool,/throwing_tool',
  'the live spec lists exactly the tools in the registry, no more and no fewer',
);
assert(specRes.status !== 401, 'the spec itself requires no authentication (a client needs to read it before it can know how to authenticate calls)');

// --- POST /v1/tools/:name: auth ---
const noAuthRes = await fetch(`${base}/v1/tools/echo_tool`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ x: 1 }),
});
assert(noAuthRes.status === 401, 'a tool invocation with no auth header returns 401');

const wrongKeyRes = await fetch(`${base}/v1/tools/echo_tool`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-key' },
  body: JSON.stringify({ x: 1 }),
});
assert(wrongKeyRes.status === 401, 'a tool invocation with an unrecognized key returns 401');

// --- POST /v1/tools/:name: success, and scoped to the right user ---
const okRes = await fetch(`${base}/v1/tools/echo_tool`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer good-key' },
  body: JSON.stringify({ x: 42 }),
});
const okBody = await okRes.json();
assert(okRes.status === 200, 'a correctly authenticated, known-tool invocation returns 200');
assert(okBody.echoed.x === 42, "the tool's own handler ran and its result is returned verbatim, unwrapped");
assert(
  pool.scopedCalls.includes('11111111-1111-1111-1111-111111111111'),
  "the invocation was scoped via withUserScope to the key's resolved user_id, not something the request body could claim",
);

// --- POST /v1/tools/:name: unknown tool name ---
const unknownRes = await fetch(`${base}/v1/tools/nonexistent_tool`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer good-key' },
  body: JSON.stringify({}),
});
assert(unknownRes.status === 404, 'invoking an unregistered tool name returns 404, not a crash');

// --- POST /v1/tools/:name: the tool's own handler throws ---
const throwRes = await fetch(`${base}/v1/tools/throwing_tool`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer good-key' },
  body: JSON.stringify({}),
});
const throwBody = await throwRes.json();
assert(throwRes.status === 500, "a tool handler throwing returns 500, doesn't crash the server");
assert(throwBody.error?.includes('simulated tool failure'), "the 500 response surfaces the handler's own error message");

// the server is still alive and answering after a handler threw
const stillAliveRes = await fetch(`${base}/healthz`);
assert(stillAliveRes.status === 200, 'the server keeps serving requests after a tool handler threw');

// --- POST /v1/tools/:name: malformed JSON body ---
const badJsonRes = await fetch(`${base}/v1/tools/echo_tool`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer good-key' },
  body: 'not json{{',
});
assert(badJsonRes.status === 400, 'a malformed JSON body returns 400, not a 500 or a crash');

// --- POST /v1/tools/:name: a tool that reaches the model (principles.md §14) ---
// The regression this guards: the direct path never ran runTurn, so before invokeTool set its own
// call context, llmGate threw on any tool that made an LLM call — imports appeared to work (the
// error was swallowed best-effort) while scaling returned 500.
const llmRes = await fetch(`${base}/v1/tools/llm_tool`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: 'Bearer good-key' },
  body: JSON.stringify({}),
});
const llmBody = await llmRes.json();
assert(llmRes.status === 200, 'a tool that calls the LLM over /v1/tools/:name returns 200, not a §14 gate failure');
assert(llmBody.reply === 'structured!', "the LLM-calling tool's own result is returned verbatim");
assert(seenCallContext !== undefined, 'invokeTool established a call context before running the tool handler');
assert(seenCallContext?.kind === 'system', "the direct tool path tags its call as kind 'system'");
assert(seenCallContext?.taskId === 'tool:llm_tool', 'the task id names the tool being invoked');
assert(
  seenCallContext?.userId === '11111111-1111-1111-1111-111111111111',
  "the call context carries the API key's resolved user_id, not something the body could claim",
);
assert(pool.llmCalls.length === 1, 'the gated call wrote exactly one llm_calls row');

server.close();

if (process.exitCode) {
  console.error('\nOpenAPI tool server verification FAILED');
  process.exit(1);
}
console.log('\nOpenAPI tool server verification passed');
