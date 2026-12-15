// Proves tools/readImageTool.ts's wiring without a live Postgres or a real vision model: the tool
// is present on the core registry, its definition is well-formed, and each honest failure path
// returns a tool error the conversation can continue from rather than throwing.
//
// The pipeline itself (readImage -> reconcile -> persist) is already covered end to end by
// verify-vision.mjs; this file deliberately does not re-test it, it tests the seam that makes that
// pipeline reachable from chat.

import { createReadImageTool } from '../dist/tools/readImageTool.js';
import { createCoreTools } from '../dist/tools/coreTools.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const USER = '11111111-1111-1111-1111-111111111111';
const noopStore = { async save() { return 'x'; }, async read() { throw new Error('no bytes'); } };

// A DbSession that knows nothing — used for the "no image attached" paths.
function emptySession(rows = []) {
  return {
    async query() {
      return rows;
    },
  };
}

const deps = {
  db: { async withUserScope(_u, fn) { return fn(emptySession()); }, async withSystemScope(fn) { return fn(emptySession()); } },
  settings: { async get() { return undefined; }, async set() {} },
  chatStore: noopStore,
  visionStore: noopStore,
  visionModels: async () => [],
  llmForVisionModel: async () => {
    throw new Error('the tool must not build a provider when it has nothing to read');
  },
};

// --- Registry presence -------------------------------------------------------------------------

{
  // generate_image alone was the only image tool before this; read_image must be unconditional, not
  // tied to agent SQL, because it is the one path that makes a receipt usable on a text-only
  // connection.
  const tools = createCoreTools({
    agentDb: undefined,
    db: deps.db,
    recovery: {},
    imageConnections: { async resolveActive() { return undefined; } },
    readImage: deps,
  });
  const names = tools.map((tool) => tool.definition.name);
  assert(names.includes('read_image'), 'read_image is registered even with no agent identity');
  assert(names.includes('generate_image'), 'generate_image is still registered alongside it');
}

const tool = createReadImageTool(deps);
const def = tool.definition;

// --- Definition --------------------------------------------------------------------------------

assert(def.name === 'read_image', 'the tool is named read_image');
assert(typeof def.description === 'string' && def.description.length > 80, 'the description explains when to use it');
assert(
  /harness computes|authoritative|arithmetic/i.test(def.description),
  'the description tells the model the returned arithmetic is authoritative, not its own estimate',
);
assert(
  def.parameters.type === 'object' && Boolean(def.parameters.properties?.imageId),
  'imageId is optional, so "read that receipt" needs no argument',
);
assert(
  !(def.parameters.required ?? []).includes('imageId'),
  'imageId is genuinely optional at the schema level too',
);

// --- Honest failures, not thrown errors --------------------------------------------------------

{
  const result = await tool.handler({}, { userId: USER, db: emptySession() });
  assert(typeof result.error === 'string' && /attach/i.test(result.error), 'no attachment in the chat returns an actionable error');
}
{
  const result = await tool.handler({ imageId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }, { userId: USER, db: emptySession() });
  assert(
    typeof result.error === 'string' && /expired|not attached|no image/i.test(result.error),
    'a named id that does not resolve says so, including the 30-day expiry',
  );
}
{
  // The row exists but the vision connection is not configured: this is the one setup failure the
  // user can actually fix, so the message must name where.
  const session = {
    async query(sql) {
      if (sql.includes('from chat_message_images')) return [{ image_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }];
      return [];
    },
  };
  const storeWithBytes = {
    async save() { return 'x'; },
    async read() { return { bytes: Buffer.from('x'), mimeType: 'image/png' }; },
  };
  const result = await tool.handler(
    {},
    { userId: USER, db: session },
  ).catch((err) => ({ error: String(err) }));
  // deps.chatStore has no bytes, so the honest outcome here is "not available" rather than a crash.
  assert(typeof result.error === 'string', 'a row whose bytes are missing returns an error rather than throwing');
  assert(
    /no image|not attached|expired|available/i.test(result.error),
    'and the message describes the missing attachment rather than a stack trace',
  );

  const configured = createReadImageTool({ ...deps, chatStore: storeWithBytes });
  const unconfigured = await configured.handler({}, { userId: USER, db: session });
  assert(
    typeof unconfigured.error === 'string' && /vision connection|Settings/i.test(unconfigured.error),
    'with no vision model configured, the error names the fix (Settings → Connections), not the provider',
  );
}

// --- Result shape, from a stubbed reader -------------------------------------------------------
//
// The one thing that must not drift: the tool returns plain text-carryable JSON with the harness's
// own computedSum/balanceStatus, so the model can be told the difference between its estimate and
// the ledger's answer.

