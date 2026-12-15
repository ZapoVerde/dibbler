/**
 * @file frontend/src/ui/TextareaSheet.tsx
 * @stamp 2026-11-16
 * @architectural-role Stateful Owner — the app-wide full-screen editor for multi-line fields
 * @description
 * Every `<textarea>` in the app gets the same touch affordance from one place: while the field has
 * focus, a corner control opens a full-screen editing sheet with a sticky Save footer. On a coarse
 * pointer that control replaces the native resize grip — a ~15px target no thumb can hit — while
 * desktop keeps drag-resize and gains the same small expander.
 *
 * The control is anchored to the field but clamps into the visual viewport, and it stays put while
 * the field is still the active element. The keyboard opening is a viewport resize, not a focus
 * change: a focused field whose corner ends up under the keyboard keeps a reachable control at the
 * nearest visible edge instead of losing it until the field is tapped again. It only steps aside
 * while the reader is actually typing, and returns as soon as the typing stops.
 *
 * The sheet edits a draft and writes it back once, on Save, so the parent's `onChange` sees the
 * same single value it would have seen from typing. Cancel, Escape and a backdrop click discard
 * the draft; closing puts the caret back in the field it came from. A read-only field opens the
 * sheet with Done only, so a long value is still readable and copyable at phone width.
 *
 * It listens at the document for focus and never wraps, clones or re-renders the field itself, so
 * a view keeps its layout, its classes and its controlled state. The whole behaviour is therefore
 * opt-out rather than opt-in: a field that already owns a full-screen editor (the chat composer,
 * the Prompt Stack editors) marks itself with `data-no-textarea-sheet`.
 *
 * @api-declaration
 * TextareaSheet — no props; mount once in the app shell.
 *
 * @contract
 *   assertions:
 *     purity:          impure (document listeners, reads/writes the focused field's value)
 *     state_ownership: [the focused field, the sheet draft, the expander anchor, typing idleness]
 *     external_io:     [DOM]
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import Button from './Button';
import Icon from './Icon';
import './controls.css';

interface Anchor {
  /** Anchor point for the control's bottom-right corner, in layout-viewport coordinates, already
   *  clamped into the visual viewport so a keyboard or a zoom cannot push it off screen. */
  top: number;
  /** Right edge of the field, in viewport coordinates. */
  left: number;
}

interface Sheet {
  target: HTMLTextAreaElement;
  title: string;
  value: string;
  readOnly: boolean;
  fontFamily: string;
  selection: { start: number; end: number };
}

/** The control's footprint above and left of its anchor: 44px target + 4px gap + border. */
const CONTROL_INSET = 52;

/** How long the control stays out of the way after the last edit. */
const TYPING_IDLE_MS = 900;

/** How long after a resize or scroll the measurement keeps re-running while the layout settles. */
const SETTLE_MS = 700;

/** The native value setter, kept off the prototype so React's value tracker notices the change
 *  and fires the parent's onChange — the field stays a controlled component. */
const NATIVE_VALUE_SETTER = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;

/** The field's own name, in the order a screen reader would find it. */
function describe(target: HTMLTextAreaElement): string {
  const ariaLabel = target.getAttribute('aria-label')?.trim();
  if (ariaLabel) return ariaLabel;

  const labelledBy = target.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ')
      .trim();
    if (text) return text;
  }

  if (target.id) {
    try {
      const label = document.querySelector<HTMLLabelElement>(`label[for="${CSS.escape(target.id)}"]`);
      const text = label?.textContent?.trim();
      if (text) return text;
    } catch {
      // An id that is not a valid CSS selector has no label to find; fall through to the rest.
    }
  }

  const wrapping = target.closest('label')?.textContent?.trim();
  if (wrapping) return wrapping;

  return target.placeholder?.trim() || 'Text';
}

function shortTitle(target: HTMLTextAreaElement): string {
  const text = describe(target).replace(/\s+/g, ' ');
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
}

/** A field is expandable unless it is disabled or already owns its editing surface. */
function eligible(node: EventTarget | null): node is HTMLTextAreaElement {
  return node instanceof HTMLTextAreaElement && !node.disabled && !node.closest('[data-no-textarea-sheet]');
}

