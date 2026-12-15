// Moved from plugins/vision when the pipeline moved into orchestrator/src/io/vision, so the HTTP
// routes could share it. Same assertions, plus the new settings surface.

// Proves the vision pipeline's own logic end to end — forced-schema reading, the balance
// reconciliation, the two INSERT shapes, dedupe, and unit-cost derivation — using the stub LLM
// provider and a fake pool (same approach as plugins/document-ingestion/scripts/verify-ingest.mjs).
// This does NOT touch OpenRouter or Postgres; it proves the wiring so the only thing left to prove
// against the real world is that Gemini's readings behave as measured.
//
// The stubbed readings are the ACTUAL payloads observed from google/gemini-4-argon on the ALDI
// receipt and the City of Fremantle parking ticket, trimmed to a few lines each — including the
// real failure, where the model's lines sum 1.91 short of the printed total. That case is asserted
// to come back 'flagged', because that's the entire point of this module.

import { randomBytes } from 'node:crypto';
import { createStubLlmProvider } from '@dibbler/orchestrator/llm-stub';
import { createFakePool } from './vision-fake-pool.mjs';

import { readImage } from '../dist/io/vision/readImage.js';
import { reconcile } from '../dist/io/vision/reconcile.js';
import { ingestImage } from '../dist/io/vision/ingestImage.js';
import { getVisionConfig, saveVisionConfig, parseVisionModelId } from '../dist/io/vision/visionConfig.js';
import { createVisionCatalog } from '../dist/io/vision/visionModels.js';
import { createVisionReader, isQuotaOrTransportError } from '../dist/io/vision/visionProvider.js';
import { fromOaiPayload } from '../dist/io/llm/openaiCompatibleWire.js';
import { parseReceiptDate } from '../dist/io/vision/parseReceiptDate.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const aldiReading = {
  image_type: 'receipt',
  primary_content: 'text',
  description: 'A long ALDI receipt photographed across a blue insulated bag.',
  description_detailed: null,
  transcription: null,
  receipt: {
    merchant: 'ALDI STORES A LIMITED PARTNERSHIP Innaloo',
    date_time: '28OCT26 13:53',
    category: 'grocery',
    printed_subtotal: 299.59,
    printed_total: 299.59,
    tax_summary: 'A 00.0% Net 52.27 GST 0.00 / B 10.0% Net 50.78 GST 5.08',
    uncertain_fields: [],
    line_items: [
      { code: '524309', line_text: '524309 PAULANER 4pk 14.99 B', description: 'Paulaner beer 4 pack', pack_qty: 4, size_value: null, size_unit: 'each', amount: 14.99, tax_code: 'B' },
      { code: '536543', line_text: '536543 BR Rigatoni 500g 2.69 A', description: 'Rigatoni pasta 500g', pack_qty: 1, size_value: 500, size_unit: 'g', amount: 2.69, tax_code: 'A' },
      { code: '371401', line_text: '371401 Baked Beans 4x220g 3.99 A', description: 'Baked beans 4x220g', pack_qty: 4, size_value: 220, size_unit: 'g', amount: 3.99, tax_code: 'A' },
      // The failure under test: two copies of the same SKU, both read a dollar low.
      { code: '405617', line_text: '405617 EggsFreeRange 700g 5.19 A', description: 'Free range eggs 700g', pack_qty: 1, size_value: 700, size_unit: 'g', amount: 5.19, tax_code: 'A' },
      { code: '405617', line_text: '405617 EggsFreeRange 700g 5.19 A', description: 'Free range eggs 700g', pack_qty: 1, size_value: 700, size_unit: 'g', amount: 5.19, tax_code: 'A' },
      { code: null,   line_text: 'Tape 3.99 B', description: 'Adhesive tape', pack_qty: 1, size_value: null, size_unit: 'each', amount: 3.99, tax_code: 'B' },
    ],
  },
};

