/**
 * @file orchestrator/src/orchestrator/toolDiscovery/match.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — argument guards, domain grouping, and the token/score rules
 *   that decide which tools list_tools shows and load_tools activates
 * @description
 * Every decision in tool discovery that is a function of its inputs alone lives here: narrowing the
 * untrusted handler arguments, grouping catalogue entries by domain with loaded counts, rendering
 * the one-line entry view, matching a domain by id or display name, and tokenising and scoring a
 * free-text query.
 *
 * Scoring is unchanged from HEAD: a token equal to the whole tool name scores 20, a substring of
 * the name 8, a substring of the description 2, summed across tokens and sorted descending. Stable
 * sort order is what makes ties deterministic, so callers must not pre-sort their pools.
 *
 * @api-declaration
 * isListToolsArgs(value) / isLoadToolsArgs(value) — type guards for the untrusted handler args
 * groupDomains(entries, active) — DomainGroup[] in first-seen domain order, with loaded counts
 * entryView(entry, active) — { name, description, domain, loaded } for list_tools rows
 * domainMatches(domain, value) — id or name equality after normalisation
 * tokenize(query) — lowercase alphanumeric tokens longer than one character
 * scoreEntry(entry, tokens) — the name/description score for one catalogue entry
 * normalize(value) — lowercase with non-alphanumerics stripped, for domain comparisons
 *
 * @contract
 *   assertions:
 *     purity:          pure (no IO, no state; the active set arrives as an argument)
 *     state_ownership: []
 *     external_io:     []
 */

import type { ToolCatalogEntry, ToolDomain } from '../toolRegistry.js';
import type { DomainGroup, ListToolsArgs, LoadToolsArgs } from './types.js';

export function isListToolsArgs(value: unknown): value is ListToolsArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.domain !== undefined && typeof v.domain !== 'string') return false;
  if (v.query !== undefined && typeof v.query !== 'string') return false;
  return true;
}

export function isLoadToolsArgs(value: unknown): value is LoadToolsArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.domain !== undefined && typeof v.domain !== 'string') return false;
  if (v.query !== undefined && typeof v.query !== 'string') return false;
  if (v.names !== undefined) {
    if (!Array.isArray(v.names) || !v.names.every((name) => typeof name === 'string')) return false;
  }
  return true;
}

export function groupDomains(
  entries: ToolCatalogEntry[],
  active: ReadonlySet<string>,
): DomainGroup[] {
  const groups = new Map<string, DomainGroup>();
  for (const entry of entries) {
    let group = groups.get(entry.domain.id);
    if (!group) {
      group = { domain: entry.domain, total: 0, loaded: 0 };
      groups.set(entry.domain.id, group);
    }
    group.total++;
    if (active.has(entry.name)) group.loaded++;
  }
  return [...groups.values()];
}

export function entryView(entry: ToolCatalogEntry, active: ReadonlySet<string>) {
  return {
    name: entry.name,
    description: entry.description,
    domain: entry.domain.id,
    loaded: active.has(entry.name),
  };
}

export function domainMatches(domain: ToolDomain, value: string): boolean {
  const needle = normalize(value);
  return needle === normalize(domain.id) || needle === normalize(domain.name);
}

export function tokenize(query: string): string[] {
  return query
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((token) => token.length > 1);
}

export function scoreEntry(entry: ToolCatalogEntry, tokens: readonly string[]): number {
  const name = entry.name.toLowerCase();
  const description = entry.description.toLowerCase();
  let score = 0;
  for (const token of tokens) {
    if (name === token) score += 20;
    else if (name.includes(token)) score += 8;
    else if (description.includes(token)) score += 2;
  }
  return score;
}

export function normalize(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '');
}
