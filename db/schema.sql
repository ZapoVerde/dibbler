-- Dibbler install schema — GENERATED, do not edit by hand.
--
-- Produced by scripts/release/verify-baseline.sh from a FRESH CORE INSTALL: the same file a new
-- volume builds through db/initdb. This is the generic schema the public release ships, not a
-- photograph of any particular deployment (scripts/schema-snapshot.sh does that, with package
-- tables included, in a private deployment tree).
--
-- Regenerate:  scripts/release/verify-baseline.sh --tree <release tree> --schema-out db/schema.sql
--
-- A non-empty diff after a migration is expected and is the point: it is the clearest possible
-- answer to "what did that migration actually change?".
--
-- PostgreSQL database dump
--


-- Dumped from database version 16.14 (Debian 16.14-1.pgdg12+1)
-- Dumped by pg_dump version 16.14 (Debian 16.14-1.pgdg12+1)

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET client_encoding = 'SQL_ASCII';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: agent; Type: SCHEMA; Schema: -; Owner: -
--

CREATE SCHEMA agent;


--
-- Name: pgcrypto; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA public;


--
-- Name: vector; Type: EXTENSION; Schema: -; Owner: -
--

CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;


--
-- Name: app_current_user_id(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.app_current_user_id() RETURNS uuid
    LANGUAGE sql STABLE
    AS $$
  select nullif(current_setting('app.current_user_id', true), '')::uuid
$$;


--
-- Name: app_member_apply_role(uuid, boolean, boolean); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.app_member_apply_role(target uuid, admin boolean, priv boolean) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
BEGIN
  UPDATE users
     SET is_admin = coalesce(admin, users.is_admin),
         private_sections = coalesce(priv, users.private_sections)
   WHERE user_id = target;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'no member with id %', target;
  END IF;

  INSERT INTO member_role_audit (user_id, is_admin, private_sections)
  VALUES (target, admin, priv);
END
$$;


--
-- Name: list_items_pin_facts_on_update(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.list_items_pin_facts_on_update() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
declare
  actor uuid := app_current_user_id();
begin
  -- The item belongs to its list and to whoever added it. Neither is editable after insert.
  new.list_id := old.list_id;
  new.user_id := old.user_id;
  new.added_by := old.added_by;

  if new.status = 'done' and old.status is distinct from 'done' then
    new.completed_by := actor;
    if new.completed_at is null then
      new.completed_at := now();
    end if;
  elsif new.status = 'pending' then
    new.completed_by := null;
    new.completed_at := null;
  else
    new.completed_by := old.completed_by;
  end if;

  return new;
end $$;


--
-- Name: list_items_set_attribution_on_insert(); Type: FUNCTION; Schema: public; Owner: -
--

CREATE FUNCTION public.list_items_set_attribution_on_insert() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
declare
  list_owner uuid;
  actor uuid := app_current_user_id();
begin
  select l.user_id into list_owner from lists l where l.list_id = new.list_id;
  if list_owner is null then
    raise exception 'list_items: list % does not exist or is not visible', new.list_id;
  end if;

  new.user_id := list_owner;
  new.added_by := coalesce(actor, list_owner);
  return new;
end $$;


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: active_timers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.active_timers (
    timer_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    label text NOT NULL,
    duration_seconds integer NOT NULL,
    end_at timestamp with time zone NOT NULL,
    status text DEFAULT 'running'::text NOT NULL,
    linked_list_item_id uuid,
    linked_note_id uuid,
    linked_chat_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT active_timers_duration_seconds_check CHECK ((duration_seconds > 0)),
    CONSTRAINT active_timers_status_check CHECK ((status = ANY (ARRAY['running'::text, 'completed'::text, 'cancelled'::text])))
);

ALTER TABLE ONLY public.active_timers FORCE ROW LEVEL SECURITY;


--
-- Name: analysis_artifacts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.analysis_artifacts (
    artifact_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    chat_id uuid,
    filename text NOT NULL,
    mime_type text NOT NULL,
    bytes bytea NOT NULL,
    byte_size integer NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '30 days'::interval) NOT NULL,
    CONSTRAINT analysis_artifacts_check CHECK (((byte_size >= 0) AND (byte_size = octet_length(bytes)))),
    CONSTRAINT analysis_artifacts_filename_check CHECK ((btrim(filename) <> ''::text)),
    CONSTRAINT analysis_artifacts_mime_type_check CHECK ((btrim(mime_type) <> ''::text))
);

ALTER TABLE ONLY public.analysis_artifacts FORCE ROW LEVEL SECURITY;


--
-- Name: applied_migrations; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.applied_migrations (
    filename text NOT NULL,
    checksum text,
    applied_at timestamp with time zone DEFAULT now() NOT NULL,
    duration_ms integer,
    plugin_id text DEFAULT 'core'::text NOT NULL
);


--
-- Name: calendar_events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calendar_events (
    event_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    source text NOT NULL,
    external_id text NOT NULL,
    title text NOT NULL,
    description text,
    location text,
    start_time timestamp with time zone NOT NULL,
    end_time timestamp with time zone NOT NULL,
    all_day boolean DEFAULT false NOT NULL,
    assigned_members text[] DEFAULT '{}'::text[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    visibility text DEFAULT 'shared'::text NOT NULL,
    linked_list_item_id uuid,
    linked_note_id uuid,
    CONSTRAINT calendar_events_source_check CHECK ((source = ANY (ARRAY['cozi'::text, 'outlook'::text, 'google'::text, 'native'::text]))),
    CONSTRAINT calendar_events_visibility_check CHECK ((visibility = ANY (ARRAY['private'::text, 'shared'::text])))
);

ALTER TABLE ONLY public.calendar_events FORCE ROW LEVEL SECURITY;


--
-- Name: calendar_google_sync_map; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.calendar_google_sync_map (
    sync_id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    google_event_id text NOT NULL,
    google_updated_at timestamp with time zone,
    last_synced_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: chat_chunks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_chunks (
    chunk_id uuid DEFAULT gen_random_uuid() NOT NULL,
    chat_id uuid NOT NULL,
    sync_id uuid NOT NULL,
    user_id uuid NOT NULL,
    ordinal integer NOT NULL,
    content text NOT NULL,
    summary text NOT NULL,
    vector_embed public.vector,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.chat_chunks FORCE ROW LEVEL SECURITY;


--
-- Name: chat_memory_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_memory_entries (
    entry_id uuid DEFAULT gen_random_uuid() NOT NULL,
    chat_id uuid NOT NULL,
    sync_id uuid NOT NULL,
    user_id uuid NOT NULL,
    topic_key text NOT NULL,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.chat_memory_entries FORCE ROW LEVEL SECURITY;


--
-- Name: chat_message_images; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_message_images (
    image_id uuid DEFAULT gen_random_uuid() NOT NULL,
    message_id uuid NOT NULL,
    chat_id uuid NOT NULL,
    user_id uuid NOT NULL,
    ordinal smallint DEFAULT 0 NOT NULL,
    mime_type text NOT NULL,
    sha256 text NOT NULL,
    file_path text NOT NULL,
    byte_size integer NOT NULL,
    vision_image_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '30 days'::interval) NOT NULL,
    CONSTRAINT chat_message_images_byte_size_check CHECK ((byte_size > 0)),
    CONSTRAINT chat_message_images_mime_type_check CHECK ((mime_type = ANY (ARRAY['image/png'::text, 'image/jpeg'::text, 'image/webp'::text, 'image/gif'::text]))),
    CONSTRAINT chat_message_images_sha256_check CHECK ((sha256 ~ '^[0-9a-f]{64}$'::text))
);

ALTER TABLE ONLY public.chat_message_images FORCE ROW LEVEL SECURITY;


--
-- Name: chat_message_swipes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_message_swipes (
    swipe_id uuid DEFAULT gen_random_uuid() NOT NULL,
    message_id uuid NOT NULL,
    user_id uuid NOT NULL,
    content text NOT NULL,
    reasoning text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    used_tools boolean DEFAULT false NOT NULL
);

ALTER TABLE ONLY public.chat_message_swipes FORCE ROW LEVEL SECURITY;


--
-- Name: chat_message_thumbnails; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_message_thumbnails (
    thumbnail_id uuid DEFAULT gen_random_uuid() NOT NULL,
    message_id uuid NOT NULL,
    chat_id uuid NOT NULL,
    user_id uuid NOT NULL,
    ordinal smallint DEFAULT 0 NOT NULL,
    mime_type text NOT NULL,
    bytes bytea NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone DEFAULT (now() + '30 days'::interval) NOT NULL,
    CONSTRAINT chat_message_thumbnails_mime_type_check CHECK ((mime_type = ANY (ARRAY['image/png'::text, 'image/jpeg'::text, 'image/webp'::text])))
);

ALTER TABLE ONLY public.chat_message_thumbnails FORCE ROW LEVEL SECURITY;


--
-- Name: chat_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_messages (
    message_id uuid DEFAULT gen_random_uuid() NOT NULL,
    chat_id uuid NOT NULL,
    user_id uuid NOT NULL,
    role text NOT NULL,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    reasoning text,
    active_swipe_id uuid,
    used_tools boolean DEFAULT false NOT NULL,
    CONSTRAINT chat_messages_role_check CHECK ((role = ANY (ARRAY['user'::text, 'assistant'::text])))
);

ALTER TABLE ONLY public.chat_messages FORCE ROW LEVEL SECURITY;


--
-- Name: chat_sessions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_sessions (
    chat_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    title text DEFAULT 'New chat'::text NOT NULL,
    folder_id uuid,
    params jsonb DEFAULT '{}'::jsonb NOT NULL,
    tool_names text[],
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    canvas_note_id uuid,
    parent_chat_id uuid,
    fork_message_id uuid,
    archived_at timestamp with time zone,
    prompt_stack_id uuid,
    theme_enabled boolean DEFAULT false NOT NULL,
    theme_id uuid,
    theme_last_message_at timestamp with time zone,
    theme_error text
);

ALTER TABLE ONLY public.chat_sessions FORCE ROW LEVEL SECURITY;


--
-- Name: chat_sync_points; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_sync_points (
    sync_id uuid DEFAULT gen_random_uuid() NOT NULL,
    chat_id uuid NOT NULL,
    user_id uuid NOT NULL,
    ordinal integer NOT NULL,
    last_message_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.chat_sync_points FORCE ROW LEVEL SECURITY;


--
-- Name: chat_themes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_themes (
    theme_id uuid DEFAULT gen_random_uuid() NOT NULL,
    chat_id uuid NOT NULL,
    user_id uuid NOT NULL,
    theme_key text NOT NULL,
    name text NOT NULL,
    description text NOT NULL,
    scene text NOT NULL,
    image_path text,
    status text DEFAULT 'pending'::text NOT NULL,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT chat_themes_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'ready'::text, 'failed'::text]))),
    CONSTRAINT chat_themes_theme_key_check CHECK ((theme_key ~ '^[a-z0-9-]{1,64}$'::text))
);

ALTER TABLE ONLY public.chat_themes FORCE ROW LEVEL SECURITY;


--
-- Name: chat_turns; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.chat_turns (
    turn_id uuid DEFAULT gen_random_uuid() NOT NULL,
    chat_id uuid NOT NULL,
    user_id uuid NOT NULL,
    request_id uuid NOT NULL,
    status text NOT NULL,
    content text,
    attachments jsonb,
    images jsonb,
    model text,
    error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    started_at timestamp with time zone,
    finished_at timestamp with time zone,
    CONSTRAINT chat_turns_status_check CHECK ((status = ANY (ARRAY['accepted'::text, 'running'::text, 'completed'::text, 'failed'::text, 'stopped'::text, 'interrupted'::text])))
);

ALTER TABLE ONLY public.chat_turns FORCE ROW LEVEL SECURITY;


--
-- Name: checklist_item_completions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checklist_item_completions (
    item_id uuid NOT NULL,
    user_id uuid NOT NULL,
    occurrence_date date NOT NULL,
    completed_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.checklist_item_completions FORCE ROW LEVEL SECURITY;


--
-- Name: checklist_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checklist_items (
    item_id uuid DEFAULT gen_random_uuid() NOT NULL,
    checklist_id uuid NOT NULL,
    user_id uuid NOT NULL,
    label text NOT NULL,
    "position" integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checklist_items_label_check CHECK ((btrim(label) <> ''::text))
);

ALTER TABLE ONLY public.checklist_items FORCE ROW LEVEL SECURITY;


--
-- Name: checklists; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.checklists (
    checklist_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    title text NOT NULL,
    days_of_week smallint[] DEFAULT '{}'::smallint[] NOT NULL,
    start_minute smallint DEFAULT 0 NOT NULL,
    end_minute smallint DEFAULT 1440 NOT NULL,
    timezone text DEFAULT 'UTC'::text NOT NULL,
    active boolean DEFAULT true NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT checklists_check CHECK ((start_minute < end_minute)),
    CONSTRAINT checklists_days_of_week_check CHECK ((days_of_week <@ ARRAY[(0)::smallint, (1)::smallint, (2)::smallint, (3)::smallint, (4)::smallint, (5)::smallint, (6)::smallint])),
    CONSTRAINT checklists_end_minute_check CHECK (((end_minute >= 0) AND (end_minute <= 1440))),
    CONSTRAINT checklists_start_minute_check CHECK (((start_minute >= 0) AND (start_minute <= 1440))),
    CONSTRAINT checklists_title_check CHECK ((btrim(title) <> ''::text))
);

ALTER TABLE ONLY public.checklists FORCE ROW LEVEL SECURITY;


--
-- Name: credential_names; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.credential_names (
    name text NOT NULL,
    owner text DEFAULT 'core'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: decision_models; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.decision_models (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    provider text NOT NULL,
    model text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    connection_id uuid,
    CONSTRAINT decision_models_connection_shape CHECK ((((provider = 'openrouter-decisions'::text) AND (connection_id IS NULL)) OR ((provider = 'llm-connection'::text) AND (connection_id IS NOT NULL)))),
    CONSTRAINT decision_models_provider_check CHECK ((provider = ANY (ARRAY['openrouter-decisions'::text, 'llm-connection'::text])))
);


--
-- Name: document_chunks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.document_chunks (
    chunk_id uuid DEFAULT gen_random_uuid() NOT NULL,
    doc_id uuid NOT NULL,
    user_id uuid NOT NULL,
    ordinal integer NOT NULL,
    heading_path text,
    content text NOT NULL,
    vector_embed public.vector,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL
);

ALTER TABLE ONLY public.document_chunks FORCE ROW LEVEL SECURITY;


--
-- Name: documents; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.documents (
    doc_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    repo text NOT NULL,
    file_path text NOT NULL,
    last_synced_sha text,
    vector_embed public.vector,
    summary_short text,
    status text DEFAULT 'fresh'::text NOT NULL,
    title text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    source_url text,
    site_name text,
    author text,
    published_at timestamp with time zone,
    CONSTRAINT documents_status_check CHECK ((status = ANY (ARRAY['fresh'::text, 'stale'::text])))
);

ALTER TABLE ONLY public.documents FORCE ROW LEVEL SECURITY;


--
-- Name: embedding_spaces; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.embedding_spaces (
    space_id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    provider text NOT NULL,
    model text NOT NULL,
    dimension integer NOT NULL,
    status text DEFAULT 'inactive'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    activated_at timestamp with time zone,
    CONSTRAINT embedding_spaces_dimension_check CHECK ((dimension > 0)),
    CONSTRAINT embedding_spaces_provider_check CHECK ((provider = ANY (ARRAY['voyage'::text, 'openai'::text]))),
    CONSTRAINT embedding_spaces_status_check CHECK ((status = ANY (ARRAY['active'::text, 'inactive'::text])))
);


--
-- Name: embedding_transfers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.embedding_transfers (
    transfer_id uuid DEFAULT gen_random_uuid() NOT NULL,
    target_space_id uuid NOT NULL,
    previous_space_id uuid,
    status text DEFAULT 'pending'::text NOT NULL,
    total_rows integer DEFAULT 0 NOT NULL,
    embedded_rows integer DEFAULT 0 NOT NULL,
    estimated_tokens bigint DEFAULT 0 NOT NULL,
    processed_tokens bigint DEFAULT 0 NOT NULL,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    started_at timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    CONSTRAINT embedding_transfers_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'running'::text, 'paused'::text, 'completed'::text, 'failed'::text, 'cancelled'::text])))
);


