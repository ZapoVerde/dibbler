/**
 * @file plugins/pc-door/src/index.ts
 * @stamp 2026-12-02
 * @architectural-role IO Wrapper — plugin package entry point
 * @description
 * The contract orchestrator/pluginLoader.ts expects: an `info` object and an async `registerTools`.
 *
 * Two declared secrets, both household scope and both optional, because the environment is the
 * primary source: `secrets.enc.env` decrypts into PC_DOOR_URL / PC_DOOR_TOKEN at deploy, so the
 * value is encrypted at rest and never pasted into a UI. The declarations remain as a fallback.
 *
 * - `pc_door_url` — where the door listens on the internal network.
 * - `pc_door_token` — the bearer token that authenticates this workspace to the door.
 *
 * Neither is the PC's credential. The door holds that on the host, in a CIFS credentials file that
 * no container can see; this plugin holds a token that buys a closed verb set and an audit line.
 * That separation is the reason the door is its own container rather than a Dibbler feature — if
 * Dibbler held the PC credential, every tool would run with it in scope.
 *
 * The declaration is household scope rather than member scope because the door authenticates the
 * *installation*, not a person: two household members asking "are my photos safe" should get the
 * same answer from the same grant, and a per-member token would multiply the audit trails without
 * adding a boundary.
 *
 * Tools are registered even when the secrets are unset; each call then fails with an actionable
 * message rather than the package disappearing from the catalog. A model that cannot see the tool
 * cannot tell the difference between "not configured" and "does not exist".
 *
 * @api-declaration
 * info — plugin identity and its two declarations
 * registerTools(deps) — returns the nine pc-door tools
 * @contract
 *   assertions:
 *     purity:          impure (constructs tools that make HTTP calls)
 *     state_ownership: []
 *     external_io:     []
 */

import type { PluginDeps } from '@dibbler/orchestrator/plugin-loader';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import { createDoorClient, type DoorConfig } from './client.js';
import { createDoorTools } from './tools.js';

export const info = {
  id: 'pc-door',
  name: 'PC Door',
  description:
    'Read-only, granted and audited visibility into the Windows PC: file facts, hashes, bounded log tails, and the backup contract with the age of its newest run. Cannot write, delete or execute.',
  config: [
    {
      key: 'pc_door_url',
      kind: 'text',
      scope: 'household',
      required: false,
      label: 'PC Door URL',
      help: 'Internal address of the pc-door container, for example http://pc-door:8080.',
      // No write field: household scope has no settings-form surface for it, and the
      // environment is the primary source (secrets.enc.env decrypts into PC_DOOR_URL at
      // deploy) — the declaration itself is the fallback.

    },
    {
      key: 'pc_door_token',
      kind: 'secret',
      scope: 'household',
      required: false,
      label: 'PC Door token',
      help: 'The bearer token this installation presents to the door. Not the PC password — the door holds that, and never shares it.',

    },
  ],
  version: '1.0.0',
  checkbox: true,
  surfaces: { tools: true },
  apiVersion: '1',
};

export async function registerTools(deps: PluginDeps): Promise<RegisteredTool[]> {
  /**
   * The door's address and token come from the environment first, because that is where
   * secrets.enc.env lands them at deploy: encrypted at rest, no paste into a UI, the same mechanism
   * every other secret in this stack uses. The declared config keys remain as a fallback for a
   * deployment that would rather seed them through Extensions.
   *
   * The token is a bearer for the door's closed verb set. It is not the PC credential: the door
   * holds that on the host, where no container can read it.
   */
  const resolve = async (): Promise<DoorConfig | undefined> => {
    const url = process.env.PC_DOOR_URL;
    const token = process.env.PC_DOOR_TOKEN;
    if (url && token) return { baseUrl: url, token };

    const [fallbackUrl, fallbackToken] = await Promise.all([
      deps.secrets.resolve('pc_door_url').catch(() => undefined),
      deps.secrets.resolve('pc_door_token').catch(() => undefined),
    ]);
    if (!fallbackUrl || !fallbackToken) return undefined;
    return { baseUrl: fallbackUrl, token: fallbackToken };
  };

  return createDoorTools(createDoorClient(resolve));
}