{
  const { createReadImageTool: create } = await import('../dist/tools/readImageTool.js');
  const fakeReading = {
    image_type: 'receipt',
    primary_content: 'text',
    description: 'An ALDI receipt.',
    description_detailed: null,
    transcription: null,
    receipt: {
      merchant: 'ALDI',
      date_time: '28/10/26',
      category: 'grocery',
      printed_subtotal: 10,
      printed_total: 10,
      tax_summary: null,
      uncertain_fields: [],
      line_items: [
        { code: '1', line_text: 'Rigatoni 500g 4.00 A', description: 'Pasta', pack_qty: 1, size_value: 500, size_unit: 'g', amount: 4, tax_code: 'A' },
        { code: '2', line_text: 'Beans 4x220g 6.00 A', description: 'Beans', pack_qty: 4, size_value: 220, size_unit: 'g', amount: 6, tax_code: 'A' },
      ],
    },
  };

  // Fake the whole vision stack through the dependency seam the tool actually uses: settings +
  // llmForVisionModel + a session that answers the chat-images read.
  const fakeSession = {
    async query(sql, params = []) {
      if (sql.includes('from chat_message_images')) {
        return params.length === 0 ? [{ image_id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }] : [{ image_id: params[0] }];
      }
      if (sql.includes('select image_id from vision_images')) return [];
      if (sql.includes('insert into vision_images')) return [{ image_id: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb' }];
      if (sql.includes('insert into vision_image_lines')) return [];
      if (sql.includes('from vision_image_costs')) {
        return [
          { line_no: 1, code: '1', line_text: 'Rigatoni 500g 4.00 A', description: 'Pasta', pack_qty: 1, size_value: 500, size_unit: 'g', quantity: 500, amount: 4, tax_code: 'A', tags: [], unit_cost: 0.8, unit_basis: 'per_100g' },
          { line_no: 2, code: '2', line_text: 'Beans 4x220g 6.00 A', description: 'Beans', pack_qty: 4, size_value: 220, size_unit: 'g', quantity: 880, amount: 6, tax_code: 'A', tags: [], unit_cost: 0.68, unit_basis: 'per_100g' },
        ];
      }
      if (sql.includes('update chat_message_images')) return [];
      throw new Error(`unexpected query in read_image verify: ${sql.slice(0, 100)}`);
    },
  };

  const fakeLlm = {
    name: 'fake-vision',
    supportsVision: true,
    async complete(_messages, _tools, options) {
      // The real readImage forces this tool; answer with a conforming tool call.
      assert(options?.forceTool === 'read_receipt', 'the tool reads through readImage\'s forced-schema call, not a prose prompt');
      return {
        message: { role: 'assistant', content: '' },
        toolCalls: [{ id: 'call-1', name: 'read_receipt', arguments: fakeReading }],
      };
    },
  };

  const visionTool = create({
    db: {
      async withUserScope(_u, fn) { return fn(fakeSession); },
      async withSystemScope(fn) { return fn(fakeSession); },
    },
    settings: { async get(key) { return key === 'vision_model_id' ? 'conn:model' : key === 'workspace_timezone' ? 'Australia/Perth' : undefined; }, async set() {} },
    chatStore: { async save() { return 'aa/x.png'; }, async read() { return { bytes: Buffer.from('x'), mimeType: 'image/png' }; } },
    visionStore: { async save() { return 'aa/x.png'; }, async read() { return { bytes: Buffer.from('x'), mimeType: 'image/png' }; } },
    visionModels: async () => [{ id: 'conn:model', connectionId: 'conn', connectionName: 'c', model: 'model' }],
    llmForVisionModel: async () => fakeLlm,
  });

  const read = await visionTool.handler({ imageId: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' }, { userId: USER, db: fakeSession });
  assert(read.merchant === 'ALDI', 'the merchant comes through');
  assert(read.printedTotal === 10, 'the printed total comes through');
  assert(read.computedSum === 10, 'the computed sum is the harness\'s own (4 + 6), not the model\'s claim');
  assert(read.balanceStatus === 'ok', 'the balance status is the harness\'s verdict');
  assert(read.lines.length === 2, 'the line table comes back so a conversation about cost per item has the numbers');
  assert(read.lines[0].unitCost === 0.8, 'unit cost is the derived value from vision_image_costs');
  assert(read.alreadyRead === false, 'a first read is reported as such');
  assert(JSON.stringify(read).length > 0 && typeof read === 'object', 'the whole result is JSON, so it travels as a text tool result');
}

if (process.exitCode) {
  console.error('\nread_image verification FAILED');
  process.exit(1);
}
console.log('\nread_image verification passed');