export default function TextareaSheet() {
  const [target, setTarget] = useState<HTMLTextAreaElement | null>(null);
  const [anchor, setAnchor] = useState<Anchor | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [sheetHeight, setSheetHeight] = useState<number | null>(null);
  const [typing, setTyping] = useState(false);
  const expanderRef = useRef<HTMLButtonElement>(null);
  const sheetInputRef = useRef<HTMLTextAreaElement>(null);
  const typingTimer = useRef<number | null>(null);
  // The field to hand the caret back to once the sheet closes, plus where in it. Kept out of
  // `sheet` so the write-back path can drop the draft state first without losing the destination.
  const restoreRef = useRef<{ target: HTMLTextAreaElement; start: number; end: number } | null>(null);

  // Focus is the only trigger: the control appears where the field is, so no page needs to know
  // this layer exists. A blur is not trusted on its own — mobile browsers emit focusout while the
  // keyboard opens and the field keeps focus — so the decision is made once the DOM has settled.
  //
  // A field that was already focused when this host mounted would never emit `focusin` for us, and
  // the surfaces that matter most do exactly that: a message editor and a note editor both
  // autoFocus, and React mounts a child before the later sibling that hosts this layer. So the
  // current active element is adopted once on mount as well as listened for afterwards.
  useEffect(() => {
    function adopt() {
      const active = document.activeElement;
      if (eligible(active)) setTarget(active);
    }
    function onFocusIn(event: FocusEvent) {
      if (eligible(event.target)) setTarget(event.target);
    }
    function onFocusOut(event: FocusEvent) {
      const next = event.relatedTarget;
      if (next instanceof Node && expanderRef.current?.contains(next)) return;
      const blurred = event.target;
      requestAnimationFrame(() => {
        const active = document.activeElement;
        setTarget((current) => {
          if (!current) return current;
          // Another surface blurred (the sheet's own input, above all): the field it belongs to
          // has not changed.
          if (blurred !== current) return current;
          // The field is still the document's active element: the focusout was the keyboard
          // moving the viewport, not the reader leaving the field.
          if (active === current) return current;
          if (active instanceof Node && expanderRef.current?.contains(active)) return current;
          return null;
        });
      });
    }
    adopt();
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    return () => {
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
    };
  }, []);

  // Typing means the reader is working inside the field, where a corner badge sits on the very
  // line being written. It steps aside then and comes back at the first pause, so the control is
  // there whenever the reader might want it and never while the caret is.
  useEffect(() => {
    if (!target) return;
    setTyping(false);
    const input = target;
    function onInput() {
      setTyping(true);
      if (typingTimer.current !== null) window.clearTimeout(typingTimer.current);
      typingTimer.current = window.setTimeout(() => {
        typingTimer.current = null;
        setTyping(false);
      }, TYPING_IDLE_MS);
    }
    input.addEventListener('input', onInput);
    return () => {
      input.removeEventListener('input', onInput);
      if (typingTimer.current !== null) {
        window.clearTimeout(typingTimer.current);
        typingTimer.current = null;
      }
    };
  }, [target]);

  // The control is fixed-positioned over the field's bottom-right corner, so it must follow the
  // field when the page, a panel or the on-screen keyboard scrolls it. Measurement is coalesced to
  // one frame; an unchanged corner keeps the previous state, so scrolling alone never re-renders.
  //
  // The visible region is the *visual* viewport: the keyboard shrinks it and iOS pans it without
  // scrolling the layout, so the test and the clamp use `offsetTop/offsetLeft` as well as height
  // and width. A corner under the keyboard is clamped to the nearest visible edge rather than
  // dropped — the control stays reachable through the resize that used to make it disappear.
  useLayoutEffect(() => {
    if (!target || !target.isConnected || sheet) {
      setAnchor(null);
      return;
    }
    let frame = 0;
    let settleUntil = 0;
    function measure() {
      frame = 0;
      const element = target;
      if (!element || !element.isConnected) {
        setAnchor(null);
        return;
      }
      const rect = element.getBoundingClientRect();

      const viewport = window.visualViewport;
      const viewTop = viewport?.offsetTop ?? 0;
      const viewLeft = viewport?.offsetLeft ?? 0;
      const viewRight = viewLeft + (viewport?.width ?? window.innerWidth);
      const viewBottom = viewTop + (viewport?.height ?? window.innerHeight);

      // A zero-sized or wholly off-screen rect is a field mid-reflow or scrolled away. Hide it,
      // but keep measuring for a moment: the keyboard's scroll and the resulting reflow arrive
      // over several frames, and one unlucky measurement used to latch the control off until the
      // field was focused again.
      if (rect.width < 1 || rect.height < 1 || rect.bottom < viewTop || rect.top > viewBottom) {
        setAnchor(null);
        if (frame === 0 && performance.now() < settleUntil) frame = requestAnimationFrame(measure);
        return;
      }

      // The control hangs above-left of the anchor point, so the point must sit at least one
      // control inside each edge. Clamping keeps it on screen when the field's own corner is
      // under the keyboard, or past the right edge of a zoomed viewport.
      const top = Math.min(Math.max(rect.bottom, viewTop + CONTROL_INSET), viewBottom - 4);
      const left = Math.min(Math.max(rect.right, viewLeft + CONTROL_INSET), viewRight - 4);
      setAnchor((current) =>
        current && Math.abs(current.top - top) < 0.5 && Math.abs(current.left - left) < 0.5
          ? current
          : { top, left },
      );
    }
    function schedule() {
      settleUntil = performance.now() + SETTLE_MS;
      if (frame === 0) frame = requestAnimationFrame(measure);
    }
    schedule();
    const observer = new ResizeObserver(schedule);
    observer.observe(target);
    document.addEventListener('scroll', schedule, true);
    window.addEventListener('resize', schedule);
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', schedule);
    viewport?.addEventListener('scroll', schedule);
    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener('scroll', schedule, true);
      window.removeEventListener('resize', schedule);
      viewport?.removeEventListener('resize', schedule);
      viewport?.removeEventListener('scroll', schedule);
    };
  }, [target, sheet]);

  // The sheet is full-bleed on a phone, but its footer must stay above an on-screen keyboard: on iOS
  // the layout viewport does not shrink, so 100dvh would hide Save behind the keyboard. The measured
  // height is only applied below the breakpoint — above it the sheet is a centred dialog whose own
  // CSS caps it (controls.css), and a fixed phone height there would ignore that cap.
  useEffect(() => {
    if (!sheet) {
      setSheetHeight(null);
      return;
    }
    const viewport = window.visualViewport;
    const fullBleed = window.matchMedia('(max-width: 768px)');
    if (!viewport) return;
    const update = () => setSheetHeight(fullBleed.matches ? viewport.height : null);
    update();
    viewport.addEventListener('resize', update);
    fullBleed.addEventListener('change', update);
    return () => {
      viewport.removeEventListener('resize', update);
      fullBleed.removeEventListener('change', update);
    };
  }, [sheet]);

  // While the sheet is up the page behind it must not scroll: a background scroll on iOS would
  // move the field the reader is about to return to.
  useEffect(() => {
    if (!sheet) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previous;
    };
  }, [sheet]);

  // Opening carries the caret across, so "expand" continues the edit at the same word.
  useEffect(() => {
    if (!sheet) return;
    const input = sheetInputRef.current;
    if (!input) return;
    input.focus();
    const end = sheet.value.length;
    input.setSelectionRange(Math.min(sheet.selection.start, end), Math.min(sheet.selection.end, end));
    // Only on open: depending on `sheet.value` would rerun this on every keystroke and fight the
    // caret, so the field's identity is the dependency on purpose.
  }, [sheet?.target]); // eslint-disable-line react-hooks/exhaustive-deps

  // Closing returns the caret to the field the sheet was opened from, at the same word, which also
  // brings the corner control back without the reader having to tap the field again.
  useEffect(() => {
    if (sheet) return;
    const restore = restoreRef.current;
    if (!restore) return;
    restoreRef.current = null;
    const { target } = restore;
    if (!target.isConnected) return;
    target.focus({ preventScroll: true });
    const end = target.value.length;
    target.setSelectionRange(Math.min(restore.start, end), Math.min(restore.end, end));
  }, [sheet]);

  function open() {
    if (!target || !target.isConnected) return;
    const value = target.value;
    setSheet({
      target,
      title: shortTitle(target),
      value,
      readOnly: target.readOnly,
      fontFamily: window.getComputedStyle(target).fontFamily,
      selection: {
        start: target.selectionStart ?? value.length,
        end: target.selectionEnd ?? value.length,
      },
    });
  }

  function cancel() {
    const current = sheet;
    if (current) {
      const input = sheetInputRef.current;
      restoreRef.current = {
        target: current.target,
        start: input?.selectionStart ?? current.selection.start,
        end: input?.selectionEnd ?? current.selection.start,
      };
    }
    setSheet(null);
  }

  function commit() {
    const current = sheet;
    if (!current) return;
    const input = sheetInputRef.current;
    const value = input?.value ?? current.value;
    const start = input?.selectionStart ?? value.length;
    const end = input?.selectionEnd ?? start;
    restoreRef.current = { target: current.target, start, end };
    setSheet(null);
    if (current.readOnly || !current.target.isConnected) return;
    if (current.target.value !== value && NATIVE_VALUE_SETTER) {
      NATIVE_VALUE_SETTER.call(current.target, value);
      current.target.dispatchEvent(new Event('input', { bubbles: true }));
    }
  }

  function handleSheetKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.stopPropagation();
      cancel();
      return;
    }
    if (event.key !== 'Tab') return;
    // The sheet is not a native dialog, so focus containment is explicit: Tab cycles the textarea
    // and the footer buttons, never the page behind the scrim.
    const controls = event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled), textarea');
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  }

  // A field inside a native dialog lives in the browser's top layer, above every z-index the
  // document can set. Both the control and the sheet have to be portaled into that same dialog or
  // they would be painted underneath the very surface the user is editing.
  const anchorRoot = target?.closest('dialog') ?? document.body;
  const sheetRoot = sheet?.target.closest('dialog') ?? document.body;

  return (
    <>
      {anchor &&
        !sheet &&
        target &&
        createPortal(
          <button
            ref={expanderRef}
            type="button"
            className={typing ? 'ui-textarea-expander is-quiet' : 'ui-textarea-expander'}
            style={{ top: anchor.top, left: anchor.left }}
            aria-label={`Expand ${shortTitle(target)} to full screen`}
            aria-hidden={typing || undefined}
            tabIndex={typing ? -1 : undefined}
            title="Expand"
            onPointerDown={(event) => event.preventDefault()}
            onClick={open}
          >
            <Icon name="expand" size={0.9} />
          </button>,
          anchorRoot,
        )}
      {sheet &&
        createPortal(
          <div
            className="ui-textarea-sheet-overlay"
            onMouseDown={(event) => {
              if (event.target === event.currentTarget) cancel();
            }}
          >
            <div
              className="ui-textarea-sheet"
              role="dialog"
              aria-modal="true"
              aria-label={`${sheet.title} editor`}
              // The measured visual-viewport height goes on the sheet itself, not its body: the body
              // then fills it with `flex: 1`, so header, text and footer all stay above the keyboard.
              style={sheetHeight === null ? undefined : { height: sheetHeight }}
              onKeyDown={handleSheetKey}
            >
              <div className="ui-textarea-sheet-body">
                <header className="ui-textarea-sheet-bar">
                  <strong>{sheet.title}</strong>
                  <span className="ui-textarea-sheet-count">
                    {sheet.value.length} chars{sheet.readOnly ? ' · Read only' : ''}
                  </span>
                </header>
                <textarea
                  ref={sheetInputRef}
                  data-no-textarea-sheet
                  className="ui-textarea-sheet-input"
                  aria-label={sheet.title}
                  value={sheet.value}
                  readOnly={sheet.readOnly}
                  style={{ fontFamily: sheet.fontFamily }}
                  maxLength={sheet.target.maxLength >= 0 ? sheet.target.maxLength : undefined}
                  spellCheck={sheet.target.spellcheck}
                  autoCapitalize={sheet.target.getAttribute('autocapitalize') ?? undefined}
                  autoCorrect={sheet.target.getAttribute('autocorrect') ?? undefined}
                  onChange={(event) =>
                    setSheet((current) => (current ? { ...current, value: event.target.value } : current))
                  }
                />
                <footer className="ui-textarea-sheet-footer">
                  {sheet.readOnly ? (
                    <Button type="button" variant="primary" onClick={cancel}>
                      Done
                    </Button>
                  ) : (
                    <>
                      <Button type="button" variant="quiet" onClick={cancel}>
                        Cancel
                      </Button>
                      <Button type="button" variant="primary" onClick={commit}>
                        Save
                      </Button>
                    </>
                  )}
                </footer>
              </div>
            </div>
          </div>,
          sheetRoot,
        )}
    </>
  );
}