const parkingReading = {
  image_type: 'receipt',
  primary_content: 'text',
  description: 'A hand holding a City of Fremantle parking ticket.',
  description_detailed: null,
  transcription: null,
  receipt: {
    merchant: 'CITY OF FREMANTLE',
    date_time: '28/02/24 09:41 AM',
    category: 'parking',
    printed_subtotal: null,
    printed_total: 11.7,
    tax_summary: 'GST included',
    uncertain_fields: [],
    line_items: [
      { code: null, line_text: 'Henry 3 FEE PAID $ 11.70 CREDIT', description: 'Parking fee at Henry 3', pack_qty: 1, size_value: null, size_unit: 'each', amount: 11.7, tax_code: null },
    ],
  },
};

const sceneReading = {
  image_type: 'scene',
  primary_content: 'mixed',
  description: 'A box wrapped in white paper with hand-drawn text, on a dining table.',
  description_detailed:
    'A rectangular box wrapped in white paper sits in the foreground on a wooden dining table, ' +
    'decorated with hand-drawn cartoons and the handwritten words "Save your self beer!!" and ' +
    '"best beer". Behind it a child in a maroon hoodie eats from a plate, with a wine bottle, ' +
    'a water bottle and plates of food across the table. The box dominates the frame and is lit ' +
    'from above, leaving the background slightly darker.',
  transcription: null,
  receipt: null,
};

// ingestImage takes a reader, not a provider, so it can be handed the fallback-wrapping reader.
// The stub path just binds readImage to the scripted provider.
function plainReader(llm) {
  return {
    async read(image) {
      const result = await readImage(llm, image);
      return { ...result, provider: 'test' };
    },
  };
}

function turnFrom(reading) {
  return {
    content: '',
    toolCalls: [{ id: 'call_1', name: 'read_receipt', arguments: reading }],
    usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
  };
}

// --- pure reconciliation ------------------------------------------------------
{
  const r = reconcile([{ amount: 14.99 }, { amount: 2.69 }], 17.68);
  assert(r.status === 'ok' && Math.abs(r.difference) < 0.005, 'reconcile: matching lines with a matching total -> ok');

  const short = reconcile(aldiReading.receipt.line_items, 299.59);
  assert(short.status === 'flagged', 'reconcile: lines summing short of the printed total -> flagged');
  const expectedSum = aldiReading.receipt.line_items.reduce((a, l) => a + l.amount, 0);
  assert(
    Math.abs(short.difference - (299.59 - expectedSum)) < 0.005,
    `reconcile: difference is printed - computed (${short.difference.toFixed(2)})`,
  );

  const noTotal = reconcile([{ amount: 5 }], null);
  assert(noTotal.status === 'unverified', 'reconcile: no printed total -> unverified, never ok');

  const missing = reconcile([{ amount: 5 }, { amount: null }], 5);
  assert(missing.status === 'flagged' && missing.incomplete, 'reconcile: a null amount makes the sum incomplete -> flagged');

  const cents = reconcile([{ amount: 1.01 }, { amount: 1.01 }], 2.02);
  assert(cents.status === 'ok', 'reconcile: a cent of rounding still reads ok');
}

// --- forced-schema reading ----------------------------------------------------
{
  const llm = createStubLlmProvider([turnFrom(aldiReading)]);
  const { reading } = await readImage(llm, { mimeType: 'image/jpeg', base64: 'AAAA' });
  assert(reading.image_type === 'receipt', 'readReceipt: returns the receipt classification');
  assert(reading.receipt.line_items.length === 6, 'readReceipt: returns every line item');

  const proseLlm = createStubLlmProvider([{ content: 'This is a receipt for groceries.', toolCalls: [], usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }]);
  let threw = false;
  try {
    await readImage(proseLlm, { mimeType: 'image/jpeg', base64: 'AAAA' });
  } catch {
    threw = true;
  }
  assert(threw, 'readReceipt: throws rather than returning a prose reply');

  const malformedLlm = createStubLlmProvider([
    turnFrom({ image_type: 'receipt', primary_content: 'text', description: 'x', transcription: null, receipt: { line_items: [{ pack_qty: 1 }], printed_total: 1, uncertain_fields: [] } }),
  ]);
  threw = false;
  try {
    await readImage(malformedLlm, { mimeType: 'image/jpeg', base64: 'AAAA' });
  } catch {
    threw = true;
  }
  assert(threw, 'readReceipt: throws on a malformed line item rather than guessing');
}

