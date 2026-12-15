/**
 * @file frontend/src/components/BackupWarningModal.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the once-per-session offsite-backup warning
 * @description
 * The one-time notice shown when GET /v1/whoami reports `backupConfigured: false`: the `backup`
 * sidecar in docker-compose.yml is running without real R2 credentials, so nothing is actually
 * landing offsite (docs/spec.md §6.6). It is a reminder, not a blocker — dismissing does not fix
 * anything, it just stops the nagging until the next browser session, because the underlying fix
 * happens outside this app entirely (backup/README.md).
 *
 * The component stores nothing itself. The once-per-session dismissal flag lives in sessionStorage
 * and is read and written by App.tsx, which already owns the session-scoped decision; this file
 * only renders the modal and reports the click through `onDismiss`. It deliberately does not check
 * the backup configuration, fetch whoami, or persist anything: those would make it an IO Wrapper or
 * a Stateful Owner, and the shape that is left — props in, elements out — is the whole point.
 *
 * @api-declaration
 *   BackupWarningModal — default export; renders the warning Modal from props and calls
 *     `onDismiss` when the "Got it" button is pressed. Holds no state of its own.
 *   BackupWarningModalProps — the props interface (module-local): `onDismiss: () => void`, the
 *     caller's callback that closes the modal and records the session dismissal.
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out; stores nothing itself — the session flag belongs to App.tsx)
 *     state_ownership: []
 *     external_io:     []
 */
import { Button, Modal } from '../ui';
import './BackupWarningModal.css';

interface BackupWarningModalProps {
  onDismiss: () => void;
}

/** Shown once per browser session (App.tsx tracks dismissal in sessionStorage) when GET
 *  /v1/whoami reports backupConfigured: false — docker-compose.yml's `backup` sidecar is running
 *  without real R2 credentials, so nothing is actually landing offsite (docs/spec.md §6.6). A
 *  reminder, not a blocker: dismissing doesn't fix anything, it just stops nagging until the next
 *  session, since the underlying fix (backup/README.md) happens outside this app entirely. */
export default function BackupWarningModal({ onDismiss }: BackupWarningModalProps) {
  return (
    <Modal className="backup-warning-modal">
      <h2>Offsite backup isn't configured</h2>
      <p>
        The backup service is deployed but has no real storage credentials yet, so nothing is
        currently landing offsite. See <code>backup/README.md</code> for setup.
      </p>
      <Button variant="primary" onClick={onDismiss}>
        Got it
      </Button>
    </Modal>
  );
}
