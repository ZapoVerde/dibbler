/**
 * @file orchestrator/src/orchestrator/toolCapabilities.ts
 * @stamp 2026-11-07
 * @architectural-role Pure Function — the capability paragraph a turn's system prompt carries
 * @description
 * A model cannot ask for a domain it does not know exists. This builds the short map that closes
 * that gap: which domains are already loaded, which are installed behind list_tools/load_tools,
 * and the one rule that matters (never claim a capability is unavailable before checking).
 *
 * Generated from the live catalog rather than hand-written, so it stays true when a plugin is
 * absent (no web_search without a Brave key, no SQL tools without the agent identity) and when
 * the everyday set changes. Domain summaries come from the plugin's own info.description, with an
 * optional capabilitySummary for descriptions written for developers rather than for a
 * conversation. That makes this paragraph a little verbose on purpose: it is stable context, not
 * a per-request tool schema, and the cost of a model not knowing a domain exists is a whole
 * wasted turn.
 *
 * @api-declaration
 * buildToolCapabilityNote(entries) — '' when there are no tools; otherwise the deployment toolkit
 *   paragraph, already formatted for appending to the system prompt
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { TurnToolCatalogEntry } from './toolDiscovery.js';

interface DomainGroup {
  id: string;
  name: string;
  description: string;
  total: number;
  loaded: number;
}

export function buildToolCapabilityNote(entries: TurnToolCatalogEntry[]): string {
  if (entries.length === 0) return '';

  const groups = groupDomains(entries);
  const loaded = groups.filter((group) => group.loaded > 0);
  const partial = groups.filter((group) => group.loaded > 0 && group.loaded < group.total);
  const unloaded = groups.filter((group) => group.loaded === 0);

  const lines: string[] = [
    'Workspace toolkit:',
    'You have a broad, workspace-specific toolset installed.',
  ];

  if (loaded.length > 0) {
    lines.push(`Everyday tools are already loaded for: ${loaded.map((group) => group.name).join(', ')}.`);
  }
  if (partial.length > 0) {
    lines.push(
      `More actions are available on demand for: ${partial.map((group) => group.name).join(', ')}.`,
    );
  }

  if (partial.length > 0 || unloaded.length > 0) {
    if (unloaded.length > 0) {
      lines.push('These domains are installed but NOT loaded by default:');
      for (const group of unloaded) {
        lines.push(`- ${group.name} — ${oneLine(group.description)}`);
      }
    }
    lines.push(
      'To use one, call list_tools with a domain or query to see exact names, then load_tools ' +
        'with the names you need. Loaded tools stay available for the rest of this turn. Do not ' +
        'guess a tool name, and do not tell the user a capability is unavailable until you have ' +
        'checked. Load the smallest set that does the job.',
    );
  } else {
    lines.push('All installed capability domains are loaded for this turn.');
  }

  return lines.join('\n');
}

function groupDomains(entries: TurnToolCatalogEntry[]): DomainGroup[] {
  const groups = new Map<string, DomainGroup>();
  for (const entry of entries) {
    let group = groups.get(entry.domain.id);
    if (!group) {
      group = {
        id: entry.domain.id,
        name: entry.domain.name,
        description: entry.domain.capabilitySummary ?? entry.domain.description,
        total: 0,
        loaded: 0,
      };
      groups.set(entry.domain.id, group);
    }
    group.total++;
    if (entry.loaded) group.loaded++;
  }
  return [...groups.values()];
}

function oneLine(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}
