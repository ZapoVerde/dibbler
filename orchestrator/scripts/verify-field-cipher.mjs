// Proves io/fieldCipher.ts actually behaves like encryption, not just base64 obfuscation:
// round-trips correctly, produces different ciphertext each call (random IV), detects tampering
// (GCM auth tag), and fails closed on missing/malformed key config rather than silently no-op'ing.

import { randomBytes } from 'node:crypto';
import { createFieldCipher } from '../dist/io/fieldCipher.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const key = randomBytes(32).toString('base64');
const cipher = createFieldCipher({ DIBBLER_FIELD_ENCRYPTION_KEY: key });

const plaintext = 'I need to reorder chicken feed from the co-op before the end of the month.';
const ciphertext = cipher.encrypt(plaintext);

assert(ciphertext !== plaintext, 'ciphertext is not the plaintext itself');
assert(!ciphertext.includes('chicken'), 'ciphertext does not leak recognizable plaintext substrings');
assert(cipher.decrypt(ciphertext) === plaintext, 'decrypt(encrypt(x)) === x');

const ciphertext2 = cipher.encrypt(plaintext);
assert(ciphertext2 !== ciphertext, 'encrypting the same plaintext twice yields different ciphertext (random IV)');
assert(cipher.decrypt(ciphertext2) === plaintext, 'the second ciphertext also decrypts correctly');

// Tamper with one byte of the ciphertext payload (after the 12-byte IV + 16-byte auth tag prefix)
// and confirm GCM's authentication catches it rather than silently returning corrupted plaintext.
{
  const buf = Buffer.from(ciphertext, 'base64');
  buf[buf.length - 1] ^= 0xff;
  const tampered = buf.toString('base64');
  try {
    cipher.decrypt(tampered);
    assert(false, 'decrypting tampered ciphertext throws instead of returning corrupted data');
  } catch {
    assert(true, 'decrypting tampered ciphertext throws instead of returning corrupted data');
  }
}

// A different key must not be able to decrypt this ciphertext.
{
  const wrongCipher = createFieldCipher({ DIBBLER_FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64') });
  try {
    wrongCipher.decrypt(ciphertext);
    assert(false, 'a ciphertext cannot be decrypted with the wrong key');
  } catch {
    assert(true, 'a ciphertext cannot be decrypted with the wrong key');
  }
}

// Fail-closed config checks — a misconfigured deployment must refuse to start silently plaintext.
assert(
  (() => {
    try {
      createFieldCipher({});
      return false;
    } catch {
      return true;
    }
  })(),
  'missing DIBBLER_FIELD_ENCRYPTION_KEY throws rather than defaulting to no-op encryption',
);
assert(
  (() => {
    try {
      createFieldCipher({ DIBBLER_FIELD_ENCRYPTION_KEY: 'dG9vc2hvcnQ=' }); // decodes to 8 bytes, not 32
      return false;
    } catch {
      return true;
    }
  })(),
  'a key that does not decode to exactly 32 bytes throws rather than silently truncating/padding',
);

// --- seal/open: same cipher, identity bound in ---------------------------------------------------
//
// This is the path a package uses for its own storage (orchestrator/pluginSecrets.ts). The property
// that matters is not "it encrypts" — encrypt/decrypt already does that — but that a value sealed for
// one package cannot be opened as another's, so a package cannot read a neighbouring column even
// though every package shares one key.
{
  const sealed = cipher.seal(plaintext, 'books');
  assert(sealed.startsWith('v2.'), 'a sealed value carries the v2 prefix, so the two formats are distinguishable');
  assert(!sealed.includes('chicken'), 'a sealed value does not leak plaintext either');
  assert(cipher.open(sealed, 'books') === plaintext, 'open(seal(x, aad), aad) === x');

  assert(
    (() => {
      try {
        cipher.open(sealed, 'seqta');
        return false;
      } catch {
        return true;
      }
    })(),
    'a value sealed for one package cannot be opened with another package id — the AAD is authenticated',
  );

  assert(
    (() => {
      try {
        cipher.open(sealed, 'books-with-a-longer-suffix');
        return false;
      } catch {
        return true;
      }
    })(),
    'and a prefix of the right id is not enough: the whole AAD is authenticated',
  );

  // The two formats refuse each other, which is what turns a mix-up into a named error rather than a
  // padding failure nobody can place.
  assert(
    (() => {
      try {
        cipher.decrypt(sealed);
        return false;
      } catch (err) {
        return err instanceof Error && err.message.includes('open()');
      }
    })(),
    'decrypt() refuses a sealed value and names open() in the message',
  );

  // The compatibility read is deliberately gone. It accepted a legacy value so a pre-sealing SEQTA
  // session survived one deploy, and because that path skipped the AAD check it made open() a
  // general decryptor — measured, a package declaring no credentials decrypted
  // provider_credentials. Legacy rows are converted by scripts/reseal-legacy.sh before this ships,
  // so open() can refuse outright and say how to fix a value that was missed.
  const legacy = cipher.encrypt(plaintext);
  assert(
    (() => {
      try {
        cipher.open(legacy, 'books');
        return false;
      } catch (err) {
        return err instanceof Error && err.message.includes('reseal-legacy');
      }
    })(),
    'open() refuses a legacy value, and its message names scripts/reseal-legacy.sh rather than leaving a caller guessing',
  );

  const sealedAgain = cipher.seal(plaintext, 'books');
  assert(sealedAgain !== sealed, 'sealing the same plaintext twice yields different ciphertext (random IV)');
}

if (process.exitCode) {
  console.error('\nfield cipher verification FAILED');
  process.exit(1);
}
console.log('\nfield cipher verification passed');