--
-- Name: embeddings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.embeddings (
    subject_kind text NOT NULL,
    subject_id uuid NOT NULL,
    space_id uuid NOT NULL,
    user_id uuid NOT NULL,
    vector public.vector NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT embeddings_subject_kind_check CHECK ((subject_kind = ANY (ARRAY['document'::text, 'document_chunk'::text, 'chat_chunk'::text, 'note'::text])))
);

ALTER TABLE ONLY public.embeddings FORCE ROW LEVEL SECURITY;


--
-- Name: entities; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.entities (
    entity_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    kind text NOT NULL,
    canonical_name text NOT NULL,
    sort_name text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT entities_kind_check CHECK ((kind = ANY (ARRAY['person'::text, 'organisation'::text])))
);

ALTER TABLE ONLY public.entities FORCE ROW LEVEL SECURITY;


--
-- Name: entity_aliases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.entity_aliases (
    alias_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    entity_id uuid NOT NULL,
    alias_kind text NOT NULL,
    alias_value text NOT NULL,
    source text NOT NULL,
    source_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT entity_aliases_alias_kind_check CHECK ((alias_kind = ANY (ARRAY['email'::text, 'merchant_name'::text, 'name'::text])))
);

ALTER TABLE ONLY public.entity_aliases FORCE ROW LEVEL SECURITY;


--
-- Name: events; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.events (
    event_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    kind text NOT NULL,
    occurred_at timestamp with time zone NOT NULL,
    subject_entity_id uuid,
    source text NOT NULL,
    source_id text NOT NULL,
    title text NOT NULL,
    summary text,
    payload jsonb DEFAULT '{}'::jsonb NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT events_kind_check CHECK ((kind = ANY (ARRAY['email.received'::text, 'calendar.event'::text, 'purchase'::text])))
);

ALTER TABLE ONLY public.events FORCE ROW LEVEL SECURITY;


--
-- Name: folders; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.folders (
    folder_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    parent_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.folders FORCE ROW LEVEL SECURITY;


--
-- Name: grounding_connections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.grounding_connections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    kind text NOT NULL,
    model text NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT grounding_connections_kind_check CHECK ((kind = ANY (ARRAY['gemini-grounding'::text, 'exa'::text])))
);


--
-- Name: image_connections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.image_connections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    kind text NOT NULL,
    model text NOT NULL,
    api_key_ciphertext text,
    base_url text,
    width integer DEFAULT 1344 NOT NULL,
    height integer DEFAULT 768 NOT NULL,
    sampling_steps integer DEFAULT 30 NOT NULL,
    cfg_scale numeric DEFAULT 7.0 NOT NULL,
    sampler_name text,
    purpose text DEFAULT 'background'::text NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT image_connections_credential_shape CHECK (
CASE kind
    WHEN 'comfyui'::text THEN true
    ELSE ((api_key_ciphertext IS NOT NULL) AND (length(api_key_ciphertext) > 0))
END),
    CONSTRAINT image_connections_kind_check CHECK ((kind = ANY (ARRAY['runware'::text, 'fal-ai'::text, 'pollinations'::text, 'comfyui'::text, 'openai-images'::text]))),
    CONSTRAINT image_connections_purpose_check CHECK ((purpose = ANY (ARRAY['background'::text, 'portrait'::text, 'bgrm'::text])))
);


--
-- Name: key_consumers; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.key_consumers (
    kind text NOT NULL,
    name text NOT NULL,
    plugin_id text NOT NULL,
    first_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT key_consumers_kind_check CHECK ((kind = ANY (ARRAY['setting'::text, 'credential'::text, 'user_credential'::text, 'user_integration_setting'::text])))
);


--
-- Name: list_items; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.list_items (
    item_id uuid DEFAULT gen_random_uuid() NOT NULL,
    list_id uuid NOT NULL,
    user_id uuid NOT NULL,
    item_name text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    completed_at timestamp with time zone,
    section text,
    due_at timestamp with time zone,
    priority text,
    product_id uuid,
    amount numeric,
    unit text,
    amount_base numeric,
    estimated boolean DEFAULT false NOT NULL,
    raw_line text,
    archived_at timestamp with time zone,
    added_by uuid,
    completed_by uuid,
    needed_for text[] DEFAULT '{}'::text[] NOT NULL,
    needed_for_entry_ids uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    CONSTRAINT list_items_priority_check CHECK ((priority = ANY (ARRAY['P1'::text, 'P2'::text, 'P3'::text])))
);

ALTER TABLE ONLY public.list_items FORCE ROW LEVEL SECURITY;


--
-- Name: lists; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.lists (
    list_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    section_order text[] DEFAULT '{}'::text[] NOT NULL,
    show_priority boolean DEFAULT false NOT NULL,
    show_due_dates boolean DEFAULT false NOT NULL,
    is_shopping boolean DEFAULT false NOT NULL,
    done_retention_days integer,
    shared_with uuid[] DEFAULT '{}'::uuid[] NOT NULL,
    CONSTRAINT lists_done_retention_days_check CHECK (((done_retention_days IS NULL) OR (done_retention_days >= 0)))
);

ALTER TABLE ONLY public.lists FORCE ROW LEVEL SECURITY;


--
-- Name: llm_calls; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.llm_calls (
    call_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    kind text NOT NULL,
    task_id text NOT NULL,
    job_id uuid,
    outcome text NOT NULL,
    prompt_tokens integer,
    completion_tokens integer,
    total_tokens integer,
    reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    model text,
    connection_id uuid,
    connection_name text,
    cached_input_tokens integer,
    cache_write_tokens integer,
    reasoning_tokens integer,
    cost_usd numeric(12,6),
    turn_id uuid,
    CONSTRAINT llm_calls_kind_check CHECK ((kind = ANY (ARRAY['chat'::text, 'agent_routine'::text, 'system'::text]))),
    CONSTRAINT llm_calls_outcome_check CHECK ((outcome = ANY (ARRAY['ok'::text, 'refused'::text, 'error'::text])))
);


--
-- Name: llm_connections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.llm_connections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    kind text NOT NULL,
    model text NOT NULL,
    api_key_ciphertext text,
    base_url text,
    supports_vision boolean DEFAULT false NOT NULL,
    provider_order jsonb,
    allow_fallbacks boolean DEFAULT true NOT NULL,
    quantizations jsonb,
    is_active boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    reasoning_history text DEFAULT 'tool-call-turns'::text NOT NULL,
    CONSTRAINT llm_connections_credential_shape CHECK (
CASE kind
    WHEN 'anthropic'::text THEN ((api_key_ciphertext IS NOT NULL) AND (length(api_key_ciphertext) > 0))
    WHEN 'openai-compatible'::text THEN ((api_key_ciphertext IS NOT NULL) AND (length(api_key_ciphertext) > 0))
    ELSE (api_key_ciphertext IS NULL)
END),
    CONSTRAINT llm_connections_kind_check CHECK ((kind = ANY (ARRAY['anthropic'::text, 'openai-compatible'::text, 'openrouter'::text, 'deepseek'::text, 'opendesign'::text, 'opencode-go'::text, 'gemini'::text]))),
    CONSTRAINT llm_connections_reasoning_history_check CHECK ((reasoning_history = ANY (ARRAY['enabled'::text, 'tool-call-turns'::text, 'disabled'::text])))
);


--
-- Name: meal_plan_entries; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.meal_plan_entries (
    plan_entry_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    recipe_id uuid NOT NULL,
    planned_date date NOT NULL,
    meal_label text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    target_servings numeric,
    shopping_generated_at timestamp with time zone
);

ALTER TABLE ONLY public.meal_plan_entries FORCE ROW LEVEL SECURITY;


--
-- Name: member_role_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.member_role_audit (
    id bigint NOT NULL,
    at timestamp with time zone DEFAULT now() NOT NULL,
    user_id uuid NOT NULL,
    is_admin boolean,
    private_sections boolean,
    changed_by text DEFAULT SESSION_USER NOT NULL
);


--
-- Name: member_role_audit_id_seq; Type: SEQUENCE; Schema: public; Owner: -
--

CREATE SEQUENCE public.member_role_audit_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;


--
-- Name: member_role_audit_id_seq; Type: SEQUENCE OWNED BY; Schema: public; Owner: -
--

ALTER SEQUENCE public.member_role_audit_id_seq OWNED BY public.member_role_audit.id;


--
-- Name: notes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notes (
    note_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    title text DEFAULT 'Untitled note'::text NOT NULL,
    content text DEFAULT ''::text NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    reminder_at timestamp with time zone,
    state text DEFAULT 'active'::text NOT NULL,
    CONSTRAINT notes_state_check CHECK ((state = ANY (ARRAY['active'::text, 'pinned'::text, 'archived'::text])))
);

ALTER TABLE ONLY public.notes FORCE ROW LEVEL SECURITY;


--
-- Name: notification_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notification_logs (
    notification_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    provider text NOT NULL,
    target text NOT NULL,
    title text NOT NULL,
    body text NOT NULL,
    priority text DEFAULT 'default'::text NOT NULL,
    status text NOT NULL,
    error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT notification_logs_priority_check CHECK ((priority = ANY (ARRAY['low'::text, 'default'::text, 'high'::text, 'urgent'::text]))),
    CONSTRAINT notification_logs_provider_check CHECK ((provider = 'ntfy'::text)),
    CONSTRAINT notification_logs_status_check CHECK ((status = ANY (ARRAY['sent'::text, 'failed'::text, 'rate_limited'::text, 'disabled'::text])))
);

ALTER TABLE ONLY public.notification_logs FORCE ROW LEVEL SECURITY;


--
-- Name: notion_sync_map; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.notion_sync_map (
    sync_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    source_table text NOT NULL,
    source_row_id uuid NOT NULL,
    notion_database_id text NOT NULL,
    notion_page_id text NOT NULL,
    last_synced_at timestamp with time zone
);

ALTER TABLE ONLY public.notion_sync_map FORCE ROW LEVEL SECURITY;


