/**
 * @file frontend/src/components/AppMenu.tsx
 * @stamp 2026-11-05
 * @architectural-role Stateful Owner — the grouped app menu surface and its expansion/keyboard state
 * @description
 * The one door to every specialist view, opened from the tab strip's brand mark. It has two shapes,
 * one DOM tree and one state model:
 *
 *   - phone (<= 768px): a sheet that expands down from under the tab bar, full width, over a dimmed
 *     backdrop. Every group is a collapsible section — tap the heading to reveal its destinations in
 *     place; several may be open at once. Rows are thumb-sized. The sheet starts collapsed to the
 *     active view's group, because a phone cannot show fourteen destinations at once.
 *   - desktop (> 768px): the same grouped menu floating *over* the content as a dropdown anchored to
 *     the trigger. Every group starts open, so the whole map is visible at once; the headings become
 *     dividers you can still collapse.
 *
 * Grouping is by icon family (see `lib/viewRegistry.ts`): the group row carries the family glyph, and
 * every destination inside it belongs to that family. The active view's group is always among the
 * open ones, so "where am I" is answered without a second click.
 *
 * Keyboard: TabStrip's trigger opens the menu, then ArrowDown/ArrowUp move through the visible
 * controls, ArrowRight/ArrowLeft expand/collapse the group holding focus, Home/End jump, Escape
 * closes and returns focus to the trigger, Tab leaves and closes. The surface is a labelled `<nav>`
 * rather than `role="menu"`: this is a list of links with disclosures, and the ARIA menu pattern
 * would promise submenu behaviour it does not have.
 *
 * @api-declaration
 *   AppMenu — props: activeType?, onSelect(type), onClose(), triggerRef.
 *   `onSelect` fires before `onClose`; the caller decides whether that means "summon a tab".
 *
 * @contract
 *   assertions:
 *     purity:          impure (open-group state, DOM focus and listeners)
 *     state_ownership: [which groups are expanded]
 *     external_io:     [document mousedown/keydown listeners, window.matchMedia]
 */
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import type { SummonableType, TabInstance } from '../hooks/useTabs';
import { groupFor, menuGroups, type PluginMenuItem } from '../lib/viewRegistry';
import { useWideMenuLayout } from '../hooks/useWideMenuLayout';
import { Icon } from '../ui';
import './AppMenu.css';

interface AppMenuProps {
  /** The active tab's type, so its group opens and its row is marked. */
  activeType?: TabInstance['type'];
  onSelect: (type: SummonableType) => void;
  onClose: () => void;
  /** The menu returns focus here on close, and treats a click on it as "already handled". */
  triggerRef: RefObject<HTMLButtonElement | null>;
  /** Enabled add-ons that contribute a view. Defaults to none, so a caller without the catalogue
   *  renders the platform half rather than waiting. */
  plugins: readonly PluginMenuItem[];
}

