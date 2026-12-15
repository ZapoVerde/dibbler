// Proves the Python sandbox client's wire boundary: a well-formed /run response maps to the
// result the tool expects, and a partial or hostile payload degrades instead of crashing the turn.
//
// The sandbox is another process, so everything it returns is untrusted input at this layer.
// `normalizePayload` is the single place that assumption is handled; without it a missing
// `files` array would throw a TypeError inside the tool after the dataset was already handed over,
// leaving the model with an opaque internal error instead of a usable one.
//
// Fakes sit at globalThis.fetch, matching docs/verification.md: the module under test (the client)
// is real; only the HTTP boundary is replaced.

import { createPythonSandboxClient } from '../dist/io/analysis/pythonSandboxClient.js';

let failures = 0;
function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    failures++;
  } else {
    console.log(`ok: ${message}`);
  }
}

const realFetch = globalThis.fetch;
const realUrl = process.env.DIBBLER_PYTHON_SANDBOX_URL;

function withFetch(handler, fn) {
  globalThis.fetch = handler;
  return fn().finally(() => {
    globalThis.fetch = realFetch;
  });
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

process.env.DIBBLER_PYTHON_SANDBOX_URL = 'http://python-sandbox:8789';
const client = createPythonSandboxClient();

assert(client.configured === true, 'a configured URL reports configured');

// 1. A normal response passes through unchanged.
{
  const result = await withFetch(
    async () =>
      jsonResponse({
        stdout: 'mean 4.2',
        stderr: '',
        files: [{ name: 'chart.svg', mimeType: 'image/svg+xml', base64: 'PHN2Zy8+' }],
        durationMs: 12,
        timedOut: false,
        exitCode: 0,
      }),
    () => client.run({ code: 'print(1)', datasets: {}, timeoutMs: 1000 }),
  );
  assert(result.stdout === 'mean 4.2', 'stdout is carried through');
  assert(result.files.length === 1 && result.files[0].name === 'chart.svg', 'files are carried through');
  assert(result.timedOut === false && result.exitCode === 0, 'outcome fields are carried through');
}

// 2. A response missing every optional field still produces a usable-shaped result.
{
  const result = await withFetch(
    async () => jsonResponse({}),
    () => client.run({ code: 'print(1)', datasets: {}, timeoutMs: 1000 }),
  );
  assert(result.stdout === '' && result.stderr === '', 'missing text fields become empty strings');
  assert(Array.isArray(result.files) && result.files.length === 0, 'a missing files array becomes empty');
  assert(result.timedOut === false, 'a missing timedOut is not treated as a timeout');
  assert(typeof result.durationMs === 'number', 'duration falls back to the measured elapsed time');
}

// 3. Malformed file entries are dropped, not propagated.
{
  const result = await withFetch(
    async () =>
      jsonResponse({
        stdout: 'x',
        files: [{ name: 'good.csv', mimeType: 'text/csv', base64: 'YQ==' }, { name: 'no-bytes' }, null, 'nope'],
      }),
    () => client.run({ code: 'print(1)', datasets: {}, timeoutMs: 1000 }),
  );
  assert(result.files.length === 1 && result.files[0].name === 'good.csv', 'only well-formed files survive');
  assert(result.files[0].mimeType === 'text/csv', 'a present mime type is kept');
}

// 4. A file with no mime type gets the opaque default, never a rendered type.
{
  const result = await withFetch(
    async () => jsonResponse({ files: [{ name: 'x.bin', base64: 'YQ==' }] }),
    () => client.run({ code: 'print(1)', datasets: {}, timeoutMs: 1000 }),
  );
  assert(result.files[0].mimeType === 'application/octet-stream', 'an absent mime type is octet-stream');
}

// 5. A non-2xx response is an error, and the body is included for the model to read.
{
  let error;
  await withFetch(
    async () => new Response('sandbox exploded', { status: 500 }),
    async () => {
      try {
        await client.run({ code: 'print(1)', datasets: {}, timeoutMs: 1000 });
      } catch (err) {
        error = err;
      }
    },
  );
  assert(error instanceof Error && error.message.includes('500') && error.message.includes('sandbox exploded'), 'a sandbox failure surfaces status and body');
}

// 6. An unreachable sandbox is a clean error, not a hang or an unhandled rejection.
{
  let error;
  await withFetch(
    async () => {
      throw new TypeError('fetch failed');
    },
    async () => {
      try {
        await client.run({ code: 'print(1)', datasets: {}, timeoutMs: 1000 });
      } catch (err) {
        error = err;
      }
    },
  );
  assert(error instanceof Error && error.message.includes('fetch failed'), 'a transport failure surfaces');
}

// 7. Without a URL the client reports unconfigured and refuses to run.
{
  process.env.DIBBLER_PYTHON_SANDBOX_URL = '';
  const unconfigured = createPythonSandboxClient();
  assert(unconfigured.configured === false, 'an empty URL reports unconfigured');
  let error;
  try {
    await unconfigured.run({ code: 'print(1)', datasets: {}, timeoutMs: 1000 });
  } catch (err) {
    error = err;
  }
  assert(error instanceof Error && error.message.includes('not configured'), 'running without a URL fails clearly');
  assert((await unconfigured.probe()) === false, 'an unconfigured client probes false without a request');
  process.env.DIBBLER_PYTHON_SANDBOX_URL = 'http://python-sandbox:8789';
}

// 8. probe() is what makes registration fail closed: a reachable sandbox is true, an unreachable
//    one is false, and a non-2xx health response is false rather than optimistically true.
{
  const okProbe = await withFetch(
    async (url) => {
      assert(String(url).endsWith('/healthz'), 'probe hits /healthz');
      return jsonResponse({ status: 'ok' });
    },
    () => client.probe(),
  );
  assert(okProbe === true, 'a healthy sandbox probes true');

  const downProbe = await withFetch(
    async () => {
      throw new TypeError('fetch failed');
    },
    () => client.probe(),
  );
  assert(downProbe === false, 'an unreachable sandbox probes false');

  const badProbe = await withFetch(
    async () => new Response('nope', { status: 503 }),
    () => client.probe(),
  );
  assert(badProbe === false, 'a non-2xx health response probes false');
}

if (realUrl === undefined) delete process.env.DIBBLER_PYTHON_SANDBOX_URL;
else process.env.DIBBLER_PYTHON_SANDBOX_URL = realUrl;

if (failures > 0) {
  console.error(`\npython sandbox client verification FAILED (${failures})`);
  process.exit(1);
}
console.log('\npython sandbox client verification passed');
