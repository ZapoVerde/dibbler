-- A five-star rating on a recipe, alongside the favourite flag that already exists.
--
-- Why a rating and not just `is_favorite`: a favourite is one bit and it is a blocklist in practice —
-- the household stars a handful and everything else is indistinguishable, so "corn chowder, which we
-- will not cook again" reads the same as "a recipe nobody has got round to". A rating says *how good*
-- on a scale small enough to be honest: 1-5, nothing half-way, nothing implied.
--
-- Deliberately NOT replacing is_favorite. The star is a quick "I like this" that people already use
-- and that sorts the board; the rating is the considered one. A rating of 4-5 with the star off is
-- coherent (good, not a favourite), and so is a star with no rating (loved, not yet scored). Two
-- different questions, two columns; the UI shows them as two controls.
--
-- NULL means "not rated", which is a real state and must not be confused with 1. Corn chowder is
-- not a 1-star recipe however much the household would rather not see it, and a filter for "4+ stars"
-- has to exclude the unrated rather than treat them as the worst.
--
-- `smallint` because the range is a check constraint, not a convention: the value is 1-5 or null, and
-- the database refuses anything else rather than trusting every future writer to remember.
--
-- No index. The whole library is read to render the board and the meal plan (tens of rows), so a
-- filter or sort on a column that small buys nothing a sequential scan does not already do.
--
-- Existing rows keep null: nothing is inferred, and a recipe that was starred before this migration
-- stays starred and unrated rather than having a rating guessed from the star.
--
-- Apply by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0150_recipe_rating.sql

alter table recipes_meals
  add column if not exists rating smallint;

alter table recipes_meals
  drop constraint if exists recipes_meals_rating_range;

alter table recipes_meals
  add constraint recipes_meals_rating_range check (rating is null or (rating between 1 and 5));

comment on column recipes_meals.rating is
  'How good this recipe turned out, 1-5, or null when it has not been rated. Distinct from is_favorite: the star is a quick "I like this", the rating is the considered score. Null is not a low score — an unrated recipe is unknown, and a "4 stars and up" filter excludes it.';
