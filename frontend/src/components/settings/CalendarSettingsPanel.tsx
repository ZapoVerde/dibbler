/**
 * @file frontend/src/components/settings/CalendarSettingsPanel.tsx
 * @stamp 2026-10-28
 * @architectural-role Pure Presentation — the Calendar integration fieldset
 * @description
 * Presentational only: the owning user id and work-calendar masking flag, with a save action the
 * Integrations view wires to the live calendar-settings endpoint.
 *
 * @api-declaration CalendarSettingsPanel — props: draft, saved, status, onChange, onSave.
 * @contract
 *   assertions:
 *     purity:          pure (renders from props only)
 *     state_ownership: []
 *     external_io:     []
 */
import { Button } from '../../ui';
import type { CalendarDraft } from './integrationDrafts';

interface CalendarSettingsPanelProps {
  draft: CalendarDraft;
  saved: CalendarDraft;
  status: string;
  onChange: (patch: Partial<CalendarDraft>) => void;
  onSave: () => void;
}

export default function CalendarSettingsPanel({ draft, saved, status, onChange, onSave }: CalendarSettingsPanelProps) {
  return (
    <fieldset>
      <legend>Calendar</legend>
      <label>
        Owning user id
        <br />
        <input
          value={draft.ownerUserId}
          onChange={(e) => onChange({ ownerUserId: e.target.value })}
          placeholder="the Dibbler user Cozi/Outlook feed rows are attributed to"
        />
      </label>
      <br />
      <label>
        <input
          type="checkbox"
          checked={draft.maskWorkCalendar}
          onChange={(e) => onChange({ maskWorkCalendar: e.target.checked })}
        />
        {' '}Mask Outlook event titles/descriptions/locations
      </label>
      <br />
      <Button
        onClick={onSave}
        disabled={
          !draft.ownerUserId ||
          (draft.ownerUserId === saved.ownerUserId && draft.maskWorkCalendar === saved.maskWorkCalendar)
        }
      >
        Save &amp; Restart
      </Button>
      <div className="status">{status}</div>
    </fieldset>
  );
}
