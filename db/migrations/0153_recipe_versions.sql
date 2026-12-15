-- Recipe versions: frozen snapshots, named or numbered, with batches hanging off them.
--
-- Why frozen versions and not commits plus branches:
--
-- A recipe's history is a line a person walks along, not a tree they merge. "Change two carrots,
-- call it stew 2" and "try fennel instead of star anise, and if it is better make it main" are the
-- same act — a snapshot taken at a moment, kept because it was worth keeping. Modelling that as
-- commits-on-branches (git) buys merge, rebase and conflict resolution, none of which a household
-- wants, and costs the two things it does want: every version comparable in one list, and an obvious
-- answer to "which one do I cook".
--
-- So a version IS the revision. Editing the current version mints a new one, numbered by creation
-- order (Stew 1, Stew 2, Stew 3 …) because lineage numbering ("1.2.1") would have to invent an
-- answer for the abandoned detour: after promoting Fennel over Stew 2, the next edit is Stew 4, not
-- Stew 3. A name is opt-in and sits beside the number ("Stew 2 · Fennel").
--
-- What a version records is the recipe as a person wrote it: ingredient lines as TEXT, not the
-- structured amount/unit/item form. Three reasons, in order of how much they matter:
--
--   1. It is what update_recipe accepts. Handing a snapshot's structured ingredients back to that
--      tool is rejected outright ("must be plain text lines"), so a structured snapshot could not be
--      restored at all — the feature's central act would fail validation.
--   2. Scaling must not create a version. `scale_recipe` is pure arithmetic and writes nothing, but
--      its first run lazily *structures* the stored lines, which would look like an edit nobody made.
--      Storing text keeps the structured form a cache rather than a fact, which is what it is.
--   3. A diff of text is readable ("2 carrots" → "3 carrots"). A diff of the structured form is a
--      JSON edit, which is the wrong artefact for the thing being compared.
--
-- The structured form is therefore derived on read from the current line text, exactly as it already
-- is for a legacy recipe. Nothing about scaling, shopping lists or the ingredient display changes.

create table recipe_versions (
  version_id   uuid primary key default gen_random_uuid(),
  recipe_id    uuid not null references recipes_meals(recipe_id) on delete cascade,
  -- 1-based, dense per recipe. Assigned by the tool inside the same transaction as the insert, so
  -- two edits landing at once cannot both claim 3; the unique constraint is the backstop.
  version_no   int not null check (version_no >= 1),
  -- Opt-in. "Stew 2 · Fennel" is version_no plus this; most versions have none, which is why the
  -- number is the identity and the name is decoration.
  name         text,
  -- Why this version exists. With commits gone this is the commit message: "two carrots, and the
  -- celery was woody so I halved it" is the whole reason the row is here.
  note         text,
  -- The recipe as written. ingredients is string[] (raw lines); instructions is the same mixed
  -- string | {section, steps} array the column holds. Deliberately NOT the structured ingredient
  -- objects — see the preamble.
  snapshot     jsonb not null,
  -- The version this was forked from (frozen snapshots, so no ongoing relationship). Null for the
  -- first version of a recipe and for a version created by editing.
  parent_version_id uuid references recipe_versions(version_id) on delete set null,
  author_id    uuid not null references users(user_id),
  created_at   timestamptz not null default now(),
  unique (recipe_id, version_no)
);

create index recipe_versions_recipe_idx on recipe_versions (recipe_id, version_no desc);

-- The recipe's current version: what the recipe page shows, what the meal plan points at
-- implicitly, and what an edit moves forward. Nullable because rows created before this migration
-- have no version yet; the backfill below fills them, and a null is read as "current = the one
-- migrate.sh created", never as "this recipe has no content".
alter table recipes_meals add column current_version_id uuid references recipe_versions(version_id) on delete set null;

comment on table recipe_versions is
  'One frozen snapshot of a recipe: what it said, why it exists, who wrote it. A version never changes after creation - editing mints a new one - which is what makes two versions comparable and a batch reproducible.';
comment on column recipe_versions.snapshot is
  'The recipe as written: {ingredients: string[], instructions: (string|{section,steps})[], tags, prepTime, cookTime, servings}. Text, never the structured ingredient form - that is a derived cache, and storing it would make restore fail update_recipe''s own validation.';
