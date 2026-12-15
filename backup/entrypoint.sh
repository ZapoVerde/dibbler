#!/bin/bash
# Writes the cron schedule from DIBBLER_BACKUP_CRON_SCHEDULE and hands off to crond in the
# foreground (container's PID 1) — no immediate run on start, so a redeploy doesn't fire an
# extra unscheduled backup. Trigger one on demand with: docker exec dibbler-backup /backup.sh
set -euo pipefail

if [ "${DIBBLER_BACKUP_CONFIGURED:-false}" != "true" ]; then
  echo "backup: DIBBLER_BACKUP_CONFIGURED is not 'true' — no real R2 credentials yet, so this"
  echo "backup: container is idling instead of running backup.sh on a schedule against fake/"
  echo "backup: missing ones. Fill in the DIBBLER_BACKUP_* vars in .env (see .env.example),"
  echo "backup: set DIBBLER_BACKUP_CONFIGURED=true, and redeploy this service to start real"
  echo "backup: backups. See backup/README.md."
  exec sleep infinity
fi

echo "${DIBBLER_BACKUP_CRON_SCHEDULE} /backup.sh >> /proc/1/fd/1 2>&1" > /etc/crontabs/root
echo "backup: cron schedule '${DIBBLER_BACKUP_CRON_SCHEDULE}', starting crond + checkpoint worker"
# crond runs the nightly bundle in the background; the checkpoint worker (Block D) is the
# foreground process, so if it dies the container restarts (restart: unless-stopped) rather than
# silently leaving agent mutations without a checkpoint producer.
crond -b -l 2
exec /checkpoint-worker.sh
