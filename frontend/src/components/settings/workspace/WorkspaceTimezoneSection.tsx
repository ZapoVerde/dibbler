/**
 * @file frontend/src/components/settings/workspace/WorkspaceTimezoneSection.tsx
 * @stamp 2026-11-10
 * @architectural-role Pure Presentation — the Timezone fieldset of the Deployment settings tab
 * @description
 * Draws the deployment timezone control: the device's current zone, a dropdown of every zone the
 * browser knows (each labelled with its UTC offset and whether it is the saved or device zone), a
 * freeform fallback when the browser cannot enumerate zones, and the Save button with its status
 * line. Which values are drafts and what Save does belong to the panel; every change is forwarded
 * through the setters it supplies. It performs no IO and holds no state.
 *
 * @api-declaration
 *   WorkspaceTimezoneSection — props: deviceTimezone, timezoneOptions, selectedTimezone,
 *   setSelectedTimezone, timezone, saveTimezone, timezoneStatus. Renders the fieldset.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import { Button, Select } from '../../../ui';
import { formatUtcOffset } from '../timezone';

interface WorkspaceTimezoneSectionProps {
  deviceTimezone: string;
  timezoneOptions: string[];
  selectedTimezone: string;
  setSelectedTimezone: (timezone: string) => void;
  timezone: string;
  saveTimezone: () => void;
  timezoneStatus: string;
}

export function WorkspaceTimezoneSection({
  deviceTimezone,
  timezoneOptions,
  selectedTimezone,
  setSelectedTimezone,
  timezone,
  saveTimezone,
  timezoneStatus,
}: WorkspaceTimezoneSectionProps) {
  return (
    <fieldset>
      <legend>Timezone</legend>
      {deviceTimezone && (
        <div className="status">
          Your device is currently on <strong>{deviceTimezone}</strong> ({formatUtcOffset(deviceTimezone)})
        </div>
      )}
      {timezoneOptions.length > 0 ? (
        <Select value={selectedTimezone} onChange={(e) => setSelectedTimezone(e.target.value)}>
          {[...new Set([selectedTimezone, ...timezoneOptions])].filter(Boolean).map((tz) => (
            <option key={tz} value={tz}>
              {tz} ({formatUtcOffset(tz)})
              {tz === timezone ? ' (current)' : ''}
              {tz === deviceTimezone ? ' (your device)' : ''}
            </option>
          ))}
        </Select>
      ) : (
        <input
          value={selectedTimezone}
          onChange={(e) => setSelectedTimezone(e.target.value)}
          placeholder="e.g. America/New_York"
        />
      )}
      <br />
      <Button onClick={saveTimezone} disabled={!selectedTimezone || selectedTimezone === timezone}>
        Save
      </Button>
      <div className="status">{timezoneStatus}</div>
    </fieldset>
  );
}
