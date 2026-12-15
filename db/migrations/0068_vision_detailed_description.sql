-- Adds vision_images.description_detailed: the richer read for images whose primary subject is not
-- text. 0067 promoted a one-line description to a column because it was the whole result for a
-- scene; one sentence is thin for that job, but widening the single column would break the feed
-- listing it was sized for.
--
-- Two fields, two jobs:
--   description           one sentence, for the feed row / table
--   description_detailed  three to six sentences, non-text and mixed images only
--
-- Deliberately nullable and deliberately not backfilled: the rows already stored predate the
-- prompt that produces it, and inventing detail for them from their one-liner would be fabrication.
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0068_vision_detailed_description.sql

alter table vision_images add column if not exists description_detailed text;

comment on column vision_images.description_detailed is
  'Richer scene description (3-6 sentences), populated only when primary_content is non-text or mixed. Null for receipts and text documents, where line items or transcription are the payload.';
