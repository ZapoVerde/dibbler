// Proves io/../util/errorSummary.ts actually surfaces the reason undici hides in `.cause` — the
// whole point being that a log line can tell a DNS failure (EAI_AGAIN) from a stale keep-alive
// socket (ECONNRESET/socket hang up), which have different remedies. Pure-function script, no
// server or fake pool needed.

import { summarizeError } from '../dist/util/errorSummary.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

// --- a plain Error is just its name and message ---
{
  const summary = summarizeError(new Error('boom'));
  assert(summary === 'Error: boom', `a bare Error summarizes to name: message (got "${summary}")`);
}

// --- an Error's own `code` (Node's getaddrinfo/socket errors carry one) is included ---
{
  const err = new Error('getaddrinfo EAI_AGAIN api.notion.com');
  err.code = 'EAI_AGAIN';
  const summary = summarizeError(err);
  assert(summary.includes('getaddrinfo EAI_AGAIN'), 'the DNS error message is present');
  assert(summary.includes('(EAI_AGAIN)'), 'the error code is called out explicitly');
}

// --- the real shape: undici's TypeError with the true reason hidden in .cause ---
{
  const cause = new Error('getaddrinfo EAI_AGAIN api.notion.com');
  cause.code = 'EAI_AGAIN';
  const err = new TypeError('fetch failed', { cause });
  const summary = summarizeError(err);
  assert(summary.startsWith('TypeError: fetch failed'), 'the outer error leads the summary');
  assert(summary.includes(' <- '), 'the cause is chained after the outer error');
  assert(summary.includes('EAI_AGAIN'), 'the hidden reason is now visible — a DNS failure, not a socket one');
}

// --- a stale-socket failure reads differently from a DNS one ---
{
  const cause = new Error('socket hang up');
  cause.code = 'ECONNRESET';
  const summary = summarizeError(new TypeError('fetch failed', { cause }));
  assert(summary.includes('ECONNRESET'), 'a reset socket surfaces its own code, distinguishable from EAI_AGAIN');
}

// --- non-Error throws degrade instead of blowing up logging ---
{
  assert(summarizeError('just a string') === 'just a string', 'a thrown string is returned as-is');
  assert(summarizeError({ a: 1 }).includes('"a":1'), 'a thrown object is JSON-serialized');
  assert(typeof summarizeError(undefined) === 'string', 'undefined yields a string, never throws');
}

// --- a cyclic cause chain terminates instead of hanging ---
{
  const a = new Error('a');
  const b = new Error('b');
  a.cause = b;
  b.cause = a;
  const summary = summarizeError(a);
  assert(summary.includes('cyclic'), 'a cyclic cause chain is detected and stops the walk');
}

// --- depth is capped ---
{
  let err = new Error('leaf');
  for (let i = 0; i < 6; i++) err = new Error(`level-${i}`, { cause: err });
  const summary = summarizeError(err, 2);
  assert(!summary.includes('leaf'), 'the walk stops at maxDepth rather than flattening an unbounded chain');
}

if (process.exitCode) {
  console.error('\nerror summary verification FAILED');
  process.exit(1);
}
console.log('\nerror summary verification passed');
