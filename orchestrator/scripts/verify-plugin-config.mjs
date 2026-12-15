// Proves the `config` declaration is the single source it claims to be (docs/extensions.md §2).
//
// Two halves, and the second is the one that catches real mistakes:
//
//   1. Derivation is a pure function of the declaration. `registryFor` maps (kind, scope) to one of
//      the four registry tables 0113 created — no fifth store — and `deriveKeyNames` produces exactly
//      the four arrays `registerPluginKeys` needs. Tested without a database, so a change in the
//      mapping names the case it broke.
//
//   2. Every package's declaration is well formed, every name it *resolves* in code is one it
//      declared (or a documented core name), and every declared name survives into the purge. That
//      last part is a static scan rather than a runtime one: a package that resolves `ntfy_topic`
//      without listing it is invisible to the purge, which is exactly how a sibling's purge could
//      delete a value a live package still needs.
//
// Run: node orchestrator/scripts/verify-plugin-config.mjs   (after `npm run build`)

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDropIn, skip } from './plugin-roots.mjs';
import {
  deriveKeyNames,
  derivePurgeNames,
  registryFor,
  validateConfig,
} from '../dist/orchestrator/pluginConfig.js';

function assert(cond, message) {
  if (!cond) {
    console.error(`FAIL: ${message}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${message}`);
  }
}

/** For a check whose failure needs to say something different from its success. A resolution that
 *  is fine and one that is a mistake are not the same sentence, and printing the failure text on
 *  success (or the reverse) makes the log unreadable exactly when someone is debugging. */
function assertWith(cond, okMessage, failMessage) {
  if (!cond) {
    console.error(`FAIL: ${failMessage}`);
    process.exitCode = 1;
  } else {
    console.log(`ok: ${okMessage}`);
  }
}

// --- the two name sets, derived rather than hand-listed ---//
// A name a package resolves falls into exactly one of three cases:
//
//   - it declares the name itself                    → fine
//   - the name is declared by another package        → must be in `consumes`, or a purge of that
//                                                      package silently takes it away
//   - the name is core-owned (in a core vocabulary   → fine; no package purge can reach it
//     constant and declared by no package)
//
// The third set is computed here instead of being written down, because a hand-list rots: someone
// adds a core setting and the check either cries wolf or misses the next real case.
const { SETTING_NAMES } = await import('../dist/io/orchestratorSettings.js');
const { CREDENTIAL_NAMES } = await import('../dist/io/providerCredentials.js');
const { USER_CREDENTIAL_NAMES } = await import('../dist/io/userCredentials.js');
const { USER_INTEGRATION_SETTING_KEYS } = await import('../dist/io/userIntegrationSettings.js');

const coreVocabulary = new Set([
  ...SETTING_NAMES,
  ...CREDENTIAL_NAMES,
  ...USER_CREDENTIAL_NAMES,
  ...USER_INTEGRATION_SETTING_KEYS,
]);

const PLUGIN_ROOTS = [
  new URL('../../plugins', import.meta.url).pathname,
  new URL('../../plugins-ext', import.meta.url).pathname,
];

// --- 1. registryFor: four combinations, four tables, no fifth store ---
{
  assert(registryFor('secret', 'household') === 'credential', 'a household secret lands in credential_names');
  assert(registryFor('secret', 'member') === 'user_credential', 'a member secret lands in user_credential_names');
  assert(registryFor('text', 'household') === 'setting', 'a household text field lands in setting_keys');
  assert(registryFor('toggle', 'household') === 'setting', 'a toggle is a household setting, not a secret');
  assert(registryFor('number', 'household') === 'setting', 'a number is a household setting');
  assert(registryFor('internal', 'member') === 'user_integration_setting', 'an internal member value lands in user_integration_setting_keys');
  assert(registryFor('internal', 'household') === 'setting', 'an internal household value is still a setting key');
}

