/**
 * @file orchestrator/src/io/fieldCipher.ts
 * @stamp 2026-07-23
 * @architectural-role IO Wrapper — at-rest encryption for sensitive text columns
 * @description
 * Protects content columns (currently unstructured_notes.raw_text and .summary_short) against
 * anyone with filesystem/Postgres access but no DIBBLER_FIELD_ENCRYPTION_KEY — a stolen disk, a
 * leaked backup, casual `psql`. This is a single server-held key (config-driven, fails closed on
 * missing/malformed config, per principles.md §6), not per-user key material: whoever holds
 * DIBBLER_FIELD_ENCRYPTION_KEY (the deployer) can always decrypt everything. A genuinely
 * admin-blind per-user-key scheme is a deliberately deferred, larger change — see spec.md's
 * corrections for the tradeoff this was chosen over.
 *
 * Dibbler's own processing (classification, embedding, chat) still needs plaintext, so
 * encryption happens at the IO boundary only: decrypt right before content reaches the LLM/
 * embedding provider, encrypt right before it's written to Postgres. Nothing downstream of this
 * module ever sees ciphertext or the key.
 *
 * vector_embed is never encrypted — pgvector needs the raw vector to do similarity search, so it
 * remains a queryable (if not literally readable) semantic fingerprint of the plaintext. Encrypted
 * columns stay `text` in schema (ciphertext is base64), so turning this on/off is a config change,
 * not a migration.
 *
 * @api-declaration
 * createFieldCipher(env) — reads DIBBLER_FIELD_ENCRYPTION_KEY (32 raw bytes, base64-encoded)
 * FieldCipher.encrypt(plaintext) / .decrypt(ciphertext) — AES-256-GCM, random IV per call, output
 *   is base64(iv[12] || authTag[16] || ciphertext). The legacy path, still used by
 *   provider_credentials and every column written before sealing existed.
 * FieldCipher.seal(plaintext, aad) / .open(ciphertext, aad) — the same cipher with the caller's
 *   identity bound in as AAD, prefixed `v2.`. The path a package uses for its own storage, so one
 *   package's ciphertext is meaningless to another. The two formats refuse each other by prefix,
 *   which turns a mix-up into a named error instead of a padding failure.
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads process env at construction; encrypt/decrypt use a CSPRNG)
 *     state_ownership: []
 *     external_io:     []
 */

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

const ALGORITHM = 'aes-256-gcm';
const KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

export interface FieldCipher {
  encrypt(plaintext: string): string;
  decrypt(ciphertext: string): string;
  /** AES-256-GCM with the caller's identity bound in as additional authenticated data. Output is
   *  `v2.<base64(iv || tag || ciphertext)>`.
   *
   *  This is how a package seals its own storage: the AAD is the package id, so ciphertext written by
   *  one package cannot be opened by another even though both use the same key — swapping the bytes
   *  between rows fails the auth tag rather than handing back someone else's plaintext.
   *
   *  It does NOT protect against a package that reproduces the key: it can call this with any AAD it
   *  likes. What it removes is the accident — a package that reads a neighbouring column and gets
   *  useful data — and the ability to confuse the two formats. Closing the remaining door needs the
   *  broker (docs/modularity.md §12), which is deferred. */
  seal(plaintext: string, aad: string): string;
  /** The only reader for a `v2.` value. Refuses anything else, so a sealed blob cannot be fed to the
   *  legacy path and silently mis-parsed. */
  open(ciphertext: string, aad: string): string;
}

/** Prefix distinguishing a sealed (`seal`/`open`) value from a legacy `encrypt`/`decrypt` one. The
 *  two use the same key and algorithm, so the prefix is what stops them being confused: `decrypt`
 *  refuses a `v2.` value and `open` refuses anything else, which turns a mix-up into an error naming
 *  the right door instead of a padding failure nobody can place. */
const SEALED_PREFIX = 'v2.';

