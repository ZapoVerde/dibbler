/**
 * @stamp 2026-11-13
 * @file orchestrator/src/orchestrator/pluginConfig.ts
 * @architectural-role Pure Function — the shape a package's configuration declaration takes, and the
 *   derivation from it to the four name registries
 * @description
 * A package used to declare its names as four bare string arrays — `settingKeys`, `credentialNames`,
 * `userCredentialNames`, `userIntegrationSettingKeys`. That satisfies a foreign key and nothing else.
 * It cannot say what a key *is*, whether the package needs it to work, whether a member may see it, or
 * where to get the API token. Two lists would be worse than one, since a name could be registered and
 * unlabelled or labelled and unregistered.
 *
 * So there is one declaration, and everything else is derived from it:
 *
 *   - the four registry writes, chosen by (`kind`, `scope`) — see `registryFor`
 *   - the consumer rows the purge reads (keyRegistry.ts)
 *   - the purge's own name lists, so "declared" implies "purged" rather than two lists that drift
 *   - the Extensions tab's form, and the central credentials list's labels (docs/extensions.md §2)
 *
 * Six kinds, not five, because "secret" and "text" behave the same until the moment they are stored:
 * a secret is encrypted and write-only, everything else is plain. `internal` is the sixth: registered
 * and labelled, but written by the package itself rather than by a person, so no input is drawn.
 *
 * @api-declaration
 * PluginConfigEntry — one declared name
 * registryFor(kind, scope) — which of the four registry tables holds it
 * deriveKeyNames(config) — the four arrays keyRegistry.ts registers
 * derivePurgeNames(config) — settings/credentials/userCredentials/userIntegrationSettings, for purge
 * validateConfig(config) — problems, as strings; empty when the declaration is sound
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { KeyKind } from './keyRegistry.js';

/** How the value is stored and drawn. `secret` is encrypted and write-only; the rest are plain. */
export type ConfigKind = 'secret' | 'text' | 'toggle' | 'number' | 'internal';

/** Who the value belongs to. A household value is set once for the deployment; a member value is one
 *  person's own grant. */
export type ConfigScope = 'household' | 'member';

export interface PluginConfigEntry {
  /** The registry name or key. Lowercase, digits, underscores — the same shape `keyRegistry` enforces. */
  key: string;
  kind: ConfigKind;
  scope: ConfigScope;
  /** Whether the package works without it. Drives the Extensions status line and nothing else: an
   *  unset required secret does not block saving the rest of the form (docs/extensions.md §5). */
  required?: boolean;
  /** What a person reads. Falls back to the key, which is honest but ugly — declare one. */
  label?: string;
  /** Where to get it, or what it changes. This is the field ST never had, and it is why a person
   *  currently has to guess what `hardcover_api_key` wants. */
  help?: string;
  /** The value read when no row exists. A fallback, never a seed: writing it at boot would make
   *  "unset" indistinguishable from "set to the default". */
  default?: string | boolean | number;
  /** Member secrets only. `form` means core draws a password input and saves through
   *  `PUT /v1/me/credentials/:name`; `custom` means the package's own flow (Notion validates its
   *  token, GitHub exchanges it for a login) and the field links to that flow instead. */
  write?: 'form' | 'custom';
  /** What a member sees for this field in an Extensions entry. A household field defaults to
   *  `readonly`; a member field is normally shown with the caller's own value. `hidden` omits the
   *  row entirely — a package's own panel is then the only control, so the catalogue does not draw
   *  a second copy of a long prompt or a picker it cannot express. Presentation only: the route
   *  that owns the value decides who may write it. */
  memberVisible?: 'readonly' | 'hidden';
}

/** Which registry table holds a declaration. Four combinations, four tables — exactly the set
 *  `0113_key_registry.sql` created, so this derivation needs no fifth store. */
export function registryFor(kind: ConfigKind, scope: ConfigScope): KeyKind {
  if (kind === 'secret') {
    return scope === 'member' ? 'user_credential' : 'credential';
  }
  return scope === 'member' ? 'user_integration_setting' : 'setting';
}

export interface DerivedKeyNames {
  settingKeys: string[];
  credentialNames: string[];
  userCredentialNames: string[];
  userIntegrationSettingKeys: string[];
}

/** The four arrays `registerPluginKeys` registers, derived from the one declaration. */
export function deriveKeyNames(config: readonly PluginConfigEntry[] | undefined): DerivedKeyNames {
  const out: DerivedKeyNames = {
    settingKeys: [],
    credentialNames: [],
    userCredentialNames: [],
    userIntegrationSettingKeys: [],
  };
  for (const entry of config ?? []) {
    switch (registryFor(entry.kind, entry.scope)) {
      case 'setting':
        out.settingKeys.push(entry.key);
        break;
      case 'credential':
        out.credentialNames.push(entry.key);
        break;
      case 'user_credential':
        out.userCredentialNames.push(entry.key);
        break;
      case 'user_integration_setting':
        out.userIntegrationSettingKeys.push(entry.key);
        break;
    }
  }
  return out;
}