// --- date parsing: local wall-clock -> absolute instant ----------------------
{
  // The parking ticket prints 09:41 AM in Fremantle. Stored as though UTC it would be 8h wrong.
  assert(
    parseReceiptDate('28/02/24 09:41 AM', 'Australia/Perth') === '2024-02-28T01:41:00.000Z',
    'date: 28/02/24 09:41 AM Perth -> 01:41Z, not 09:41Z',
  );
  assert(
    parseReceiptDate('28OCT26 13:53', 'Australia/Perth') === '2026-10-28T05:53:00.000Z',
    'date: ALDI compact-month form 28OCT26 13:53 -> 05:53Z',
  );
  assert(
    parseReceiptDate('2026-10-28T13:53:00Z', 'Australia/Perth') === '2026-10-28T13:53:00.000Z',
    'date: an absolute timestamp keeps its own offset',
  );
  assert(parseReceiptDate('31/02/24', 'Australia/Perth') === null, 'date: an impossible date returns null rather than rolling into March');
  assert(parseReceiptDate(null, 'Australia/Perth') === null, 'date: null stays null');
  // Zone handling must follow DST, not a fixed offset.
  assert(
    parseReceiptDate('15/01/26 12:00', 'Australia/Sydney') === '2026-01-15T01:00:00.000Z',
    'date: Sydney January (AEDT, +11) -> 01:00Z',
  );
  assert(
    parseReceiptDate('15/07/26 12:00', 'Australia/Sydney') === '2026-07-15T02:00:00.000Z',
    'date: Sydney July (AEST, +10) -> 02:00Z',
  );
}

// --- detailed description is refused for text-primary images ------------------
// The prompt asks for null there, but the rule is enforced in code: prose on a receipt is the
// exact failure mode the pipeline exists to avoid, so it is discarded rather than stored.
{
  const textWithProse = {
    ...aldiReading,
    primary_content: 'text',
    description_detailed: 'This receipt appears to total two hundred and ninety nine dollars.',
  };
  const llm = createStubLlmProvider([turnFrom(textWithProse)]);
  const { reading } = await readImage(llm, { mimeType: 'image/jpeg', base64: 'AAAA' });
  assert(reading.description_detailed === null, 'readReceipt: detailed prose on a text image is discarded, not stored');
}

