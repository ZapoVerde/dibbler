/**
 * @file plugins/web/src/webSearchTool.ts
 * @stamp 2026-11-25
 * @architectural-role IO Wrapper — the web_search RegisteredTool
 * @description
 * One general-purpose search tool covering all three current use cases (recipe discovery, code
 * pattern/docs lookup, general facts) rather than one tool per use case: the query syntax already
 * supports operators (e.g. "site:github.com") the LLM can embed directly, so a narrower "code
 * search" tool would just be this same tool with a pre-baked prefix.
 *
 * What changed from the first version, and why it matters:
 *
 *  - **A provider stamp.** `provider` names whichever provider answered, so a fallen-back search is
 *    visible rather than silent. With one provider this was noise; with three it is the difference
 *    between "Brave found this" and "Tavily found this because Brave was rate limited".
 *  - **`content` and `publishedAt` pass through when supplied.** Brave has neither; Tavily and Exa
 *    both return extracted page text. Handing that to the model means the common case — a question
 *    answered by what a page says — needs no `read_url` per hit. Nothing is invented when a provider
 *    omits them, and the tool description says so, because a model told "results carry content" will
 *    otherwise assume a snippet is the page.
 *  - **The tool description points at `read_url`** for the cases search genuinely cannot serve
 *    (a specific page, a paywalled-by-snippet answer, a URL the user pasted).
 *
 * Still no summarization here (principles.md §2: the LLM reasons about what the results mean,
 * this tool only moves data), and still no SSRF surface: the query travels to a fixed search host,
 * never to a URL the model chose.
 *
 * No ctx.db/ctx.userId use: search results aren't household data, so no user_id scoping applies
 * (principles.md §4 governs data that *is* user-owned; this has none).
 *
 * @api-declaration
 * createWebSearchTool(failover) — returns the web_search RegisteredTool
 *
 * @contract
 *   assertions:
 *     purity:          impure (delegates to the injected providers' network calls)
 *     state_ownership: []
 *     external_io:     [whatever the SearchFailover's providers do]
 */

import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';
import type { SearchFailover } from './searchFailover.js';

interface WebSearchArgs {
  query: string;
  count?: number;
}

function isWebSearchArgs(value: unknown): value is WebSearchArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.query !== 'string' || v.query === '') return false;
  if (v.count !== undefined && typeof v.count !== 'number') return false;
  return true;
}

export function createWebSearchTool(failover: SearchFailover): RegisteredTool {
  return {
    definition: {
      name: 'web_search',
      description:
        'Search the web and return matching pages. Each result has a title, url and snippet, and — depending on the ' +
        'provider that answered — sometimes the page content itself and its publication date. Use for finding recipes, ' +
        'code patterns/documentation (e.g. include "site:github.com" in the query), or general facts. ' +
        'When a result carries content, that content is the page: quote from it rather than assuming the snippet is all ' +
        'there is. When it does not, use read_url on a promising url to read the page, or import_recipe for a recipe url. ' +
        'When answering from these results, always include the source url(s) you drew on, not just a prose summary.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'The search query. Supports operators like site:example.com.' },
          count: { type: 'number', description: 'Number of results to return (default 5, max 10).' },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
    handler: async (args) => {
      if (!isWebSearchArgs(args)) {
        throw new Error('web_search requires a non-empty query: string argument');
      }

      const { provider, results } = await failover.search(args.query, args.count);
      return { query: args.query, provider, results };
    },
  };
}
