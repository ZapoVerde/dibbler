/**
 * @file frontend/src/components/settings/workspace/WorkspaceNotificationsSection.tsx
 * @stamp 2026-11-10
 * @architectural-role Pure Presentation — the Notifications fieldset of the Deployment settings tab
 * @description
 * Draws the ntfy server URL, the deployment enable/kill-switch checkbox, the Save button disabled
 * until either draft differs from the saved values, and the status line. The panel owns the saved
 * values and performs the save; this file only forwards edits and clicks. It performs no IO and
 * holds no state.
 *
 * @api-declaration
 *   WorkspaceNotificationsSection — props: selectedNtfyServerUrl, setSelectedNtfyServerUrl,
 *   selectedNotificationsEnabled, setSelectedNotificationsEnabled, saveNotificationSettings,
 *   ntfyServerUrl, notificationsEnabled, notificationSettingsStatus. Renders the fieldset.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import { Button } from '../../../ui';

interface WorkspaceNotificationsSectionProps {
  selectedNtfyServerUrl: string;
  setSelectedNtfyServerUrl: (url: string) => void;
  selectedNotificationsEnabled: boolean;
  setSelectedNotificationsEnabled: (enabled: boolean) => void;
  saveNotificationSettings: () => void;
  ntfyServerUrl: string;
  notificationsEnabled: boolean;
  notificationSettingsStatus: string;
}

export function WorkspaceNotificationsSection({
  selectedNtfyServerUrl,
  setSelectedNtfyServerUrl,
  selectedNotificationsEnabled,
  setSelectedNotificationsEnabled,
  saveNotificationSettings,
  ntfyServerUrl,
  notificationsEnabled,
  notificationSettingsStatus,
}: WorkspaceNotificationsSectionProps) {
  return (
    <fieldset>
      <legend>Notifications</legend>
      <label>
        Ntfy server URL
        <br />
        <input
          value={selectedNtfyServerUrl}
          onChange={(e) => setSelectedNtfyServerUrl(e.target.value)}
          placeholder="e.g. http://ntfy:80 — the internal address, not the public phone-facing hostname"
        />
      </label>
      <br />
      <label>
        <input
          type="checkbox"
          checked={selectedNotificationsEnabled}
          onChange={(e) => setSelectedNotificationsEnabled(e.target.checked)}
        />
        {' '}Enable send_push_notification (deployment kill switch)
      </label>
      <br />
      <Button
        onClick={saveNotificationSettings}
        disabled={selectedNtfyServerUrl === ntfyServerUrl && selectedNotificationsEnabled === notificationsEnabled}
      >
        Save
      </Button>
      <div className="status">{notificationSettingsStatus}</div>
    </fieldset>
  );
}