// --- ingestion against a fake pool -------------------------------------------
{
  const pool = createFakePool();
  const session = {
    async query(_sql, params) { return pool.query(_sql, params); },
    async execute() { throw new Error('not used'); },
  };
  const llm = createStubLlmProvider([turnFrom(aldiReading)]);
  const result = await ingestImage(
    { reader: plainReader(llm), session, userId: 'user-1', timeZone: 'Australia/Perth' },
    { image: { mimeType: 'image/jpeg', base64: Buffer.from('aldi-bytes').toString('base64') } },
  );

  assert(result.status === 'flagged', 'ingest: the ALDI receipt is stored flagged');
  assert(result.lineCount === 6, 'ingest: stores every line');
  assert(pool.images.length === 1, 'ingest: writes exactly one image row');
  assert(pool.lines.length === 6, 'ingest: writes one line row per item');
  assert(pool.images[0].doc_type === 'receipt', 'ingest: a grocery receipt is doc_type receipt');
  assert(pool.images[0].image_type === 'receipt', 'ingest: image_type is stored as a column, not only in raw_json');
  assert(typeof pool.images[0].description === 'string' && pool.images[0].description.length > 0, 'ingest: description is stored for every image type');
  assert(pool.images[0].description_detailed === null, 'ingest: a receipt gets no detailed description');

  const draft = pool.lines.find((l) => l.line_text.includes('Baked Beans'));
  assert(draft.pack_qty === 4 && draft.size_value === 220, 'ingest: keeps pack_qty and size_value apart');
  assert(draft.quantity === 880, 'ingest: quantity derives as pack_qty x size_value (880g)');

  const beer = pool.lines.find((l) => l.line_text.includes('PAULANER'));
  assert(beer.pack_qty === 4 && beer.size_value === null && beer.quantity === 4, 'ingest: 4PK beer keeps quantity 4 and no size');

  const unit = pool.unitCost(draft);
  assert(Math.abs(unit - 0.4534) < 0.001, `ingest: baked beans unit cost is $0.45/100g (${unit.toFixed(4)})`);

  // Re-ingesting the same bytes must not double the bill.
  const llm2 = createStubLlmProvider([turnFrom(aldiReading)]);
  const again = await ingestImage(
    { llm: llm2, session, userId: 'user-1' },
    { image: { mimeType: 'image/jpeg', base64: Buffer.from('aldi-bytes').toString('base64') } },
  );
  assert(again.deduped === true, 'ingest: identical image bytes are deduped');
  assert(pool.images.length === 1, 'ingest: dedupe does not create a second image row');
}

// --- a provider error fails the whole ingest, writing nothing ----------------
// This is the contract that replaced the vision-capability flag: no pre-flight check on what a
// profile claims to support. A model that can't accept images errors, or returns prose instead of
// the forced tool call; either way the read throws before any insert, so there is no partial row.
{
  const pool = createFakePool();
  const session = {
    async query(sql, params) { return pool.query(sql, params); },
    async execute() { throw new Error('not used'); },
  };
  const failing = createStubLlmProvider([]); // first call throws: no scripted turns
  let threw = false;
  try {
    await ingestImage(
      { reader: plainReader(failing), session, userId: 'user-1', timeZone: 'Australia/Perth' },
      { image: { mimeType: 'image/jpeg', base64: Buffer.from('unreadable-bytes').toString('base64') } },
    );
  } catch {
    threw = true;
  }
  assert(threw, 'ingest: a provider failure propagates rather than being swallowed');
  assert(pool.images.length === 0, 'ingest: a provider failure writes no image row');
  assert(pool.lines.length === 0, 'ingest: a provider failure writes no line rows');
}

// --- a parking ticket is an invoice, not a grocery receipt -------------------
{
  const pool = createFakePool();
  const session = {
    async query(sql, params) { return pool.query(sql, params); },
    async execute() { throw new Error('not used'); },
  };
  const llm = createStubLlmProvider([turnFrom(parkingReading)]);
  const result = await ingestImage(
    { reader: plainReader(llm), session, userId: 'user-1', timeZone: 'Australia/Perth' },
    { image: { mimeType: 'image/jpeg', base64: Buffer.from('ticket-bytes').toString('base64') } },
  );
  assert(result.status === 'ok', 'ingest: parking ticket balances exactly');
  assert(
    pool.images[0].purchased_at === '2024-02-28T01:41:00.000Z',
    `ingest: stores the Perth instant, not the UTC-looking one (${pool.images[0].purchased_at})`,
  );
  assert(pool.images[0].doc_type === 'invoice', 'ingest: parking is doc_type invoice');
  assert(pool.images[0].merchant_category === 'parking', 'ingest: parking category is preserved');
}

