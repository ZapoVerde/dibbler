/**
 * @file frontend/src/components/settings/workspace/WorkspacePrivateSectionsSection.tsx
 * @stamp 2026-11-17
 * @architectural-role Pure Presentation — the Private sections fieldset of the Deployment settings tab
 * @description
 * Draws the Urge/Quotes privacy password control: the explanation of what the password gates, the
 * password and re-lock-timeout inputs, the Save button disabled until either draft differs from the
 * saved values, and the status line. The panel owns the read-back and the save; this file only
 * forwards edits and clicks. It performs no IO and holds no state.
 *
 * @api-declaration
 *   WorkspacePrivateSectionsSection — props: privateSectionsPassword,
 *   setPrivateSectionsPassword, privateSectionsIdleMinutes, setPrivateSectionsIdleMinutes,
 *   savePrivateSectionsSettings, savedPrivateSectionsPassword, savedPrivateSectionsIdleMinutes,
 *   privateSectionsStatus. Renders the fieldset.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import { MAX_PRIVATE_SECTIONS_IDLE_MINUTES, normalizePrivateSectionsIdleMinutes } from '../../../lib/privateSectionsLock';
import { Button } from '../../../ui';

interface WorkspacePrivateSectionsSectionProps {
  privateSectionsPassword: string;
  setPrivateSectionsPassword: (password: string) => void;
  privateSectionsIdleMinutes: number;
  setPrivateSectionsIdleMinutes: (minutes: number) => void;
  savePrivateSectionsSettings: () => void;
  savedPrivateSectionsPassword: string;
  savedPrivateSectionsIdleMinutes: number;
  privateSectionsStatus: string;
}

export function WorkspacePrivateSectionsSection({
  privateSectionsPassword,
  setPrivateSectionsPassword,
  privateSectionsIdleMinutes,
  setPrivateSectionsIdleMinutes,
  savePrivateSectionsSettings,
  savedPrivateSectionsPassword,
  savedPrivateSectionsIdleMinutes,
  privateSectionsStatus,
}: WorkspacePrivateSectionsSectionProps) {
  const unchanged =
    privateSectionsPassword === savedPrivateSectionsPassword &&
    privateSectionsIdleMinutes === savedPrivateSectionsIdleMinutes;

  return (
    <fieldset>
      <legend>Private sections (Urge and Quotes)</legend>
      <p className="status">
        Urge and Quotes are only offered to a member granted them on the Users tab, on a phone as
        well as a desktop. Set a password here and that member has to enter it before either
        section opens, on either screen. It locks again after the inactivity timeout below; 0 never
        re-locks. Leave the password blank for no prompt at all.
      </p>
      <label>
        Password
        <br />
        <input
          type="text"
          value={privateSectionsPassword}
          onChange={(e) => setPrivateSectionsPassword(e.target.value)}
          placeholder="(no password — leave blank to disable the prompt)"
        />
      </label>
      <br />
      <label>
        Re-lock after{' '}
        <input
          type="number"
          min={0}
          max={MAX_PRIVATE_SECTIONS_IDLE_MINUTES}
          step={1}
          inputMode="numeric"
          value={privateSectionsIdleMinutes}
          onChange={(e) =>
            setPrivateSectionsIdleMinutes(normalizePrivateSectionsIdleMinutes(e.target.value))
          }
        />{' '}
        minutes of inactivity
      </label>
      <br />
      <Button onClick={savePrivateSectionsSettings} disabled={unchanged}>
        Save
      </Button>
      <div className="status">{privateSectionsStatus}</div>
    </fieldset>
  );
}
