// Proves orchestrator/src/orchestrator/pluginSecrets.ts — the capability that replaced
// `PluginDeps.cipher` (docs/extensions.md §4).
//
// The four properties, each a way the old shape was wrong:
//
//   1. A package can only resolve a name it declared. `web` asking for `notion_token` throws instead
//      of quietly reading somebody else's grant.
//   2. Deployment infrastructure (the model keys) stays reachable, because core builds providers from
//      it on every package's behalf — refusing them would break the classifier rather than protect it.
//   3. A per-member credential is read through the caller's own session, so RLS still decides whose
//      row it is; the capability adds no privileged read.
//   4. Sealed storage is bound to the package id, so one package's ciphertext is meaningless to
//      another even though both share one key.
//
// Run: node orchestrator/scripts/verify-plugin-secrets.mjs   (after `npm run build`)

import { randomBytes } from 'node:crypto';
import { createFieldCipher } from '../dist/io/fieldCipher.js';
import { createPluginSecrets } from '../dist/orchestrator/pluginSecrets.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

const cipher = createFieldCipher({ DIBBLER_FIELD_ENCRYPTION_KEY: randomBytes(32).toString('base64') });

function makeSecrets(pluginId, declaredNames, options = {}) {
  const resolved = [];
  const readThrough = [];
  const secrets = createPluginSecrets({
    pluginId,
    declared: new Set(declaredNames),
    deps: {
      cipher,
      credentials: {
        async resolve(name, envFallback) {
          resolved.push({ name, envFallback });
          return options.value ?? `value-of-${name}`;
        },
      },
      async readUserCredential(session, name) {
        readThrough.push({ session, name });
        return options.memberValue ?? `member-value-of-${name}`;
      },
    },
  });
  return { secrets, resolved, readThrough };
}

// --- 1. a declared name resolves; an undeclared one throws ---------------------------------
{
  const { secrets, resolved } = makeSecrets('web', ['brave_api_key']);

  assert((await secrets.resolve('brave_api_key')) !== undefined, 'a declared household credential resolves');
  assert(resolved[0].name === 'brave_api_key', 'and reaches the store by the declared name');

  let message = '';
  try {
    await secrets.resolve('notion_token');
  } catch (err) {
    message = err instanceof Error ? err.message : String(err);
  }
  assert(message.includes('does not declare'), 'an undeclared name throws rather than resolving');
  assert(message.includes('notion_token'), 'the message names the name that was refused');
  assert(message.includes('info.config'), 'and names the field to add it to, so the fix is obvious');
  assert(resolved.length === 1, 'and the store was never reached for it');
}

// --- 2. deployment infrastructure stays reachable ------------------------------------------
{
  // `email` declares no credential at all, yet its decision model needs the shared OpenRouter key. If
  // that were refused, moving the classifier into the package would have broken it — which is exactly
  // the kind of regression a capability layer can cause if it only knows about packages.
  const { secrets } = makeSecrets('email', []);
  assert(
    (await secrets.resolve('openrouter_api_key')) !== undefined,
    'a deployment infrastructure credential resolves without being declared',
  );

  // But a *package grant* is still refused, even though it is in the same CREDENTIAL_NAMES constant.
  let message = '';
  try {
    await secrets.resolve('hardcover_api_key');
  } catch (err) {
    message = err instanceof Error ? err.message : String(err);
  }
  assert(
    message.includes('does not declare'),
    'a credential another package owns is not infrastructure — it is refused, which is the wandering this stops',
  );
}

// --- 3. a per-member credential goes through the caller's session ---------------------------
{
  const { secrets, readThrough } = makeSecrets('github', ['github_token']);
  const session = { marker: 'the-callers-own-scope' };

  const value = await secrets.userCredential(session, 'github_token');
  assert(value === 'member-value-of-github_token', 'a declared per-member credential resolves');
  assert(readThrough[0].session === session, "and through the session it was handed, so RLS decides whose row it is");
  assert(readThrough[0].name === 'github_token', 'by the declared name');

  let threw = false;
  try {
    await secrets.userCredential(session, 'notion_token');
  } catch {
    threw = true;
  }
  assert(threw, 'an undeclared per-member credential is refused too');
}

// --- 4. sealing is bound to the package ----------------------------------------------------
{
  const books = makeSecrets('books', []).secrets;
  const seqta = makeSecrets('seqta', []).secrets;

  const sealed = books.seal('a session cookie');
  assert(books.open(sealed) === 'a session cookie', 'a package can open what it sealed');

  let threw = false;
  try {
    seqta.open(sealed);
  } catch {
    threw = true;
  }
  assert(
    threw,
    "another package cannot open it, even though both use the same key — the package id is authenticated",
  );

  // The compatibility read is gone, and that is the point of this assertion. It used to accept a
  // legacy value so a pre-sealing SEQTA cookie survived one deploy — and because the legacy path
  // skips the AAD check, that made open() a general decryptor: a package declaring nothing could
  // decrypt provider_credentials. Measured. Legacy rows are re-sealed by scripts/reseal-legacy.sh
  // instead, so the fallback is not needed and must not come back.
  let refused = false;
  try {
    books.open(cipher.encrypt('a legacy value'));
  } catch (err) {
    refused = err instanceof Error && err.message.includes('reseal-legacy');
  }
  assert(
    refused,
    'open() refuses a legacy value and names scripts/reseal-legacy.sh — the fallback was a decrypt oracle',
  );
}

// --- 5. declares() is the permission itself, not a second copy ------------------------------
{
  const { secrets } = makeSecrets('books', ['irc_server_password', 'ntfy_topic']);
  assert(secrets.declares('irc_server_password'), 'declares() answers for a name in the declaration');
  assert(secrets.declares('ntfy_topic'), 'including a consumed name');
  assert(!secrets.declares('hardcover_api_key'), 'and not for one outside it');
}

if (process.exitCode) {
  console.error('\nplugin secrets verification FAILED');
  process.exit(1);
}
console.log('\nplugin secrets verification passed');
