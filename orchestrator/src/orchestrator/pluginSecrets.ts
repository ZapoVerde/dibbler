/**
 * @stamp 2026-11-12
 * @file orchestrator/src/orchestrator/pluginSecrets.ts
 * @architectural-role IO Wrapper — a package's only way to reach a secret
 * @description
 * Replaces `PluginDeps.cipher`. Every package used to hold the raw `FieldCipher`, which meant any
 * package could decrypt any column in the database — `provider_credentials`, `user_credentials`,
 * another package's session cookie — because the cipher takes no identity and asks no questions. The
 * key is one key; whoever holds the object holds everything it protects.
 *
 * This module hands a package a *capability* instead of a tool:
 *
 *   - `resolve(name)` — a shared credential **this package declared**. Any other name throws,
 *     naming the declaration that is missing. So `web` asking for `notion_token` is an error, not a
 *     silent read of somebody else's grant.   - `userCredential(session, name)` — a per-member credential this package declared, read through
 *     the caller's already-scoped session, so RLS still decides whose row it is.
 *   - `seal(plaintext)` / `open(ciphertext)` — encrypt and decrypt **this package's own storage**,
 *     with the package id bound in as AAD. Ciphertext from another package fails the auth tag.
 *
 * What it does NOT claim to stop: a package that reads `DIBBLER_FIELD_ENCRYPTION_KEY` from
 * `process.env` and builds its own cipher. Packages run in-process, and no API change can hide an
 * environment variable from code that shares the process. That door needs the broker described in
 * docs/modularity.md §12 — never letting the key reach a package at all — which is deferred. This
 * tier is what makes secrets safe from *accidents and wanderings*: a package that reads the wrong
 * column, or that was written against an older shape, fails loudly instead of quietly working.
 *
 * The declared-name check uses the same `config` declaration the loader registers, passed in at
 * construction so the check is a Set lookup rather than a database read per secret.
 *
 * @api-declaration
 * createPluginSecrets({ pluginId, declared, deps }) → PluginSecrets
 *   .resolve(name) — a declared shared credential's value, or undefined when unset
 *   .userCredential(session, name) — a declared per-member credential, through the caller's scope
 *   .seal(plaintext) / .open(ciphertext) — this package's own at-rest storage
 *   .declares(name) — whether the name is one this package may resolve (for diagnostics)
 *
 * @contract
 *   assertions:
 *     purity:          impure (Postgres reads; AES via the field cipher)
 *     state_ownership: []
 *     external_io:     [Postgres, AES via FieldCipher]
 */

import type { FieldCipher } from '../io/fieldCipher.js';
import type { DbSession } from '../io/postgres.js';
import type { ProviderCredentialStore } from '../io/providerCredentials.js';

/** Credentials the *deployment* owns rather than any package: the model and embedding keys. Core
 *  resolves them on every package's behalf — an LLM provider is built from them, not from a package's
 *  grant — so refusing them would break the email classifier's OpenRouter decision model and any
 *  future provider-backed tool.
 *
 *  An explicit list rather than "everything in CREDENTIAL_NAMES", because that constant still holds
 *  names that *are* package grants (`hardcover_api_key`, `brave_api_key`, `cozi_ics_url`). Allowing
 *  the constant wholesale would let `web` resolve the Hardcover token, which is exactly the wandering
 *  this module exists to stop. Package grant → declare it; deployment infrastructure → here. */
const CORE_INFRASTRUCTURE_CREDENTIALS = new Set([
  'deepseek_api_key',
  'openrouter_api_key',
  'opendesign_api_key',
  'opencode_go_api_key',
  'voyage_api_key',
]);

export interface PluginSecretsDeps {
  cipher: FieldCipher;
  credentials: ProviderCredentialStore;
  /** Reads one per-member credential through a session the caller already scoped. */
  readUserCredential(session: DbSession, name: string): Promise<string | undefined>;
}

export interface PluginSecrets {
  /** A shared credential this package declared.
   *
   *  `envFallback` is carried through from the pre-0125 world: when no row exists yet, a value from
   *  the deployment's environment is seeded into the store and returned. It is not a widening of
   *  access — the name still has to be declared — and it keeps a fresh install working from env
   *  vars, which several packages still document. */
  resolve(name: string, envFallback?: string): Promise<string | undefined>;
  userCredential(session: DbSession, name: string): Promise<string | undefined>;
  seal(plaintext: string): string;
  open(ciphertext: string): string;
  declares(name: string): boolean;
}

/** The deployment names a package declared, plus the per-member ones it declared. One set is enough
 *  for the permission check because a name is only ever looked up the way it was declared. */
export function createPluginSecrets({
  pluginId,
  declared,
  deps,
}: {
  pluginId: string;
  declared: ReadonlySet<string>;
  deps: PluginSecretsDeps;
}): PluginSecrets {
  function assertDeclared(name: string, what: string): void {
    if (declared.has(name)) return;
    // Deployment infrastructure is not a package grant: every package may resolve it, because core
    // builds the provider from it on the package's behalf. Anything else must be declared.
    if (CORE_INFRASTRUCTURE_CREDENTIALS.has(name)) return;
    // The message names the package and the manifest field, because the fix is one line in its own
    // `config` — and a package author reading this in a log needs to know which line.
    throw new Error(
      `plugin "${pluginId}" resolved ${what} "${name}" which it does not declare. ` +
        `Add it to this package's info.config (or info.consumes if another package owns it). ` +
        'A read that is not declared is invisible to the purge, so it is refused rather than allowed silently.',
    );
  }

  return {
    async resolve(name, envFallback) {
      assertDeclared(name, 'shared credential');
      return deps.credentials.resolve(name, envFallback);
    },

    async userCredential(session, name) {
      assertDeclared(name, 'per-member credential');
      return deps.readUserCredential(session, name);
    },

    seal(plaintext) {
      // The package id is the AAD. Not a per-call nonce: the point is that another package's
      // ciphertext cannot be opened here, and the id is the thing that distinguishes the writers.
      return deps.cipher.seal(plaintext, pluginId);
    },

    open(ciphertext) {
      return deps.cipher.open(ciphertext, pluginId);
    },

    declares(name) {
      return declared.has(name);
    },
  };
}