// --- a scene is still stored, with no lines ----------------------------------------------
{
  const pool = createFakePool();
  const session = {
    async query(sql, params) { return pool.query(sql, params); },
    async execute() { throw new Error('not used'); },
  };
  const llm = createStubLlmProvider([turnFrom(sceneReading)]);
  const result = await ingestImage(
    { reader: plainReader(llm), session, userId: 'user-1', timeZone: 'Australia/Perth' },
    { image: { mimeType: 'image/jpeg', base64: Buffer.from('box-bytes').toString('base64') } },
  );
  assert(result.lineCount === 0, 'ingest: a scene produces no line items');
  assert(pool.images[0].balance_status === 'unverified', 'ingest: a scene has nothing to balance');
  assert(pool.images[0].image_type === 'scene', 'ingest: a scene is stored as a scene, not a failed receipt');
  assert(pool.images[0].description.includes('box'), 'ingest: a scene keeps its description');
  assert(
    typeof pool.images[0].description_detailed === 'string' && pool.images[0].description_detailed.length > 120,
    'ingest: a scene stores the richer detailed description',
  );
}

// --- settings: the prompt is a real setting, and cannot be blanked -------------
{
  const store = new Map();
  const settings = {
    async get(key) { return store.get(key); },
    async set(key, value) { store.set(key, value); },
  };
  const deps = {
    settings,
    models: [{ id: 'openrouter:google/gemini-4-argon', connectionId: 'openrouter', connectionName: 'openrouter', model: 'google/gemini-4-argon' }],
    imageDir: '/app/content/vision',
  };
  const initial = await getVisionConfig(deps);
  assert(initial.prompt === initial.defaultPrompt, 'config: falls back to the built-in prompt');
  assert(initial.modelId === deps.models[0].id, 'config: falls back to the first configured model');

  await saveVisionConfig(deps, { prompt: 'Read this receipt and call read_receipt.' });
  assert((await getVisionConfig(deps)).prompt === 'Read this receipt and call read_receipt.', 'config: saves an edited prompt');

  let threw = false;
  try { await saveVisionConfig(deps, { prompt: '   ' }); } catch { threw = true; }
  assert(threw, 'config: refuses an empty prompt rather than defaulting it');
  assert((await getVisionConfig(deps)).prompt === 'Read this receipt and call read_receipt.', 'config: a rejected save leaves the previous prompt in place');

  threw = false;
  try { await saveVisionConfig(deps, { modelId: 'nope:nope' }); } catch { threw = true; }
  assert(threw, 'config: refuses an unconfigured model');
}


// --- fallback: transport/quota only, never a data result ----------------------
{
  // The predicate is the contract: a second provider is tried when the connection failed, not when
  // the receipt merely didn't balance.
  assert(isQuotaOrTransportError(new Error('OpenAI-compatible API error 429: rate limited')), 'fallback: 429 is retryable');
  assert(isQuotaOrTransportError(new Error('OpenAI-compatible API error 402: allowance exhausted')), 'fallback: 402 is retryable');
  assert(isQuotaOrTransportError(new Error('{"type":"error","error":{"type":"MissingSessionID"}}')), 'fallback: missing session header is retryable');
  assert(isQuotaOrTransportError(new Error('fetch failed')), 'fallback: network failure is retryable');
  assert(!isQuotaOrTransportError(new Error('OpenAI-compatible API error 401: bad key')), 'fallback: a bad key is not retried elsewhere');
  assert(!isQuotaOrTransportError(new Error('readImage: model did not call read_receipt despite forceTool')), 'fallback: a malformed reading is not retried elsewhere');

  const primaryRead = { reading: aldiReading, usage: undefined, modelName: 'primary' };
  const failing = { name: 'p', supportsVision: true, async complete() { throw new Error('OpenAI-compatible API error 429: slow down'); } };
  const good = { name: 'f', supportsVision: true, async complete() { return turnFrom(aldiReading); } };

  const reader = createVisionReader({ primary: { id: 'opencode-go', llm: failing }, fallback: { id: 'openrouter', llm: good } });
  const result = await reader.read({ mimeType: 'image/jpeg', base64: 'AAAA' });
  assert(result.provider === 'openrouter' && result.fellBack === true, 'fallback: a quota failure falls back and reports which provider answered');
  assert(typeof result.primaryError === 'string' && result.primaryError.includes('429'), 'fallback: the primary error is preserved for the operator');
  assert(result.reading.image_type === 'receipt', 'fallback: the fallback reading is returned intact');

  // No fallback configured: the original error must surface, not a generic one.
  const solo = createVisionReader({ primary: { id: 'opencode-go', llm: failing } });
  let threw = false;
  try { await solo.read({ mimeType: 'image/jpeg', base64: 'AAAA' }); } catch (e) { threw = String(e.message).includes('429'); }
  assert(threw, 'fallback: with no fallback configured the primary error surfaces unchanged');

  // A data-quality failure must not be retried: the primary throws a tool-call error, the fallback
  // would have succeeded, and we must still not call it.
  let fallbackCalled = false;
  const badShape = { name: 'p', supportsVision: true, async complete() { return { content: 'a receipt, probably', toolCalls: [], usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 } }; } };
  const counting = { name: 'f', supportsVision: true, async complete() { fallbackCalled = true; return turnFrom(aldiReading); } };
  const strict = createVisionReader({ primary: { id: 'opencode-go', llm: badShape }, fallback: { id: 'openrouter', llm: counting } });
  threw = false;
  try { await strict.read({ mimeType: 'image/jpeg', base64: 'AAAA' }); } catch { threw = true; }
  assert(threw, 'fallback: a missing tool call throws rather than falling back');
  assert(fallbackCalled === false, 'fallback: a data-quality failure never spends on the second provider');
}

