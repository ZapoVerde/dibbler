/**
 * @file frontend/src/components/charts/ChartMarkdown.tsx
 * @stamp 2026-11-04
 * @architectural-role Pure Presentation — the ReactMarkdown component map that turns a `chart` fence
 *   into a ChartBlock and an `artifact://` image into an authenticated ArtifactImage
 * @description
 * ReactMarkdown renders a fenced code block as `<pre><code class="language-chart">…</code></pre>`.
 * This map intercepts at `pre` (not `code`) so the chart replaces the whole block instead of
 * nesting a <figure> inside a <pre>. Every other fence and inline code falls through to the
 * default rendering. Raw HTML is still never enabled — a chart is JSON, not markup.
 *
 * While a reply is streaming, the closing fence and final `}` have not arrived yet. A partial
 * `chart` block renders as ordinary code rather than an error message; only a block that looks
 * complete (ends with `}`) and still fails to parse shows the reason. That keeps the streaming
 * transcript quiet without hiding a genuinely broken spec.
 *
 * @api-declaration
 * createChartMarkdownComponents(apiKey) — the Components object to pass to ReactMarkdown.
 *
 * @contract
 *   assertions:
 *     purity:          pure (builds a component map; the components themselves do DOM/fetch)
 *     state_ownership: []
 *     external_io:     []
 */

import { Children, isValidElement, lazy, Suspense, useMemo, type ReactNode } from 'react';
import { defaultUrlTransform, type Components } from 'react-markdown';
import ArtifactImage from './ArtifactImage';
import ArtifactLink from './ArtifactLink';
import { parseChartSpec } from './sanitizeChartSpec';

// vega + vega-lite + vega-embed are the largest dependency in the app by far (~1 MB minified).
// Loading them only when a chart is actually on screen keeps the chat shell fast for the common
// case, and means a document with no charts never pays the parse cost at all.
const ChartBlock = lazy(() => import('./ChartBlock'));

interface CodeElementProps {
  className?: string;
  children?: ReactNode;
}

function chartTextFromPre(children: ReactNode): string | undefined {
  const first = Children.toArray(children)[0];
  if (!isValidElement<CodeElementProps>(first)) return undefined;
  if (!/language-chart\b/.test(first.props.className ?? '')) return undefined;
  return String(first.props.children ?? '');
}

function ChartCode({ text }: { text: string }) {
  const parsed = useMemo(() => parseChartSpec(text), [text]);
  if (parsed.ok) {
    return (
      <Suspense fallback={<div className="chart-block chart-block-loading">Loading chart…</div>}>
        <ChartBlock spec={parsed.spec} />
      </Suspense>
    );
  }

  // An unclosed fence / partial JSON is the streaming state, not a user-facing failure.
  const looksComplete = text.trim().endsWith('}');
  if (!looksComplete) {
    return (
      <pre>
        <code>{text}</code>
      </pre>
    );
  }

  return (
    <div className="chart-block chart-block-invalid">
      <p className="chart-block-error">Chart not rendered: {parsed.reason}</p>
      <pre>
        <code>{text}</code>
      </pre>
    </div>
  );
}

/** ReactMarkdown's default URL transform strips any scheme it does not recognize, which would
 *  turn `artifact://<id>` into an empty string before the `a`/`img` renderer ever sees it. Allow
 *  exactly that one scheme and delegate everything else to the default policy — external links
 *  stay limited to http(s)/mailto/etc. */
export function chartUrlTransform(url: string): string {
  if (url.startsWith('artifact://')) return url;
  return defaultUrlTransform(url);
}

export function createChartMarkdownComponents(apiKey: string | null): Components {
  return {
    pre({ children }) {
      const chartText = chartTextFromPre(children);
      if (chartText !== undefined) return <ChartCode text={chartText} />;
      return <pre>{children}</pre>;
    },
    img({ src, alt }) {
      if (typeof src === 'string' && src.startsWith('artifact://')) {
        return <ArtifactImage artifactId={src.slice('artifact://'.length)} alt={alt ?? ''} apiKey={apiKey} />;
      }
      return <img src={src} alt={alt ?? ''} />;
    },
    a({ href, children }) {
      if (typeof href === 'string' && href.startsWith('artifact://')) {
        return (
          <ArtifactLink
            artifactId={href.slice('artifact://'.length)}
            filename={String(children ?? 'download')}
            apiKey={apiKey}
          >
            {children}
          </ArtifactLink>
        );
      }
      return <a href={href}>{children}</a>;
    },
  };
}

/** The row-level helper ChatView needs: one stable component map per apiKey, so a parent
 *  rerender does not re-embed every chart in the transcript. */
export function useChartMarkdownComponents(apiKey: string | null): Components {
  return useMemo(() => createChartMarkdownComponents(apiKey), [apiKey]);
}
