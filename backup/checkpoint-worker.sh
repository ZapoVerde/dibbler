#!/bin/bash
# Block D of docs/agent-sql.md: the operation-linked checkpoint worker. Claims 'requested' rows
# from recovery_checkpoints, produces ONE encrypted full-database pg_dump per agent mutation,
# verifies it, marks it 'ready', and enforces the recovery storage budget. It runs in this backup
# sidecar because that is the only container with pg_dump, age and superuser credentials — the
# orchestrator has none of them by design.
#
# The row's `status` is the whole protocol (docs/agent-sql.md D.3); see that section for the state
# machine and crash behaviour. A mutation in run_sql only proceeds once its checkpoint is 'ready'.
#
#   docker exec dibbler-backup /checkpoint-worker.sh          # the loop
#   docker exec dibbler-backup /checkpoint-worker.sh --once   # one iteration (tests)
set -uo pipefail

export PGHOST="${DIBBLER_PG_HOST:-postgres}"
export PGPORT="${DIBBLER_PG_PORT:-5432}"
export PGUSER="${DIBBLER_PG_SUPERUSER:-dibbler_admin}"
export PGPASSWORD="${DIBBLER_PG_SUPERUSER_PASSWORD:?DIBBLER_PG_SUPERUSER_PASSWORD is required}"
export PGDATABASE="${DIBBLER_PG_DATABASE:-dibbler}"

RECOVERY_DIR="${DIBBLER_RECOVERY_DIR:-/recovery}"
PUBKEY="${DIBBLER_BACKUP_AGE_PUBLIC_KEY:?DIBBLER_BACKUP_AGE_PUBLIC_KEY is required}"
BUDGET="${DIBBLER_RECOVERY_BUDGET_BYTES:-2147483648}"
MAX_COUNT="${DIBBLER_RECOVERY_MAX_COUNT:-100}"
GC_HIGH="${DIBBLER_RECOVERY_GC_HIGH:-0.80}"
GC_LOW="${DIBBLER_RECOVERY_GC_LOW:-0.60}"
STALE_SECONDS="${DIBBLER_RECOVERY_STALE_SECONDS:-120}"
POLL_SECONDS="${DIBBLER_RECOVERY_POLL_SECONDS:-1}"
WORKER_ID="${DIBBLER_RECOVERY_WORKER_ID:-$(hostname)}"

mkdir -p "$RECOVERY_DIR"

q() { psql -tAq -c "$1" 2>/dev/null; }
log() { echo "[checkpoint-worker] $*"; }

heartbeat() {
  q "insert into recovery_worker_heartbeat (worker_id, last_seen_at) values ('${WORKER_ID}', now())
     on conflict (worker_id) do update set last_seen_at = now()" >/dev/null
}

reap() {
  # A claimed row whose lease expired goes back to 'requested' for a safe (idempotent) retry.
  q "update recovery_checkpoints
        set status='requested', claimed_at=null, worker_id=null
      where status='claimed' and claimed_at < now() - interval '${STALE_SECONDS} seconds'" >/dev/null
  # A requested row older than the stale window is expired so run_sql stops waiting.
  q "update recovery_checkpoints
        set status='expired', error='stale request'
      where status='requested' and created_at < now() - interval '${STALE_SECONDS} seconds'" >/dev/null
}

usage() { q "select coalesce(sum(bytes),0) from recovery_checkpoints where status='ready' and deleted_at is null"; }
count() { q "select count(*) from recovery_checkpoints where status='ready' and deleted_at is null"; }
last_good() { q "select checkpoint_id from recovery_checkpoints where status='ready' and deleted_at is null order by ready_at desc nulls last, created_at desc limit 1"; }