--
-- Name: orchestrator_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.orchestrator_settings (
    key text NOT NULL,
    value text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: plugin_assets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.plugin_assets (
    plugin_id text NOT NULL,
    kind text NOT NULL,
    identifier text NOT NULL,
    droppable boolean DEFAULT true NOT NULL,
    purge_order integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT plugin_assets_kind_check CHECK ((kind = ANY (ARRAY['table'::text, 'setting'::text, 'credential'::text, 'user_credential'::text, 'user_integration_setting'::text, 'file'::text])))
);


--
-- Name: plugin_data_version; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.plugin_data_version (
    plugin_id text NOT NULL,
    version text NOT NULL,
    recorded_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: plugin_state; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.plugin_state (
    plugin_id text NOT NULL,
    enabled boolean NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_by uuid
);


--
-- Name: product_aliases; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.product_aliases (
    product_id uuid NOT NULL,
    user_id uuid NOT NULL,
    alias text NOT NULL,
    CONSTRAINT product_aliases_alias_check CHECK ((btrim(alias) <> ''::text))
);

ALTER TABLE ONLY public.product_aliases FORCE ROW LEVEL SECURITY;


--
-- Name: products; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.products (
    product_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    buying_unit text NOT NULL,
    unit_factors jsonb DEFAULT '{}'::jsonb NOT NULL,
    pantry boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT products_buying_unit_check CHECK ((btrim(buying_unit) <> ''::text)),
    CONSTRAINT products_name_check CHECK ((btrim(name) <> ''::text))
);

ALTER TABLE ONLY public.products FORCE ROW LEVEL SECURITY;


--
-- Name: prompt_presets; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.prompt_presets (
    preset_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    content text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.prompt_presets FORCE ROW LEVEL SECURITY;


--
-- Name: prompt_stack_slots; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.prompt_stack_slots (
    slot_id uuid DEFAULT gen_random_uuid() NOT NULL,
    stack_id uuid NOT NULL,
    "position" integer NOT NULL,
    slot_type text NOT NULL,
    marker_key text,
    enabled boolean DEFAULT true NOT NULL,
    label text,
    tag_enabled boolean DEFAULT false NOT NULL,
    group_name text,
    custom_content text,
    CONSTRAINT prompt_stack_slots_shape CHECK ((((slot_type = 'marker'::text) AND (marker_key IS NOT NULL) AND (custom_content IS NULL)) OR ((slot_type = 'custom'::text) AND (marker_key IS NULL) AND (custom_content IS NOT NULL)))),
    CONSTRAINT prompt_stack_slots_slot_type_check CHECK ((slot_type = ANY (ARRAY['marker'::text, 'custom'::text])))
);

ALTER TABLE ONLY public.prompt_stack_slots FORCE ROW LEVEL SECURITY;


--
-- Name: prompt_stacks; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.prompt_stacks (
    stack_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    name text NOT NULL,
    is_builtin boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.prompt_stacks FORCE ROW LEVEL SECURITY;


--
-- Name: provider_credentials; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.provider_credentials (
    name text NOT NULL,
    ciphertext text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    label text
);


--
-- Name: python_runs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.python_runs (
    run_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    chat_id uuid,
    task_id text NOT NULL,
    code text NOT NULL,
    sql text,
    status text NOT NULL,
    duration_ms integer,
    error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    CONSTRAINT python_runs_status_check CHECK ((status = ANY (ARRAY['attempted'::text, 'succeeded'::text, 'failed'::text, 'timeout'::text])))
);

ALTER TABLE ONLY public.python_runs FORCE ROW LEVEL SECURITY;


--
-- Name: recipe_batches; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.recipe_batches (
    batch_id uuid DEFAULT gen_random_uuid() NOT NULL,
    version_id uuid NOT NULL,
    made_on date NOT NULL,
    note text,
    plan_entry_id uuid,
    created_by uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.recipe_batches FORCE ROW LEVEL SECURITY;


--
-- Name: recipe_versions; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.recipe_versions (
    version_id uuid DEFAULT gen_random_uuid() NOT NULL,
    recipe_id uuid NOT NULL,
    version_no integer NOT NULL,
    name text,
    note text,
    snapshot jsonb NOT NULL,
    parent_version_id uuid,
    author_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT recipe_versions_version_no_check CHECK ((version_no >= 1))
);

ALTER TABLE ONLY public.recipe_versions FORCE ROW LEVEL SECURITY;


--
-- Name: recipes_meals; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.recipes_meals (
    recipe_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    meal_name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    ingredients jsonb DEFAULT '[]'::jsonb NOT NULL,
    instructions jsonb DEFAULT '[]'::jsonb NOT NULL,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    prep_time text,
    cook_time text,
    servings text,
    source_url text,
    base_servings numeric,
    ingredient_structure_version integer,
    is_favorite boolean DEFAULT false NOT NULL,
    rating smallint,
    current_version_id uuid,
    forked_from_recipe_id uuid,
    forked_from_name text,
    CONSTRAINT recipes_meals_rating_range CHECK (((rating IS NULL) OR ((rating >= 1) AND (rating <= 5))))
);

ALTER TABLE ONLY public.recipes_meals FORCE ROW LEVEL SECURITY;


--
-- Name: recovery_checkpoints; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.recovery_checkpoints (
    checkpoint_id uuid NOT NULL,
    sql_audit_id uuid NOT NULL,
    user_id uuid NOT NULL,
    status text NOT NULL,
    object_key text,
    bytes bigint,
    sha256 text,
    db_size_bytes bigint,
    pg_version text,
    worker_id text,
    error text,
    pinned boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    claimed_at timestamp with time zone,
    ready_at timestamp with time zone,
    verified_at timestamp with time zone,
    deleted_at timestamp with time zone,
    CONSTRAINT recovery_checkpoints_status_check CHECK ((status = ANY (ARRAY['requested'::text, 'claimed'::text, 'ready'::text, 'failed'::text, 'expired'::text])))
);


--
-- Name: recovery_worker_heartbeat; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.recovery_worker_heartbeat (
    worker_id text NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: scheduled_jobs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.scheduled_jobs (
    job_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    title text NOT NULL,
    classification text DEFAULT 'alarm'::text NOT NULL,
    schedule_kind text NOT NULL,
    time_of_day text,
    timezone text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    last_run_at timestamp with time zone,
    next_run_at timestamp with time zone NOT NULL,
    linked_chat_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    instructions text,
    max_runs_per_day integer DEFAULT 5 NOT NULL,
    max_tokens_per_day integer DEFAULT 50000 NOT NULL,
    capped_reason text,
    cron_expression text,
    interval_seconds integer,
    last_outcome text,
    last_output text,
    retry_at timestamp with time zone,
    expires_at timestamp with time zone,
    run_count integer DEFAULT 0 NOT NULL,
    failed_count integer DEFAULT 0 NOT NULL,
    CONSTRAINT scheduled_jobs_classification_check CHECK ((classification = ANY (ARRAY['alarm'::text, 'agent_routine'::text]))),
    CONSTRAINT scheduled_jobs_interval_positive CHECK (((interval_seconds IS NULL) OR (interval_seconds >= 60))),
    CONSTRAINT scheduled_jobs_kind_fields CHECK ((((schedule_kind = 'once'::text) AND (time_of_day IS NULL) AND (cron_expression IS NULL) AND (interval_seconds IS NULL)) OR ((schedule_kind = 'daily'::text) AND (time_of_day IS NOT NULL) AND (cron_expression IS NULL) AND (interval_seconds IS NULL)) OR ((schedule_kind = 'cron'::text) AND (cron_expression IS NOT NULL) AND (time_of_day IS NULL) AND (interval_seconds IS NULL)) OR ((schedule_kind = 'interval'::text) AND (interval_seconds IS NOT NULL) AND (time_of_day IS NULL) AND (cron_expression IS NULL)))),
    CONSTRAINT scheduled_jobs_last_outcome_check CHECK (((last_outcome IS NULL) OR (last_outcome = ANY (ARRAY['fired'::text, 'late'::text, 'skipped'::text, 'failed'::text, 'expired'::text])))),
    CONSTRAINT scheduled_jobs_routine_fields CHECK (((classification <> 'agent_routine'::text) OR ((instructions IS NOT NULL) AND (linked_chat_id IS NOT NULL)))),
    CONSTRAINT scheduled_jobs_schedule_kind_check CHECK ((schedule_kind = ANY (ARRAY['once'::text, 'daily'::text, 'cron'::text, 'interval'::text]))),
    CONSTRAINT scheduled_jobs_status_check CHECK ((status = ANY (ARRAY['active'::text, 'completed'::text, 'cancelled'::text, 'capped'::text, 'paused'::text])))
);

ALTER TABLE ONLY public.scheduled_jobs FORCE ROW LEVEL SECURITY;


--
-- Name: setting_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.setting_keys (
    key text NOT NULL,
    owner text DEFAULT 'core'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: shopping_logs; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.shopping_logs (
    log_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    recipe_id uuid,
    "timestamp" timestamp with time zone DEFAULT now() NOT NULL,
    item_name text NOT NULL,
    is_staple boolean DEFAULT false NOT NULL
);

ALTER TABLE ONLY public.shopping_logs FORCE ROW LEVEL SECURITY;


--
-- Name: sql_audit; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.sql_audit (
    sql_audit_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    task_id text NOT NULL,
    unattended boolean DEFAULT false NOT NULL,
    statement text NOT NULL,
    status text NOT NULL,
    command text,
    row_count integer,
    duration_ms integer,
    error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    finished_at timestamp with time zone,
    CONSTRAINT sql_audit_status_check CHECK ((status = ANY (ARRAY['attempted'::text, 'succeeded'::text, 'failed'::text])))
);

ALTER TABLE ONLY public.sql_audit FORCE ROW LEVEL SECURITY;


--
-- Name: table_ownership; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.table_ownership (
    table_name text NOT NULL,
    plugin_id text,
    purge_order integer DEFAULT 0 NOT NULL,
    droppable boolean DEFAULT true NOT NULL,
    note text
);


--
-- Name: tool_calls; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.tool_calls (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    tool_name text NOT NULL,
    domain_id text,
    kind text NOT NULL,
    task_id text NOT NULL,
    turn_id text,
    outcome text NOT NULL,
    latency_ms integer NOT NULL,
    error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT tool_calls_kind_check CHECK ((kind = ANY (ARRAY['chat'::text, 'agent_routine'::text, 'system'::text]))),
    CONSTRAINT tool_calls_latency_ms_check CHECK ((latency_ms >= 0)),
    CONSTRAINT tool_calls_outcome_check CHECK ((outcome = ANY (ARRAY['ok'::text, 'error'::text])))
);


--
-- Name: unstructured_notes; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.unstructured_notes (
    note_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    raw_text text NOT NULL,
    vector_embed public.vector,
    auto_tags text[] DEFAULT '{}'::text[] NOT NULL,
    pinned_tags text[] DEFAULT '{}'::text[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    category text,
    summary_short text
);

ALTER TABLE ONLY public.unstructured_notes FORCE ROW LEVEL SECURITY;


--
-- Name: user_credential_names; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_credential_names (
    name text NOT NULL,
    owner text DEFAULT 'core'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: user_credentials; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_credentials (
    user_id uuid NOT NULL,
    name text NOT NULL,
    ciphertext text NOT NULL,
    label text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.user_credentials FORCE ROW LEVEL SECURITY;


--
-- Name: user_github_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_github_settings (
    user_id uuid NOT NULL,
    write_enabled boolean DEFAULT false NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.user_github_settings FORCE ROW LEVEL SECURITY;


--
-- Name: user_integration_setting_keys; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_integration_setting_keys (
    key text NOT NULL,
    owner text DEFAULT 'core'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);


--
-- Name: user_integration_settings; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.user_integration_settings (
    user_id uuid NOT NULL,
    key text NOT NULL,
    value text NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.user_integration_settings FORCE ROW LEVEL SECURITY;


--
-- Name: users; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.users (
    user_id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    default_prompt_stack_id uuid,
    is_admin boolean DEFAULT false NOT NULL,
    email text,
    email_synced_at timestamp with time zone,
    private_sections boolean DEFAULT false NOT NULL,
    CONSTRAINT users_email_system_row_check CHECK (((user_id <> '00000000-0000-0000-0000-000000000000'::uuid) OR (email IS NULL)))
);


--
-- Name: vision_connections; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.vision_connections (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    kind text NOT NULL,
    model text NOT NULL,
    is_active boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT vision_connections_kind_check CHECK ((kind = ANY (ARRAY['opencode-go'::text, 'opencode'::text, 'gemini'::text, 'openrouter'::text])))
);


--
-- Name: vision_image_lines; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.vision_image_lines (
    line_id uuid DEFAULT gen_random_uuid() NOT NULL,
    image_id uuid NOT NULL,
    user_id uuid NOT NULL,
    line_no integer NOT NULL,
    code text,
    line_text text,
    description text,
    pack_qty numeric(10,3) DEFAULT 1 NOT NULL,
    size_value numeric(10,3),
    size_unit text DEFAULT 'each'::text NOT NULL,
    quantity numeric(12,3) GENERATED ALWAYS AS (
CASE
    WHEN (size_value IS NULL) THEN pack_qty
    ELSE (pack_qty * size_value)
END) STORED,
    amount numeric(12,2),
    tax_code text,
    tags text[] DEFAULT '{}'::text[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT purchase_lines_size_unit_check CHECK ((size_unit = ANY (ARRAY['g'::text, 'ml'::text, 'each'::text])))
);

ALTER TABLE ONLY public.vision_image_lines FORCE ROW LEVEL SECURITY;


--
-- Name: vision_images; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.vision_images (
    image_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    image_sha256 text,
    source_ref text,
    doc_type text DEFAULT 'receipt'::text NOT NULL,
    merchant text,
    merchant_category text,
    purchased_at timestamp with time zone,
    currency text DEFAULT 'AUD'::text NOT NULL,
    printed_subtotal numeric(12,2),
    printed_total numeric(12,2),
    computed_sum numeric(12,2),
    difference numeric(12,2) GENERATED ALWAYS AS ((printed_total - computed_sum)) STORED,
    balance_status text DEFAULT 'ok'::text NOT NULL,
    tax_summary text,
    uncertain_fields text[] DEFAULT '{}'::text[] NOT NULL,
    raw_json jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    image_type text,
    primary_content text,
    description text,
    transcription text,
    description_detailed text,
    prompt_tokens integer,
    completion_tokens integer,
    reasoning_tokens integer,
    cost_usd numeric(12,6),
    image_path text,
    model_id text,
    prompt_chars integer,
    CONSTRAINT purchases_balance_status_check CHECK ((balance_status = ANY (ARRAY['ok'::text, 'flagged'::text, 'unverified'::text]))),
    CONSTRAINT purchases_doc_type_check CHECK ((doc_type = ANY (ARRAY['receipt'::text, 'invoice'::text, 'subscription'::text, 'other'::text]))),
    CONSTRAINT purchases_merchant_category_check CHECK (((merchant_category IS NULL) OR (merchant_category = ANY (ARRAY['grocery'::text, 'restaurant'::text, 'cafe'::text, 'fuel'::text, 'parking'::text, 'retail'::text, 'services'::text, 'insurance'::text, 'streaming'::text, 'software'::text, 'utilities'::text, 'other'::text])))),
    CONSTRAINT vision_images_image_type_check CHECK (((image_type IS NULL) OR (image_type = ANY (ARRAY['receipt'::text, 'document'::text, 'scene'::text])))),
    CONSTRAINT vision_images_primary_content_check CHECK (((primary_content IS NULL) OR (primary_content = ANY (ARRAY['text'::text, 'mixed'::text, 'non-text'::text]))))
);

ALTER TABLE ONLY public.vision_images FORCE ROW LEVEL SECURITY;


--
-- Name: vision_image_costs; Type: VIEW; Schema: public; Owner: -
--

CREATE VIEW public.vision_image_costs AS
 SELECT l.line_id,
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
        CASE
            WHEN ((l.amount IS NULL) OR (l.quantity IS NULL) OR (l.quantity = (0)::numeric)) THEN NULL::numeric
            WHEN (l.size_value IS NULL) THEN (l.amount / l.quantity)
            WHEN (l.size_unit = 'g'::text) THEN ((l.amount / l.quantity) * (100)::numeric)
            WHEN (l.size_unit = 'ml'::text) THEN ((l.amount / l.quantity) * (100)::numeric)
            ELSE (l.amount / l.quantity)
        END AS unit_cost,
        CASE
            WHEN (l.size_value IS NULL) THEN 'per_item'::text
            WHEN (l.size_unit = 'g'::text) THEN 'per_100g'::text
            WHEN (l.size_unit = 'ml'::text) THEN 'per_100ml'::text
            ELSE 'per_item'::text
        END AS unit_basis
   FROM (public.vision_image_lines l
     JOIN public.vision_images i ON ((i.image_id = l.image_id)));


--
-- Name: whatsapp_chats; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.whatsapp_chats (
    chat_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    wa_chat_id text NOT NULL,
    kind text DEFAULT 'dm'::text NOT NULL,
    title text,
    participant_count integer,
    last_message_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT whatsapp_chats_kind_check CHECK ((kind = ANY (ARRAY['dm'::text, 'group'::text, 'self'::text, 'other'::text])))
);

ALTER TABLE ONLY public.whatsapp_chats FORCE ROW LEVEL SECURITY;


--
-- Name: whatsapp_links; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.whatsapp_links (
    link_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    message_id uuid NOT NULL,
    url text NOT NULL,
    title text,
    description text,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE ONLY public.whatsapp_links FORCE ROW LEVEL SECURITY;


--
-- Name: whatsapp_media_extracts; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.whatsapp_media_extracts (
    extract_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    message_id uuid NOT NULL,
    kind text NOT NULL,
    text text,
    summary text,
    structured jsonb,
    model text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    search tsvector GENERATED ALWAYS AS (to_tsvector('english'::regconfig, ((COALESCE(text, ''::text) || ' '::text) || COALESCE(summary, ''::text)))) STORED,
    CONSTRAINT whatsapp_media_extracts_kind_check CHECK ((kind = ANY (ARRAY['ocr'::text, 'vision'::text, 'document'::text])))
);

ALTER TABLE ONLY public.whatsapp_media_extracts FORCE ROW LEVEL SECURITY;


--
-- Name: whatsapp_messages; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.whatsapp_messages (
    message_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    chat_id uuid NOT NULL,
    wa_message_id text NOT NULL,
    sender_jid text,
    sender_name text,
    from_me boolean DEFAULT false NOT NULL,
    sent_at timestamp with time zone NOT NULL,
    kind text DEFAULT 'text'::text NOT NULL,
    body text,
    caption text,
    quoted_wa_message_id text,
    media_mime text,
    media_file_name text,
    media_size_bytes bigint,
    media_duration_seconds integer,
    media_state text,
    is_bot boolean DEFAULT false NOT NULL,
    deleted_at timestamp with time zone,
    edited_at timestamp with time zone,
    ingested_at timestamp with time zone DEFAULT now() NOT NULL,
    search tsvector GENERATED ALWAYS AS (to_tsvector('english'::regconfig, ((COALESCE(body, ''::text) || ' '::text) || COALESCE(caption, ''::text)))) STORED,
    CONSTRAINT whatsapp_messages_kind_check CHECK ((kind = ANY (ARRAY['text'::text, 'image'::text, 'video'::text, 'document'::text, 'voice'::text, 'sticker'::text, 'system'::text, 'other'::text]))),
    CONSTRAINT whatsapp_messages_media_state_check CHECK ((media_state = ANY (ARRAY['skipped'::text, 'available'::text, 'expired'::text])))
);

ALTER TABLE ONLY public.whatsapp_messages FORCE ROW LEVEL SECURITY;


--
-- Name: workspace_memory; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.workspace_memory (
    memory_id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    source_chat_id uuid,
    content text NOT NULL,
    source text DEFAULT 'inferred'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT workspace_memory_source_check CHECK ((source = ANY (ARRAY['inferred'::text, 'user'::text])))
);

ALTER TABLE ONLY public.workspace_memory FORCE ROW LEVEL SECURITY;


--
-- Name: member_role_audit id; Type: DEFAULT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_role_audit ALTER COLUMN id SET DEFAULT nextval('public.member_role_audit_id_seq'::regclass);


--
-- Name: active_timers active_timers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.active_timers
    ADD CONSTRAINT active_timers_pkey PRIMARY KEY (timer_id);


--
-- Name: analysis_artifacts analysis_artifacts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.analysis_artifacts
    ADD CONSTRAINT analysis_artifacts_pkey PRIMARY KEY (artifact_id);


--
-- Name: applied_migrations applied_migrations_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.applied_migrations
    ADD CONSTRAINT applied_migrations_pkey PRIMARY KEY (plugin_id, filename);


--
-- Name: calendar_events calendar_events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_events
    ADD CONSTRAINT calendar_events_pkey PRIMARY KEY (event_id);


--
-- Name: calendar_google_sync_map calendar_google_sync_map_event_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_google_sync_map
    ADD CONSTRAINT calendar_google_sync_map_event_id_key UNIQUE (event_id);


--
-- Name: calendar_google_sync_map calendar_google_sync_map_google_event_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_google_sync_map
    ADD CONSTRAINT calendar_google_sync_map_google_event_id_key UNIQUE (google_event_id);


--
-- Name: calendar_google_sync_map calendar_google_sync_map_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_google_sync_map
    ADD CONSTRAINT calendar_google_sync_map_pkey PRIMARY KEY (sync_id);


--
-- Name: chat_chunks chat_chunks_chat_id_ordinal_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_chunks
    ADD CONSTRAINT chat_chunks_chat_id_ordinal_key UNIQUE (chat_id, ordinal);


--
-- Name: chat_chunks chat_chunks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_chunks
    ADD CONSTRAINT chat_chunks_pkey PRIMARY KEY (chunk_id);


--
-- Name: chat_memory_entries chat_memory_entries_chat_id_topic_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_memory_entries
    ADD CONSTRAINT chat_memory_entries_chat_id_topic_key_key UNIQUE (chat_id, topic_key);


--
-- Name: chat_memory_entries chat_memory_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_memory_entries
    ADD CONSTRAINT chat_memory_entries_pkey PRIMARY KEY (entry_id);


--
-- Name: chat_message_images chat_message_images_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_message_images
    ADD CONSTRAINT chat_message_images_pkey PRIMARY KEY (image_id);


--
-- Name: chat_message_swipes chat_message_swipes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_message_swipes
    ADD CONSTRAINT chat_message_swipes_pkey PRIMARY KEY (swipe_id);


--
-- Name: chat_message_thumbnails chat_message_thumbnails_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_message_thumbnails
    ADD CONSTRAINT chat_message_thumbnails_pkey PRIMARY KEY (thumbnail_id);


--
-- Name: chat_messages chat_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_pkey PRIMARY KEY (message_id);


--
-- Name: chat_sessions chat_sessions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_sessions
    ADD CONSTRAINT chat_sessions_pkey PRIMARY KEY (chat_id);


--
-- Name: chat_sync_points chat_sync_points_chat_id_last_message_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_sync_points
    ADD CONSTRAINT chat_sync_points_chat_id_last_message_id_key UNIQUE (chat_id, last_message_id);


--
-- Name: chat_sync_points chat_sync_points_chat_id_ordinal_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_sync_points
    ADD CONSTRAINT chat_sync_points_chat_id_ordinal_key UNIQUE (chat_id, ordinal);


--
-- Name: chat_sync_points chat_sync_points_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_sync_points
    ADD CONSTRAINT chat_sync_points_pkey PRIMARY KEY (sync_id);


--
-- Name: chat_themes chat_themes_chat_id_theme_key_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_themes
    ADD CONSTRAINT chat_themes_chat_id_theme_key_key UNIQUE (chat_id, theme_key);


--
-- Name: chat_themes chat_themes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_themes
    ADD CONSTRAINT chat_themes_pkey PRIMARY KEY (theme_id);


--
-- Name: chat_turns chat_turns_chat_id_request_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_turns
    ADD CONSTRAINT chat_turns_chat_id_request_id_key UNIQUE (chat_id, request_id);


--
-- Name: chat_turns chat_turns_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_turns
    ADD CONSTRAINT chat_turns_pkey PRIMARY KEY (turn_id);


--
-- Name: checklist_item_completions checklist_item_completions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_item_completions
    ADD CONSTRAINT checklist_item_completions_pkey PRIMARY KEY (item_id, occurrence_date);


--
-- Name: checklist_items checklist_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_items
    ADD CONSTRAINT checklist_items_pkey PRIMARY KEY (item_id);


--
-- Name: checklists checklists_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklists
    ADD CONSTRAINT checklists_pkey PRIMARY KEY (checklist_id);


--
-- Name: credential_names credential_names_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.credential_names
    ADD CONSTRAINT credential_names_pkey PRIMARY KEY (name);


--
-- Name: decision_models decision_models_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.decision_models
    ADD CONSTRAINT decision_models_name_key UNIQUE (name);


--
-- Name: decision_models decision_models_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.decision_models
    ADD CONSTRAINT decision_models_pkey PRIMARY KEY (id);


--
-- Name: document_chunks document_chunks_doc_id_ordinal_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_chunks
    ADD CONSTRAINT document_chunks_doc_id_ordinal_key UNIQUE (doc_id, ordinal);


--
-- Name: document_chunks document_chunks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_chunks
    ADD CONSTRAINT document_chunks_pkey PRIMARY KEY (chunk_id);


--
-- Name: documents documents_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_pkey PRIMARY KEY (doc_id);


--
-- Name: documents documents_repo_file_path_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_repo_file_path_key UNIQUE (repo, file_path);


--
-- Name: embedding_spaces embedding_spaces_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embedding_spaces
    ADD CONSTRAINT embedding_spaces_name_key UNIQUE (name);


--
-- Name: embedding_spaces embedding_spaces_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embedding_spaces
    ADD CONSTRAINT embedding_spaces_pkey PRIMARY KEY (space_id);


--
-- Name: embedding_transfers embedding_transfers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embedding_transfers
    ADD CONSTRAINT embedding_transfers_pkey PRIMARY KEY (transfer_id);


--
-- Name: embeddings embeddings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embeddings
    ADD CONSTRAINT embeddings_pkey PRIMARY KEY (subject_kind, subject_id, space_id);


--
-- Name: entities entities_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entities
    ADD CONSTRAINT entities_pkey PRIMARY KEY (entity_id);


--
-- Name: entity_aliases entity_aliases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entity_aliases
    ADD CONSTRAINT entity_aliases_pkey PRIMARY KEY (alias_id);


--
-- Name: entity_aliases entity_aliases_user_alias_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entity_aliases
    ADD CONSTRAINT entity_aliases_user_alias_unique UNIQUE (user_id, alias_kind, alias_value);


--
-- Name: events events_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_pkey PRIMARY KEY (event_id);


--
-- Name: events events_user_source_source_id_unique; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_user_source_source_id_unique UNIQUE (user_id, source, source_id);


--
-- Name: folders folders_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folders
    ADD CONSTRAINT folders_pkey PRIMARY KEY (folder_id);


--
-- Name: grounding_connections grounding_connections_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grounding_connections
    ADD CONSTRAINT grounding_connections_name_key UNIQUE (name);


--
-- Name: grounding_connections grounding_connections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.grounding_connections
    ADD CONSTRAINT grounding_connections_pkey PRIMARY KEY (id);


--
-- Name: image_connections image_connections_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.image_connections
    ADD CONSTRAINT image_connections_name_key UNIQUE (name);


--
-- Name: image_connections image_connections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.image_connections
    ADD CONSTRAINT image_connections_pkey PRIMARY KEY (id);


--
-- Name: key_consumers key_consumers_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.key_consumers
    ADD CONSTRAINT key_consumers_pkey PRIMARY KEY (kind, name, plugin_id);


--
-- Name: list_items list_items_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.list_items
    ADD CONSTRAINT list_items_pkey PRIMARY KEY (item_id);


--
-- Name: lists lists_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lists
    ADD CONSTRAINT lists_pkey PRIMARY KEY (list_id);


--
-- Name: llm_calls llm_calls_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.llm_calls
    ADD CONSTRAINT llm_calls_pkey PRIMARY KEY (call_id);


--
-- Name: llm_connections llm_connections_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.llm_connections
    ADD CONSTRAINT llm_connections_name_key UNIQUE (name);


--
-- Name: llm_connections llm_connections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.llm_connections
    ADD CONSTRAINT llm_connections_pkey PRIMARY KEY (id);


--
-- Name: meal_plan_entries meal_plan_entries_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meal_plan_entries
    ADD CONSTRAINT meal_plan_entries_pkey PRIMARY KEY (plan_entry_id);


--
-- Name: member_role_audit member_role_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.member_role_audit
    ADD CONSTRAINT member_role_audit_pkey PRIMARY KEY (id);


--
-- Name: notes notes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notes
    ADD CONSTRAINT notes_pkey PRIMARY KEY (note_id);


--
-- Name: notification_logs notification_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_logs
    ADD CONSTRAINT notification_logs_pkey PRIMARY KEY (notification_id);


--
-- Name: notion_sync_map notion_sync_map_notion_page_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notion_sync_map
    ADD CONSTRAINT notion_sync_map_notion_page_id_key UNIQUE (notion_page_id);


--
-- Name: notion_sync_map notion_sync_map_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notion_sync_map
    ADD CONSTRAINT notion_sync_map_pkey PRIMARY KEY (sync_id);


--
-- Name: notion_sync_map notion_sync_map_source_table_source_row_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notion_sync_map
    ADD CONSTRAINT notion_sync_map_source_table_source_row_id_key UNIQUE (source_table, source_row_id);


--
-- Name: orchestrator_settings orchestrator_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orchestrator_settings
    ADD CONSTRAINT orchestrator_settings_pkey PRIMARY KEY (key);


--
-- Name: plugin_assets plugin_assets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plugin_assets
    ADD CONSTRAINT plugin_assets_pkey PRIMARY KEY (plugin_id, kind, identifier);


--
-- Name: plugin_data_version plugin_data_version_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plugin_data_version
    ADD CONSTRAINT plugin_data_version_pkey PRIMARY KEY (plugin_id);


--
-- Name: plugin_state plugin_state_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plugin_state
    ADD CONSTRAINT plugin_state_pkey PRIMARY KEY (plugin_id);


--
-- Name: product_aliases product_aliases_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_aliases
    ADD CONSTRAINT product_aliases_pkey PRIMARY KEY (product_id, alias);


--
-- Name: products products_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_pkey PRIMARY KEY (product_id);


--
-- Name: prompt_presets prompt_presets_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.prompt_presets
    ADD CONSTRAINT prompt_presets_pkey PRIMARY KEY (preset_id);


--
-- Name: prompt_stack_slots prompt_stack_slots_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.prompt_stack_slots
    ADD CONSTRAINT prompt_stack_slots_pkey PRIMARY KEY (slot_id);


--
-- Name: prompt_stacks prompt_stacks_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.prompt_stacks
    ADD CONSTRAINT prompt_stacks_pkey PRIMARY KEY (stack_id);


--
-- Name: provider_credentials provider_credentials_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_credentials
    ADD CONSTRAINT provider_credentials_pkey PRIMARY KEY (name);


--
-- Name: python_runs python_runs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.python_runs
    ADD CONSTRAINT python_runs_pkey PRIMARY KEY (run_id);


--
-- Name: recipe_batches recipe_batches_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_batches
    ADD CONSTRAINT recipe_batches_pkey PRIMARY KEY (batch_id);


--
-- Name: recipe_versions recipe_versions_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_versions
    ADD CONSTRAINT recipe_versions_pkey PRIMARY KEY (version_id);


--
-- Name: recipe_versions recipe_versions_recipe_id_version_no_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_versions
    ADD CONSTRAINT recipe_versions_recipe_id_version_no_key UNIQUE (recipe_id, version_no);


--
-- Name: recipes_meals recipes_meals_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipes_meals
    ADD CONSTRAINT recipes_meals_pkey PRIMARY KEY (recipe_id);


--
-- Name: recovery_checkpoints recovery_checkpoints_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_checkpoints
    ADD CONSTRAINT recovery_checkpoints_pkey PRIMARY KEY (checkpoint_id);


--
-- Name: recovery_worker_heartbeat recovery_worker_heartbeat_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_worker_heartbeat
    ADD CONSTRAINT recovery_worker_heartbeat_pkey PRIMARY KEY (worker_id);


--
-- Name: scheduled_jobs scheduled_jobs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scheduled_jobs
    ADD CONSTRAINT scheduled_jobs_pkey PRIMARY KEY (job_id);


--
-- Name: setting_keys setting_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.setting_keys
    ADD CONSTRAINT setting_keys_pkey PRIMARY KEY (key);


--
-- Name: shopping_logs shopping_logs_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shopping_logs
    ADD CONSTRAINT shopping_logs_pkey PRIMARY KEY (log_id);


--
-- Name: sql_audit sql_audit_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sql_audit
    ADD CONSTRAINT sql_audit_pkey PRIMARY KEY (sql_audit_id);


--
-- Name: table_ownership table_ownership_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.table_ownership
    ADD CONSTRAINT table_ownership_pkey PRIMARY KEY (table_name);


--
-- Name: tool_calls tool_calls_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_calls
    ADD CONSTRAINT tool_calls_pkey PRIMARY KEY (id);


--
-- Name: calendar_events unique_source_external_id; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_events
    ADD CONSTRAINT unique_source_external_id UNIQUE (source, external_id);


--
-- Name: unstructured_notes unstructured_notes_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unstructured_notes
    ADD CONSTRAINT unstructured_notes_pkey PRIMARY KEY (note_id);


--
-- Name: user_credential_names user_credential_names_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_credential_names
    ADD CONSTRAINT user_credential_names_pkey PRIMARY KEY (name);


--
-- Name: user_credentials user_credentials_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_credentials
    ADD CONSTRAINT user_credentials_pkey PRIMARY KEY (user_id, name);


--
-- Name: user_github_settings user_github_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_github_settings
    ADD CONSTRAINT user_github_settings_pkey PRIMARY KEY (user_id);


--
-- Name: user_integration_setting_keys user_integration_setting_keys_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_integration_setting_keys
    ADD CONSTRAINT user_integration_setting_keys_pkey PRIMARY KEY (key);


--
-- Name: user_integration_settings user_integration_settings_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_integration_settings
    ADD CONSTRAINT user_integration_settings_pkey PRIMARY KEY (user_id, key);


--
-- Name: users users_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (user_id);


--
-- Name: vision_connections vision_connections_name_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vision_connections
    ADD CONSTRAINT vision_connections_name_key UNIQUE (name);


--
-- Name: vision_connections vision_connections_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vision_connections
    ADD CONSTRAINT vision_connections_pkey PRIMARY KEY (id);


--
-- Name: vision_image_lines vision_image_lines_image_id_line_no_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vision_image_lines
    ADD CONSTRAINT vision_image_lines_image_id_line_no_key UNIQUE (image_id, line_no);


--
-- Name: vision_image_lines vision_image_lines_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vision_image_lines
    ADD CONSTRAINT vision_image_lines_pkey PRIMARY KEY (line_id);


--
-- Name: vision_images vision_images_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vision_images
    ADD CONSTRAINT vision_images_pkey PRIMARY KEY (image_id);


--
-- Name: vision_images vision_images_user_id_image_sha256_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vision_images
    ADD CONSTRAINT vision_images_user_id_image_sha256_key UNIQUE (user_id, image_sha256);


--
-- Name: whatsapp_chats whatsapp_chats_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_chats
    ADD CONSTRAINT whatsapp_chats_pkey PRIMARY KEY (chat_id);


--
-- Name: whatsapp_chats whatsapp_chats_user_id_wa_chat_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_chats
    ADD CONSTRAINT whatsapp_chats_user_id_wa_chat_id_key UNIQUE (user_id, wa_chat_id);


--
-- Name: whatsapp_links whatsapp_links_message_id_url_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_links
    ADD CONSTRAINT whatsapp_links_message_id_url_key UNIQUE (message_id, url);


--
-- Name: whatsapp_links whatsapp_links_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_links
    ADD CONSTRAINT whatsapp_links_pkey PRIMARY KEY (link_id);


--
-- Name: whatsapp_media_extracts whatsapp_media_extracts_message_id_kind_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_media_extracts
    ADD CONSTRAINT whatsapp_media_extracts_message_id_kind_key UNIQUE (message_id, kind);


--
-- Name: whatsapp_media_extracts whatsapp_media_extracts_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_media_extracts
    ADD CONSTRAINT whatsapp_media_extracts_pkey PRIMARY KEY (extract_id);


--
-- Name: whatsapp_messages whatsapp_messages_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_messages
    ADD CONSTRAINT whatsapp_messages_pkey PRIMARY KEY (message_id);


--
-- Name: whatsapp_messages whatsapp_messages_user_id_wa_message_id_key; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_messages
    ADD CONSTRAINT whatsapp_messages_user_id_wa_message_id_key UNIQUE (user_id, wa_message_id);


--
-- Name: workspace_memory workspace_memory_pkey; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_memory
    ADD CONSTRAINT workspace_memory_pkey PRIMARY KEY (memory_id);


--
-- Name: active_timers_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX active_timers_due ON public.active_timers USING btree (end_at) WHERE (status = 'running'::text);


--
-- Name: analysis_artifacts_by_chat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX analysis_artifacts_by_chat ON public.analysis_artifacts USING btree (chat_id, created_at DESC);


--
-- Name: analysis_artifacts_by_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX analysis_artifacts_by_user ON public.analysis_artifacts USING btree (user_id, created_at DESC);


--
-- Name: analysis_artifacts_expiry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX analysis_artifacts_expiry ON public.analysis_artifacts USING btree (expires_at);


--
-- Name: applied_migrations_by_plugin; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX applied_migrations_by_plugin ON public.applied_migrations USING btree (plugin_id);


--
-- Name: calendar_events_by_range; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX calendar_events_by_range ON public.calendar_events USING btree (start_time, end_time);


--
-- Name: chat_chunks_by_chat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_chunks_by_chat ON public.chat_chunks USING btree (chat_id, ordinal);


--
-- Name: chat_memory_entries_by_chat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_memory_entries_by_chat ON public.chat_memory_entries USING btree (chat_id, updated_at);


--
-- Name: chat_message_images_by_chat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_message_images_by_chat ON public.chat_message_images USING btree (chat_id, message_id, ordinal);


--
-- Name: chat_message_images_expiry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_message_images_expiry ON public.chat_message_images USING btree (expires_at);


--
-- Name: chat_message_swipes_by_message; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_message_swipes_by_message ON public.chat_message_swipes USING btree (message_id, created_at);


--
-- Name: chat_message_thumbnails_by_chat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_message_thumbnails_by_chat ON public.chat_message_thumbnails USING btree (chat_id, message_id);


--
-- Name: chat_message_thumbnails_expiry; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_message_thumbnails_expiry ON public.chat_message_thumbnails USING btree (expires_at);


--
-- Name: chat_messages_by_chat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_messages_by_chat ON public.chat_messages USING btree (chat_id, created_at);


--
-- Name: chat_sessions_by_parent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_sessions_by_parent ON public.chat_sessions USING btree (parent_chat_id);


--
-- Name: chat_sessions_by_user_updated; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_sessions_by_user_updated ON public.chat_sessions USING btree (user_id, updated_at DESC);


--
-- Name: chat_sync_points_by_chat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_sync_points_by_chat ON public.chat_sync_points USING btree (chat_id, ordinal DESC);


--
-- Name: chat_themes_by_chat; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_themes_by_chat ON public.chat_themes USING btree (chat_id, created_at);


--
-- Name: chat_turns_by_chat_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX chat_turns_by_chat_recent ON public.chat_turns USING btree (chat_id, created_at DESC);


--
-- Name: chat_turns_one_unfinished; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX chat_turns_one_unfinished ON public.chat_turns USING btree (chat_id) WHERE (status = ANY (ARRAY['accepted'::text, 'running'::text]));


--
-- Name: checklist_item_completions_user_date_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checklist_item_completions_user_date_idx ON public.checklist_item_completions USING btree (user_id, occurrence_date);


--
-- Name: checklist_items_checklist_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checklist_items_checklist_idx ON public.checklist_items USING btree (checklist_id, "position");


--
-- Name: checklists_user_active_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX checklists_user_active_idx ON public.checklists USING btree (user_id, active);


--
-- Name: document_chunks_by_doc; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_chunks_by_doc ON public.document_chunks USING btree (doc_id, ordinal);


--
-- Name: document_chunks_tags_gin; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX document_chunks_tags_gin ON public.document_chunks USING gin (tags);


--
-- Name: documents_by_user_updated; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX documents_by_user_updated ON public.documents USING btree (user_id, updated_at DESC);


--
-- Name: embedding_spaces_one_active; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX embedding_spaces_one_active ON public.embedding_spaces USING btree (status) WHERE (status = 'active'::text);


--
-- Name: embedding_transfers_by_target; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX embedding_transfers_by_target ON public.embedding_transfers USING btree (target_space_id, status);


--
-- Name: embedding_transfers_one_open; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX embedding_transfers_one_open ON public.embedding_transfers USING btree ((true)) WHERE (status = ANY (ARRAY['pending'::text, 'running'::text, 'paused'::text, 'failed'::text]));


--
-- Name: embeddings_by_space; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX embeddings_by_space ON public.embeddings USING btree (space_id, subject_kind);


--
-- Name: embeddings_by_subject; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX embeddings_by_subject ON public.embeddings USING btree (subject_kind, subject_id);


--
-- Name: entities_user_kind_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX entities_user_kind_idx ON public.entities USING btree (user_id, kind, canonical_name);


--
-- Name: entity_aliases_entity_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX entity_aliases_entity_idx ON public.entity_aliases USING btree (user_id, entity_id);


--
-- Name: events_user_kind_occurred_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX events_user_kind_occurred_idx ON public.events USING btree (user_id, kind, occurred_at DESC);


--
-- Name: events_user_occurred_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX events_user_occurred_idx ON public.events USING btree (user_id, occurred_at DESC);


--
-- Name: events_user_subject_occurred_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX events_user_subject_occurred_idx ON public.events USING btree (user_id, subject_entity_id, occurred_at DESC);


--
-- Name: grounding_connections_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX grounding_connections_name ON public.grounding_connections USING btree (name);


--
-- Name: grounding_connections_one_active; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX grounding_connections_one_active ON public.grounding_connections USING btree (is_active) WHERE is_active;


--
-- Name: image_connections_one_active_per_purpose; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX image_connections_one_active_per_purpose ON public.image_connections USING btree (purpose) WHERE is_active;


--
-- Name: image_connections_purpose; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX image_connections_purpose ON public.image_connections USING btree (purpose, name);


--
-- Name: key_consumers_by_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX key_consumers_by_name ON public.key_consumers USING btree (kind, name);


--
-- Name: list_items_archivable_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX list_items_archivable_idx ON public.list_items USING btree (user_id, completed_at) WHERE ((status = 'done'::text) AND (archived_at IS NULL));


--
-- Name: list_items_needed_for_entry_ids; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX list_items_needed_for_entry_ids ON public.list_items USING gin (needed_for_entry_ids);


--
-- Name: list_items_pending_product_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX list_items_pending_product_idx ON public.list_items USING btree (list_id, product_id) WHERE ((status = 'pending'::text) AND (archived_at IS NULL));


--
-- Name: lists_one_shopping_per_user; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX lists_one_shopping_per_user ON public.lists USING btree (user_id) WHERE is_shopping;


--
-- Name: lists_shared_with_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX lists_shared_with_idx ON public.lists USING gin (shared_with);


--
-- Name: llm_calls_job; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX llm_calls_job ON public.llm_calls USING btree (job_id) WHERE (job_id IS NOT NULL);


--
-- Name: llm_calls_kind_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX llm_calls_kind_recent ON public.llm_calls USING btree (kind, created_at DESC);


--
-- Name: llm_calls_model_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX llm_calls_model_recent ON public.llm_calls USING btree (model, created_at DESC);


--
-- Name: llm_calls_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX llm_calls_recent ON public.llm_calls USING btree (created_at);


--
-- Name: llm_calls_user_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX llm_calls_user_recent ON public.llm_calls USING btree (user_id, created_at DESC);


--
-- Name: llm_connections_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX llm_connections_name ON public.llm_connections USING btree (name);


--
-- Name: llm_connections_one_active; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX llm_connections_one_active ON public.llm_connections USING btree (is_active) WHERE is_active;


--
-- Name: meal_plan_entries_unsent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX meal_plan_entries_unsent ON public.meal_plan_entries USING btree (user_id, planned_date) WHERE (shopping_generated_at IS NULL);


--
-- Name: notes_by_user_updated; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notes_by_user_updated ON public.notes USING btree (user_id, updated_at DESC);


--
-- Name: notification_logs_user_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX notification_logs_user_recent ON public.notification_logs USING btree (user_id, created_at DESC);


--
-- Name: plugin_assets_by_plugin; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX plugin_assets_by_plugin ON public.plugin_assets USING btree (plugin_id);


--
-- Name: product_aliases_user_alias_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX product_aliases_user_alias_unique ON public.product_aliases USING btree (user_id, alias);


--
-- Name: products_user_name_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX products_user_name_unique ON public.products USING btree (user_id, lower(name));


--
-- Name: prompt_presets_by_user_updated; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX prompt_presets_by_user_updated ON public.prompt_presets USING btree (user_id, updated_at DESC);


--
-- Name: prompt_stack_slots_stack_position; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX prompt_stack_slots_stack_position ON public.prompt_stack_slots USING btree (stack_id, "position");


--
-- Name: prompt_stacks_by_user_updated; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX prompt_stacks_by_user_updated ON public.prompt_stacks USING btree (user_id, updated_at DESC);


--
-- Name: python_runs_by_task; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX python_runs_by_task ON public.python_runs USING btree (task_id, created_at DESC);


--
-- Name: python_runs_by_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX python_runs_by_user ON public.python_runs USING btree (user_id, created_at DESC);


--
-- Name: recipe_batches_version_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX recipe_batches_version_idx ON public.recipe_batches USING btree (version_id, made_on DESC);


--
-- Name: recipe_versions_recipe_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX recipe_versions_recipe_idx ON public.recipe_versions USING btree (recipe_id, version_no DESC);


--
-- Name: recovery_checkpoints_live; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX recovery_checkpoints_live ON public.recovery_checkpoints USING btree (created_at) WHERE ((deleted_at IS NULL) AND (status = 'ready'::text));


--
-- Name: recovery_checkpoints_queue; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX recovery_checkpoints_queue ON public.recovery_checkpoints USING btree (created_at) WHERE (status = ANY (ARRAY['requested'::text, 'claimed'::text]));


--
-- Name: scheduled_jobs_due; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX scheduled_jobs_due ON public.scheduled_jobs USING btree (next_run_at) WHERE (status = 'active'::text);


--
-- Name: sql_audit_by_user_created; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sql_audit_by_user_created ON public.sql_audit USING btree (user_id, created_at DESC);


--
-- Name: sql_audit_unfinished; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX sql_audit_unfinished ON public.sql_audit USING btree (created_at) WHERE (status = 'attempted'::text);


--
-- Name: tool_calls_name_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tool_calls_name_recent ON public.tool_calls USING btree (tool_name, created_at DESC);


--
-- Name: tool_calls_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tool_calls_recent ON public.tool_calls USING btree (created_at DESC);


--
-- Name: tool_calls_user_recent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX tool_calls_user_recent ON public.tool_calls USING btree (user_id, created_at DESC);


--
-- Name: users_email_lower_unique; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX users_email_lower_unique ON public.users USING btree (lower(email)) WHERE (email IS NOT NULL);


--
-- Name: vision_connections_name; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vision_connections_name ON public.vision_connections USING btree (name);


--
-- Name: vision_connections_one_active; Type: INDEX; Schema: public; Owner: -
--

CREATE UNIQUE INDEX vision_connections_one_active ON public.vision_connections USING btree (is_active) WHERE is_active;


--
-- Name: vision_image_lines_code_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vision_image_lines_code_idx ON public.vision_image_lines USING btree (user_id, code);


--
-- Name: vision_image_lines_image_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vision_image_lines_image_idx ON public.vision_image_lines USING btree (image_id, line_no);


--
-- Name: vision_image_lines_tags_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vision_image_lines_tags_idx ON public.vision_image_lines USING gin (tags);


--
-- Name: vision_images_created_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vision_images_created_idx ON public.vision_images USING btree (user_id, created_at DESC);


--
-- Name: vision_images_flagged_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vision_images_flagged_idx ON public.vision_images USING btree (user_id) WHERE (balance_status = 'flagged'::text);


--
-- Name: vision_images_user_category_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vision_images_user_category_idx ON public.vision_images USING btree (user_id, merchant_category);


--
-- Name: vision_images_user_purchased_at_idx; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX vision_images_user_purchased_at_idx ON public.vision_images USING btree (user_id, purchased_at DESC);


--
-- Name: whatsapp_chats_by_user_last; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX whatsapp_chats_by_user_last ON public.whatsapp_chats USING btree (user_id, last_message_at DESC NULLS LAST);


--
-- Name: whatsapp_links_by_message; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX whatsapp_links_by_message ON public.whatsapp_links USING btree (message_id);


--
-- Name: whatsapp_media_extracts_search; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX whatsapp_media_extracts_search ON public.whatsapp_media_extracts USING gin (search);


--
-- Name: whatsapp_messages_by_chat_sent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX whatsapp_messages_by_chat_sent ON public.whatsapp_messages USING btree (chat_id, sent_at);


--
-- Name: whatsapp_messages_by_user_sent; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX whatsapp_messages_by_user_sent ON public.whatsapp_messages USING btree (user_id, sent_at DESC);


--
-- Name: whatsapp_messages_search; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX whatsapp_messages_search ON public.whatsapp_messages USING gin (search);


--
-- Name: workspace_memory_by_user; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX workspace_memory_by_user ON public.workspace_memory USING btree (user_id, updated_at DESC);


--
-- Name: list_items list_items_pin_facts_on_update; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER list_items_pin_facts_on_update BEFORE UPDATE ON public.list_items FOR EACH ROW EXECUTE FUNCTION public.list_items_pin_facts_on_update();


--
-- Name: list_items list_items_set_attribution_on_insert; Type: TRIGGER; Schema: public; Owner: -
--

CREATE TRIGGER list_items_set_attribution_on_insert BEFORE INSERT ON public.list_items FOR EACH ROW EXECUTE FUNCTION public.list_items_set_attribution_on_insert();


--
-- Name: active_timers active_timers_linked_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.active_timers
    ADD CONSTRAINT active_timers_linked_chat_id_fkey FOREIGN KEY (linked_chat_id) REFERENCES public.chat_sessions(chat_id) ON DELETE SET NULL;


--
-- Name: active_timers active_timers_linked_list_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.active_timers
    ADD CONSTRAINT active_timers_linked_list_item_id_fkey FOREIGN KEY (linked_list_item_id) REFERENCES public.list_items(item_id) ON DELETE SET NULL;


--
-- Name: active_timers active_timers_linked_note_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.active_timers
    ADD CONSTRAINT active_timers_linked_note_id_fkey FOREIGN KEY (linked_note_id) REFERENCES public.notes(note_id) ON DELETE SET NULL;


--
-- Name: active_timers active_timers_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.active_timers
    ADD CONSTRAINT active_timers_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: analysis_artifacts analysis_artifacts_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.analysis_artifacts
    ADD CONSTRAINT analysis_artifacts_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES public.chat_sessions(chat_id) ON DELETE CASCADE;


--
-- Name: analysis_artifacts analysis_artifacts_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.analysis_artifacts
    ADD CONSTRAINT analysis_artifacts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: calendar_events calendar_events_linked_list_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_events
    ADD CONSTRAINT calendar_events_linked_list_item_id_fkey FOREIGN KEY (linked_list_item_id) REFERENCES public.list_items(item_id) ON DELETE SET NULL;


--
-- Name: calendar_events calendar_events_linked_note_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_events
    ADD CONSTRAINT calendar_events_linked_note_id_fkey FOREIGN KEY (linked_note_id) REFERENCES public.notes(note_id) ON DELETE SET NULL;


--
-- Name: calendar_events calendar_events_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_events
    ADD CONSTRAINT calendar_events_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: calendar_google_sync_map calendar_google_sync_map_event_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.calendar_google_sync_map
    ADD CONSTRAINT calendar_google_sync_map_event_id_fkey FOREIGN KEY (event_id) REFERENCES public.calendar_events(event_id) ON DELETE CASCADE;


--
-- Name: chat_chunks chat_chunks_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_chunks
    ADD CONSTRAINT chat_chunks_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES public.chat_sessions(chat_id) ON DELETE CASCADE;


--
-- Name: chat_chunks chat_chunks_sync_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_chunks
    ADD CONSTRAINT chat_chunks_sync_id_fkey FOREIGN KEY (sync_id) REFERENCES public.chat_sync_points(sync_id) ON DELETE CASCADE;


--
-- Name: chat_chunks chat_chunks_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_chunks
    ADD CONSTRAINT chat_chunks_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: chat_memory_entries chat_memory_entries_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_memory_entries
    ADD CONSTRAINT chat_memory_entries_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES public.chat_sessions(chat_id) ON DELETE CASCADE;


--
-- Name: chat_memory_entries chat_memory_entries_sync_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_memory_entries
    ADD CONSTRAINT chat_memory_entries_sync_id_fkey FOREIGN KEY (sync_id) REFERENCES public.chat_sync_points(sync_id) ON DELETE CASCADE;


--
-- Name: chat_memory_entries chat_memory_entries_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_memory_entries
    ADD CONSTRAINT chat_memory_entries_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: chat_message_images chat_message_images_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_message_images
    ADD CONSTRAINT chat_message_images_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES public.chat_sessions(chat_id) ON DELETE CASCADE;


--
-- Name: chat_message_images chat_message_images_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_message_images
    ADD CONSTRAINT chat_message_images_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.chat_messages(message_id) ON DELETE CASCADE;


--
-- Name: chat_message_images chat_message_images_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_message_images
    ADD CONSTRAINT chat_message_images_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: chat_message_images chat_message_images_vision_image_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_message_images
    ADD CONSTRAINT chat_message_images_vision_image_id_fkey FOREIGN KEY (vision_image_id) REFERENCES public.vision_images(image_id) ON DELETE SET NULL;


--
-- Name: chat_message_swipes chat_message_swipes_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_message_swipes
    ADD CONSTRAINT chat_message_swipes_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.chat_messages(message_id) ON DELETE CASCADE;


--
-- Name: chat_message_swipes chat_message_swipes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_message_swipes
    ADD CONSTRAINT chat_message_swipes_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: chat_message_thumbnails chat_message_thumbnails_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_message_thumbnails
    ADD CONSTRAINT chat_message_thumbnails_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES public.chat_sessions(chat_id) ON DELETE CASCADE;


--
-- Name: chat_message_thumbnails chat_message_thumbnails_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_message_thumbnails
    ADD CONSTRAINT chat_message_thumbnails_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.chat_messages(message_id) ON DELETE CASCADE;


--
-- Name: chat_message_thumbnails chat_message_thumbnails_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_message_thumbnails
    ADD CONSTRAINT chat_message_thumbnails_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: chat_messages chat_messages_active_swipe_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_active_swipe_id_fkey FOREIGN KEY (active_swipe_id) REFERENCES public.chat_message_swipes(swipe_id) ON DELETE SET NULL;


--
-- Name: chat_messages chat_messages_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES public.chat_sessions(chat_id) ON DELETE CASCADE;


--
-- Name: chat_messages chat_messages_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_messages
    ADD CONSTRAINT chat_messages_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: chat_sessions chat_sessions_canvas_note_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_sessions
    ADD CONSTRAINT chat_sessions_canvas_note_id_fkey FOREIGN KEY (canvas_note_id) REFERENCES public.notes(note_id) ON DELETE SET NULL;


--
-- Name: chat_sessions chat_sessions_folder_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_sessions
    ADD CONSTRAINT chat_sessions_folder_id_fkey FOREIGN KEY (folder_id) REFERENCES public.folders(folder_id) ON DELETE SET NULL;


--
-- Name: chat_sessions chat_sessions_fork_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_sessions
    ADD CONSTRAINT chat_sessions_fork_message_id_fkey FOREIGN KEY (fork_message_id) REFERENCES public.chat_messages(message_id) ON DELETE SET NULL;


--
-- Name: chat_sessions chat_sessions_parent_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_sessions
    ADD CONSTRAINT chat_sessions_parent_chat_id_fkey FOREIGN KEY (parent_chat_id) REFERENCES public.chat_sessions(chat_id) ON DELETE SET NULL;


--
-- Name: chat_sessions chat_sessions_prompt_stack_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_sessions
    ADD CONSTRAINT chat_sessions_prompt_stack_id_fkey FOREIGN KEY (prompt_stack_id) REFERENCES public.prompt_stacks(stack_id) ON DELETE SET NULL;


--
-- Name: chat_sessions chat_sessions_theme_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_sessions
    ADD CONSTRAINT chat_sessions_theme_id_fkey FOREIGN KEY (theme_id) REFERENCES public.chat_themes(theme_id) ON DELETE SET NULL;


--
-- Name: chat_sessions chat_sessions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_sessions
    ADD CONSTRAINT chat_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: chat_sync_points chat_sync_points_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_sync_points
    ADD CONSTRAINT chat_sync_points_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES public.chat_sessions(chat_id) ON DELETE CASCADE;


--
-- Name: chat_sync_points chat_sync_points_last_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_sync_points
    ADD CONSTRAINT chat_sync_points_last_message_id_fkey FOREIGN KEY (last_message_id) REFERENCES public.chat_messages(message_id) ON DELETE CASCADE;


--
-- Name: chat_sync_points chat_sync_points_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_sync_points
    ADD CONSTRAINT chat_sync_points_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: chat_themes chat_themes_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_themes
    ADD CONSTRAINT chat_themes_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES public.chat_sessions(chat_id) ON DELETE CASCADE;


--
-- Name: chat_themes chat_themes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_themes
    ADD CONSTRAINT chat_themes_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: chat_turns chat_turns_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_turns
    ADD CONSTRAINT chat_turns_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES public.chat_sessions(chat_id) ON DELETE CASCADE;


--
-- Name: chat_turns chat_turns_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.chat_turns
    ADD CONSTRAINT chat_turns_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: checklist_item_completions checklist_item_completions_item_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_item_completions
    ADD CONSTRAINT checklist_item_completions_item_id_fkey FOREIGN KEY (item_id) REFERENCES public.checklist_items(item_id) ON DELETE CASCADE;


--
-- Name: checklist_item_completions checklist_item_completions_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_item_completions
    ADD CONSTRAINT checklist_item_completions_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: checklist_items checklist_items_checklist_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_items
    ADD CONSTRAINT checklist_items_checklist_id_fkey FOREIGN KEY (checklist_id) REFERENCES public.checklists(checklist_id) ON DELETE CASCADE;


--
-- Name: checklist_items checklist_items_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklist_items
    ADD CONSTRAINT checklist_items_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: checklists checklists_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.checklists
    ADD CONSTRAINT checklists_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: decision_models decision_models_connection_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.decision_models
    ADD CONSTRAINT decision_models_connection_id_fkey FOREIGN KEY (connection_id) REFERENCES public.llm_connections(id) ON DELETE SET NULL;


--
-- Name: document_chunks document_chunks_doc_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_chunks
    ADD CONSTRAINT document_chunks_doc_id_fkey FOREIGN KEY (doc_id) REFERENCES public.documents(doc_id) ON DELETE CASCADE;


--
-- Name: document_chunks document_chunks_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.document_chunks
    ADD CONSTRAINT document_chunks_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: documents documents_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.documents
    ADD CONSTRAINT documents_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: embedding_transfers embedding_transfers_previous_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embedding_transfers
    ADD CONSTRAINT embedding_transfers_previous_space_id_fkey FOREIGN KEY (previous_space_id) REFERENCES public.embedding_spaces(space_id) ON DELETE SET NULL;


--
-- Name: embedding_transfers embedding_transfers_target_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embedding_transfers
    ADD CONSTRAINT embedding_transfers_target_space_id_fkey FOREIGN KEY (target_space_id) REFERENCES public.embedding_spaces(space_id) ON DELETE CASCADE;


--
-- Name: embeddings embeddings_space_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embeddings
    ADD CONSTRAINT embeddings_space_id_fkey FOREIGN KEY (space_id) REFERENCES public.embedding_spaces(space_id) ON DELETE CASCADE;


--
-- Name: embeddings embeddings_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.embeddings
    ADD CONSTRAINT embeddings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: entities entities_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entities
    ADD CONSTRAINT entities_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: entity_aliases entity_aliases_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entity_aliases
    ADD CONSTRAINT entity_aliases_entity_id_fkey FOREIGN KEY (entity_id) REFERENCES public.entities(entity_id) ON DELETE CASCADE;


--
-- Name: entity_aliases entity_aliases_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.entity_aliases
    ADD CONSTRAINT entity_aliases_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: events events_subject_entity_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_subject_entity_id_fkey FOREIGN KEY (subject_entity_id) REFERENCES public.entities(entity_id) ON DELETE SET NULL;


--
-- Name: events events_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.events
    ADD CONSTRAINT events_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: folders folders_parent_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folders
    ADD CONSTRAINT folders_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.folders(folder_id) ON DELETE CASCADE;


--
-- Name: folders folders_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.folders
    ADD CONSTRAINT folders_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: list_items list_items_added_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.list_items
    ADD CONSTRAINT list_items_added_by_fkey FOREIGN KEY (added_by) REFERENCES public.users(user_id);


--
-- Name: list_items list_items_completed_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.list_items
    ADD CONSTRAINT list_items_completed_by_fkey FOREIGN KEY (completed_by) REFERENCES public.users(user_id);


--
-- Name: list_items list_items_list_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.list_items
    ADD CONSTRAINT list_items_list_id_fkey FOREIGN KEY (list_id) REFERENCES public.lists(list_id);


--
-- Name: list_items list_items_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.list_items
    ADD CONSTRAINT list_items_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(product_id);


--
-- Name: list_items list_items_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.list_items
    ADD CONSTRAINT list_items_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: lists lists_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.lists
    ADD CONSTRAINT lists_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: llm_calls llm_calls_job_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.llm_calls
    ADD CONSTRAINT llm_calls_job_id_fkey FOREIGN KEY (job_id) REFERENCES public.scheduled_jobs(job_id) ON DELETE SET NULL;


--
-- Name: llm_calls llm_calls_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.llm_calls
    ADD CONSTRAINT llm_calls_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: meal_plan_entries meal_plan_entries_recipe_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meal_plan_entries
    ADD CONSTRAINT meal_plan_entries_recipe_id_fkey FOREIGN KEY (recipe_id) REFERENCES public.recipes_meals(recipe_id);


--
-- Name: meal_plan_entries meal_plan_entries_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.meal_plan_entries
    ADD CONSTRAINT meal_plan_entries_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: notes notes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notes
    ADD CONSTRAINT notes_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: notification_logs notification_logs_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notification_logs
    ADD CONSTRAINT notification_logs_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: notion_sync_map notion_sync_map_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.notion_sync_map
    ADD CONSTRAINT notion_sync_map_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: orchestrator_settings orchestrator_settings_key_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.orchestrator_settings
    ADD CONSTRAINT orchestrator_settings_key_fk FOREIGN KEY (key) REFERENCES public.setting_keys(key);


--
-- Name: plugin_state plugin_state_updated_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.plugin_state
    ADD CONSTRAINT plugin_state_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES public.users(user_id) ON DELETE SET NULL;


--
-- Name: product_aliases product_aliases_product_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_aliases
    ADD CONSTRAINT product_aliases_product_id_fkey FOREIGN KEY (product_id) REFERENCES public.products(product_id) ON DELETE CASCADE;


--
-- Name: product_aliases product_aliases_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.product_aliases
    ADD CONSTRAINT product_aliases_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: products products_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.products
    ADD CONSTRAINT products_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: prompt_presets prompt_presets_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.prompt_presets
    ADD CONSTRAINT prompt_presets_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: prompt_stack_slots prompt_stack_slots_stack_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.prompt_stack_slots
    ADD CONSTRAINT prompt_stack_slots_stack_id_fkey FOREIGN KEY (stack_id) REFERENCES public.prompt_stacks(stack_id) ON DELETE CASCADE;


--
-- Name: prompt_stacks prompt_stacks_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.prompt_stacks
    ADD CONSTRAINT prompt_stacks_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: provider_credentials provider_credentials_name_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.provider_credentials
    ADD CONSTRAINT provider_credentials_name_fk FOREIGN KEY (name) REFERENCES public.credential_names(name);


--
-- Name: vision_image_lines purchase_lines_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vision_image_lines
    ADD CONSTRAINT purchase_lines_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: vision_images purchases_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vision_images
    ADD CONSTRAINT purchases_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: python_runs python_runs_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.python_runs
    ADD CONSTRAINT python_runs_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES public.chat_sessions(chat_id) ON DELETE SET NULL;


--
-- Name: python_runs python_runs_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.python_runs
    ADD CONSTRAINT python_runs_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: recipe_batches recipe_batches_created_by_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_batches
    ADD CONSTRAINT recipe_batches_created_by_fkey FOREIGN KEY (created_by) REFERENCES public.users(user_id);


--
-- Name: recipe_batches recipe_batches_plan_entry_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_batches
    ADD CONSTRAINT recipe_batches_plan_entry_id_fkey FOREIGN KEY (plan_entry_id) REFERENCES public.meal_plan_entries(plan_entry_id) ON DELETE SET NULL;


--
-- Name: recipe_batches recipe_batches_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_batches
    ADD CONSTRAINT recipe_batches_version_id_fkey FOREIGN KEY (version_id) REFERENCES public.recipe_versions(version_id) ON DELETE CASCADE;


--
-- Name: recipe_versions recipe_versions_author_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_versions
    ADD CONSTRAINT recipe_versions_author_id_fkey FOREIGN KEY (author_id) REFERENCES public.users(user_id);


--
-- Name: recipe_versions recipe_versions_parent_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_versions
    ADD CONSTRAINT recipe_versions_parent_version_id_fkey FOREIGN KEY (parent_version_id) REFERENCES public.recipe_versions(version_id) ON DELETE SET NULL;


--
-- Name: recipe_versions recipe_versions_recipe_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipe_versions
    ADD CONSTRAINT recipe_versions_recipe_id_fkey FOREIGN KEY (recipe_id) REFERENCES public.recipes_meals(recipe_id) ON DELETE CASCADE;


--
-- Name: recipes_meals recipes_meals_current_version_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipes_meals
    ADD CONSTRAINT recipes_meals_current_version_id_fkey FOREIGN KEY (current_version_id) REFERENCES public.recipe_versions(version_id) ON DELETE SET NULL;


--
-- Name: recipes_meals recipes_meals_forked_from_recipe_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipes_meals
    ADD CONSTRAINT recipes_meals_forked_from_recipe_id_fkey FOREIGN KEY (forked_from_recipe_id) REFERENCES public.recipes_meals(recipe_id) ON DELETE SET NULL;


--
-- Name: recipes_meals recipes_meals_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recipes_meals
    ADD CONSTRAINT recipes_meals_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: recovery_checkpoints recovery_checkpoints_sql_audit_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_checkpoints
    ADD CONSTRAINT recovery_checkpoints_sql_audit_id_fkey FOREIGN KEY (sql_audit_id) REFERENCES public.sql_audit(sql_audit_id);


--
-- Name: recovery_checkpoints recovery_checkpoints_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.recovery_checkpoints
    ADD CONSTRAINT recovery_checkpoints_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: scheduled_jobs scheduled_jobs_linked_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scheduled_jobs
    ADD CONSTRAINT scheduled_jobs_linked_chat_id_fkey FOREIGN KEY (linked_chat_id) REFERENCES public.chat_sessions(chat_id) ON DELETE SET NULL;


--
-- Name: scheduled_jobs scheduled_jobs_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.scheduled_jobs
    ADD CONSTRAINT scheduled_jobs_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: shopping_logs shopping_logs_recipe_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shopping_logs
    ADD CONSTRAINT shopping_logs_recipe_id_fkey FOREIGN KEY (recipe_id) REFERENCES public.recipes_meals(recipe_id);


--
-- Name: shopping_logs shopping_logs_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.shopping_logs
    ADD CONSTRAINT shopping_logs_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: sql_audit sql_audit_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.sql_audit
    ADD CONSTRAINT sql_audit_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: tool_calls tool_calls_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.tool_calls
    ADD CONSTRAINT tool_calls_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: unstructured_notes unstructured_notes_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.unstructured_notes
    ADD CONSTRAINT unstructured_notes_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: user_credentials user_credentials_name_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_credentials
    ADD CONSTRAINT user_credentials_name_fk FOREIGN KEY (name) REFERENCES public.user_credential_names(name);


--
-- Name: user_credentials user_credentials_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_credentials
    ADD CONSTRAINT user_credentials_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: user_github_settings user_github_settings_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_github_settings
    ADD CONSTRAINT user_github_settings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: user_integration_settings user_integration_settings_key_fk; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_integration_settings
    ADD CONSTRAINT user_integration_settings_key_fk FOREIGN KEY (key) REFERENCES public.user_integration_setting_keys(key);


--
-- Name: user_integration_settings user_integration_settings_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.user_integration_settings
    ADD CONSTRAINT user_integration_settings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: users users_default_prompt_stack_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_default_prompt_stack_id_fkey FOREIGN KEY (default_prompt_stack_id) REFERENCES public.prompt_stacks(stack_id) ON DELETE SET NULL;


--
-- Name: vision_image_lines vision_image_lines_image_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.vision_image_lines
    ADD CONSTRAINT vision_image_lines_image_id_fkey FOREIGN KEY (image_id) REFERENCES public.vision_images(image_id) ON DELETE CASCADE;


--
-- Name: whatsapp_chats whatsapp_chats_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_chats
    ADD CONSTRAINT whatsapp_chats_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: whatsapp_links whatsapp_links_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_links
    ADD CONSTRAINT whatsapp_links_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.whatsapp_messages(message_id) ON DELETE CASCADE;


--
-- Name: whatsapp_links whatsapp_links_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_links
    ADD CONSTRAINT whatsapp_links_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: whatsapp_media_extracts whatsapp_media_extracts_message_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_media_extracts
    ADD CONSTRAINT whatsapp_media_extracts_message_id_fkey FOREIGN KEY (message_id) REFERENCES public.whatsapp_messages(message_id) ON DELETE CASCADE;


--
-- Name: whatsapp_media_extracts whatsapp_media_extracts_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_media_extracts
    ADD CONSTRAINT whatsapp_media_extracts_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: whatsapp_messages whatsapp_messages_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_messages
    ADD CONSTRAINT whatsapp_messages_chat_id_fkey FOREIGN KEY (chat_id) REFERENCES public.whatsapp_chats(chat_id) ON DELETE CASCADE;


--
-- Name: whatsapp_messages whatsapp_messages_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.whatsapp_messages
    ADD CONSTRAINT whatsapp_messages_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id) ON DELETE CASCADE;


--
-- Name: workspace_memory workspace_memory_source_chat_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_memory
    ADD CONSTRAINT workspace_memory_source_chat_id_fkey FOREIGN KEY (source_chat_id) REFERENCES public.chat_sessions(chat_id) ON DELETE SET NULL;


--
-- Name: workspace_memory workspace_memory_user_id_fkey; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.workspace_memory
    ADD CONSTRAINT workspace_memory_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(user_id);


--
-- Name: active_timers; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.active_timers ENABLE ROW LEVEL SECURITY;

--
-- Name: analysis_artifacts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.analysis_artifacts ENABLE ROW LEVEL SECURITY;

--
-- Name: calendar_events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.calendar_events ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_chunks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_chunks ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_memory_entries; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_memory_entries ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_message_images; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_message_images ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_message_swipes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_message_swipes ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_message_thumbnails; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_message_thumbnails ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_messages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_sessions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_sessions ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_sync_points; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_sync_points ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_themes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_themes ENABLE ROW LEVEL SECURITY;

--
-- Name: chat_turns; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.chat_turns ENABLE ROW LEVEL SECURITY;

--
-- Name: checklist_item_completions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checklist_item_completions ENABLE ROW LEVEL SECURITY;

--
-- Name: checklist_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checklist_items ENABLE ROW LEVEL SECURITY;

--
-- Name: checklists; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.checklists ENABLE ROW LEVEL SECURITY;

--
-- Name: prompt_stack_slots delete_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY delete_own ON public.prompt_stack_slots FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public.prompt_stacks p
  WHERE ((p.stack_id = prompt_stack_slots.stack_id) AND (p.user_id = public.app_current_user_id())))));


--
-- Name: prompt_stacks delete_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY delete_own ON public.prompt_stacks FOR DELETE USING ((user_id = public.app_current_user_id()));


--
-- Name: document_chunks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.document_chunks ENABLE ROW LEVEL SECURITY;

--
-- Name: documents; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.documents ENABLE ROW LEVEL SECURITY;

--
-- Name: embeddings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.embeddings ENABLE ROW LEVEL SECURITY;

--
-- Name: entities; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.entities ENABLE ROW LEVEL SECURITY;

--
-- Name: entity_aliases; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.entity_aliases ENABLE ROW LEVEL SECURITY;

--
-- Name: events; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;

--
-- Name: folders; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.folders ENABLE ROW LEVEL SECURITY;

--
-- Name: prompt_stack_slots insert_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY insert_own ON public.prompt_stack_slots FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public.prompt_stacks p
  WHERE ((p.stack_id = prompt_stack_slots.stack_id) AND (p.user_id = public.app_current_user_id())))));


--
-- Name: prompt_stacks insert_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY insert_own ON public.prompt_stacks FOR INSERT WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: list_items; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.list_items ENABLE ROW LEVEL SECURITY;

--
-- Name: list_items list_items_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY list_items_delete ON public.list_items FOR DELETE USING (((added_by = public.app_current_user_id()) OR (EXISTS ( SELECT 1
   FROM public.lists l
  WHERE ((l.list_id = list_items.list_id) AND (l.user_id = public.app_current_user_id()))))));


--
-- Name: list_items list_items_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY list_items_insert ON public.list_items FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public.lists l
  WHERE ((l.list_id = list_items.list_id) AND ((l.user_id = public.app_current_user_id()) OR (public.app_current_user_id() = ANY (l.shared_with)))))));


--
-- Name: list_items list_items_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY list_items_select ON public.list_items FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public.lists l
  WHERE ((l.list_id = list_items.list_id) AND ((l.user_id = public.app_current_user_id()) OR (public.app_current_user_id() = ANY (l.shared_with)))))));


--
-- Name: list_items list_items_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY list_items_update ON public.list_items FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public.lists l
  WHERE ((l.list_id = list_items.list_id) AND ((l.user_id = public.app_current_user_id()) OR (public.app_current_user_id() = ANY (l.shared_with))))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.lists l
  WHERE ((l.list_id = list_items.list_id) AND ((l.user_id = public.app_current_user_id()) OR (public.app_current_user_id() = ANY (l.shared_with)))))));