// --- 2. deriveKeyNames: one declaration, the four arrays the registry needs ---
{
  const config = [
    { key: 'a_secret', kind: 'secret', scope: 'household' },
    { key: 'b_member_secret', kind: 'secret', scope: 'member' },
    { key: 'c_text', kind: 'text', scope: 'household' },
    { key: 'd_internal', kind: 'internal', scope: 'member' },
  ];
  const derived = deriveKeyNames(config);
  assert(derived.credentialNames.join(',') === 'a_secret', 'a household secret is derived into credentialNames');
  assert(derived.userCredentialNames.join(',') === 'b_member_secret', 'a member secret is derived into userCredentialNames');
  assert(derived.settingKeys.join(',') === 'c_text', 'a household text field is derived into settingKeys');
  assert(derived.userIntegrationSettingKeys.join(',') === 'd_internal', 'an internal member value is derived into userIntegrationSettingKeys');

  const purge = derivePurgeNames(config);
  assert(
    JSON.stringify(purge) === JSON.stringify(derived),
    'the purge derives the same names as the registry, so a declared value cannot outlive its package',
  );

  assert(deriveKeyNames(undefined).settingKeys.length === 0, 'a package with no declaration derives nothing');
}

// --- 3. validateConfig catches the silent mistakes ---
{
  assert(validateConfig(undefined).length === 0, 'an absent declaration is valid (the legacy arrays still work)');
  assert(validateConfig([]).length === 0, 'an empty declaration is valid and means "this package owns no names"');

  const dup = validateConfig([
    { key: 'same', kind: 'secret', scope: 'household' },
    { key: 'same', kind: 'secret', scope: 'household' },
  ]);
  assert(dup.some((p) => p.includes('declared twice')), 'two entries for one registry row is refused — one would silently win');

  const crossRegistry = validateConfig([
    { key: 'google_calendar_id', kind: 'text', scope: 'household' },
    { key: 'google_calendar_id', kind: 'internal', scope: 'member' },
  ]);
  assert(
    crossRegistry.length === 0,
    'the same name in two different registries is allowed — that is the real shape of google_calendar_id',
  );

  assert(
    validateConfig([{ key: 'Bad-Name', kind: 'text', scope: 'household' }]).some((p) => p.includes('must match')),
    'a name that is not a SQL identifier is caught here rather than as an FK error later',
  );
  assert(
    validateConfig([{ key: 'x', kind: 'password', scope: 'household' }]).some((p) => p.includes('kind must be')),
    'an unknown kind is refused',
  );
  assert(
    validateConfig([{ key: 'x', kind: 'text', scope: 'global' }]).some((p) => p.includes('scope must be')),
    'an unknown scope is refused',
  );
  assert(
    validateConfig([{ key: 'x', kind: 'secret', scope: 'household', write: 'form' }]).some((p) => p.includes('member secret')),
    '`write` on a household secret is refused — the wire nothing would read it from',
  );
  assert(
    validateConfig([{ key: 'x', kind: 'secret', scope: 'member', memberVisible: 'hidden' }]).length === 0,
    '`memberVisible` is valid on a member field — a package panel can own the control',
  );
}

// --- 4. every package's declaration is sound, and covers what it resolves ---
function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) out.push(...walk(path));
    else if (/\.ts$/.test(entry)) out.push(path);
  }
  return out;
}

/** Both roots, first-wins on the name, the same way the loader and the UI glob read them
 *  (docs/external-plugins.md). A drop-in's manifest is a package like any other — it declares names,
 *  and a purge of it can take them away just the same. */
const packages = new Map();
for (const root of PLUGIN_ROOTS) {
  if (!existsSync(root)) continue;
  for (const entry of readdirSync(root).sort()) {
    if (packages.has(entry)) continue;
    if (!existsSync(join(root, entry, 'src', 'index.ts'))) continue;
    packages.set(entry, join(root, entry));
  }
}

// A published clone ships the core packages under plugins/ (22 today) and no drop-ins; a
// deployment may link more. The threshold is here to catch a root that resolved to nothing, not to
// pin this deployment's package count.
assert(packages.size >= 20, `the plugin directories are present (${packages.size} packages)`);

/** First pass: read every manifest and record who declares what. Second pass needs the whole map,
 *  because "declared by another package" is the case that must be in `consumes`. */
const manifests = new Map();
const ownersOf = new Map();
for (const [id, dir] of packages) {
  const distPath = join(dir, 'dist', 'index.js');
  if (!existsSync(distPath)) {
    assert(false, `${id}: dist/index.js is missing — run npm run build`);
    continue;
  }
  const info = (await import(pathToFileURL(distPath).href)).info;
  manifests.set(id, info);
  for (const entry of info.config ?? []) {
    const owners = ownersOf.get(entry.key) ?? [];
    owners.push(id);
    ownersOf.set(entry.key, owners);
  }
}

let declaredTotal = 0;

