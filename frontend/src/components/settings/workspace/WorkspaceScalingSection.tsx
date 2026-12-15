/**
 * @file frontend/src/components/settings/workspace/WorkspaceScalingSection.tsx
 * @stamp 2026-11-10
 * @architectural-role Pure Presentation — the Recipe scaling fieldset of the Deployment settings tab
 * @description
 * Draws the default-servings control: a numeric input whose blank value means "use each recipe as
 * written", the Save button disabled until the draft differs from the saved value, and the status
 * line. The saved value and the draft both come from the panel. It performs no IO and holds no
 * state.
 *
 * @api-declaration
 *   WorkspaceScalingSection — props: selectedDefaultServings, setSelectedDefaultServings,
 *   saveDefaultServings, defaultServings, defaultServingsStatus. Renders the fieldset.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import { Button } from '../../../ui';

interface WorkspaceScalingSectionProps {
  selectedDefaultServings: string;
  setSelectedDefaultServings: (servings: string) => void;
  saveDefaultServings: () => void;
  defaultServings: number | null;
  defaultServingsStatus: string;
}

export function WorkspaceScalingSection({
  selectedDefaultServings,
  setSelectedDefaultServings,
  saveDefaultServings,
  defaultServings,
  defaultServingsStatus,
}: WorkspaceScalingSectionProps) {
  return (
    <fieldset>
      <legend>Recipe scaling</legend>
      <label>
        Default scale (servings)
        <br />
        <input
          type="number"
          min="1"
          value={selectedDefaultServings}
          onChange={(e) => setSelectedDefaultServings(e.target.value)}
          placeholder="e.g. 6 — leave blank to use each recipe as written"
        />
      </label>
      <br />
      <Button
        onClick={saveDefaultServings}
        disabled={!selectedDefaultServings || Number(selectedDefaultServings) === defaultServings}
      >
        Save
      </Button>
      <div className="status">{defaultServingsStatus}</div>
    </fieldset>
  );
}
