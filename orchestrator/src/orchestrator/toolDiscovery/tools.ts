/**
 * @file orchestrator/src/orchestrator/toolDiscovery/tools.ts
 * @stamp 2026-11-10
 * @architectural-role IO Wrapper — the two RegisteredTools that expose discovery to the model:
 *   list_tools reads the catalogue, load_tools calls back into the active set and logs what a turn
 *   had to ask for
 * @description
 * These handlers are the boundary between untrusted model arguments and the turn's active set. They
 * do not decide anything the pure layer already decides: matching, grouping, tokenising and scoring
 * are in ./match.ts, and the active set itself belongs to ./registry.ts — the handler only receives
 * `activate` and reports what it returned. What is left here is the shape the model sees (two
 * definitions and their result objects) and the observability at the load boundary.
 *
 * `list_tools` is an index, not a manual: names + one-line descriptions + loaded/not-loaded. The
 * full schema arrives when `load_tools` activates the tool. `load_tools` accepts exact names, a
 * domain, or a query; the query cap in ./types.ts keeps a vague request from pulling in a whole
 * domain. The log line is the one signal for whether the everyday set is right — tune
 * defaultToolSet.ts from it, not from intuition.
 *
 * @api-declaration
 * createListToolsTool(entries, active) — the list_tools RegisteredTool: domains, or a domain/query
 *   filtered, truncated entry list
 * createLoadToolsTool(entries, active, activate) — the load_tools RegisteredTool: loads by names,
 *   domain or query and reports loaded / already_loaded / unavailable
 *
 * @contract
 *   assertions:
 *     purity:          impure (calls the injected activate and logs)
 *     state_ownership: []
 *     external_io:     [logger]
 */

import { log } from '../../io/logger.js';
import type { RegisteredTool, ToolCatalogEntry } from '../toolRegistry.js';
import {
  domainMatches,
  entryView,
  groupDomains,
  isListToolsArgs,
  isLoadToolsArgs,
  scoreEntry,
  tokenize,
} from './match.js';
import {
  LIST_TOOLS_NAME,
  LOAD_TOOLS_NAME,
  MAX_LIST_RESULTS,
  MAX_QUERY_RESULTS,
} from './types.js';
import type { DomainGroup } from './types.js';

export function createListToolsTool(
  entries: ToolCatalogEntry[],
  active: ReadonlySet<string>,
): RegisteredTool {
  return {
    definition: {
      name: LIST_TOOLS_NAME,
      description:
        'List installed tool domains, or the tools inside one domain or matching a query. ' +
        'Returns names and one-line descriptions only — call load_tools to make a tool callable. ' +
        'Use this when a request may need a capability that is not already loaded, rather than ' +
        'guessing a tool name or telling the user the capability is unavailable.',
      parameters: {
        type: 'object',
        properties: {
          domain: {
            type: 'string',
            description: 'Domain id or name, e.g. "github" or "GitHub". Omit to list every domain.',
          },
          query: {
            type: 'string',
            description: 'Words to match against tool names and descriptions, e.g. "pull request".',
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (args) => {
      if (!isListToolsArgs(args)) {
        throw new Error('list_tools accepts optional string domain and query arguments');
      }
      const { domain, query } = args;
      const tokens = tokenize(query ?? '');

      if (!domain && tokens.length === 0) {
        return { domains: groupDomains(entries, active) };
      }

      let pool = entries;
      let domainInfo: DomainGroup | undefined;
      if (domain) {
        domainInfo = groupDomains(entries, active).find((group) => domainMatches(group.domain, domain));
        if (!domainInfo) {
          return {
            error: `unknown tool domain: ${domain}`,
            domains: groupDomains(entries, active),
          };
        }
        pool = entries.filter((entry) => entry.domain.id === domainInfo!.domain.id);
      }
      if (tokens.length > 0) {
        pool = pool
          .map((entry) => ({ entry, score: scoreEntry(entry, tokens) }))
          .filter((candidate) => candidate.score > 0)
          .sort((a, b) => b.score - a.score)
          .map((candidate) => candidate.entry);
      }

      const total = pool.length;
      return {
        ...(domainInfo ? { domain: domainInfo } : {}),
        tools: pool.slice(0, MAX_LIST_RESULTS).map((entry) => entryView(entry, active)),
        ...(total > MAX_LIST_RESULTS ? { truncated: true, total } : {}),
      };
    },
  };
}

export function createLoadToolsTool(
  entries: ToolCatalogEntry[],
  active: ReadonlySet<string>,
  activate: (names: string[]) => string[],
): RegisteredTool {
  return {
    definition: {
      name: LOAD_TOOLS_NAME,
      description:
        'Enable tools for the rest of this turn. Provide exact names from list_tools, a domain, ' +
        'or a query. Loaded tools appear in the tool list on the next round, then call them ' +
        'normally. Prefer the smallest set you will actually call; loading a whole large domain ' +
        'is expensive, and a query loads at most five matches.',
      parameters: {
        type: 'object',
        properties: {
          names: {
            type: 'array',
            items: { type: 'string' },
            description: 'Exact tool names returned by list_tools.',
          },
          domain: {
            type: 'string',
            description: 'Load every tool in this domain (can be large — prefer names or query).',
          },
          query: {
            type: 'string',
            description: 'Load the best-matching tools for these words (at most five).',
          },
        },
        additionalProperties: false,
      },
    },
    handler: async (args) => {
      if (!isLoadToolsArgs(args)) {
        throw new Error('load_tools accepts optional names (string[]), domain and query strings');
      }
      const { names, domain, query } = args;
      const unavailable: string[] = [];
      let targets: ToolCatalogEntry[] = [];

      if (names && names.length > 0) {
        for (const name of new Set(names)) {
          const entry = entries.find((candidate) => candidate.name === name);
          if (entry) targets.push(entry);
          else unavailable.push(name);
        }
      } else if (domain) {
        const known = groupDomains(entries, active).find((group) => domainMatches(group.domain, domain));
        if (!known) {
          return {
            error: `unknown tool domain: ${domain}`,
            loaded: [],
            domains: groupDomains(entries, active),
          };
        }
        targets = entries.filter((entry) => entry.domain.id === known.domain.id);
      } else if (query) {
        const tokens = tokenize(query);
        targets = entries
          .map((entry) => ({ entry, score: scoreEntry(entry, tokens) }))
          .filter((candidate) => candidate.score > 0)
          .sort((a, b) => b.score - a.score)
          .slice(0, MAX_QUERY_RESULTS)
          .map((candidate) => candidate.entry);
      } else {
        return { error: 'provide names, domain, or query' };
      }

      const alreadyLoaded = targets.filter((entry) => active.has(entry.name)).map((entry) => entry.name);
      const toLoad = targets.filter((entry) => !active.has(entry.name)).map((entry) => entry.name);
      const loaded = activate(toLoad);
      // The one signal that says whether the everyday set is actually right: which tools a real
      // turn had to ask for. Tune defaultToolSet.ts from this, not from intuition.
      if (loaded.length > 0 || unavailable.length > 0) {
        log.info('tool discovery: load_tools', { loaded, alreadyLoaded, unavailable });
      }
      return {
        loaded,
        ...(alreadyLoaded.length > 0 ? { already_loaded: alreadyLoaded } : {}),
        ...(unavailable.length > 0 ? { unavailable } : {}),
      };
    },
  };
}
