/**
 * @file frontend/src/api/clientPlugins.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the admin plugin list and its save
 * @description
 * GET returns every package the current runtime generation loaded, whether it is enabled, what it
 * actually contributes (live tool count from that generation), and what its manifest claims. Two
 * counts that disagree is the honest answer: `web` registers no tools without a Brave key, so
 * "removes 2 tools" would be a lie and "removes 0 tools, no key configured" is the truth.
 *
 * POST is bulk and answers 200 applied: the orchestrator builds a candidate generation, swaps it,
 * and restarts its jobs without exiting. Nothing about this is per-member — see the copy in the
 * Plugins panel for why.
 *
 * The member-facing catalogue is a separate call with a different shape: it answers "which add-ons
 * contribute a view, and are they on", which is what the app menu needs. The admin list answers
 * "what would turning this off do", with tool counts and dependency detail. Two audiences, two
 * shapes, and neither is a subset of the other.
 *
 * @api-declaration
 * adminListPlugins(adminKey), adminSetPlugins({enabled, disabled}, adminKey)
 * getPluginCatalog(apiKey) — the member-facing view/ownership list
 *
 * @contract
 *   assertions:
 *     purity:          impure — each function performs an HTTP request
 *     state_ownership: []
 *     external_io:     [Dibbler orchestrator /v1 HTTP API via browser fetch]
 */

import { adminJson, jsonRequest } from './clientHttp';

export interface PluginSummary {
  id: string;
  name: string;
  description: string;
  version: string | null;
  /** The PluginInfo contract the package declared, or null when it predates versioning. */
  apiVersion: string | null;
  /** Whether Settings offers a control at all. False for a capability that is core by intent but
   *  whose code still lives in plugins/ (lists, checklists, calendar, documents). */
  checkbox: boolean;
  enabled: boolean;
  /** True when an explicit choice exists, as opposed to the package's own default. */
  decided: boolean;
  requires: string[];
  requiresSatisfied: boolean;
  /** Live facts from the current registry generation. */
  toolCount: number;
  toolNames: string[];
  hasJobs: boolean;
  error: string | null;
  /** The version this database has been used by, when newer than what is installed. Only set
   *  alongside `error` for a downgrade refusal. */
  recordedVersion: string | null;
  surfaces: {
    tools: boolean;
    jobs: boolean;
    routeFamilies: string[];
    views: { type: string; sections: string[] }[];
  };
}

export interface PluginListResult {
  plugins: PluginSummary[];
  /** Rows naming a package that is no longer installed — the residue of an uninstall with data
   *  kept. Reported so it can be cleaned up rather than looking like corruption. */
  orphanedRows: string[];
}

export async function adminListPlugins(adminKey: string | null): Promise<PluginListResult> {
  return adminJson('/v1/admin/plugins', adminKey);
}

/** Resolves once the new generation is live, with the generation id. Throws on a 409 when a
 *  required package would be disabled, and on a 500 when the candidate could not be built (the
 *  previous generation is still serving). */
export async function adminSetPlugins(
  body: { enabled?: string[]; disabled?: string[] },
  adminKey: string | null,
): Promise<{ status: string; generation?: number }> {
  return adminJson<{ status: string; generation?: number }>('/v1/admin/plugins', adminKey, {
    method: 'POST',
    body,
  });
}

/** One enabled add-on and the views it contributes. `views` is empty for a tools-only package, which
 *  the catalogue filters out — the menu has nothing to show for it. */
export interface PluginCatalogEntry {
  id: string;
  name: string;
  enabled: boolean;
  views: { type: string; sections: string[] }[];
}

/** The member-facing call the app menu and landing deck share. Cheap, authenticated, no admin key. */
export async function getPluginCatalog(
  apiKey: string | null,
): Promise<{ plugins: PluginCatalogEntry[] }> {
  return jsonRequest('/v1/plugins', apiKey);
}