for (const [id, dir] of packages) {
  const info = manifests.get(id);
  if (!info) continue;
  const srcDir = join(dir, 'src');

  assert(typeof info.id === 'string' && info.id === id, `${id}: the manifest id matches the directory`);

  if (info.config !== undefined) {
    const problems = validateConfig(info.config);
    assert(problems.length === 0, `${id}: config is well formed${problems.length ? ` — ${problems.join('; ')}` : ''}`);
    declaredTotal += info.config.length;

    const legacy = ['settingKeys', 'credentialNames', 'userCredentialNames', 'userIntegrationSettingKeys']
      .filter((field) => info[field] !== undefined);
    assert(
      legacy.length === 0,
      `${id}: does not mix "config" with the legacy arrays${legacy.length ? ` (found ${legacy.join(', ')})` : ''}`,
    );
  }

  // Names this package resolves in code, from the source rather than the built JS so a comment or a
  // string in a log message does not count as a resolve.
  const declared = new Set((info.config ?? []).map((entry) => entry.key));
  const consumed = new Set((info.consumes ?? []).map((entry) => entry.name));

  for (const file of walk(srcDir)) {
    const source = readFileSync(file, 'utf8');
    // Strip block and line comments before matching: a comment naming a key is documentation, not a
    // read, and treating it as one would make the check cry wolf until people stopped reading it.
    const stripped = source
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/(^|[^:])\/\/.*$/gm, '$1');
    // `secrets.resolve` is the post-pass-5 form; `credentials.resolve` is what an unmigrated package
    // still uses. Both are checked, so migrating a package does not quietly take it out of scope.
    const pattern = /\b(?:secrets|credentials|settings|userIntegrationSettings|userCredentials)\.(?:resolve|resolveWithMeta|get|listUsersWith)\(\s*(?:[A-Za-z_$][\w$]*\s*,\s*)?'([a-z0-9_]+)'/g;
    let match;
    while ((match = pattern.exec(stripped)) !== null) {
      const name = match[1];
      const where = file.slice(dir.length);

      if (declared.has(name)) continue;

      const otherOwners = (ownersOf.get(name) ?? []).filter((owner) => owner !== id);
      if (otherOwners.length > 0) {
        assertWith(
          consumed.has(name),
          `${id}: resolves "${name}" (${where}) and declares "consumes" for it, so purging ${otherOwners.join('/')} keeps the value`,
          `${id}: resolves "${name}" (${where}), which ${otherOwners.join('/')} declares — so it must appear in "consumes", or purging that package would take the value away silently`,
        );
        continue;
      }

      // Nobody declares it. Fine only if it is core-owned: then no package purge can reach it.
      assertWith(
        coreVocabulary.has(name),
        `${id}: resolves "${name}" (${where}), which is core-owned — no package purge can take it`,
        `${id}: resolves "${name}" (${where}) which no package declares and which is not a core name — a typo, or a declaration that was removed`,
      );
    }
  }
}

assert(declaredTotal > 0, `at least one package declares config (${declaredTotal} entries)`);

// --- 5. the shared name is one value with three consumers ---
{
  const owns = new Set((manifests.get('notifications').config ?? []).map((entry) => entry.key));
  assert(owns.has('ntfy_topic'), 'notifications declares ntfy_topic');

  // seqta is a drop-in checkout: on a clone without the School link it declares nothing, so there
  // is no manifest to read. Skips are named; the two host-owned readers are always checked.
  for (const id of ['temporal', 'seqta']) {
    const info = manifests.get(id);
    if (info === undefined) {
      assert(isDropIn(id), `${id} declares config or consumes a credential — it is a known drop-in, so its absence here is an unlinked checkout`);
      skip(id, 'declares it consumes ntfy_topic');
      continue;
    }
    const consumes = (info.consumes ?? []).some(
      (entry) => entry.kind === 'credential' && entry.name === 'ntfy_topic',
    );
    assert(
      consumes,
      `${id} declares it consumes ntfy_topic — the row that stops a notifications purge disabling its pushes`,
    );
    const declaredOwn = new Set((info.config ?? []).map((entry) => entry.key));
    assert(!declaredOwn.has('ntfy_topic'), `${id} does not claim to own it`);
  }
}

if (process.exitCode) {
  console.error('\nplugin config verification FAILED');
  process.exit(1);
}
console.log('\nplugin config verification passed');
