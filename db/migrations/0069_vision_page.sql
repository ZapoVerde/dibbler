-- Vision: editable prompt/model settings, per-image usage + cost, and image storage for thumbnails.
--
-- Three things this adds that the CLI could not have:
--   1. prompt/model/admin keys in orchestrator_settings, so the Vision page can edit them the way
--      the Email page edits its classifier prompt instead of editing source
--   2. token/cost columns on vision_images — nothing in Dibbler recorded LLM spend before this
--      (agent_routine_max_tokens_per_day is a budget, not a measurement), so "cost per image" had
--      no source at all
--   3. image_path, so the feed can show a thumbnail and a human can answer "why did it read that
--      wrong?" — the row currently keeps only a hash and an opaque source_ref
--
-- cost_usd is nullable on purpose. OpenRouter reports the charged amount in usage.cost; adapters
-- that don't are left null rather than being estimated from a price table, which would drift out
-- of date silently and be indistinguishable from a real measurement.
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0069_vision_page.sql

alter table vision_images
  add column if not exists prompt_tokens int,
  add column if not exists completion_tokens int,
  add column if not exists reasoning_tokens int,
  add column if not exists cost_usd numeric(12,6),
  -- Relative to DIBBLER_VISION_IMAGE_DIR (default /app/content/vision). A path, not bytes: these
  -- are phone photos, and bytea rows would bloat every backup for no query benefit.
  add column if not exists image_path text,
  -- The model that produced this row, so a prompt/model change later doesn't retroactively
  -- misattribute old readings.
  add column if not exists model_id text,
  add column if not exists prompt_chars int;

create index if not exists vision_images_created_idx on vision_images (user_id, created_at desc);

comment on column vision_images.cost_usd is
  'Amount the provider reported charging for this image, when it reports one. Null rather than estimated.';
comment on column vision_images.image_path is
  'Path relative to DIBBLER_VISION_IMAGE_DIR. Null when the image was not stored.';