gc() {
  local high low lg u c victim
  high=$(awk "BEGIN{printf \"%d\", ${BUDGET} * ${GC_HIGH}}")
  low=$(awk "BEGIN{printf \"%d\", ${BUDGET} * ${GC_LOW}}")
  u=$(usage); c=$(count)
  # Only act once over the high-water mark or over the hard cap.
  if [ "$u" -lt "$high" ] && [ "$c" -le "$MAX_COUNT" ]; then return 0; fi
  lg=$(last_good)
  while :; do
    u=$(usage); c=$(count)
    if [ "$u" -le "$low" ] && [ "$c" -le "$MAX_COUNT" ]; then break; fi
    # Never evict a pinned checkpoint or the last known-good one.
    victim=$(q "select checkpoint_id from recovery_checkpoints
                 where status='ready' and deleted_at is null and not pinned
                   and checkpoint_id <> coalesce('${lg}', '00000000-0000-0000-0000-000000000000')::uuid
                 order by created_at asc limit 1")
    [ -z "$victim" ] && break
    q "update recovery_checkpoints set deleted_at=now() where checkpoint_id='${victim}'" >/dev/null
    rm -f "${RECOVERY_DIR}/${victim}.dump.age"
    log "gc removed ${victim}"
  done
}

claim() {
  q "update recovery_checkpoints
        set status='claimed', claimed_at=now(), worker_id='${WORKER_ID}'
      where checkpoint_id = (
        select checkpoint_id from recovery_checkpoints
         where status='requested'
         order by created_at
         for update skip locked
         limit 1)
      returning checkpoint_id"
}

produce() {
  local id="$1" last_size db_size estimate projected tmp final bytes sum sum2 pgver
  last_size=$(q "select coalesce(bytes,0) from recovery_checkpoints where status='ready' and deleted_at is null order by created_at desc limit 1")
  db_size=$(q "select pg_database_size(current_database())")
  estimate=${last_size:-0}
  [ "$estimate" -le 0 ] && estimate="$db_size"
  projected=$(( $(usage) + estimate ))
  if [ "$projected" -gt "$BUDGET" ]; then
    q "update recovery_checkpoints set status='failed', error='over budget after gc' where checkpoint_id='${id}'" >/dev/null
    log "refused ${id}: over budget after gc (projected ${projected} > ${BUDGET})"
    return 1
  fi

  tmp="${RECOVERY_DIR}/${id}.dump.age.tmp"
  final="${RECOVERY_DIR}/${id}.dump.age"
  if ! pg_dump -Fc | age -r "$PUBKEY" > "$tmp"; then
    q "update recovery_checkpoints set status='failed', error='pg_dump/age failed' where checkpoint_id='${id}'" >/dev/null
    rm -f "$tmp"
    log "failed ${id}: dump/encrypt"
    return 1
  fi
  sync
  bytes=$(stat -c%s "$tmp")
  sum=$(sha256sum "$tmp" | cut -d' ' -f1)
  mv "$tmp" "$final"
  sync
  sum2=$(sha256sum "$final" | cut -d' ' -f1)
  if [ "$sum" != "$sum2" ]; then
    q "update recovery_checkpoints set status='failed', error='artifact verification failed' where checkpoint_id='${id}'" >/dev/null
    rm -f "$final"
    log "failed ${id}: artifact verification"
    return 1
  fi
  pgver=$(q "show server_version")
  q "update recovery_checkpoints
        set status='ready', object_key='${id}.dump.age', bytes=${bytes}, sha256='${sum}',
            db_size_bytes=${db_size}, pg_version='${pgver}', ready_at=now(), verified_at=now(),
            worker_id='${WORKER_ID}'
      where checkpoint_id='${id}'" >/dev/null
  log "ready ${id} (${bytes} bytes)"
}

once=false
[ "${1:-}" = "--once" ] && once=true

log "start worker_id=${WORKER_ID} dir=${RECOVERY_DIR} budget=${BUDGET} max_count=${MAX_COUNT}"
while :; do
  heartbeat
  # A PAUSED marker (used by the deployment's recovery-worker check) stops the background loop
  # from racing a --once test run; a --once invocation ignores it. Heartbeats continue either way.
  if [ -f "${RECOVERY_DIR}/PAUSED" ] && ! $once; then
    sleep "$POLL_SECONDS"
    continue
  fi
  reap
  gc
  id=$(claim)
  if [ -n "$id" ]; then
    produce "$id"
    gc
  fi
  if $once; then break; fi
  sleep "$POLL_SECONDS"
done