export function createFieldCipher(env: NodeJS.ProcessEnv = process.env): FieldCipher {
  const rawKey = env.DIBBLER_FIELD_ENCRYPTION_KEY;
  if (!rawKey) {
    throw new Error(
      'DIBBLER_FIELD_ENCRYPTION_KEY is required — generate one with `openssl rand -base64 32` (see .env.example)',
    );
  }

  const key = Buffer.from(rawKey, 'base64');
  if (key.length !== KEY_BYTES) {
    throw new Error(
      `DIBBLER_FIELD_ENCRYPTION_KEY must decode to exactly ${KEY_BYTES} bytes (got ${key.length}) — generate one with \`openssl rand -base64 32\``,
    );
  }

  function encryptLegacy(plaintext: string): string {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, key, iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return Buffer.concat([iv, authTag, ciphertext]).toString('base64');
  }

  function decryptLegacy(ciphertext: string): string {
    // A sealed value is a different format with a different reader. Saying so beats a padding error
    // in a stack trace: the caller used the wrong door, and the message names the right one.
    if (ciphertext.startsWith(SEALED_PREFIX)) {
      throw new Error(
        `this value was written by seal() (it starts "${SEALED_PREFIX}") and can only be read by open() — ` +
          'decrypt() is the legacy path for provider_credentials and the pre-0125 columns',
      );
    }
    const buf = Buffer.from(ciphertext, 'base64');
    if (buf.length < IV_BYTES + AUTH_TAG_BYTES) {
      throw new Error('ciphertext too short to contain an IV and auth tag — not a value this cipher wrote');
    }
    const iv = buf.subarray(0, IV_BYTES);
    const authTag = buf.subarray(IV_BYTES, IV_BYTES + AUTH_TAG_BYTES);
    const encrypted = buf.subarray(IV_BYTES + AUTH_TAG_BYTES);

    const decipher = createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  }

  return {
    encrypt: encryptLegacy,
    decrypt: decryptLegacy,

    seal(plaintext: string, aad: string): string {
      const iv = randomBytes(IV_BYTES);
      const cipher = createCipheriv(ALGORITHM, key, iv);
      // setAAD must precede any data for GCM: the tag authenticates the AAD too, so a value sealed
      // for one package cannot be opened with another's id.
      cipher.setAAD(Buffer.from(aad, 'utf8'));
      const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
      const authTag = cipher.getAuthTag();
      return `${SEALED_PREFIX}${Buffer.concat([iv, authTag, ciphertext]).toString('base64')}`;
    },

    open(ciphertext: string, aad: string): string {
      // A `v2.` value only. This used to fall back to the legacy path so a SEQTA session cookie
      // written before sealing survived the deploy — and that fallback made `open` a general
      // decryptor: it skipped the AAD entirely, so any package could hand it
      // provider_credentials.ciphertext and get plaintext back. Measured against the live database:
      // a package declaring no credentials recovered the deployment Brave key. The legacy rows were
      // re-sealed by scripts/reseal-legacy.sh instead, which is the only correct way to retire a
      // compatibility path that crosses a security boundary.
      if (!ciphertext.startsWith(SEALED_PREFIX)) {
        throw new Error(
          'this value was written before sealing existed; open() only reads "v2." values. ' +
            'Re-seal it with scripts/reseal-legacy.sh — the legacy read was a decrypt oracle and ' +
            'has been removed on purpose.',
        );
      }
      const buf = Buffer.from(ciphertext.slice(SEALED_PREFIX.length), 'base64');
      if (buf.length < IV_BYTES + AUTH_TAG_BYTES) {
        throw new Error('sealed ciphertext too short to contain an IV and auth tag');
      }
      const iv = buf.subarray(0, IV_BYTES);
      const authTag = buf.subarray(IV_BYTES, IV_BYTES + AUTH_TAG_BYTES);
      const encrypted = buf.subarray(IV_BYTES + AUTH_TAG_BYTES);

      const decipher = createDecipheriv(ALGORITHM, key, iv);
      decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(authTag);
      // A wrong AAD throws here rather than returning garbage: that is the whole point of binding it.
      return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
    },
  };
}
