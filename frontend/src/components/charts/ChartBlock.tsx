/**
 * @file frontend/src/components/charts/ChartBlock.tsx
 * @stamp 2026-11-04
 * @architectural-role Stateful Owner — owns one vega view for its container, finalized on unmount
 * @description
 * The display half of the `chart` fenced block. It receives an already-parsed, already-sanitized
 * spec; it does not decide whether the spec is safe (sanitizeChartSpec.ts does) and it does not
 * decide what the chart means. It owns exactly one thing: the vega view for its container, which
 * must be finalized on unmount or the SVG/canvas leaks across chat rerenders.
 *
 * Colors come from the app's CSS custom properties, read live, so a chart is part of the theme
 * rather than a screenshot from another product. A dark-mode toggle mutates body.dark without
 * rerendering this subtree, so a MutationObserver re-embeds on that one attribute change.
 *
 * `width: 'container'` lets a chart fill its bubble/document column; a ResizeObserver asks the
 * view to recompute on layout changes. No remote loader is installed: the sanitizer rejects
 * remote data, and this component never gives vega a way to fetch one anyway.
 *
 * A `.chart-block-title` caption is deliberately not rendered: a Vega-Lite `title` is already drawn
 * inside the SVG, so the component only reuses it as the accessible name.
 *
 * @api-declaration
 * ChartBlock — props: { spec: Record<string, unknown> }
 *
 * @contract
 *   assertions:
 *     purity:          impure (DOM, vega-embed)
 *     state_ownership: [the vega Visualization view for this container]
 *     external_io:     [DOM]
 */

import { useEffect, useRef, useState } from 'react';
import embed from 'vega-embed';
import './ChartBlock.css';

interface ChartBlockProps {
  spec: Record<string, unknown>;
}

type View = { resize: () => View; runAsync: () => Promise<unknown>; finalize: () => void };

function cssVar(styles: CSSStyleDeclaration, name: string, fallback: string): string {
  return styles.getPropertyValue(name).trim() || fallback;
}

function chartConfig(): Record<string, unknown> {
  const styles = getComputedStyle(document.body);
  const text = cssVar(styles, '--color-text-primary', '#14171f');
  const muted = cssVar(styles, '--color-text-muted', '#626c80');
  const grid = cssVar(styles, '--color-border-subtle', '#ecf0f7');
  const font = cssVar(styles, '--font-family', 'system-ui, sans-serif');
  const palette = [1, 2, 3, 4, 5, 6, 7, 8].map((n) => cssVar(styles, `--chart-${n}`, '#4f46e5'));

  return {
    background: 'transparent',
    font,
    axis: {
      labelColor: muted,
      titleColor: text,
      gridColor: grid,
      domainColor: grid,
      tickColor: grid,
      labelFontSize: 11,
      titleFontSize: 12,
    },
    legend: { labelColor: muted, titleColor: text },
    title: { color: text, subtitleColor: muted },
    view: { stroke: 'transparent' },
    range: { category: palette },
  };
}

/** `width: 'container'` is the one layout rule the model should not have to remember. It is
 *  injected only for a single-view or layered spec with no explicit width, so a deliberately
 *  sized small chart keeps its own size and a composite (facet/concat/repeat) keeps Vega-Lite's
 *  own layout rules. */
function withContainerWidth(spec: Record<string, unknown>): Record<string, unknown> {
  if ('width' in spec) return spec;
  if (!('mark' in spec) && !('layer' in spec)) return spec;
  return { ...spec, width: 'container' };
}

export default function ChartBlock({ spec }: ChartBlockProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [themeTick, setThemeTick] = useState(0);
  // The accessible name comes from the spec's own title when the model set one. It is a label,
  // not a second heading: the chart already draws that title in its SVG.
  const label = typeof spec.title === 'string' && spec.title.trim() ? spec.title.trim() : 'Chart';

  useEffect(() => {
    const observer = new MutationObserver(() => setThemeTick((tick) => tick + 1));
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    let disposed = false;
    let view: View | undefined;
    let resize: ResizeObserver | undefined;

    setError(null);
    element.replaceChildren();

    embed(element, withContainerWidth(spec) as never, {
      actions: false,
      renderer: 'svg',
      config: chartConfig(),
    })
      .then((result) => {
        if (disposed) {
          result.view.finalize();
          return;
        }
        view = result.view as unknown as View;
        // Only a width change needs a re-layout. A chart whose re-render changes its own height
        // would otherwise notify the observer again on every frame — the classic ResizeObserver
        // feedback loop — so height-only notifications are ignored.
        let lastWidth = element.clientWidth;
        resize = new ResizeObserver(() => {
          if (!view) return;
          const width = element.clientWidth;
          if (width === lastWidth) return;
          lastWidth = width;
          view.resize();
          void view.runAsync();
        });
        resize.observe(element);
      })
      .catch((err: unknown) => {
        if (disposed) return;
        setError(err instanceof Error ? err.message : 'this chart could not be rendered');
      });

    return () => {
      disposed = true;
      resize?.disconnect();
      view?.finalize();
    };
  }, [spec, themeTick]);

  return (
    <figure className="chart-block" aria-label={label}>
      <div ref={containerRef} className="chart-block-canvas" role="img" aria-label={label} />
      {error ? (
        <p className="chart-block-error" role="status">
          Chart could not be rendered: {error}
        </p>
      ) : null}
    </figure>
  );
}