// --- fallback config: refuses nonsense ---------------------------------------
{
  const store = new Map();
  const settings = { async get(k) { return store.get(k); }, async set(k, v) { store.set(k, v); } };
  const deps = {
    settings,
    models: [
      { id: 'opencode-go:gemini-4-argon', connectionId: 'opencode-go', connectionName: 'opencode-go', model: 'gemini-4-argon' },
      { id: 'openrouter:google/gemini-4-argon', connectionId: 'openrouter', connectionName: 'openrouter', model: 'google/gemini-4-argon' },
    ],
    imageDir: '/app/content/vision',
  };
  const initial = await getVisionConfig(deps);
  assert(initial.fallbackModelId === null, 'config: no fallback by default');

  const saved = await saveVisionConfig(deps, { fallbackModelId: deps.models[1].id });
  assert(saved.fallbackModelId === deps.models[1].id, 'config: saves a fallback');

  let threw = false;
  try { await saveVisionConfig(deps, { fallbackModelId: saved.modelId }); } catch { threw = true; }
  assert(threw, 'config: refuses a fallback identical to the primary');

  const cleared = await saveVisionConfig(deps, { fallbackModelId: null });
  assert(cleared.fallbackModelId === null, 'config: null clears the fallback');
}


// --- cost from either wire shape ---------------------------------------------
// OpenRouter reports usage.cost; OpenCode Go reports cost:0 and puts the real number under
// usage.opencode. Reading only one of them would record every request on the other as free.
{
  const base = {
    choices: [{ message: { content: 'x' }, finish_reason: 'stop' }],
  };
  const openrouter = fromOaiPayload({
    ...base,
    usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150, cost: 0.001234 },
  });
  assert(openrouter.usage?.costUsd === 0.001234, 'cost: OpenRouter usage.cost is captured');

  const go = fromOaiPayload({
    ...base,
    usage: {
      prompt_tokens: 100,
      completion_tokens: 50,
      total_tokens: 150,
      cost: 0,
      opencode: { list_cost: 0.039512, allowance: 0.079024 },
    },
  });
  assert(go.usage?.costUsd === 0.079024, 'cost: OpenCode Go falls back to opencode.allowance, not the zero cost');

  const noCost = fromOaiPayload({ ...base, usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 } });
  assert(noCost.usage?.costUsd === undefined, 'cost: absent stays undefined rather than becoming 0 (unknown is not free)');
}


