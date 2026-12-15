-- Purchase capture: one row per financial document (receipt, invoice, tax invoice, docket,
-- subscription bill), plus one row per purchased line. Two tables because header facts and line
-- facts have different cardinality — a Spotify invoice is one header + one line, an ALDI shop is
-- one header + 79 lines — and because the header is what bill aggregation groups by while the
-- line is what meal mapping groups by.
--
-- Split from `documents` deliberately: `documents` indexes markdown files at a git path and has no
-- place for an amount, a merchant, or a line item. This is the ledger, not the document store.
--
-- Deliberate denormalisations, each with a reason:
--   purchases.total_aud       nullable until FX is known; never back-filled by guessing a rate
--   purchases.computed_sum    the HARNESS's sum of its own lines, never the model's claim
--   lines.size_value          the pack size (220), separate from pack_qty (4) — "4x220g" and
--                             "4PK" are different kinds of four, and collapsing them makes
--                             amount/quantity mean $/100g on one row and $/item on the next
--   lines.quantity            generated from pack_qty x size_value when a size exists, else
--                             pack_qty — one formula, so unit pricing can't drift from source
--
-- NOT stored: unit_cost, unit_basis, per-100g prices. Those are pure functions of
-- (amount, quantity, size_unit) and are computed in the view at the bottom.
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0066_purchases.sql

create table purchases (
  purchase_id       uuid primary key default gen_random_uuid(),
  user_id           uuid not null references users(user_id),

  -- Dedupe. image_sha256 is the SHA-256 of the source image bytes; the same photo ingested twice
  -- is a no-op rather than a duplicated bill. Nullable because a purchase can be entered without
  -- a source image (manual entry, or a PDF path in source_ref).
  image_sha256      text,
  source_ref        text,

  doc_type          text not null default 'receipt'
                      check (doc_type in ('receipt', 'invoice', 'subscription', 'other')),
  merchant          text,
  merchant_category text
                      check (merchant_category is null or merchant_category in (
                        'grocery', 'restaurant', 'cafe', 'fuel', 'parking', 'retail',
                        'services', 'insurance', 'streaming', 'software', 'utilities', 'other')),
  purchased_at      timestamptz,
  currency          text not null default 'AUD',

  printed_subtotal  numeric(12,2),
  printed_total     numeric(12,2),
  -- Harness-computed: sum of this purchase's own lines.amount. Written by the ingestor, never by
  -- the model — a model asked to check its own arithmetic will report the expected answer instead
  -- of the computed one (observed: claimed difference 0.00 against its own lines summing 2.71 off).
  computed_sum      numeric(12,2),
  difference        numeric(12,2) generated always as (printed_total - computed_sum) stored,
  balance_status    text not null default 'ok' check (balance_status in ('ok', 'flagged', 'unverified')),

  tax_summary       text,
  uncertain_fields  text[] not null default '{}',
  raw_json          jsonb,

  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),

  unique (user_id, image_sha256)
);

create index purchases_user_purchased_at_idx on purchases (user_id, purchased_at desc);
create index purchases_user_category_idx on purchases (user_id, merchant_category);
create index purchases_flagged_idx on purchases (user_id) where balance_status = 'flagged';

create table purchase_lines (
  line_id         uuid primary key default gen_random_uuid(),
  purchase_id     uuid not null references purchases(purchase_id) on delete cascade,
  user_id         uuid not null references users(user_id),

  line_no         int not null,
  code            text,          -- the printed product/item number, the ID# used to spot drift
  line_text       text,          -- verbatim from the paper, so drift can be diffed later
  description     text,          -- plain-English expansion; a guess derived from code, not truth

  pack_qty        numeric(10,3) not null default 1,
  size_value      numeric(10,3),                 -- null when no size is printed (single items)
  size_unit       text not null default 'each' check (size_unit in ('g', 'ml', 'each')),
  quantity        numeric(12,3) generated always as (
                    case when size_value is null then pack_qty else pack_qty * size_value end
                  ) stored,

  amount          numeric(12,2),
  tax_code        text,
  tags            text[] not null default '{}',  -- 'meal:stirfry', 'plan:w35', 'ingredient'

  created_at      timestamptz not null default now(),

  -- Idempotent re-processing: re-running the same photo against the same purchase replaces by
  -- (purchase_id, line_no) rather than appending a second copy of every line.
  unique (purchase_id, line_no)
);

create index purchase_lines_purchase_idx on purchase_lines (purchase_id, line_no);
create index purchase_lines_code_idx on purchase_lines (user_id, code);
-- GIN for tag lookups ("everything tagged meal:stirfry"), matching the auto_tags/pinned_tags
-- pattern from 0002_schema.sql rather than inventing a join table for a 10-receipts-a-week domain.
create index purchase_lines_tags_idx on purchase_lines using gin (tags);

-- RLS: same user_scoped policy shape as every other user_id-scoped table (0002_schema.sql).
do $$
declare
  t text;
begin
  foreach t in array array['purchases', 'purchase_lines']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format('drop policy if exists user_scoped on %I', t);
    execute format(
      'create policy user_scoped on %I using (user_id = app_current_user_id()) with check (user_id = app_current_user_id())',
      t
    );
  end loop;
end $$;

grant select, insert, update, delete on purchases, purchase_lines to dibbler_app;

-- Read surface for the two tables the frontend wants. Unit pricing is derived here, once, so no
-- caller has to reimplement the pack-qty-vs-size logic and get it subtly different.
create or replace view purchase_line_costs as
select
  l.line_id,
  l.purchase_id,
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
  p.merchant,
  p.merchant_category,
  p.purchased_at,
  p.currency,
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
from purchase_lines l
join purchases p on p.purchase_id = l.purchase_id;

grant select on purchase_line_costs to dibbler_app;