--
-- Name: lists; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.lists ENABLE ROW LEVEL SECURITY;

--
-- Name: lists lists_delete; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY lists_delete ON public.lists FOR DELETE USING ((user_id = public.app_current_user_id()));


--
-- Name: lists lists_insert; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY lists_insert ON public.lists FOR INSERT WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: lists lists_select; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY lists_select ON public.lists FOR SELECT USING (((user_id = public.app_current_user_id()) OR (public.app_current_user_id() = ANY (shared_with))));


--
-- Name: lists lists_update; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY lists_update ON public.lists FOR UPDATE USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: meal_plan_entries; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.meal_plan_entries ENABLE ROW LEVEL SECURITY;

--
-- Name: notes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.notes ENABLE ROW LEVEL SECURITY;

--
-- Name: notification_logs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.notification_logs ENABLE ROW LEVEL SECURITY;

--
-- Name: notion_sync_map; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.notion_sync_map ENABLE ROW LEVEL SECURITY;

--
-- Name: product_aliases; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.product_aliases ENABLE ROW LEVEL SECURITY;

--
-- Name: products; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;

--
-- Name: prompt_presets; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.prompt_presets ENABLE ROW LEVEL SECURITY;

--
-- Name: prompt_stack_slots; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.prompt_stack_slots ENABLE ROW LEVEL SECURITY;