/**
 * The names a purge should remove, from the same declaration.
 *
 * Deriving rather than asking packages to repeat themselves is a safety property, not tidiness: a
 * name added to `config` and forgotten in `purge` would outlive its package forever, because the
 * purge is the only thing that deletes a value. The manifest's own lists stay supported for what a
 * declaration cannot express — a name the package *used* to own and no longer declares
 * (`notion_owner_user_id`), which is exactly the row whose correct outcome is deletion.
 */
export function derivePurgeNames(config: readonly PluginConfigEntry[] | undefined): DerivedKeyNames {
  return deriveKeyNames(config);
}

const NAME_PATTERN = /^[a-z0-9_]+$/;
const KINDS = new Set<ConfigKind>(['secret', 'text', 'toggle', 'number', 'internal']);
const SCOPES = new Set<ConfigScope>(['household', 'member']);

/**
 * Problems with a declaration, as sentences a package author can act on. Empty means sound.
 *
 * The rules that matter are the ones that would otherwise be silent: a duplicate key (two entries,
 * one registry row, and whichever wrote last wins), a name that is not an identifier (reaching the FK
 * as a mystery error), and a field on the wrong axis (`write` on a shared secret, `memberVisible`
 * on a member field) which would be accepted by TypeScript if the type were loose and then ignored by
 * every consumer.
 */
export function validateConfig(config: unknown): string[] {
  const problems: string[] = [];
  if (config === undefined) return problems;
  if (!Array.isArray(config)) return ['config must be an array'];

  // Keyed by the registry the entry lands in, not by the bare name: `google_calendar_id` is
  // legitimately both an install setting and a per-member integration setting, and those are two
  // different rows in two different tables. Two entries in the *same* registry is the mistake —
  // there, one silently wins.
  const seen = new Set<string>();
  for (const [index, raw] of config.entries()) {
    if (typeof raw !== 'object' || raw === null) {
      problems.push(`config[${index}] is not an object`);
      continue;
    }
    const entry = raw as Record<string, unknown>;
    const where = typeof entry.key === 'string' ? `config "${entry.key}"` : `config[${index}]`;

    const kindOk = typeof entry.kind === 'string' && KINDS.has(entry.kind as ConfigKind);
    const scopeOk = typeof entry.scope === 'string' && SCOPES.has(entry.scope as ConfigScope);

    if (typeof entry.key !== 'string') {
      problems.push(`${where} has no key`);
    } else if (!NAME_PATTERN.test(entry.key)) {
      problems.push(`${where}: key must match ${NAME_PATTERN}`);
    } else if (kindOk && scopeOk) {
      const registry = registryFor(entry.kind as ConfigKind, entry.scope as ConfigScope);
      if (seen.has(`${registry}:${entry.key}`)) {
        problems.push(`${where} is declared twice for ${registry}`);
      } else {
        seen.add(`${registry}:${entry.key}`);
      }
    }

    if (!kindOk) problems.push(`${where}: kind must be one of ${[...KINDS].join(', ')}`);
    if (!scopeOk) problems.push(`${where}: scope must be one of ${[...SCOPES].join(', ')}`);
    if (entry.required !== undefined && typeof entry.required !== 'boolean') {
      problems.push(`${where}: required must be a boolean`);
    }
    if (entry.label !== undefined && typeof entry.label !== 'string') {
      problems.push(`${where}: label must be a string`);
    }
    if (entry.help !== undefined && typeof entry.help !== 'string') {
      problems.push(`${where}: help must be a string`);
    }
    if (entry.default !== undefined && !['string', 'boolean', 'number'].includes(typeof entry.default)) {
      problems.push(`${where}: default must be a string, boolean or number`);
    }
    if (entry.write !== undefined) {
      if (entry.write !== 'form' && entry.write !== 'custom') {
        problems.push(`${where}: write must be "form" or "custom"`);
      } else if (!(entry.kind === 'secret' && entry.scope === 'member')) {
        problems.push(`${where}: write applies only to a member secret`);
      }
    }
    if (entry.memberVisible !== undefined) {
      if (entry.memberVisible !== 'readonly' && entry.memberVisible !== 'hidden') {
        problems.push(`${where}: memberVisible must be "readonly" or "hidden"`);
      }
    }
  }
  return problems;
}
