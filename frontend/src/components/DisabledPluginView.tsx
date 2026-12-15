/**
 * @file frontend/src/components/DisabledPluginView.tsx
 * @stamp 2026-11-11
 * @architectural-role Pure Presentation — the honest placeholder for a tab whose add-on is off
 * @description
 * Tabs persist in localStorage by view type, so a School or Books tab survives the package being
 * turned off in Settings. Before this, that tab rendered `null`: an empty white pane with a title,
 * which reads as a broken app rather than as a setting someone changed.
 *
 * Two facts make this the right shape rather than a tab-closing behaviour:
 *
 *   - **The app cannot close the tab on your behalf.** Enablement is deployment-wide and the client
 *     learns it from `GET /v1/plugins`; a member who did not make the change would watch their tab
 *     disappear with no explanation, and re-enabling would not bring it back.
 *   - **It is not an error.** Nothing failed. A checkbox is off, and the message says where it is.
 *
 * Enablement applies as a new runtime generation, with no restart to wait for. A tab that already
 * holds this placeholder keeps it until the catalogue is re-read (focus, or the save event), which
 * is why the copy points at the next request rather than at a process coming back.
 *
 * @api-declaration
 * DisabledPluginView — props: `name` (the package's display name), optional `detail` (a sentence
 *   saying what was turned off, when the destination is composed of several packages)
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */

import { EmptyState, SectionLabel } from '../ui';
import './DisabledPluginView.css';

interface DisabledPluginViewProps {
  name: string;
  /** Extra context for a destination several packages contribute to. Omitted for a single owner:
   *  the generic sentence already says everything true about one package. */
  detail?: string;
}

export default function DisabledPluginView({ name, detail }: DisabledPluginViewProps) {
  return (
    <div className="disabled-plugin-view">
      <EmptyState>
        <SectionLabel>{name} is turned off</SectionLabel>
        <p>
          {detail ??
            'This is an add-on, and it is currently disabled for the deployment.'}{' '}
          An admin can turn it back on in Settings → Workspace → Plugins; it applies without a restart,
          on the next request.
        </p>
        <p className="disabled-plugin-view-hint">
          Nothing here was deleted — the saved data is still there.
        </p>
      </EmptyState>
    </div>
  );
}