--
-- Name: prompt_stacks; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.prompt_stacks ENABLE ROW LEVEL SECURITY;

--
-- Name: python_runs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.python_runs ENABLE ROW LEVEL SECURITY;

--
-- Name: recipe_batches; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.recipe_batches ENABLE ROW LEVEL SECURITY;

--
-- Name: recipe_versions; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.recipe_versions ENABLE ROW LEVEL SECURITY;

--
-- Name: recipes_meals; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.recipes_meals ENABLE ROW LEVEL SECURITY;

--
-- Name: scheduled_jobs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.scheduled_jobs ENABLE ROW LEVEL SECURITY;

--
-- Name: prompt_stack_slots select_own_or_builtin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY select_own_or_builtin ON public.prompt_stack_slots FOR SELECT USING ((EXISTS ( SELECT 1
   FROM public.prompt_stacks p
  WHERE ((p.stack_id = prompt_stack_slots.stack_id) AND ((p.user_id = public.app_current_user_id()) OR (p.is_builtin = true))))));


--
-- Name: prompt_stacks select_own_or_builtin; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY select_own_or_builtin ON public.prompt_stacks FOR SELECT USING (((user_id = public.app_current_user_id()) OR (is_builtin = true)));


--
-- Name: shopping_logs; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.shopping_logs ENABLE ROW LEVEL SECURITY;

