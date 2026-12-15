-- Agent-schema receipt ledger: make the line rows safe to re-write.
--
-- `agent.receipts` and `agent.receipt_lines` were created by the agent at runtime through run_sql,
-- not by a migration — they are agent-owned tables in the `agent` schema (docs/agent-sql.md).
-- This migration therefore has to be defensive: on a fresh database the tables do not exist yet,
-- and on this one they do. Every statement below is guarded, and re-running is a no-op.
--
-- Why this exists at all (found live on 2026-11-04): the ALDI backfill was a multi-minute turn that
-- was aborted twice by a backgrounded browser before it finally completed. The header rows were
-- safe because `receipts_legacy_key` is a unique index on (legacy_source_table, legacy_source_id),
-- so a re-run could not double-insert them. `receipt_lines` had no equivalent guard, so a re-run
-- that had committed *some* lines before dying would have appended a second full set — silently
-- doubling every grocery line, and with them any spend graph built on the ledger.
--
-- Two indexes, deliberately different in kind:
--
--   * `receipt_lines_no_unique` — one row per (receipt, line number). This is the invariant the
--     ledger already assumes everywhere it orders or reconciles by line_no (agent.v_spend's
--     line_count, "lines sum to X of the header total"). It catches a partial-then-retried insert
--     of the same receipt, which is exactly the failure above.
--
--   * `receipt_lines_legacy_key` — the line-level twin of receipts_legacy_key, so a backfill from
--     another source table is idempotent per source row rather than per receipt. Partial, because
--     a receipt entered by hand has no legacy source and several such lines may legitimately share
--     (null, null).
--
-- Deliberately NOT a unique index on (receipt_id, description): two identical items on one shop
-- (the Palmolive pair on 2026-10-21 really may be two scans) are legal, and a constraint that
-- forbids them would be wrong in a way that only shows up on a real docket.
--
-- The two existing rows with a NULL line_no are left alone: applying `no_unique` does not affect
-- them in Postgres (NULLs do not collide). They are a data-quality question for the ledger's owner,
-- not something a schema migration should silently renumber.
--
-- Apply by hand, same as 0003-0078:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0081_receipt_line_idempotency.sql

do $$
begin
  if to_regclass('agent.receipt_lines') is null then
    raise notice 'agent.receipt_lines does not exist yet; nothing to constrain';
    return;
  end if;

  -- A receipt_id has to point at a real receipt before a line can claim a slot under it.
  begin
    create unique index if not exists receipt_lines_no_unique
      on agent.receipt_lines (receipt_id, line_no)
      where line_no is not null;
  exception when unique_violation then
    raise notice 'agent.receipt_lines already holds duplicate (receipt_id, line_no) rows; '
                 'receipt_lines_no_unique not created — dedupe first, then re-run this migration';
  end;

  -- Only add the legacy columns/index when the table actually has the columns the ledger's
  -- backfill path writes. A hand-built receipt_lines without them is still a valid table.
  if exists (
    select 1 from information_schema.columns
     where table_schema = 'agent' and table_name = 'receipt_lines'
       and column_name in ('legacy_source_table', 'legacy_source_id')
     group by table_schema, table_name having count(*) = 2
  ) then
    begin
      create unique index if not exists receipt_lines_legacy_key
        on agent.receipt_lines (legacy_source_table, legacy_source_id)
        where legacy_source_table is not null;
    exception when unique_violation then
      raise notice 'agent.receipt_lines already holds duplicate legacy source pairs; '
                   'receipt_lines_legacy_key not created — dedupe first, then re-run this migration';
    end;
  end if;
end $$;
