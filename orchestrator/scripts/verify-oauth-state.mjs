// Proves the signed OAuth state is the thing standing between "a member connects their own Google
// account" and "a callback writes a token into somebody else's row". Pure module, no server.
//
// The properties that matter: a state round-trips with its user and kind intact; tampering with
// either half is rejected; an expired state is rejected; and a state minted by a different server
// secret cannot be verified here.

import { createOAuthStateSigner } from '../dist/io/oauthState.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const signer = createOAuthStateSigner('test-secret-one');
const other = createOAuthStateSigner('test-secret-two');

const state = signer.mint({ userId: '11111111-1111-1111-1111-111111111111', kind: 'gmail' });
const verified = signer.verify(state);
assert(verified?.userId === '11111111-1111-1111-1111-111111111111', 'a state round-trips the member it was minted for');
assert(verified?.kind === 'gmail', 'a state round-trips the integration kind');
assert(signer.verify(signer.mint({ userId: 'u', kind: 'calendar' }))?.kind === 'calendar', 'the calendar kind is carried too');
assert(signer.verify(signer.mint({ userId: 'u', kind: 'drive' }))?.kind === 'drive', 'the drive kind is carried too');

assert(other.verify(state) === undefined, 'a state minted with a different secret is rejected');
assert(signer.verify(undefined) === undefined, 'a missing state is rejected');
assert(signer.verify('') === undefined, 'an empty state is rejected');
assert(signer.verify('not-a-state') === undefined, 'a malformed state is rejected');
assert(signer.verify(`${state}tampered`) === undefined, 'appending to the state invalidates the MAC');

const [body, mac] = state.split('.');
const forgedBody = Buffer.from(JSON.stringify({ userId: 'attacker', kind: 'gmail', exp: Date.now() + 60_000 })).toString('base64url');
assert(signer.verify(`${forgedBody}.${mac}`) === undefined, 'changing the body without re-signing is rejected');

// Force an expired state through the real mint path by freezing time would need a clock seam; the
// module reads Date.now directly, so an expired payload is constructed and signed the same way the
// module does. This is the claim that matters: expiry is checked, not just the signature.
import { createHmac } from 'node:crypto';
const key = createHmac('sha256', 'test-secret-one').update('dibbler:oauth-state:v1').digest();
const expiredBody = Buffer.from(JSON.stringify({ userId: 'u', kind: 'gmail', exp: Date.now() - 1, nonce: 'x' })).toString('base64url');
const expiredMac = createHmac('sha256', key).update(expiredBody).digest('base64url');
assert(signer.verify(`${expiredBody}.${expiredMac}`) === undefined, 'an expired state is rejected even with a valid signature');

if (process.exitCode) {
  console.error('\noauth state verification FAILED');
  process.exit(1);
}
console.log('\noauth state verification passed');