export default function AppMenu({ activeType, onSelect, onClose, triggerRef, plugins }: AppMenuProps) {
  const wide = useWideMenuLayout();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const headerRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const groups = menuGroups(plugins);
  const activeGroup = groupFor(activeType, plugins);
  // Phone only — desktop renders every group open, so its headings are not controls and this set is
  // unused there. The sheet starts with the active view's group open (or the first group when
  // nothing is active), because five collapsed rows hide the whole menu behind one more tap.
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    if (activeGroup) return new Set([activeGroup.key]);
    return groups[0] ? new Set([groups[0].key]) : new Set();
  });

  // Focus starts on the active group's heading when there is one, else the first group's heading
  // (phone), or the surface itself on desktop where the headings are not controls: a menu opened
  // from the keyboard should be immediately usable, and the first move is usually a destination.
  useEffect(() => {
    const first = wide ? null : activeGroup ? headerRefs.current[activeGroup.key] : headerRefs.current[groups[0]?.key];
    (first ?? surfaceRef.current)?.focus();
    // Only on mount — re-focusing on every expansion would fight the arrow keys.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Outside click closes. A click on the trigger is the trigger's own business (it toggles), so it is
  // ignored here rather than closing and immediately reopening.
  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (surfaceRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      onClose();
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => document.removeEventListener('mousedown', onPointerDown);
  }, [onClose, triggerRef]);

  // Escape closes from anywhere (including after focus has moved into a row); Tab leaves, because a
  // dropdown is not a modal and should not trap the keyboard.
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        triggerRef.current?.focus();
      } else if (event.key === 'Tab') {
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onClose, triggerRef]);

  function toggleGroup(key: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  // Collapsed groups stay in the DOM (`hidden`), so the reachable set is "controls not inside a
  // hidden region". `offsetParent` would also drop anything inside a fixed-positioned surface in
  // some engines, which is exactly what the phone sheet is.
  function visibleControls(): HTMLElement[] {
    const surface = surfaceRef.current;
    if (!surface) return [];
    return Array.from(surface.querySelectorAll<HTMLElement>('button:not([disabled])')).filter(
      (node) => !node.closest('[hidden]'),
    );
  }

  function moveFocus(delta: 1 | -1 | 'first' | 'last') {
    const controls = visibleControls();
    if (controls.length === 0) return;
    const index = controls.indexOf(document.activeElement as HTMLElement);
    // Focus can be on the surface itself (the box is tabIndex -1 so arrows work before a row is
    // reached): treat that as "before the first row", so Down goes to the first and Up to the last.
    if (index === -1) {
      (delta === -1 || delta === 'last' ? controls[controls.length - 1] : controls[0])?.focus();
      return;
    }
    const next =
      delta === 'first'
        ? 0
        : delta === 'last'
          ? controls.length - 1
          : (index + delta + controls.length) % controls.length;
    controls[next]?.focus();
  }

  function onSurfaceKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveFocus(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveFocus(-1);
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      moveFocus('first');
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      moveFocus('last');
      return;
    }
    // Expand/collapse the group whose header holds focus.
    const header = (event.target as HTMLElement).closest<HTMLElement>('[data-group-key]');
    const key = header?.dataset.groupKey;
    if (!key) return;
    if (event.key === 'ArrowRight' && !expanded.has(key)) {
      event.preventDefault();
      toggleGroup(key);
    } else if (event.key === 'ArrowLeft' && expanded.has(key)) {
      event.preventDefault();
      toggleGroup(key);
    }
  }

  function choose(type: SummonableType) {
    onSelect(type);
    onClose();
  }

  return (
    <>
      {/* The backdrop is presentation only: the outside-click handler above already closes on a
          mousedown anywhere outside the surface, so wiring a second close here would double-fire. */}
      {!wide && <div className="app-menu-backdrop" aria-hidden="true" />}
      <div
        id="app-menu"
        ref={surfaceRef}
        className={`app-menu${wide ? ' app-menu--over' : ' app-menu--sheet'}`}
        tabIndex={-1}
        onKeyDown={onSurfaceKeyDown}
      >
        <nav className="app-menu-nav" aria-label="Specialist views">
          {groups.map((group) => {
            // Phone: the heading discloses its group (a real button, aria-expanded). Desktop: the
            // whole map is already open, so the heading is a static section label — making it a
            // collapse toggle there would be a control whose only job is to hide what you opened
            // the menu to see.
            const isOpen = wide || expanded.has(group.key);
            const regionId = `app-menu-region-${group.key}`;
            const headerId = `app-menu-group-${group.key}`;
            const containsActive = group.key === activeGroup?.key;
            const headingContent = (
              <>
                <span className="app-menu-group-icon">
                  <Icon name={group.icon} />
                </span>
                <span className="app-menu-group-label">{group.heading}</span>
                {containsActive && (
                  <span className="app-menu-group-current">
                    here<span className="app-menu-sr-only"> — contains the current view</span>
                  </span>
                )}
                {!wide && (
                  <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={0.8} className="app-menu-chevron" />
                )}
              </>
            );
            return (
              <section className="app-menu-group" key={group.key}>
                {wide ? (
                  <h3 id={headerId} className={`app-menu-group-header${containsActive ? ' is-current' : ''}`}>
                    {headingContent}
                  </h3>
                ) : (
                  <button
                    id={headerId}
                    ref={(node) => {
                      headerRefs.current[group.key] = node;
                    }}
                    type="button"
                    data-group-key={group.key}
                    className={`app-menu-group-header${containsActive ? ' is-current' : ''}`}
                    aria-expanded={isOpen}
                    aria-controls={regionId}
                    onClick={() => toggleGroup(group.key)}
                  >
                    {headingContent}
                  </button>
                )}
                <div id={regionId} role="group" aria-labelledby={headerId} className="app-menu-items" hidden={!isOpen}>
                  {group.items.map((item) => {
                    const current = item.type === activeType;
                    return (
                      <button
                        key={item.type}
                        type="button"
                        className={`app-menu-item${current ? ' is-current' : ''}`}
                        aria-current={current ? 'page' : undefined}
                        onClick={() => choose(item.type)}
                      >
                        <span className="app-menu-item-icon">
                          <Icon name={item.icon} size={1} />
                        </span>
                        <span className="app-menu-item-label">{item.label}</span>
                        {current && <span className="app-menu-item-current">open</span>}
                      </button>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </nav>
      </div>
    </>
  );
}