comment on column recipe_versions.parent_version_id is
  'The version this was forked from, for lineage display only. No ongoing relationship: versions are frozen, so there is no upstream to pull from and no merge.';
comment on column recipes_meals.current_version_id is
  'The version the recipe currently is. Promoting another version repoints this; it never rewrites a snapshot.';

-- Batches: one making of one version.
--
-- Deliberately separate from meal_plan_entries. A planned meal is an intention attached to a date;
-- a batch is the thing that happened, attached to a version, and it may have been planned or not.
-- Bitters is never planned and is still made. A curry is planned and may not be made - which is
-- information, not an error, so the link to the plan entry is optional rather than required.
create table recipe_batches (
  batch_id     uuid primary key default gen_random_uuid(),
  version_id   uuid not null references recipe_versions(version_id) on delete cascade,
  made_on      date not null,
  -- How it turned out. The version note says why the version exists; this says how it went.
  note         text,
  -- Optional: which planned meal this fulfilled. Null for anything that was not planned (bitters),
  -- and null when someone cooked something that is on the plan but does not say so.
  plan_entry_id uuid references meal_plan_entries(plan_entry_id) on delete set null,
  created_by   uuid not null references users(user_id),
  created_at   timestamptz not null default now()
);

create index recipe_batches_version_idx on recipe_batches (version_id, made_on desc);

comment on table recipe_batches is
  'One making of one recipe version. Counts "made" rather than "planned" - a meal plan entry records an intention, and the two counts differing is itself the useful fact.';

-- RLS. A version belongs to its recipe and a batch to its version, so neither needs its own user
-- column on the write side: the policy is a subquery through recipes_meals, which already carries
-- the owner. Recipes are per-member today (phase 2 in docs/recipes.md makes them household-wide),
-- so this matches whatever recipes_meals says at the time rather than encoding either answer twice.
-- That is also why there is no `user_id` column here to drift out of step with it.
alter table recipe_versions enable row level security;
alter table recipe_versions force row level security;
create policy user_scoped on recipe_versions
  for all
  using (exists (
    select 1 from recipes_meals rm
    where rm.recipe_id = recipe_versions.recipe_id and rm.user_id = app_current_user_id()
  ))
  with check (exists (
    select 1 from recipes_meals rm
    where rm.recipe_id = recipe_versions.recipe_id and rm.user_id = app_current_user_id()
  ));

alter table recipe_batches enable row level security;
alter table recipe_batches force row level security;
create policy user_scoped on recipe_batches
  for all
  using (exists (
    select 1 from recipe_versions v
    join recipes_meals rm on rm.recipe_id = v.recipe_id
    where v.version_id = recipe_batches.version_id and rm.user_id = app_current_user_id()
  ))
  with check (exists (
    select 1 from recipe_versions v
    join recipes_meals rm on rm.recipe_id = v.recipe_id
    where v.version_id = recipe_batches.version_id and rm.user_id = app_current_user_id()
  ));

grant select, insert, update, delete on recipe_versions, recipe_batches to dibbler_app;

-- Backfill: every existing recipe becomes version 1, holding exactly what it holds now, so no recipe
-- is left without a current version and none of the new read paths need a "null means newer" branch.
-- The snapshot takes the stored lines as they are: a structured row's lines go back to text via the
-- same rule the read path uses, which is lossy in exactly one direction — the structure, which is a
-- cache and is rebuilt on first scale.
insert into recipe_versions (recipe_id, version_no, name, note, snapshot, author_id)
select
  rm.recipe_id,
  1,
  null,
  'Created before versions existed.',
  jsonb_build_object(
    'ingredients', coalesce(
      (select jsonb_agg(coalesce(e ->> 'raw', e #>> '{}') order by ord)
         from jsonb_array_elements(rm.ingredients) with ordinality as t(e, ord)),
      '[]'::jsonb
    ),
    'instructions', rm.instructions,
    'tags', to_jsonb(rm.tags),
    'prepTime', rm.prep_time,
    'cookTime', rm.cook_time,
    'servings', rm.servings
  ),
  rm.user_id
from recipes_meals rm;

update recipes_meals rm
set current_version_id = v.version_id
from recipe_versions v
where v.recipe_id = rm.recipe_id and v.version_no = 1;
