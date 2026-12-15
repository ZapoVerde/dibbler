-- Adds Exa as a second grounding connection kind, alongside gemini-grounding.
--
-- `grounding_connections` is the research family (one active row; the model is a column). A kind
-- identifies the provider and therefore which shared credential authenticates it:
-- gemini-grounding -> gemini_api_key, exa -> exa_api_key (0107). Exa's row uses `model` for its
-- own answer model (exa, exa-pro, exa-research, exa-fast), so switching depth is the same tab edit
-- as switching Gemini models.
--
-- Applied by hand:
--   docker exec -i dibbler-postgres psql -U dibbler_admin -d dibbler < db/migrations/0108_exa_grounding_kind.sql

begin;

alter table grounding_connections drop constraint if exists grounding_connections_kind_check;
alter table grounding_connections add constraint grounding_connections_kind_check check (kind in (
  'gemini-grounding',
  'exa'
));

commit;
