/**
 * @file frontend/src/hooks/useAutoGrowTextarea.ts
 * @stamp 2026-11-16
 * @architectural-role Stateful Owner — the shared growth policy for a multi-line field and its
 * per-element measurement cache
 * @description
 * The one growth policy for a multi-line field: the box is `rows` tall until the text needs more,
 * then it grows line by line until it reaches its ceiling and only then scrolls inside itself.
 *
 * The ceiling comes from the field's own stylesheet (`max-height`), so the design system keeps
 * owning the number rather than a call site; `fallbackCeiling` is what a caller supplies when its
 * stylesheet does not declare one (the chat composer's eight-line shape). Both are resolved once per
 * element and cached — `getComputedStyle` on the input hot path is not free, and neither value
 * changes while the field is mounted.
 *
 * Two details matter and are the reason this is not a one-line effect:
 *
 *   - `field-sizing: content` (Chrome/Edge) does this natively and without a reflow, so the hook
 *     steps aside for a field whose stylesheet asks for it. The JS path must momentarily set
 *     `height: auto` to measure, which costs a reflow per keystroke.
 *   - When the box is already at its ceiling, resetting to `auto` collapses it to one row and clamps
 *     `scrollTop` to 0, yanking the reader back to the top of what they are typing. The height is
 *     therefore only re-measured from scratch once the content has shrunk back inside the box.
 *
 * @api-declaration
 * useAutoGrowTextarea(ref, value, options?) — sizes the referenced textarea to its content whenever
 *   `value` changes. `options.active` false leaves the element untouched (a collapsed editor keeps
 *   its own height); `options.fallbackCeiling` is used when the field declares no `max-height`.
 *
 * @contract
 *   assertions:
 *     purity:          impure (reads and writes a textarea's layout)
 *     state_ownership: [per-element measurement cache]
 *     external_io:     [DOM layout]
 */

import { useLayoutEffect, type RefObject } from 'react';

export interface AutoGrowOptions {
  /** False leaves the element's height alone — for a field inside a collapsed editor. */
  active?: boolean;
  /** Ceiling in px, or a function deriving it from the element, used only when the field declares
   *  no `max-height` of its own. */
  fallbackCeiling?: number | ((element: HTMLTextAreaElement) => number);
}

interface Metrics {
  ceiling: number;
  /** The browser resizes this field natively; the JS path would only add reflows. */
  native: boolean;
}

const FIELD_SIZING_SUPPORTED =
  typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('field-sizing', 'content');

const metrics = new WeakMap<HTMLTextAreaElement, Metrics>();

/** Everything this hook needs from computed style, resolved once per element. */
function metricsOf(
  element: HTMLTextAreaElement,
  fallbackCeiling: AutoGrowOptions['fallbackCeiling'],
): Metrics {
  const cached = metrics.get(element);
  if (cached) return cached;

  const style = window.getComputedStyle(element);
  const configured = Number.parseFloat(style.maxHeight);
  const fallback =
    typeof fallbackCeiling === 'function'
      ? fallbackCeiling(element)
      : (fallbackCeiling ??
        (window.innerWidth <= 768
          ? Math.max(160, (window.visualViewport?.height ?? window.innerHeight) * 0.55)
          : Math.min(320, (window.visualViewport?.height ?? window.innerHeight) * 0.5)));

  const next: Metrics = {
    ceiling: Number.isFinite(configured) ? configured : fallback,
    native: FIELD_SIZING_SUPPORTED && style.getPropertyValue('field-sizing') === 'content',
  };
  metrics.set(element, next);
  return next;
}

export function useAutoGrowTextarea(
  ref: RefObject<HTMLTextAreaElement | null>,
  value: string,
  { active = true, fallbackCeiling }: AutoGrowOptions = {},
): void {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || !active) return;

    const { ceiling, native } = metricsOf(element, fallbackCeiling);
    if (native) return;

    const contentHeight = element.scrollHeight;
    if (contentHeight <= element.clientHeight) {
      element.style.height = 'auto';
      const natural = element.scrollHeight;
      element.style.height = `${Math.min(natural, ceiling)}px`;
      element.style.overflowY = natural > ceiling ? 'auto' : 'hidden';
      return;
    }

    element.style.height = `${Math.min(contentHeight, ceiling)}px`;
    element.style.overflowY = contentHeight > ceiling ? 'auto' : 'hidden';
  }, [ref, value, active, fallbackCeiling]);
}
