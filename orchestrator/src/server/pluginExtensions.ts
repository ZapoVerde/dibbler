/**
 * @stamp 2026-11-13
 * @file orchestrator/src/server/pluginExtensions.ts
 * @architectural-role IO Wrapper — the member-facing Extensions catalogue
 * @description
 * One entry per installed package, built from its own `config` declaration plus what the runtime
 * knows about it: whether it loaded, whether it is enabled, whether the values it needs are set.
 * This is the read behind `GET /v1/extensions` and the only surface where a package describes itself
 * to a person (docs/extensions.md §5).
 *
 * **Status, never values — for anything secret.** A shared secret reports `configured` and the
 * label a package declared; the value stays in the store and is never serialised here. A non-secret
 * household value (`text`, `toggle`, `number`) is returned, because those are not secrets and an
 * entry that greys a field out should still say what it currently is. A member secret reports the
 * caller's own `connected` state and nothing about anyone else's — `user_credentials` is RLS-forced
 * and the app role has no system-scoped read of it, so a cross-member count would return zero rows
 * anyway. That limitation is recorded rather than worked around (docs/extensions.md §1).
 *
 * **Why this is not `/v1/plugins`.** That route is the menu's contract: ids, names and view types,
 * fetched on every app load. This one carries labels, help text, required-ness and configured status,
 * which the menu has no use for and which would make every menu fetch heavier. Two audiences, two
 * shapes, neither a subset of the other — the same argument `/v1/admin/plugins` already makes.
 *
 * No reasoning: it reads declarations and current state, and formats them. The status sentence is
 * the only derived thing, and it is derived from declared `required` flags rather than guessed.
 *
 * @api-declaration
 * listExtensions(deps, userId) → the catalogue for one member
 * ExtensionStatus — 'ok' | 'needs-attention' | 'off' | 'failed'
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads plugin state, credentials, settings)
 *     state_ownership: []
 *     external_io:     [Postgres]
 */

import type { HttpServerDeps } from './http/deps.js';
import type { ConfigKind, ConfigScope, PluginConfigEntry } from '../orchestrator/pluginConfig.js';
import { isRunning } from '../orchestrator/pluginRunning.js';
export type ExtensionStatus = 'ok' | 'needs-attention' | 'off' | 'failed';

export interface ExtensionField {
  key: string;
  kind: ConfigKind;
  scope: ConfigScope;
  required: boolean;
  label: string;
  help: string | null;
  /** Household fields only: whether a member sees this read-only or not at all. */
  memberVisible: 'readonly' | 'hidden';
  /** Member secrets only: `form` means this screen can take the value; `custom` means the package's
   *  own flow owns it and this entry only links there. */
  write: 'form' | 'custom';
  /** True when a value exists — a stored secret for an install field, this caller's own grant for a
   *  member one. Always the honest question, never "somebody once configured this". */
  configured: boolean;
  /** The current value, for a non-secret household field. Null for every secret, always. */
  value: string | boolean | number | null;
}

export interface ExtensionEntry {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  /** The loader's reason, or null. Reported so a member whose tab vanished can find out why. */
  error: string | null;
  /** Whether Settings offers a switch. A package without one is core by intent. */
  checkbox: boolean;
  status: ExtensionStatus;
  /** One sentence for the collapsed row. Derived, never stored. */
  statusDetail: string;
  fields: ExtensionField[];
}

function labelOf(entry: PluginConfigEntry): string {
  return entry.label ?? entry.key;
}

