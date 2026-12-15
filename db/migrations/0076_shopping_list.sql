-- The dedicated, reconciled Shopping list (docs/shopping-list.md). Applied by hand, same as
-- 0003-0074:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0076_shopping_list.sql
--
-- The shopping list is still a `lists` row with `list_items` beneath it — no parallel table. What
-- changes is what a row *means*: a product (the thing you buy) plus an amount in that product's
-- buying unit, instead of a free-text recipe phrase. `products` is the household vocabulary that
-- makes that reconciliation stable, and `product_aliases` is how a recipe's own wording ("spring
-- onions", "3 clove garlic") resolves onto it.
--
-- Nothing here backfills existing rows. A legacy list_items row has product_id/amount null and
-- keeps displaying exactly as it did; only items written by the reconciled path carry the new
-- fields. That keeps this migration additive and safe to apply to a live household list.

create table products (
  product_id    uuid primary key default gen_random_uuid(),
  user_id       uuid not null references users(user_id),

  -- What you ask the shop for ("garlic", "red onion", "kale"). Distinct purchasable things are
  -- distinct products: red/brown/spring onions never share a row, and neither do canned and fresh
  -- tomatoes. Preparation words (zest, juice, grated) are never part of this name.
  name          text not null check (btrim(name) <> ''),

  -- The unit the list is denominated in for this product: "bulb" for garlic, "each" for an onion
  -- or lemon, "bunch" for kale, "gram"/"milliliter" for measured goods. Amounts are stored
  -- fractionally in this unit and rounded up only for display.
  buying_unit   text not null check (btrim(buying_unit) <> ''),

  -- Measurement/count unit -> how many buying units one of them is, e.g. {"clove": 0.1} for garlic
  -- or {"cup": 0.25} for kale. An entry may be an LLM estimate; list_items.estimated records that
  -- a given row relied on one. Empty means only the buying unit itself is understood.
  unit_factors  jsonb not null default '{}'::jsonb,

  -- Staples (salt, pepper, oil, water) can be reconciled onto a product without becoming a
  -- shopping line. This is a flag, not a separate list.
  pantry        boolean not null default false,

  created_at    timestamptz not null default now()
);

create unique index products_user_name_unique on products (user_id, lower(name));

-- One row per spelling that should resolve to a product. The canonical name is always inserted as
-- its own alias, so lookup is a single table. Stored already normalized (lowercase, trimmed,
-- whitespace-collapsed) by shoppingFormat.ts's normalizeProductName.
create table product_aliases (
  product_id uuid not null references products(product_id) on delete cascade,
  user_id    uuid not null references users(user_id),
  alias      text not null check (btrim(alias) <> ''),
  primary key (product_id, alias)
);

create unique index product_aliases_user_alias_unique on product_aliases (user_id, alias);

-- The dedicated shopping list is a normal list flagged here; a partial unique index makes "one
-- per user" a database fact rather than a convention. done_retention_days is how long a ticked
-- item stays visible before the lazy sweeper archives it; null means completed items are kept
-- (every non-shopping list's existing behaviour).
alter table lists add column is_shopping boolean not null default false;
alter table lists add column done_retention_days integer check (done_retention_days is null or done_retention_days >= 0);

create unique index lists_one_shopping_per_user on lists (user_id) where is_shopping;

alter table list_items
  add column product_id  uuid references products(product_id),
  add column amount      numeric,
  add column unit        text,
  -- The same amount expressed in the product's buying unit. Fractional on purpose: rounding up is
  -- a display decision, not a storage one.
  add column amount_base numeric,
  -- True when amount_base relied on an estimated factor (an LLM "stab"), so the UI can mark it "~".
  add column estimated   boolean not null default false,
  -- The original ingredient wordings that produced this line, e.g. "1 bunch + 2 cups". This is the
  -- parenthetical the Shopping view shows when it adds information; it is stored, not reconstructed.
  add column raw_line    text,
  -- Set by the lazy sweeper once a done item is past its list's retention. Never hard-deleted.
  add column archived_at timestamptz;

-- Add/merge lookup for the common path: "is this product already pending on this list?"
create index list_items_pending_product_idx
  on list_items (list_id, product_id)
  where status = 'pending' and archived_at is null;

-- The lazy sweep's own scan: done rows that may now be past retention.
create index list_items_archivable_idx
  on list_items (user_id, completed_at)
  where status = 'done' and archived_at is null;

do $$
declare
  t text;
begin
  foreach t in array array['products', 'product_aliases']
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

grant select, insert, update, delete on products, product_aliases to dibbler_app;
