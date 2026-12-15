/**
 * @file orchestrator/src/util/readableArticle.ts
 * @stamp 2026-11-25
 * @architectural-role Pure Function — HTML page -> readable article + metadata
 * @description
 * The Readability half of the web clipper, lifted out of plugins/documents once a second caller
 * appeared. `plugins/web`'s `read_url` needs exactly the same "strip the navigation, keep the
 * article, resolve the links" conversion that `ingest_url` does — the only difference is that one
 * saves the result and the other returns it to the model. Two copies of it would drift on the
 * details that matter (Readability's charThreshold, absolute-URL resolution before parsing, the
 * metadata fallback order), and the first to drift would be the one nobody looked at.
 *
 * This is a pure transform: HTML text in, article out. The fetch belongs to the caller, because the
 * two callers have different rules about which URLs they may reach (`fetchUntrustedUrl` in both
 * cases today, but the seam should not be inside this file).
 *
 * `extractMetadata` reads whatever structured source info the page publishes (Schema.org JSON-LD,
 * OpenGraph, a plain `<meta name="author">`) plus Readability's own byline/siteName/publishedTime as
 * a last-resort fallback — deterministic sources first, matching the same "reuse before inventing"
 * instinct `saveDocument.ts`'s tag vocabulary applies. It runs against the full, un-mutated
 * document, since Readability.parse() can strip elements from the tree it's given.
 *
 * Absolute-URL resolution also runs before Readability (it only removes elements, never rewrites
 * attributes, so order does not matter for that pass specifically, but keeping both DOM passes
 * together is easier to reason about). This is what fixes the previously-known limitation where a
 * clipped page's relative links and images passed through unresolved and rendered broken once the
 * page's own base URL was gone.
 *
 * @api-declaration
 * ReadableArticle — { title, markdown, excerpt, siteName, author, publishedAt }
 * htmlToReadable(html, url) — throws when Readability finds no extractable article content
 *
 * @contract
 *   assertions:
 *     purity:          pure (in-memory DOM parsing only, no external reads/writes)
 *     state_ownership: []
 *     external_io:     []
 */

import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import { convertHtmlToMarkdown } from './htmlToMarkdown.js';

export interface ReadableArticle {
  title: string;
  markdown: string;
  excerpt: string;
  siteName: string | null;
  author: string | null;
  publishedAt: string | null;
}

interface DomElement {
  tagName: string;
  textContent: string | null;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

/** Structural, not the DOM lib's `Document`: the orchestrator's tsconfig deliberately has no DOM lib
 *  (it is a server process), and linkedom's own `parseHTML` returns a shape that only satisfies
 *  Readability structurally. Naming the four members used here is narrower than importing a whole
 *  browser type into a server package. */
/** What Readability's constructor declares, without naming `Document`: the orchestrator's tsconfig
 *  has no DOM lib on purpose (it is a server process), and importing a browser type into it to
 *  satisfy one call site is how `document` starts appearing in server code. */
type ReadabilityDocument = ConstructorParameters<typeof Readability>[0];

interface DomLike {
  querySelectorAll(selector: string): Iterable<DomElement>;
  querySelector(selector: string): DomElement | null;
}

interface ExtractedMetadata {
  siteName: string | null;
  author: string | null;
  publishedAt: string | null;
}

function authorFromJsonLdValue(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return authorFromJsonLdValue(value[0]);
  if (value && typeof value === 'object' && typeof (value as { name?: unknown }).name === 'string') {
    return (value as { name: string }).name;
  }
  return null;
}

function toIsoDateOrNull(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** Best-effort only — a missing or malformed source just yields nulls, never throws, same
 *  tolerance already given to tagChunks skipping a chunk it can't confidently tag. */
function extractMetadata(document: DomLike): ExtractedMetadata {
  let author: string | null = null;
  let publishedAt: string | null = null;
  let siteName: string | null = null;

  for (const script of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
    try {
      const data = JSON.parse(script.textContent ?? '');
      const entries = Array.isArray(data) ? data : [data];
      for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        author ??= authorFromJsonLdValue((entry as { author?: unknown }).author);
        publishedAt ??= toIsoDateOrNull((entry as { datePublished?: string }).datePublished);
        const publisher = (entry as { publisher?: { name?: string } }).publisher;
        siteName ??= typeof publisher?.name === 'string' ? publisher.name : null;
      }
    } catch {
      // Not real JSON, or not the shape we expect — skip this script tag and keep looking.
    }
  }

  siteName ??= document.querySelector('meta[property="og:site_name"]')?.getAttribute('content') ?? null;
  author ??= document.querySelector('meta[name="author"]')?.getAttribute('content') ?? null;
  publishedAt ??= toIsoDateOrNull(document.querySelector('meta[property="article:published_time"]')?.getAttribute('content'));

  return { siteName, author, publishedAt };
}

function resolveRelativeUrls(document: DomLike, baseUrl: string): void {
  for (const el of Array.from(document.querySelectorAll('img[src], a[href]'))) {
    const attr = el.tagName === 'IMG' ? 'src' : 'href';
    const raw = el.getAttribute(attr);
    if (!raw) continue;
    try {
      el.setAttribute(attr, new URL(raw, baseUrl).href);
    } catch {
      // Genuinely malformed (e.g. "javascript:..." without a resolvable target) — leave as-is.
    }
  }
}

export function htmlToReadable(html: string, url: string): ReadableArticle {
  const { document } = parseHTML(html);
  const dom = document as unknown as DomLike;

  const metadata = extractMetadata(dom);
  resolveRelativeUrls(dom, url);

  const reader = new Readability(dom as unknown as ReadabilityDocument, { charThreshold: 200 });
  const article = reader.parse();
  if (!article?.content) {
    throw new Error(`htmlToReadable: Readability found no extractable article content at ${url}`);
  }

  return {
    title: article.title?.trim() || url,
    markdown: convertHtmlToMarkdown(article.content),
    excerpt: article.excerpt ?? '',
    siteName: metadata.siteName ?? article.siteName ?? null,
    author: metadata.author ?? article.byline ?? null,
    publishedAt: metadata.publishedAt ?? toIsoDateOrNull(article.publishedTime),
  };
}