function statusFor(
  entry: { error: string | null; enabled: boolean },
  fields: ExtensionField[],
): { status: ExtensionStatus; statusDetail: string } {
  if (entry.error) {
    return { status: 'failed', statusDetail: `Failed to load — ${entry.error}` };
  }
  if (!entry.enabled) {
    return { status: 'off', statusDetail: 'Turned off by an admin' };
  }
  const missing = fields.filter((field) => field.required && !field.configured);
  if (missing.length > 0) {
    const names = missing.map((field) => field.label);
    return {
      status: 'needs-attention',
      statusDetail:
        names.length === 1
          ? `${names[0]} is not set`
          : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} are not set`,
    };
  }
  return { status: 'ok', statusDetail: 'Ready' };
}

export async function listExtensions(
  deps: HttpServerDeps,
  userId: string,
): Promise<ExtensionEntry[]> {
  const [stateRows, sharedSecrets, memberSecrets, memberSettings] = await Promise.all([
    deps.pluginState.enabledRows(),
    deps.credentials.list(),
    deps.userCredentials.list(userId),
    deps.userIntegrationSettings.list(userId),
  ]);

  const decided = new Map(stateRows.map((row) => [row.pluginId, row.enabled]));
  const sharedByName = new Map(sharedSecrets.map((row) => [row.name, row]));
  const memberByName = new Map(memberSecrets.map((row) => [row.name, row]));
  const memberSettingByKey = new Map(memberSettings.map((row) => [row.key, row.value]));

  // One round trip per distinct household setting key, not per entry inside the render loop: books
  // declares ten IRC fields, and a dozen sequential reads on one page load is a slow tab for no
  // reason. Collected first, fetched in parallel, then read from the map.
  const workspaceSettingKeys = [
    ...new Set(
      deps.plugins.flatMap((plugin) =>
        (plugin.info.config ?? [])
          .filter((entry) => entry.scope === 'household' && entry.kind !== 'secret')
          .map((entry) => entry.key),
      ),
    ),
  ];
  const workspaceSettingValues = new Map<string, string | undefined>();
  await Promise.all(
    workspaceSettingKeys.map(async (key) => {
      workspaceSettingValues.set(key, await deps.settings.get(key));
    }),
  );

  const entries: ExtensionEntry[] = [];

  for (const plugin of deps.plugins) {
    const info = plugin.info;
    const declared = info.config ?? [];
    // A package that declares no config and offers no switch is core by intent — it still gets an
    // entry when it has something to say (an error), because silence about a broken package is the
    // failure this surface exists to fix.
    if (declared.length === 0 && info.checkbox !== true && plugin.error === undefined) continue;

    const enabled = isRunning(plugin, decided);
    const fields: ExtensionField[] = [];

    for (const config of declared) {
      const memberVisible = config.memberVisible ?? 'readonly';
      const write = config.write ?? 'form';
      const base = {
        key: config.key,
        kind: config.kind,
        scope: config.scope,
        required: config.required === true,
        label: labelOf(config),
        help: config.help ?? null,
        memberVisible,
        write,
      };

      // A field the package's own panel owns is omitted rather than drawn twice; an install field
      // can also be hidden from members entirely. `readonly` is the default because a hidden field
      // that exists produces "where do I set this?" questions.
      if (memberVisible === 'hidden') continue;

      if (config.kind === 'secret') {
        const row =
          config.scope === 'household'
            ? sharedByName.get(config.key)
            : memberByName.get(config.key);
        fields.push({ ...base, configured: row?.configured === true, value: null });
        continue;
      }

      if (config.kind === 'internal') {
        // Machine-written: a member sees that it is handled, never a value it cannot change.
        const exists =
          config.scope === 'household'
            ? workspaceSettingValues.get(config.key) !== undefined
            : memberSettingByKey.has(config.key);
        fields.push({ ...base, configured: exists, value: null });
        continue;
      }

      // text / toggle / number. A member-scoped non-secret field is shown with the caller's own
      // value, because it is theirs.
      const raw =
        config.scope === 'household'
          ? workspaceSettingValues.get(config.key)
          : memberSettingByKey.get(config.key);
      const fallback = config.default;
      let value: string | boolean | number | null = raw ?? null;
      if (raw === undefined && fallback !== undefined) value = fallback;
      if (config.kind === 'toggle') {
        value = raw === undefined ? fallback === true : raw === 'true';
      } else if (config.kind === 'number') {
        const parsed = Number(raw ?? fallback);
        value = Number.isFinite(parsed) ? parsed : null;
      }
      fields.push({ ...base, configured: raw !== undefined, value });
    }

    const { status, statusDetail } = statusFor(
      { error: plugin.error ?? null, enabled },
      fields,
    );

    entries.push({
      id: info.id,
      name: info.name,
      description: info.description,
      enabled,
      error: plugin.error ?? null,
      checkbox: info.checkbox === true,
      status,
      statusDetail,
      fields,
    });
  }

  return entries.sort((a, b) => a.name.localeCompare(b.name));
}