// --- selecting the fallback as the new primary clears the fallback -------------
// Otherwise the two become identical, which the reader would treat as "retry the same connection".
{
  const store = new Map();
  const settings = { async get(k) { return store.get(k); }, async set(k, v) { store.set(k, v); } };
  const deps = {
    settings,
    models: [
      { id: 'opencode-go:gemini-4-argon', connectionId: 'opencode-go', connectionName: 'opencode-go', model: 'gemini-4-argon' },
      { id: 'openrouter:google/gemini-4-argon', connectionId: 'openrouter', connectionName: 'openrouter', model: 'google/gemini-4-argon' },
    ],
    imageDir: '/app/content/vision',
  };
  await saveVisionConfig(deps, { modelId: deps.models[0].id, fallbackModelId: deps.models[1].id });
  const swapped = await saveVisionConfig(deps, { modelId: deps.models[1].id });
  assert(swapped.modelId === deps.models[1].id, 'config: promotes the fallback to primary');
  assert(swapped.fallbackModelId === null, 'config: promoting the fallback to primary clears it rather than leaving two identical');
}


// --- the picker can name any model, not just each connection's configured one ---------
// The page used to build its option list as `<profile>:<profile.model>`, so with OpenRouter
// configured as flash-lite there was no id in existence for `google/gemini-4-argon`: the model was
// simply unselectable. These pin both halves of the fix — the id can express it, and the resolver
// honors the model half instead of silently reading the configured one.
{
  // Model ids contain colons of their own, so only the FIRST one separates connection from model.
  assert(parseVisionModelId('openrouter:google/gemini-4-argon')?.model === 'google/gemini-4-argon', 'picker: a slash-and-dash model id round-trips');
  assert(parseVisionModelId('openrouter:google/gemini-4-argon:batch')?.model === 'google/gemini-4-argon:batch', 'picker: only the first colon separates connection from model');
  assert(parseVisionModelId('opencode-go:gemini-4-argon')?.connectionId === 'opencode-go', 'picker: a hyphenated connection id survives the split');
  assert(parseVisionModelId('nocolon') === null, 'picker: an id with no colon is rejected');
  assert(parseVisionModelId(':model') === null, 'picker: an id with no connection is rejected');
  assert(parseVisionModelId('profile:') === null, 'picker: an id with no model is rejected');
}

// --- saving accepts a model the connection serves but config does not name ------------
// The old check required an exact match against the one-model-per-connection list, which rejected
// every other model the connection can actually run.
{
  const store = new Map();
  const settings = { async get(k) { return store.get(k); }, async set(k, v) { store.set(k, v); } };
  const deps = {
    settings,
    models: [{ id: 'openrouter:google/gemini-3.5-flash-lite', connectionId: 'openrouter', connectionName: 'openrouter', model: 'google/gemini-3.5-flash-lite' }],
    imageDir: '/app/content/vision',
  };

  const saved = await saveVisionConfig(deps, { modelId: 'openrouter:google/gemini-4-argon' });
  assert(saved.modelId === 'openrouter:google/gemini-4-argon', 'config: saves a model this connection serves but its config does not name');

  let threw = false;
  try { await saveVisionConfig(deps, { modelId: 'no-such-connection:some-model' }); } catch { threw = true; }
  assert(threw, 'config: still rejects an id naming a connection this install does not have');

  threw = false;
  try { await saveVisionConfig(deps, { fallbackModelId: 'malformed' }); } catch { threw = true; }
  assert(threw, 'config: rejects a fallback id with no connection half');
}

