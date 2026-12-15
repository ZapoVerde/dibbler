// Proves the one piece of the bridge that can be tested without a WhatsApp session: credential
// redaction. No dependencies, so it runs on a bare checkout (unlike anything importing Baileys).
//
// The bar is deliberately narrow: redact OTP-shaped values, keep prices, times and addresses —
// over-redaction would quietly gut the archive.

import assert from 'node:assert/strict';
import { redactCredentials } from '../src/redact.js';

const cases = [
  ['Your verification code is 483920', 'Your verification code is [redacted]'],
  ['OTP: 123456', 'OTP: [redacted]'],
  ['login code 998877', 'login code [redacted]'],
  ['the plumber quoted 480 all up', 'the plumber quoted 480 all up'],
  ['meet at 745 Collins St at 1800', 'meet at 745 Collins St at 1800'],
  ['total was 1250', 'total was 1250'],
  ['code 12', 'code 12'],
  ['', ''],
];

for (const [input, expected] of cases) {
  assert.equal(redactCredentials(input), expected, `redact(${JSON.stringify(input)})`);
  console.log(`ok: ${JSON.stringify(input)} -> ${JSON.stringify(expected)}`);
}

assert.equal(redactCredentials(null), null);
assert.equal(redactCredentials(undefined), undefined);
assert.equal(redactCredentials(42), 42);
console.log('ok: non-string input passes through untouched');

console.log('\nWhatsApp bridge redaction verification passed');
