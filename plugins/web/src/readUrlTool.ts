/**
 * @file plugins/web/src/readUrlTool.ts
 * @stamp 2026-11-25
 * @architectural-role IO Wrapper — the read_url RegisteredTool
 * @description
 * The missing middle between search and clipping. `web_search` returns sentences about pages,
 * `ingest_url` saves a page into the workspace's document library, and until now there was no way to
 * simply *read* one: a model that found a promising URL either answered from its snippet or wrote a
 * document nobody asked for. `read_url` fetches a page, strips it to the article, and returns the
 * Markdown to the conversation.
 *
 * It is deliberately the only tool in this package that fetches a URL the model chose, so it is also
 * the only one with an SSRF surface — which is why it goes through `fetchUntrustedUrl`
 * (orchestrator/src/io/fetchUntrusted.ts), the same guard `import_recipe` and `ingest_url` use. That
 * wrapper DNS-resolves the hostname and rejects loopback/private/link-local/reserved addresses
 * before any request is made, so a prompt-injected page cannot steer this at Postgres on the shared
 * Docker network. Reusing it, rather than a plain fetch, is the whole reason this tool could be
 * built twice before and was not.
 *
 * It saves nothing. Reading a page to answer a question and keeping a page in the library are
 * different intentions, and conflating them means every read leaves litter in a git repo
 * (principles.md §5: writing is deliberate and user-initiative). A model that wants to keep the
 * page calls `ingest_url` after reading, and the user can see it happen.
 *
 * Truncation is explicit rather than silent: `truncated: true` plus `returnedChars` says the page
 * is longer than what came back, so a model does not present a cut-off article as the whole thing.
 * `maxChars` lets a caller ask for less when it only needs a section.
 *
 * @api-declaration
 * createReadUrlTool(deps?) — returns the read_url RegisteredTool. deps.resolveHost is a verification
 *   seam passed through to fetchUntrustedUrl's own injectable DNS lookup; production omits it.
 *
 * @contract
 *   assertions:
 *     purity:          impure (network fetch through the SSRF guard)
 *     state_ownership: []
 *     external_io:     [the URL the caller supplies, through fetchUntrustedUrl]
 */

import { fetchUntrustedUrl } from '@dibbler/orchestrator/fetch-untrusted';
import { htmlToReadable } from '@dibbler/orchestrator/readable-article';
import type { RegisteredTool } from '@dibbler/orchestrator/tool-registry';

/** Same browser-shaped User-Agent the clipper uses: at least one real site varies its response. */
const FETCH_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

const FETCH_TIMEOUT_MS = 20_000;
const DEFAULT_MAX_CHARS = 12_000;
const HARD_MAX_CHARS = 40_000;

/** The injectable DNS seam `fetchUntrustedUrl` already exposes, passed through so a verification
 *  script can prove the private-address refusal without depending on real DNS for a hostname it
 *  controls. Same seam shape as `util/dateContext.ts`'s `now` parameter. */
export type ResolveHost = (hostname: string) => Promise<{ address: string; family: number }[]>;

export interface ReadUrlDeps {
  resolveHost?: ResolveHost;
}

interface ReadUrlArgs {
  url: string;
  maxChars?: number;
}

function isReadUrlArgs(value: unknown): value is ReadUrlArgs {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  if (typeof v.url !== 'string' || v.url === '') return false;
  if (v.maxChars !== undefined && (typeof v.maxChars !== 'number' || v.maxChars <= 0)) return false;
  return true;
}

export function createReadUrlTool(deps: ReadUrlDeps = {}): RegisteredTool {
  return {
    definition: {
      name: 'read_url',
      description:
        'Fetch one web page and return its readable text as Markdown (navigation, ads and boilerplate stripped), ' +
        'with its title, byline and publication date when the page publishes them. Use this when you have a specific ' +
        'url to read — one the user pasted, one a search returned, or a documentation page. It does not save anything; ' +
        'use ingest_url if the deployment wants to keep the page. Fails on a page that is not an article (a bare app ' +
        'shell, a JSON endpoint, a PDF), and on a private or internal address by design.',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'The absolute http(s) URL to read.' },
          maxChars: {
            type: 'number',
            description: `Approximate character budget for the returned text (default ${DEFAULT_MAX_CHARS}, max ${HARD_MAX_CHARS}).`,
          },
        },
        required: ['url'],
        additionalProperties: false,
      },
    },
    handler: async (args) => {
      if (!isReadUrlArgs(args)) {
        throw new Error('read_url requires a non-empty url: string argument');
      }

      const budget = Math.min(args.maxChars ?? DEFAULT_MAX_CHARS, HARD_MAX_CHARS);

      const response = await fetchUntrustedUrl(args.url, {
        headers: {
          'User-Agent': FETCH_USER_AGENT,
          Accept: 'text/html,application/xhtml+xml',
        },
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      }, 1, deps.resolveHost);

      if (!response.ok) {
        throw new Error(`read_url: ${args.url} answered HTTP ${response.status}`);
      }

      const contentType = response.headers.get('content-type') ?? '';
      if (contentType && !/text\/html|application\/xhtml|text\/plain/i.test(contentType)) {
        throw new Error(
          `read_url: ${args.url} is ${contentType.split(';')[0]}, which this tool does not read — only HTML pages (and plain text) are supported`,
        );
      }

      const body = await response.text();
      const article = htmlToReadable(body, args.url);

      const truncated = article.markdown.length > budget;
      const text = truncated ? article.markdown.slice(0, budget) : article.markdown;

      return {
        url: args.url,
        title: article.title,
        siteName: article.siteName,
        author: article.author,
        publishedAt: article.publishedAt,
        excerpt: article.excerpt,
        markdown: text,
        truncated,
        returnedChars: text.length,
        totalChars: article.markdown.length,
      };
    },
  };
}
