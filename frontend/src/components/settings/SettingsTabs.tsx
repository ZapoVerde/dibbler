/**
 * @file frontend/src/components/settings/SettingsTabs.tsx
 * @stamp 2026-11-07
 * @architectural-role Pure Presentation — the tab strip and panels inside the Settings page
 * @description
 * Settings is one app tab whose in-page tabs depend on who is looking: every member gets "My
 * settings", and the deployment tabs are added only when they may administer (or have chosen the
 * static admin-key door). Selection is controlled by SettingsView; panels stay mounted while
 * hidden so switching tabs never discards a half-filled form. Keyboard follows the ARIA tabs
 * pattern (one tab stop, arrow keys/Home/End move selection), the same shape as the email category
 * strip.
 *
 * Users sits second among the deployment tabs because it is the only one that changes who can use
 * the deployment at all — everything after it configures the deployment for the people already here.
 *
 * @api-declaration SettingsSection — me | settings | users | connections | memory | integrations.
 *   settingsSections(showHousehold) — the visible tab list for this viewer.
 *   SettingsTabs — props: active, sections, onSelect.
 *   SettingsTabPanel — props: id, active, children.
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out; moves DOM focus only)
 *     state_ownership: []
 *     external_io:     [DOM]
 */
import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import './SettingsTabs.css';

export type SettingsSection = 'me' | 'settings' | 'users' | 'connections' | 'memory' | 'integrations' | 'plugins';

const ME_SECTION: { id: SettingsSection; label: string } = { id: 'me', label: 'My settings' };

const HOUSEHOLD_SECTIONS: { id: SettingsSection; label: string }[] = [
  // "Workspace", not "Household": the unit is a deployment with several members, and what these
  // settings govern is the deployment rather than a family. A classroom and a work team configure
  // exactly the same things here.
  { id: 'settings', label: 'Workspace' },
  { id: 'users', label: 'Users' },
  { id: 'connections', label: 'Connections' },
  { id: 'memory', label: 'Chat Memory' },
  { id: 'integrations', label: 'Integrations' },
  // Plugins sits last: it is the only tab that changes what the other tabs can do, so it reads as
  // a configuration of the deployment rather than one more domain page.
  { id: 'plugins', label: 'Plugins' },
];

/** My settings is always visible; the deployment tabs are added only for a viewer who may use
 *  them, so a regular member never lands on an unlock form they cannot satisfy. */
export function settingsSections(showHousehold: boolean): { id: SettingsSection; label: string }[] {
  return showHousehold ? [ME_SECTION, ...HOUSEHOLD_SECTIONS] : [ME_SECTION];
}

interface SettingsTabsProps {
  active: SettingsSection;
  sections: { id: SettingsSection; label: string }[];
  onSelect: (section: SettingsSection) => void;
}

export function SettingsTabs({ active, sections, onSelect }: SettingsTabsProps) {
  const buttons = useRef(new Map<SettingsSection, HTMLButtonElement | null>());

  function move(to: number) {
    const next = sections[(to + sections.length) % sections.length]!;
    onSelect(next.id);
    buttons.current.get(next.id)?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      move(index + 1);
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault();
      move(index - 1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      move(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      move(sections.length - 1);
    }
  }

  return (
    <div className="settings-tabs" role="tablist" aria-label="Settings sections">
      {sections.map((section, index) => {
        const selected = section.id === active;
        return (
          <button
            key={section.id}
            ref={(element) => {
              buttons.current.set(section.id, element);
            }}
            type="button"
            role="tab"
            id={`settings-tab-${section.id}`}
            aria-selected={selected}
            aria-controls={`settings-panel-${section.id}`}
            tabIndex={selected ? 0 : -1}
            className={`settings-tabs__tab${selected ? ' is-active' : ''}`}
            onClick={() => onSelect(section.id)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {section.label}
          </button>
        );
      })}
    </div>
  );
}

interface SettingsTabPanelProps {
  id: SettingsSection;
  active: SettingsSection;
  children: ReactNode;
}

export function SettingsTabPanel({ id, active, children }: SettingsTabPanelProps) {
  return (
    <section
      role="tabpanel"
      id={`settings-panel-${id}`}
      aria-labelledby={`settings-tab-${id}`}
      className="settings-tab-panel"
      hidden={active !== id}
    >
      {children}
    </section>
  );
}
