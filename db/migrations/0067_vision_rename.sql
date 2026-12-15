-- Renames 0066's purchases/purchase_lines to a vision-feed shape, and gives the header row a place
-- to live when the image is not a receipt at all.
--
-- 0066 modelled the domain as "purchases", which only fits one of the two things this pipeline
-- does. An image feed produces either a description (a photo, a screenshot, a whiteboard) or a
-- receipt parse, so the durable entity is the image; a purchase is an optional detail hanging off
-- it. Under the old naming a photo of a birthday box had to be stored as a purchase with zero
-- lines and an 'unverified' balance, which is a lie in the data model.
--
-- image_type / primary_content / description / transcription therefore move from raw_json-only to
-- first-class columns: the feed is meant to be browsed and filtered by them.
--
-- Append-only, per db/migrations/README.md — 0066 is already applied on the live volume, so this
-- adjusts rather than rewrites it. A fresh volume runs 0066 then this and lands in the same place.
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0067_vision_rename.sql

begin;

-- The view is the only object that hard-references both old table names by column, so drop and
-- recreate it rather than trying to patch it in place.
drop view if exists purchase_line_costs;

alter table purchase_lines rename to vision_image_lines;
alter table vision_image_lines rename column purchase_id to image_id;

alter table purchases rename to vision_images;
alter table vision_images rename column purchase_id to image_id;

-- Index names are cosmetic but they show up in every query plan and pg_indexes listing, so a
-- rename here stops "purchases_*" showing against a table that no longer exists.
alter index if exists purchases_user_purchased_at_idx rename to vision_images_user_purchased_at_idx;
alter index if exists purchases_user_category_idx rename to vision_images_user_category_idx;
alter index if exists purchases_flagged_idx rename to vision_images_flagged_idx;
alter index if exists purchase_lines_purchase_idx rename to vision_image_lines_image_idx;
alter index if exists purchase_lines_code_idx rename to vision_image_lines_code_idx;
alter index if exists purchase_lines_tags_idx rename to vision_image_lines_tags_idx;

-- Constraint names don't follow a table rename, and PG has no IF EXISTS for RENAME CONSTRAINT, so
-- guard each one: a fresh volume and the live volume can otherwise diverge on a re-run.
do $$
begin
  if exists (select 1 from pg_constraint where conname = 'purchases_pkey') then
    alter table vision_images rename constraint purchases_pkey to vision_images_pkey;
  end if;
  if exists (select 1 from pg_constraint where conname = 'purchases_user_id_image_sha256_key') then
    alter table vision_images rename constraint purchases_user_id_image_sha256_key to vision_images_user_id_image_sha256_key;
  end if;
  if exists (select 1 from pg_constraint where conname = 'purchase_lines_pkey') then
    alter table vision_image_lines rename constraint purchase_lines_pkey to vision_image_lines_pkey;
  end if;
  if exists (select 1 from pg_constraint where conname = 'purchase_lines_purchase_id_line_no_key') then
    alter table vision_image_lines rename constraint purchase_lines_purchase_id_line_no_key to vision_image_lines_image_id_line_no_key;
  end if;
  if exists (select 1 from pg_constraint where conname = 'purchase_lines_purchase_id_fkey') then
    alter table vision_image_lines rename constraint purchase_lines_purchase_id_fkey to vision_image_lines_image_id_fkey;
  end if;
end $$;

alter table vision_images add column if not exists image_type text
  check (image_type is null or image_type in ('receipt', 'document', 'scene'));
alter table vision_images add column if not exists primary_content text
  check (primary_content is null or primary_content in ('text', 'mixed', 'non-text'));
alter table vision_images add column if not exists description text;
alter table vision_images add column if not exists transcription text;

-- Existing rows predate these columns. doc_type is the only signal available, and it is the same
-- mapping the ingestor applies going forward: anything billed is a receipt, anything else is a
-- scene whose description was never captured (it lived only in raw_json).
update vision_images
   set image_type = case when doc_type in ('receipt', 'invoice', 'subscription') then 'receipt' else 'scene' end
 where image_type is null;

create or replace view vision_image_costs as
select
  l.line_id,
  l.image_id,
  l.user_id,
  l.line_no,
  l.code,
  l.line_text,
  l.description,
  l.pack_qty,
  l.size_value,
  l.size_unit,
  l.quantity,
  l.amount,
  l.tax_code,
  l.tags,
  i.merchant,
  i.merchant_category,
  i.purchased_at,
  i.currency,
  case
    when l.amount is null or l.quantity is null or l.quantity = 0 then null
    -- No printed size means the row is discrete items ("4PK"), so the divisor is the item count.
    -- Checked before size_unit: a partially-read line can carry 'g' with a null size, and
    -- amount/4*100 would invent a per-100g figure from a per-item one.
    when l.size_value is null then l.amount / l.quantity
    when l.size_unit = 'g'  then l.amount / l.quantity * 100   -- $ per 100g
    when l.size_unit = 'ml' then l.amount / l.quantity * 100   -- $ per 100ml
    else l.amount / l.quantity                                 -- $ per item
  end as unit_cost,
  case
    when l.size_value is null then 'per_item'
    when l.size_unit = 'g'  then 'per_100g'
    when l.size_unit = 'ml' then 'per_100ml'
    else 'per_item'
  end as unit_basis
from vision_image_lines l
join vision_images i on i.image_id = l.image_id;

grant select, insert, update, delete on vision_images, vision_image_lines to dibbler_app;
grant select on vision_image_costs to dibbler_app;

commit;