// --- the catalog offers every model per connection, and survives a failure ------------
{
  let calls = 0;
  let clock = 0;
  const catalog = createVisionCatalog({
    now: () => clock,
    ttlMs: 1000,
    listModels: async (connectionId) => {
      calls += 1;
      if (connectionId === 'broken') throw new Error('OpenAI-compatible API error 502: upstream down');
      return [{ id: 'google/gemini-3.5-flash-lite' }, { id: 'google/gemini-4-argon' }];
    },
  });

  const [good] = await catalog.list([{ connectionId: 'openrouter', connectionName: 'openrouter', defaultModel: 'google/gemini-3.5-flash-lite' }]);
  assert(good.models.length === 2, 'catalog: lists every model the connection serves, not just the configured one');
  assert(good.models.some((m) => m.id === 'google/gemini-4-argon'), 'catalog: gemini-4-argon is selectable without editing config');
  assert(!good.error, 'catalog: a healthy connection reports no error');

  // Cached: the page fetches this on every visit and the list changes on the order of days.
  await catalog.list([{ connectionId: 'openrouter', connectionName: 'openrouter', defaultModel: 'google/gemini-3.5-flash-lite' }]);
  assert(calls === 1, 'catalog: a second read inside the ttl is served from cache');
  clock = 5000;
  await catalog.list([{ connectionId: 'openrouter', connectionName: 'openrouter', defaultModel: 'google/gemini-3.5-flash-lite' }]);
  assert(calls === 2, 'catalog: an expired entry refetches');

  // One unreachable connection must not blank the pickers for the others.
  const [broken, healthy] = await catalog.list([
    { connectionId: 'broken', connectionName: 'broken', defaultModel: 'some-model' },
    { connectionId: 'openrouter', connectionName: 'openrouter', defaultModel: 'google/gemini-3.5-flash-lite' },
  ]);
  assert(broken.error.includes('502'), 'catalog: a failed connection reports why, per connection');
  assert(broken.models.length === 1 && broken.models[0].id === 'some-model', 'catalog: a failed connection still offers its configured model');
  assert(healthy.models.length === 2 && !healthy.error, 'catalog: a healthy connection is unaffected by its neighbour failing');

  // A configured model missing from the live catalog stays selectable: otherwise a working setup
  // would render as an empty <select>.
  const missing = createVisionCatalog({
    listModels: async () => [{ id: 'other-model' }],
  });
  const [pinned] = await missing.list([{ connectionId: 'p', connectionName: 'p', defaultModel: 'configured-model' }]);
  assert(pinned.models.some((m) => m.id === 'configured-model'), 'catalog: the configured model is always offered even when the catalog omits it');
}

// --- the ingest route's own input bounds --------------------------------------
// A base64 payload had no bound at all on this route, so an oversized upload reached the paid
// provider call; it now shares the chat lanes' own encoded-length cap (server/openai.ts). These
// refusals all happen before any provider is resolved, which is what `llmForVisionModel` proving it
// was never called asserts.
{
  const { handleVisionIngest } = await import('../dist/server/vision/visionRoutes.js');
  const deps = {
    db: {},
    settings: { async get() { return undefined; } },
    llmConnections: { async list() { return []; } },
    visionCatalog: { async list() { return []; } },
    llmForVisionModel: async () => {
      throw new Error('the provider must not be resolved for a rejected body');
    },
    visionImageDir: '/tmp',
  };
  async function post(body) {
    const req = {
      method: 'POST',
      url: '/v1/vision/ingest',
      headers: {},
      async *[Symbol.asyncIterator]() {
        yield Buffer.from(JSON.stringify(body));
      },
    };
    let status = 0;
    let payload = '';
    const res = {
      writeHead(code) { status = code; },
      end(chunk) { if (typeof chunk === 'string') payload = chunk; },
    };
    await handleVisionIngest(req, res, deps, 'user-1');
    return { status, payload };
  }

  const oversized = await post({ image: { mimeType: 'image/png', base64: 'A'.repeat(11_184_812) } });
  assert(oversized.status === 400, 'ingest: a base64 payload past the chat lanes\' 8MB-equivalent cap is a 400, not a provider call');
  assert(oversized.payload.includes('8MB'), 'ingest: the refusal names the cap it enforced');

  const notAnImage = await post({ image: { mimeType: 'text/plain', base64: 'AAAA' } });
  assert(notAnImage.status === 400, 'ingest: a non-image mime type is still a 400');

  const emptyBase64 = await post({ image: { mimeType: 'image/png', base64: '' } });
  assert(emptyBase64.status === 400, 'ingest: an empty image is a 400');
}