--
-- Name: sql_audit; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.sql_audit ENABLE ROW LEVEL SECURITY;

--
-- Name: unstructured_notes; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.unstructured_notes ENABLE ROW LEVEL SECURITY;

--
-- Name: prompt_stack_slots update_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY update_own ON public.prompt_stack_slots FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public.prompt_stacks p
  WHERE ((p.stack_id = prompt_stack_slots.stack_id) AND (p.user_id = public.app_current_user_id()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.prompt_stacks p
  WHERE ((p.stack_id = prompt_stack_slots.stack_id) AND (p.user_id = public.app_current_user_id())))));


--
-- Name: prompt_stacks update_own; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY update_own ON public.prompt_stacks FOR UPDATE USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: user_credentials; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.user_credentials ENABLE ROW LEVEL SECURITY;

--
-- Name: user_github_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.user_github_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: user_integration_settings; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.user_integration_settings ENABLE ROW LEVEL SECURITY;

--
-- Name: active_timers user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.active_timers USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: analysis_artifacts user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.analysis_artifacts USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: calendar_events user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.calendar_events USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: chat_chunks user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.chat_chunks USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: chat_memory_entries user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.chat_memory_entries USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: chat_message_images user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.chat_message_images USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: chat_message_swipes user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.chat_message_swipes USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: chat_message_thumbnails user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.chat_message_thumbnails USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: chat_messages user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.chat_messages USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: chat_sessions user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.chat_sessions USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: chat_sync_points user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.chat_sync_points USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: chat_themes user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.chat_themes USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: chat_turns user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.chat_turns USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: checklist_item_completions user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.checklist_item_completions USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: checklist_items user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.checklist_items USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: checklists user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.checklists USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: document_chunks user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.document_chunks USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: documents user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.documents USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: embeddings user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.embeddings USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: entities user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.entities USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: entity_aliases user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.entity_aliases USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: events user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.events USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: folders user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.folders USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: meal_plan_entries user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.meal_plan_entries USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: notes user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.notes USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: notification_logs user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.notification_logs USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: notion_sync_map user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.notion_sync_map USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: product_aliases user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.product_aliases USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: products user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.products USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: prompt_presets user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.prompt_presets USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: python_runs user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.python_runs USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: recipe_batches user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.recipe_batches USING ((EXISTS ( SELECT 1
   FROM (public.recipe_versions v
     JOIN public.recipes_meals rm ON ((rm.recipe_id = v.recipe_id)))
  WHERE ((v.version_id = recipe_batches.version_id) AND (rm.user_id = public.app_current_user_id()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM (public.recipe_versions v
     JOIN public.recipes_meals rm ON ((rm.recipe_id = v.recipe_id)))
  WHERE ((v.version_id = recipe_batches.version_id) AND (rm.user_id = public.app_current_user_id())))));


--
-- Name: recipe_versions user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.recipe_versions USING ((EXISTS ( SELECT 1
   FROM public.recipes_meals rm
  WHERE ((rm.recipe_id = recipe_versions.recipe_id) AND (rm.user_id = public.app_current_user_id()))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.recipes_meals rm
  WHERE ((rm.recipe_id = recipe_versions.recipe_id) AND (rm.user_id = public.app_current_user_id())))));


--
-- Name: recipes_meals user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.recipes_meals USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: scheduled_jobs user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.scheduled_jobs USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: shopping_logs user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.shopping_logs USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: sql_audit user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.sql_audit USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: unstructured_notes user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.unstructured_notes USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: user_credentials user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.user_credentials USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: user_github_settings user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.user_github_settings USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: user_integration_settings user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.user_integration_settings USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: vision_image_lines user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.vision_image_lines USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: vision_images user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.vision_images USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: whatsapp_chats user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.whatsapp_chats USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: whatsapp_links user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.whatsapp_links USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: whatsapp_media_extracts user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.whatsapp_media_extracts USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: whatsapp_messages user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.whatsapp_messages USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: workspace_memory user_scoped; Type: POLICY; Schema: public; Owner: -
--

CREATE POLICY user_scoped ON public.workspace_memory USING ((user_id = public.app_current_user_id())) WITH CHECK ((user_id = public.app_current_user_id()));


--
-- Name: vision_image_lines; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.vision_image_lines ENABLE ROW LEVEL SECURITY;

--
-- Name: vision_images; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.vision_images ENABLE ROW LEVEL SECURITY;

--
-- Name: whatsapp_chats; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.whatsapp_chats ENABLE ROW LEVEL SECURITY;

--
-- Name: whatsapp_links; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.whatsapp_links ENABLE ROW LEVEL SECURITY;

--
-- Name: whatsapp_media_extracts; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.whatsapp_media_extracts ENABLE ROW LEVEL SECURITY;

--
-- Name: whatsapp_messages; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.whatsapp_messages ENABLE ROW LEVEL SECURITY;

--
-- Name: workspace_memory; Type: ROW SECURITY; Schema: public; Owner: -
--

ALTER TABLE public.workspace_memory ENABLE ROW LEVEL SECURITY;

--
-- PostgreSQL database dump complete
--


