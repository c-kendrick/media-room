-- Phase 3 of #244 (#247). Identity consumer migration for canonical titles.
-- Stacked on Phase 2 (20261220010000_canonical_title_app_integration.sql).
-- Gated behind dependent feature flag `canonical_identity` (requires `canonical_titles`).
--
-- Hard invariants preserved:
-- * Zero columns added/changed/dropped on public.media_items or any of the 12
--   wrapped_history-journaled tables.
-- * Versioned legacy v1 replay helpers remain untouched:
--   public.media_reaction_work_key, public.media_social_provider_ids,
--   public.media_social_match_rank, public.media_social_item_is_visible,
--   public.load_wrapped_2026*, wrapped_history.*, and supabase/manual/*.
-- * Every table in media_catalogue has RLS enabled, zero policies, zero API grants,
--   and zero FKs to public.media_items or public.media_activity_events.
-- * Every function in media_catalogue is SECURITY INVOKER with zero API grants.
begin;

-- 1. Dependent feature flag (disabled by default; requires canonical_titles).
insert into public.home_feature_flags (id, live, permanently_live, requires)
values ('canonical_identity', false, false, 'canonical_titles')
on conflict (id) do nothing;

-- 2. Additive private tables in media_catalogue.
create table if not exists media_catalogue.title_reactions (
  user_id uuid not null,
  kind text not null check (kind in ('like', 'priority')),
  title_id uuid not null references media_catalogue.media_titles(id),
  state text not null default 'active' check (state in ('active', 'removal_requested')),
  source_media_item_id uuid,
  legacy_work_key text,
  created_at timestamptz not null default statement_timestamp(),
  updated_at timestamptz not null default statement_timestamp(),
  primary key (user_id, kind, title_id)
);

create index if not exists title_reactions_active_title_idx
  on media_catalogue.title_reactions (title_id, kind)
  where state = 'active';

create table if not exists media_catalogue.watchlist_request_titles (
  request_id uuid primary key,
  title_id uuid not null references media_catalogue.media_titles(id),
  linked_at timestamptz not null default statement_timestamp()
);

create index if not exists watchlist_request_titles_title_idx
  on media_catalogue.watchlist_request_titles (title_id);

create table if not exists media_catalogue.title_favourites (
  user_id uuid primary key,
  title_id uuid not null references media_catalogue.media_titles(id),
  preferred_media_item_id uuid,
  updated_at timestamptz not null default statement_timestamp()
);

create index if not exists title_favourites_title_idx
  on media_catalogue.title_favourites (title_id);

create table if not exists media_catalogue.seasonal_title_metadata (
  title_id uuid primary key references media_catalogue.media_titles(id),
  tmdb_id text,
  christmas_match boolean not null default false,
  include_override boolean,
  checked_at timestamptz not null default statement_timestamp(),
  shelf_metadata jsonb,
  shelf_checked_at timestamptz
);

create table if not exists media_catalogue.home_shelf_title_overrides (
  title_id uuid not null references media_catalogue.media_titles(id),
  shelf_id text not null check (shelf_id ~ '^(seasonal|spotlight)-[a-z0-9-]+$'),
  included boolean not null,
  reason text not null check (btrim(reason) <> ''),
  updated_at timestamptz not null default statement_timestamp(),
  primary key (title_id, shelf_id)
);

create table if not exists media_catalogue.activity_event_titles (
  event_id uuid primary key,
  title_id uuid not null references media_catalogue.media_titles(id),
  linked_at timestamptz not null default statement_timestamp()
);

create index if not exists activity_event_titles_title_idx
  on media_catalogue.activity_event_titles (title_id);

create table if not exists media_catalogue.rating_sync_context (
  transaction_id xid8 not null,
  media_item_id uuid not null,
  primary key (transaction_id, media_item_id)
);

create table if not exists media_catalogue.reaction_sync_context (
  transaction_id xid8 not null,
  user_id uuid not null,
  kind text not null,
  work_key text not null,
  primary key (transaction_id, user_id, kind, work_key)
);

alter table media_catalogue.title_reactions enable row level security;
alter table media_catalogue.watchlist_request_titles enable row level security;
alter table media_catalogue.title_favourites enable row level security;
alter table media_catalogue.seasonal_title_metadata enable row level security;
alter table media_catalogue.home_shelf_title_overrides enable row level security;
alter table media_catalogue.activity_event_titles enable row level security;
alter table media_catalogue.rating_sync_context enable row level security;
alter table media_catalogue.reaction_sync_context enable row level security;

-- 3. Private SECURITY INVOKER helpers inside media_catalogue.
create or replace function media_catalogue.is_verified_title(target_title_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from media_catalogue.media_titles mt
    where mt.id = target_title_id and mt.provisional_item_id is null
  );
$$;

create or replace function media_catalogue.resolve_item_title_id(item public.media_items)
returns uuid language plpgsql stable set search_path = '' as $$
declare
  mapped_id uuid;
begin
  select im.title_id into mapped_id
  from media_catalogue.item_map im
  where im.item_id = item.id;
  if mapped_id is not null then
    return mapped_id;
  end if;
  return media_catalogue.resolve_verified_title_from_external_ids(item.type, item.external_ids);
end;
$$;

create or replace function media_catalogue.resolve_or_provisional_title_id(item public.media_items)
returns uuid language plpgsql volatile set search_path = '' as $$
declare
  resolved uuid := media_catalogue.resolve_item_title_id(item);
begin
  if resolved is not null then
    return resolved;
  end if;

  insert into media_catalogue.media_titles (id, media_type, provisional_item_id, defaults)
  values (item.id, item.type, item.id, '{}'::jsonb)
  on conflict (id) do nothing;

  return item.id;
end;
$$;

create or replace function media_catalogue.resolve_effective_star_rating(
  item public.media_items,
  apply_identity boolean
)
returns numeric language plpgsql stable set search_path = '' as $$
declare
  personal media_catalogue.user_media_titles%rowtype;
  mapped_title_id uuid;
  mapped_user_id uuid;
begin
  if not apply_identity then
    return item.star_rating;
  end if;

  select im.title_id, im.user_id into mapped_title_id, mapped_user_id
  from media_catalogue.item_map im
  where im.item_id = item.id;

  if mapped_title_id is null then
    return item.star_rating;
  end if;

  select * into personal
  from media_catalogue.user_media_titles uv
  where uv.user_id = mapped_user_id and uv.title_id = mapped_title_id;

  if not found then
    return item.star_rating;
  end if;

  if personal.rating_status = 'consistent' then
    return personal.star_rating;
  elsif personal.rating_status = 'unrated' then
    return null;
  end if;

  -- rating_status = 'conflict': preserve each copy's visible rating until owner resolves.
  return item.star_rating;
end;
$$;

create or replace function media_catalogue.effective_work_key(
  item public.media_items,
  apply_effective boolean
)
returns text language plpgsql stable set search_path = '' as $$
declare
  details jsonb;
begin
  if not apply_effective then
    return public.media_reaction_work_key(item.type::text, item.title, item.year::integer);
  end if;
  details := media_catalogue.resolve_descriptive_details(item);
  return public.media_reaction_work_key(
    item.type::text,
    coalesce(details->>'title', item.title),
    case when jsonb_typeof(details->'year') = 'number' then (details->>'year')::integer end
  );
end;
$$;

create or replace function media_catalogue.verified_tmdb_id(
  target_title_id uuid,
  fallback_type public.media_type,
  fallback_external_ids jsonb
)
returns text language plpgsql stable set search_path = '' as $$
declare
  verified_id text;
begin
  if target_title_id is not null and media_catalogue.is_verified_title(target_title_id) then
    select ti.work_id into verified_id
    from media_catalogue.title_identities ti
    where ti.title_id = target_title_id and ti.provider = 'tmdb'
    order by ti.recorded_at desc, ti.work_id
    limit 1;
    if verified_id is not null then
      return verified_id;
    end if;
  end if;
  return public.media_social_provider_ids(fallback_type::text, coalesce(fallback_external_ids, '{}'::jsonb))->>'tmdb';
end;
$$;

-- Replace 4-arg effective_media_json with 5-arg version supporting apply_identity.
drop function if exists media_catalogue.effective_media_json(public.media_items, boolean, boolean, boolean);
create or replace function media_catalogue.effective_media_json(
  item public.media_items,
  apply_effective boolean,
  include_owner_meta boolean default false,
  sanitized boolean default false,
  apply_identity boolean default false
)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  details jsonb;
  base jsonb;
  mapped_title_id uuid;
  verified_title_id uuid;
  resolved_rating numeric;
begin
  details := case when apply_effective
    then media_catalogue.resolve_descriptive_details(item)
    else media_catalogue.item_descriptive_json(item)
  end;
  resolved_rating := media_catalogue.resolve_effective_star_rating(item, apply_identity);

  base := jsonb_build_object(
    'id', item.id,
    'legacy_id', item.legacy_id,
    'collection_id', item.collection_id,
    'library_id', item.library_id,
    'type', item.type,
    'title', details->>'title',
    'year', case when jsonb_typeof(details->'year') = 'number' then (details->>'year')::smallint end,
    'status', item.status,
    'priority', item.priority,
    'notes', item.notes,
    'poster_url', details->>'poster_url',
    'creator', details->>'creator',
    'director', details->>'director',
    'description', details->>'description',
    'format', item.format,
    'platforms', to_jsonb(coalesce(item.platforms, array[]::text[])),
    'genres', details->'genres',
    'rating', item.rating,
    'star_rating', resolved_rating,
    'owned', item.owned,
    'runtime', case when jsonb_typeof(details->'runtime') = 'number' then (details->>'runtime')::integer end,
    'external_ids', item.external_ids,
    'logged_on', item.logged_on,
    'deleted_at', item.deleted_at,
    'created_at', item.created_at,
    'updated_at', item.updated_at
  );

  if not sanitized then
    base := base || jsonb_build_object(
      'contributor_id', item.contributor_id,
      'contributed_to_shelf_id', item.contributed_to_shelf_id
    );
  end if;

  -- Never emit canonical_title_id on sanitized shares; never emit provisional IDs to non-owners.
  if not sanitized then
    if apply_effective and include_owner_meta then
      select im.title_id into mapped_title_id
      from media_catalogue.item_map im
      where im.item_id = item.id;
      if mapped_title_id is not null then
        base := base || jsonb_build_object('canonical_title_id', mapped_title_id);
      end if;
    elsif apply_identity and auth.uid() is not null then
      verified_title_id := media_catalogue.resolve_item_title_id(item);
      if verified_title_id is not null and media_catalogue.is_verified_title(verified_title_id) then
        base := base || jsonb_build_object('canonical_title_id', verified_title_id);
      end if;
    end if;
  end if;

  return base;
end;
$$;

create or replace function media_catalogue.club_home_card_json(
  item public.media_items,
  apply_effective boolean,
  apply_identity boolean
)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  details jsonb;
  resolved_rating numeric;
  card jsonb;
  verified_title_id uuid;
begin
  details := case when apply_effective
    then media_catalogue.resolve_descriptive_details(item)
    else media_catalogue.item_descriptive_json(item)
  end;
  resolved_rating := media_catalogue.resolve_effective_star_rating(item, apply_identity);

  card := jsonb_build_object(
    'id', item.id,
    'collection_id', item.collection_id,
    'library_id', item.library_id,
    'title', coalesce(details->>'title', item.title),
    'poster_url', details->>'poster_url',
    'type', item.type,
    'year', case when jsonb_typeof(details->'year') = 'number' then (details->>'year')::smallint end,
    'owned', item.owned,
    'genres', coalesce(details->'genres', '[]'::jsonb),
    'format', item.format,
    'platforms', to_jsonb(coalesce(item.platforms, array[]::text[])),
    'star_rating', resolved_rating
  );

  if apply_identity then
    verified_title_id := media_catalogue.resolve_item_title_id(item);
    if verified_title_id is not null and media_catalogue.is_verified_title(verified_title_id) then
      card := card || jsonb_build_object('canonical_title_id', verified_title_id);
    end if;
  end if;

  return card;
end;
$$;

-- Helper: sync a canonical star rating across all sibling items of (owner, title).
create or replace function media_catalogue.apply_canonical_star_rating(
  owner_user_id uuid,
  target_title_id uuid,
  rating_value numeric,
  anchor_item public.media_items,
  emit_activity boolean default true
)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  txid xid8 := pg_current_xact_id();
  personal media_catalogue.user_media_titles%rowtype;
  prior_rating numeric;
  had_conflict boolean := false;
  sibling_ids uuid[] := array[]::uuid[];
  sibling_libs uuid[] := array[]::uuid[];
  event_kind text;
  ev_id uuid;
begin
  perform pg_advisory_xact_lock(hashtextextended('canonical_star:' || owner_user_id::text || ':' || target_title_id::text, 0));

  select * into personal
  from media_catalogue.user_media_titles
  where user_id = owner_user_id and title_id = target_title_id
  for update;

  if found then
    had_conflict := personal.rating_status = 'conflict';
    prior_rating := case when personal.rating_status = 'consistent' then personal.star_rating else anchor_item.star_rating end;
    update media_catalogue.user_media_titles
    set star_rating = rating_value,
        rating_status = case when rating_value is null then 'unrated' else 'consistent' end,
        managed_by_app = true,
        updated_at = statement_timestamp()
    where user_id = owner_user_id and title_id = target_title_id;
  else
    prior_rating := anchor_item.star_rating;
    insert into media_catalogue.user_media_titles (
      user_id, title_id, metadata_overrides, star_rating, rating_status, managed_by_app, updated_at
    ) values (
      owner_user_id, target_title_id, '{}'::jsonb, rating_value,
      case when rating_value is null then 'unrated' else 'consistent' end,
      true, statement_timestamp()
    );
  end if;

  if exists (
    select 1 from media_catalogue.reconciliation_conflicts rc
    join media_catalogue.item_map im on im.item_id = rc.item_id
    where im.user_id = owner_user_id and im.title_id = target_title_id
      and rc.kind = 'rating_disagreement' and rc.resolved_at is null
  ) then
    had_conflict := true;
    update media_catalogue.reconciliation_conflicts rc
    set resolved_fields = array['star_rating'],
        resolved_at = statement_timestamp()
    from media_catalogue.item_map im
    where im.item_id = rc.item_id
      and im.user_id = owner_user_id
      and im.title_id = target_title_id
      and rc.kind = 'rating_disagreement'
      and rc.resolved_at is null;
  end if;

  select coalesce(array_agg(m.id order by m.id), array[]::uuid[]),
         coalesce(array_agg(distinct m.library_id), array[]::uuid[])
  into sibling_ids, sibling_libs
  from media_catalogue.item_map im
  join public.media_items m on m.id = im.item_id
  where im.user_id = owner_user_id and im.title_id = target_title_id;

  if not (anchor_item.id = any(sibling_ids)) then
    sibling_ids := array_append(sibling_ids, anchor_item.id);
    if not (anchor_item.library_id = any(sibling_libs)) then
      sibling_libs := array_append(sibling_libs, anchor_item.library_id);
    end if;
  end if;

  insert into media_catalogue.rating_sync_context (transaction_id, media_item_id)
  select txid, unnest(sibling_ids)
  on conflict do nothing;

  update public.media_items
  set star_rating = rating_value
  where id = any(sibling_ids) and star_rating is distinct from rating_value;

  delete from media_catalogue.rating_sync_context
  where transaction_id = txid and media_item_id = any(sibling_ids);

  if emit_activity and (prior_rating is distinct from rating_value or had_conflict) then
    event_kind := case
      when rating_value is null then 'rating_removed'
      when prior_rating is null then 'rating_added'
      else 'rating_changed'
    end;
    perform public.append_media_activity(
      event_kind, statement_timestamp(), anchor_item,
      anchor_item.collection_id, null, anchor_item.library_id,
      to_jsonb(prior_rating), to_jsonb(rating_value)
    );
    select e.id into ev_id
    from public.media_activity_events e
    where e.actor_id = auth.uid() and e.media_item_id = anchor_item.id and e.activity_type = event_kind
    order by e.recorded_at desc, e.id desc
    limit 1;
    if ev_id is not null then
      insert into media_catalogue.activity_event_titles (event_id, title_id)
      values (ev_id, target_title_id)
      on conflict (event_id) do nothing;
    end if;
  end if;

  return jsonb_build_object(
    'star_rating', rating_value,
    'canonical_title_id', target_title_id,
    'affected_item_ids', to_jsonb(sibling_ids),
    'affected_library_ids', to_jsonb(sibling_libs),
    'rating_conflict_resolved', had_conflict
  );
end;
$$;

-- Operator-only idempotent backfill and forward-recovery helper.
-- Reads legacy tables and Phase 1/2 mappings; NEVER mutates any legacy table,
-- historical snapshot, timestamp, or Wrapped table.
create or replace function media_catalogue.reconcile_consumer_identities()
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  seeded_reactions bigint := 0;
  ambiguous_reactions bigint := 0;
  seeded_requests bigint := 0;
  seeded_favourites bigint := 0;
  seeded_seasonal_meta bigint := 0;
  seeded_seasonal_overrides bigint := 0;
  seeded_activity_links bigint := 0;
  r_row record;
  resolved_ids uuid[];
  target_title uuid;
  src_item public.media_items%rowtype;
begin
  perform pg_advisory_xact_lock(244, 3);

  -- 1. Seed title_reactions strictly when unambiguous (source item or single mapped title).
  for r_row in
    select mr.user_id, mr.kind, mr.work_key, mr.state, mr.created_at, mr.updated_at,
           srs.media_item_id as source_item_id
    from public.media_reactions mr
    left join public.media_social_reaction_sources srs
      on srs.user_id = mr.user_id and srs.kind = mr.kind and srs.work_key = mr.work_key
    order by mr.user_id, mr.kind, mr.work_key
  loop
    target_title := null;
    if r_row.source_item_id is not null then
      select * into src_item from public.media_items where id = r_row.source_item_id;
      if found then
        target_title := media_catalogue.resolve_item_title_id(src_item);
      end if;
    end if;

    if target_title is null then
      select array_agg(distinct im.title_id) into resolved_ids
      from media_catalogue.item_map im
      join public.media_items m on m.id = im.item_id
      where im.user_id = r_row.user_id
        and public.media_reaction_work_key(m.type::text, m.title, m.year::integer) = r_row.work_key;
      if coalesce(cardinality(resolved_ids), 0) = 1 then
        target_title := resolved_ids[1];
      elsif coalesce(cardinality(resolved_ids), 0) > 1 then
        ambiguous_reactions := ambiguous_reactions + 1;
        continue;
      end if;
    end if;

    if target_title is null then
      continue;
    end if;

    insert into media_catalogue.title_reactions (
      user_id, kind, title_id, state, source_media_item_id, legacy_work_key, created_at, updated_at
    ) values (
      r_row.user_id, r_row.kind, target_title, r_row.state, r_row.source_item_id, r_row.work_key,
      r_row.created_at, r_row.updated_at
    )
    on conflict (user_id, kind, title_id) do nothing;
    if found then
      seeded_reactions := seeded_reactions + 1;
    end if;
  end loop;

  -- 2. Seed watchlist_request_titles from mapped request media_item_id.
  insert into media_catalogue.watchlist_request_titles (request_id, title_id)
  select wr.id, im.title_id
  from public.watchlist_requests wr
  join media_catalogue.item_map im on im.item_id = wr.media_item_id
  on conflict (request_id) do nothing;
  get diagnostics seeded_requests = row_count;

  -- 3. Seed title_favourites from club_favourites.
  insert into media_catalogue.title_favourites (user_id, title_id, preferred_media_item_id, updated_at)
  select cf.user_id, im.title_id, cf.media_item_id, statement_timestamp()
  from public.club_favourites cf
  join media_catalogue.item_map im on im.item_id = cf.media_item_id
  on conflict (user_id) do nothing;
  get diagnostics seeded_favourites = row_count;

  -- 4. Seed seasonal_title_metadata from verified TMDB keys only.
  insert into media_catalogue.seasonal_title_metadata (
    title_id, tmdb_id, christmas_match, include_override, checked_at, shelf_metadata, shelf_checked_at
  )
  select distinct on (ti.title_id)
    ti.title_id,
    ti.work_id,
    smm.christmas_match,
    smm.include_override,
    smm.checked_at,
    smm.shelf_metadata,
    smm.shelf_checked_at
  from public.seasonal_media_metadata smm
  join media_catalogue.title_identities ti
    on ti.provider = 'tmdb'
   and smm.work_key = ti.media_type::text || ':tmdb:' || ti.work_id
  join media_catalogue.media_titles mt
    on mt.id = ti.title_id and mt.provisional_item_id is null
  order by ti.title_id, smm.checked_at desc nulls last
  on conflict (title_id) do nothing;
  get diagnostics seeded_seasonal_meta = row_count;

  -- 5. Seed home_shelf_title_overrides from verified TMDB keys only.
  insert into media_catalogue.home_shelf_title_overrides (
    title_id, shelf_id, included, reason
  )
  select ti.title_id, hso.shelf_id, hso.included, hso.reason
  from public.home_shelf_overrides hso
  join media_catalogue.title_identities ti
    on ti.provider = 'tmdb'
   and hso.work_key = ti.media_type::text || ':tmdb:' || ti.work_id
  join media_catalogue.media_titles mt
    on mt.id = ti.title_id and mt.provisional_item_id is null
  on conflict (title_id, shelf_id) do nothing;
  get diagnostics seeded_seasonal_overrides = row_count;

  -- 6. Seed activity_event_titles strictly from mapped media_item_id (immutable snapshots untouched).
  insert into media_catalogue.activity_event_titles (event_id, title_id)
  select e.id, im.title_id
  from public.media_activity_events e
  join media_catalogue.item_map im on im.item_id = e.media_item_id
  on conflict (event_id) do nothing;
  get diagnostics seeded_activity_links = row_count;

  return jsonb_build_object(
    'seeded_reactions', seeded_reactions,
    'ambiguous_reactions', ambiguous_reactions,
    'seeded_requests', seeded_requests,
    'seeded_favourites', seeded_favourites,
    'seeded_seasonal_metadata', seeded_seasonal_meta,
    'seeded_seasonal_overrides', seeded_seasonal_overrides,
    'seeded_activity_links', seeded_activity_links
  );
end;
$$;

-- Update ensure_item_mapped to keep canonical star_rating consistent when canonical_identity is live.
create or replace function media_catalogue.ensure_item_mapped(
  target_item public.media_items,
  requested_title_id uuid default null,
  contributor_scoped boolean default false,
  version_mode text default 'keep_existing',
  actor_user_id uuid default null,
  history_action text default 'import_create'
)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  owner_user_id uuid;
  resolved_title_id uuid;
  canonical media_catalogue.media_titles%rowtype;
  personal media_catalogue.user_media_titles%rowtype;
  has_personal boolean := false;
  desired jsonb := media_catalogue.item_descriptive_json(target_item);
  next_overrides jsonb;
  prior_overrides jsonb := '{}'::jsonb;
  prior_snapshots jsonb := '[]'::jsonb;
  entry_diff jsonb := '{}'::jsonb;
  effective_existing jsonb;
  field_name text;
  mirror_result jsonb;
  identity_live boolean := public.feature_available('canonical_identity', false);
  txid xid8 := pg_current_xact_id();
begin
  select c.owner_id into strict owner_user_id
  from public.collections c where c.id = target_item.collection_id;

  if requested_title_id is not null then
    select * into canonical from media_catalogue.media_titles
    where id = requested_title_id and media_type = target_item.type and provisional_item_id is null;
    if not found then
      raise invalid_parameter_value using message = 'Selected canonical title is incompatible with this media type.';
    end if;
    resolved_title_id := canonical.id;
  else
    resolved_title_id := media_catalogue.resolve_verified_title_from_external_ids(target_item.type, target_item.external_ids);
    if resolved_title_id is not null then
      select * into canonical from media_catalogue.media_titles where id = resolved_title_id;
    else
      insert into media_catalogue.media_titles (id, media_type, provisional_item_id, defaults)
      values (target_item.id, target_item.type, target_item.id, '{}'::jsonb)
      on conflict (id) do nothing;
      select * into canonical from media_catalogue.media_titles where id = target_item.id;
      if not found or canonical.provisional_item_id is distinct from target_item.id or canonical.media_type <> target_item.type then
        raise exception 'Could not allocate provisional canonical title for item %', target_item.id;
      end if;
      resolved_title_id := canonical.id;
    end if;
  end if;

  if exists (select 1 from media_catalogue.item_map where item_id = target_item.id) then
    return jsonb_build_object(
      'title_id', (select title_id from media_catalogue.item_map where item_id = target_item.id),
      'affected_item_ids', jsonb_build_array(target_item.id),
      'affected_library_ids', jsonb_build_array(target_item.library_id)
    );
  end if;

  select * into personal from media_catalogue.user_media_titles
  where user_id = owner_user_id and title_id = resolved_title_id
  for update;
  has_personal := found;

  if contributor_scoped then
    if not has_personal then
      insert into media_catalogue.user_media_titles (user_id, title_id, metadata_overrides, star_rating, rating_status, managed_by_app)
      values (owner_user_id, resolved_title_id, '{}'::jsonb, null, 'unrated', true);
    end if;

    if canonical.provisional_item_id is null then
      entry_diff := media_catalogue.minimal_overrides_for_defaults(desired, canonical.defaults);
    else
      entry_diff := desired;
    end if;

    if has_personal then
      entry_diff := '{}'::jsonb;
      foreach field_name in array media_catalogue.descriptive_field_names() loop
        effective_existing := case
          when personal.metadata_overrides ? field_name then personal.metadata_overrides -> field_name
          when canonical.provisional_item_id is null and canonical.defaults ? field_name then canonical.defaults -> field_name
          when field_name = 'genres' then '[]'::jsonb
          else 'null'::jsonb
        end;
        if (desired -> field_name) is distinct from effective_existing then
          entry_diff := entry_diff || jsonb_build_object(field_name, desired -> field_name);
        end if;
      end loop;
    end if;

    insert into media_catalogue.item_map (
      item_id, user_id, title_id, legacy_evidence, legacy_details, legacy_star_rating, entry_overrides
    ) values (
      target_item.id, owner_user_id, resolved_title_id,
      jsonb_build_object(
        'collection_id', target_item.collection_id, 'contributor_id', target_item.contributor_id,
        'type', target_item.type, 'title', target_item.title, 'year', target_item.year,
        'external_ids', target_item.external_ids
      ),
      desired, target_item.star_rating, entry_diff
    );

    return jsonb_build_object(
      'title_id', resolved_title_id,
      'affected_item_ids', jsonb_build_array(target_item.id),
      'affected_library_ids', jsonb_build_array(target_item.library_id)
    );
  end if;

  if not has_personal then
    next_overrides := case
      when version_mode = 'use_defaults' and canonical.provisional_item_id is null then '{}'::jsonb
      when canonical.provisional_item_id is null then media_catalogue.minimal_overrides_for_defaults(desired, canonical.defaults)
      else desired
    end;

    insert into media_catalogue.user_media_titles (
      user_id, title_id, metadata_overrides, star_rating, rating_status, managed_by_app, updated_at
    ) values (
      owner_user_id, resolved_title_id, next_overrides,
      target_item.star_rating,
      case when target_item.star_rating is not null then 'consistent' else 'unrated' end,
      true, statement_timestamp()
    );

    insert into media_catalogue.item_map (
      item_id, user_id, title_id, legacy_evidence, legacy_details, legacy_star_rating, entry_overrides
    ) values (
      target_item.id, owner_user_id, resolved_title_id,
      jsonb_build_object(
        'collection_id', target_item.collection_id, 'contributor_id', target_item.contributor_id,
        'type', target_item.type, 'title', target_item.title, 'year', target_item.year,
        'external_ids', target_item.external_ids
      ),
      desired, target_item.star_rating, '{}'::jsonb
    );

    insert into media_catalogue.version_history (
      user_id, title_id, actor_id, action, source_item_id, prior_overrides, next_overrides, prior_entry_snapshots
    ) values (
      owner_user_id, resolved_title_id, actor_user_id,
      case when history_action in ('import_create', 'import_replace', 'owner_edit') then history_action else 'import_create' end,
      target_item.id, '{}'::jsonb, next_overrides, '[]'::jsonb
    );

    mirror_result := media_catalogue.mirror_effective_to_media_items(owner_user_id, resolved_title_id, target_item.id);
  elsif version_mode in ('replace_existing', 'use_defaults') then
    prior_overrides := personal.metadata_overrides;
    prior_snapshots := media_catalogue.capture_entry_snapshots(owner_user_id, resolved_title_id);
    next_overrides := case
      when version_mode = 'use_defaults' and canonical.provisional_item_id is null then '{}'::jsonb
      when canonical.provisional_item_id is null then media_catalogue.minimal_overrides_for_defaults(desired, canonical.defaults)
      else desired
    end;

    perform media_catalogue.resolve_conflict_fields(owner_user_id, resolved_title_id, media_catalogue.descriptive_field_names());

    update media_catalogue.user_media_titles
    set metadata_overrides = next_overrides,
        managed_by_app = true,
        updated_at = statement_timestamp()
    where user_id = owner_user_id and title_id = resolved_title_id;

    insert into media_catalogue.item_map (
      item_id, user_id, title_id, legacy_evidence, legacy_details, legacy_star_rating, entry_overrides
    ) values (
      target_item.id, owner_user_id, resolved_title_id,
      jsonb_build_object(
        'collection_id', target_item.collection_id, 'contributor_id', target_item.contributor_id,
        'type', target_item.type, 'title', target_item.title, 'year', target_item.year,
        'external_ids', target_item.external_ids
      ),
      desired, target_item.star_rating, '{}'::jsonb
    );

    insert into media_catalogue.version_history (
      user_id, title_id, actor_id, action, source_item_id, prior_overrides, next_overrides, prior_entry_snapshots
    ) values (
      owner_user_id, resolved_title_id, actor_user_id,
      case when version_mode = 'use_defaults' then 'owner_reset_version' else 'import_replace' end,
      target_item.id, prior_overrides, next_overrides, prior_snapshots
    );

    mirror_result := media_catalogue.mirror_effective_to_media_items(owner_user_id, resolved_title_id, null);
  else
    insert into media_catalogue.item_map (
      item_id, user_id, title_id, legacy_evidence, legacy_details, legacy_star_rating, entry_overrides
    ) values (
      target_item.id, owner_user_id, resolved_title_id,
      jsonb_build_object(
        'collection_id', target_item.collection_id, 'contributor_id', target_item.contributor_id,
        'type', target_item.type, 'title', target_item.title, 'year', target_item.year,
        'external_ids', target_item.external_ids
      ),
      desired, target_item.star_rating, '{}'::jsonb
    );

    mirror_result := media_catalogue.mirror_effective_to_media_items(owner_user_id, resolved_title_id, target_item.id);
  end if;

  if identity_live and has_personal then
    if personal.rating_status = 'consistent' and target_item.star_rating is null then
      insert into media_catalogue.rating_sync_context (transaction_id, media_item_id)
      values (txid, target_item.id)
      on conflict do nothing;
      update public.media_items set star_rating = personal.star_rating where id = target_item.id;
      delete from media_catalogue.rating_sync_context where transaction_id = txid and media_item_id = target_item.id;
    elsif target_item.star_rating is not null
      and (personal.rating_status <> 'consistent' or personal.star_rating is distinct from target_item.star_rating)
    then
      perform media_catalogue.apply_canonical_star_rating(owner_user_id, resolved_title_id, target_item.star_rating, target_item, false);
    end if;
  end if;

  return jsonb_build_object('title_id', resolved_title_id) || mirror_result;
end;
$$;

-- 4. Personal stars: guards, direct legacy sync, canonical RPC, and conflict context.
-- A rollback write is authoritative for its own resolved mapping. Keep legacy
-- matching for item rows and leave unresolved rating conflicts for owner review.
create function media_catalogue.mirror_legacy_star_rating(item public.media_items)
returns void language sql volatile set search_path = '' as $$
  update media_catalogue.user_media_titles personal
  set star_rating = item.star_rating,
      rating_status = case when item.star_rating is null then 'unrated' else 'consistent' end,
      updated_at = statement_timestamp()
  from media_catalogue.item_map mapped
  join public.collections collection on collection.owner_id = mapped.user_id
  where mapped.item_id = item.id
    and collection.id = item.collection_id
    and mapped.user_id = auth.uid()
    and personal.user_id = mapped.user_id
    and personal.title_id = mapped.title_id
    and personal.rating_status <> 'conflict'
    and personal.star_rating is distinct from item.star_rating;
$$;

create or replace function public.inherit_matching_star_rating()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  target_key text;
  inherited_rating numeric(2,1);
begin
  if tg_op = 'UPDATE' and exists (
    select 1 from media_catalogue.internal_sync_context ctx
    where ctx.transaction_id = pg_current_xact_id_if_assigned()
      and ctx.media_item_id = new.id
  ) then
    return new;
  end if;

  if exists (
    select 1 from media_catalogue.rating_sync_context ctx
    where ctx.transaction_id = pg_current_xact_id_if_assigned()
      and ctx.media_item_id = new.id
  ) then
    return new;
  end if;

  target_key := public.media_reaction_work_key(new.type::text, new.title, new.year);
  if tg_op = 'UPDATE'
    and old.collection_id = new.collection_id
    and public.media_reaction_work_key(old.type::text, old.title, old.year) = target_key
  then
    return new;
  end if;

  if tg_op = 'INSERT' and new.star_rating is not null then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(new.collection_id::text || ':' || target_key, 0));

  select item.star_rating into inherited_rating
  from public.media_items item
  where item.collection_id = new.collection_id
    and item.id <> new.id
    and item.type = new.type
    and item.year is not distinct from new.year
    and public.media_reaction_work_key(item.type::text, item.title, item.year) = target_key
  order by item.updated_at desc nulls last, item.id
  limit 1;

  if found then
    new.star_rating := inherited_rating;
  end if;
  return new;
end;
$$;

create or replace function public.sync_matching_star_ratings()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  target_key text;
  current_rating numeric(2,1);
  mapped media_catalogue.item_map%rowtype;
  identity_active boolean := public.feature_available('canonical_identity', false);
begin
  if exists (
    select 1 from media_catalogue.rating_sync_context ctx
    where ctx.transaction_id = pg_current_xact_id_if_assigned()
      and ctx.media_item_id = new.id
  ) then
    return new;
  end if;

  -- Direct legacy REST update while canonical_identity is live: mirror canonically.
  if tg_op = 'UPDATE' and identity_active then
    select * into mapped from media_catalogue.item_map where item_id = new.id;
    if found then
      perform media_catalogue.apply_canonical_star_rating(mapped.user_id, mapped.title_id, new.star_rating, new, false);
      return new;
    end if;
  end if;

  target_key := public.media_reaction_work_key(new.type::text, new.title, new.year);
  perform pg_advisory_xact_lock(hashtextextended(new.collection_id::text || ':' || target_key, 0));

  select item.star_rating into current_rating
  from public.media_items item
  where item.id = new.id;

  update public.media_items item
  set star_rating = current_rating
  where item.collection_id = new.collection_id
    and item.id <> new.id
    and item.type = new.type
    and item.year is not distinct from new.year
    and public.media_reaction_work_key(item.type::text, item.title, item.year) = target_key
    and item.star_rating is distinct from current_rating;

  if not identity_active and tg_op = 'UPDATE' and pg_trigger_depth() = 1
    and old.collection_id = new.collection_id
    and public.media_reaction_work_key(old.type::text, old.title, old.year) = target_key
  then
    perform media_catalogue.mirror_legacy_star_rating(new);
  end if;

  return new;
end;
$$;

drop function if exists public.set_media_star_rating(uuid, numeric);
create function public.set_media_star_rating(
  target_media_item_id uuid,
  rating_value numeric,
  identity_preview boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  target public.media_items%rowtype;
  owner_id uuid;
  target_key text;
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
  resolved_title_id uuid;
  mapped_result jsonb;
begin
  if not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  if rating_value is not null and (rating_value < 0.5 or rating_value > 5 or rating_value * 2 <> trunc(rating_value * 2)) then
    raise invalid_parameter_value using message = 'Use half-star ratings between 0.5 and 5.';
  end if;

  select m.* into target from public.media_items m where m.id = target_media_item_id;
  if not found then
    raise exception 'Media item not found.';
  end if;
  select c.owner_id into owner_id from public.collections c where c.id = target.collection_id;
  if owner_id is distinct from actor then
    raise insufficient_privilege using message = 'Only the active collection owner can change a star rating.';
  end if;

  if identity_active then
    mapped_result := media_catalogue.ensure_item_mapped(target, null, false, 'keep_existing', actor, 'owner_edit');
    resolved_title_id := (mapped_result->>'title_id')::uuid;
    return media_catalogue.apply_canonical_star_rating(owner_id, resolved_title_id, rating_value, target, true);
  end if;

  -- Keep the legacy response and matching behavior during rollback.
  target_key := public.media_reaction_work_key(target.type::text, target.title, target.year);
  perform pg_advisory_xact_lock(hashtextextended(target.collection_id::text || ':' || target_key, 0));

  update public.media_items
  set star_rating = rating_value
  where id = target.id
    and collection_id = target.collection_id
    and public.media_reaction_work_key(type::text, title, year) = target_key
  returning * into target;

  if not found then
    raise exception 'The item changed. Reopen it and try again.';
  end if;

  -- An explicit clear/edit can be unchanged on this copy after a write on a
  -- differently named sibling. In that case the UPDATE trigger did not run.
  perform media_catalogue.mirror_legacy_star_rating(target);

  return jsonb_build_object('star_rating', rating_value);
end;
$$;

-- Extend get_media_item_version_context with rating_status & conflicting_ratings for owners.
create or replace function public.get_media_item_version_context(
  target_media_item_id uuid,
  catalogue_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  item public.media_items%rowtype;
  owner_id uuid;
  is_owner boolean;
  is_collaborator boolean;
  is_admin boolean := public.can_manage_home_features();
  mapped media_catalogue.item_map%rowtype;
  canonical media_catalogue.media_titles%rowtype;
  personal media_catalogue.user_media_titles%rowtype;
  overridden_fields text[] := array[]::text[];
  entry_override_fields text[] := array[]::text[];
  unresolved_fields text[] := array[]::text[];
  active_count integer := 1;
  total_count integer := 1;
  linked_libraries uuid[] := array[]::uuid[];
  linked_items uuid[] := array[]::uuid[];
  rating_state text := 'unrated';
  has_rating_conflict boolean := false;
  conflicting_ratings jsonb := '[]'::jsonb;
begin
  if not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  if not public.feature_available('canonical_titles', catalogue_preview) then
    raise insufficient_privilege using message = 'Canonical titles are not enabled.';
  end if;

  select * into item from public.media_items where id = target_media_item_id;
  if not found then
    raise exception 'Media item not found.';
  end if;

  select c.owner_id into owner_id from public.collections c where c.id = item.collection_id;
  is_owner := owner_id = actor;
  is_collaborator := item.contributor_id = actor
    and item.contributed_to_shelf_id is not null
    and public.shelf_collaboration_is_active(item.contributed_to_shelf_id, actor)
    and public.collaborative_media_membership_is_valid(item.id, item.contributed_to_shelf_id, actor);

  if not is_owner and not is_collaborator and not is_admin then
    raise insufficient_privilege using message = 'You do not have permission to view editing context for this item.';
  end if;

  if not is_owner then
    return jsonb_build_object(
      'scope', case when is_collaborator then 'collaborator' else 'admin_entry' end,
      'can_edit_shared', false
    );
  end if;

  select * into mapped from media_catalogue.item_map where item_id = item.id;
  if not found then
    return jsonb_build_object(
      'scope', 'owner',
      'can_edit_shared', true,
      'title_id', null,
      'is_canonical', false,
      'canonical_defaults', null,
      'overridden_fields', '[]'::jsonb,
      'unresolved_fields', '[]'::jsonb,
      'entry_override_fields', '[]'::jsonb,
      'active_entry_count', case when item.deleted_at is null then 1 else 0 end,
      'total_entry_count', 1,
      'linked_library_ids', jsonb_build_array(item.library_id),
      'linked_item_ids', jsonb_build_array(item.id),
      'rating_status', case when item.star_rating is not null then 'consistent' else 'unrated' end,
      'has_rating_conflict', false,
      'conflicting_ratings', '[]'::jsonb
    );
  end if;

  select * into canonical from media_catalogue.media_titles where id = mapped.title_id;
  select * into personal from media_catalogue.user_media_titles where user_id = owner_id and title_id = mapped.title_id;

  select coalesce(array_agg(k order by k), array[]::text[]) into overridden_fields
  from jsonb_object_keys(coalesce(personal.metadata_overrides, '{}'::jsonb)) as k
  where k = any(media_catalogue.descriptive_field_names());

  select coalesce(array_agg(k order by k), array[]::text[]) into entry_override_fields
  from jsonb_object_keys(coalesce(mapped.entry_overrides, '{}'::jsonb)) as k
  where k = any(media_catalogue.descriptive_field_names());

  unresolved_fields := media_catalogue.unresolved_metadata_fields(item.id);

  select count(*) filter (where m.deleted_at is null),
         count(*),
         coalesce(array_agg(distinct m.library_id), array[]::uuid[]),
         coalesce(array_agg(m.id order by m.id), array[]::uuid[])
  into active_count, total_count, linked_libraries, linked_items
  from media_catalogue.item_map im
  join public.media_items m on m.id = im.item_id
  where im.user_id = owner_id and im.title_id = mapped.title_id;

  rating_state := coalesce(personal.rating_status, case when item.star_rating is not null then 'consistent' else 'unrated' end);
  has_rating_conflict := rating_state = 'conflict';
  if has_rating_conflict then
    select coalesce(jsonb_agg(jsonb_build_object(
      'media_item_id', m.id,
      'title', coalesce(media_catalogue.resolve_descriptive_details(m)->>'title', m.title),
      'library_name', l.name,
      'star_rating', m.star_rating
    ) order by l.name, m.id), '[]'::jsonb) into conflicting_ratings
    from media_catalogue.item_map im
    join public.media_items m on m.id = im.item_id
    left join public.libraries l on l.id = m.library_id
    where im.user_id = owner_id and im.title_id = mapped.title_id;
  end if;

  return jsonb_build_object(
    'scope', 'owner',
    'can_edit_shared', true,
    'title_id', mapped.title_id,
    'is_canonical', canonical.provisional_item_id is null,
    'canonical_defaults', case when canonical.provisional_item_id is null then canonical.defaults end,
    'overridden_fields', to_jsonb(overridden_fields),
    'unresolved_fields', to_jsonb(unresolved_fields),
    'entry_override_fields', to_jsonb(entry_override_fields),
    'active_entry_count', active_count,
    'total_entry_count', total_count,
    'linked_library_ids', to_jsonb(linked_libraries),
    'linked_item_ids', to_jsonb(linked_items),
    'rating_status', rating_state,
    'has_rating_conflict', has_rating_conflict,
    'conflicting_ratings', conflicting_ratings
  );
end;
$$;

-- 5. Media Activity capture & lookup (preserves immutable historical snapshots & occurred_on/recorded_at).
create or replace function public.append_media_activity(
  kind text, stamp timestamptz, item public.media_items, target_collection uuid, target_shelf uuid,
  target_library uuid, before_value jsonb default null, after_value jsonb default null,
  occurrence date default null, request uuid default null
)
returns void language plpgsql set search_path = '' as $$
declare
  inserted_id uuid;
  catalogue_active boolean := public.feature_available('canonical_titles', false);
  details jsonb;
  snap_title text;
  snap_year integer;
  snap_runtime integer;
  snap_genres text[];
  snap_creator text;
  snap_director text;
  resolved_title uuid;
begin
  if stamp < public.media_activity_starts_at() or not public.profile_is_active(auth.uid()) then
    return;
  end if;

  if catalogue_active and item.type is not null then
    details := media_catalogue.resolve_descriptive_details(item);
    snap_title := coalesce(details->>'title', item.title);
    snap_year := case when jsonb_typeof(details->'year') = 'number' then (details->>'year')::integer end;
    snap_runtime := case when jsonb_typeof(details->'runtime') = 'number' then (details->>'runtime')::integer end;
    snap_genres := coalesce(array(select value from jsonb_array_elements_text(details->'genres') as g(value) where value is not null), array[]::text[]);
    snap_creator := details->>'creator';
    snap_director := details->>'director';
  else
    snap_title := item.title;
    snap_year := item.year;
    snap_runtime := item.runtime;
    snap_genres := item.genres;
    snap_creator := item.creator;
    snap_director := item.director;
  end if;

  insert into public.media_activity_events (
    actor_id, collection_id, media_item_id, shelf_id, library_id, activity_type, media_type,
    work_key, work_snapshot, previous_value, new_value, occurred_on, recorded_at, request_id
  ) values (
    auth.uid(), coalesce(target_collection, item.collection_id), item.id, target_shelf,
    coalesce(target_library, item.library_id), kind, item.type::text,
    case when item.type is not null then public.media_reaction_work_key(item.type::text, snap_title, snap_year) end,
    case when item.type is not null then jsonb_strip_nulls(jsonb_build_object(
      'title', snap_title, 'year', snap_year, 'runtime', snap_runtime, 'genres', snap_genres,
      'creator', snap_creator, 'director', snap_director,
      'providers', public.media_social_provider_ids(item.type::text, item.external_ids)
    )) end,
    before_value, after_value,
    case when request is not null then occurrence else (stamp at time zone 'Australia/Sydney')::date end,
    stamp, request
  )
  on conflict (actor_id, request_id) do nothing
  returning id into inserted_id;

  if inserted_id is not null and item.id is not null then
    resolved_title := media_catalogue.resolve_item_title_id(item);
    if resolved_title is not null then
      insert into media_catalogue.activity_event_titles (event_id, title_id)
      values (inserted_id, resolved_title)
      on conflict (event_id) do nothing;
    end if;
  end if;
end;
$$;

create or replace function public.capture_media_item_activity()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := statement_timestamp();
  prior_rating numeric;
  rating_changed boolean := false;
  rating_kind text;
  in_rating_sync boolean := false;
  canonical_title uuid;
  personal_state media_catalogue.user_media_titles%rowtype;
begin
  if stamp < public.media_activity_starts_at() or auth.uid() is null then return null; end if;
  if tg_op = 'DELETE' then
    if old.deleted_at is null then
      perform public.append_media_activity('media_removed', stamp, old, null, null, null);
    end if;
    return null;
  end if;

  in_rating_sync := exists (
    select 1 from media_catalogue.rating_sync_context ctx
    where ctx.transaction_id = pg_current_xact_id_if_assigned()
      and ctx.media_item_id = new.id
  );

  if tg_op = 'INSERT' then
    if new.deleted_at is null and not exists (
      select 1 from media_activity_private.add_item_context ctx
      where ctx.transaction_id = pg_current_xact_id_if_assigned() and ctx.media_item_id = new.id
    ) then
      perform public.append_media_activity('media_added', stamp, new, null, new.contributed_to_shelf_id, null);
    end if;
    if new.star_rating is not null and not in_rating_sync then
      if public.feature_available('canonical_identity', false) then
        canonical_title := media_catalogue.resolve_item_title_id(new);
        if canonical_title is not null then
          select uv.* into personal_state
          from media_catalogue.user_media_titles uv
          join public.collections c on c.owner_id = uv.user_id and c.id = new.collection_id
          where uv.title_id = canonical_title;
          if found and personal_state.rating_status = 'consistent' then
            prior_rating := personal_state.star_rating;
          end if;
        end if;
      end if;
      if prior_rating is null then
        select m.star_rating into prior_rating from public.media_items m
        where m.collection_id = new.collection_id and m.id <> new.id and m.type = new.type
          and m.year is not distinct from new.year
          and public.media_reaction_work_key(m.type::text, m.title, m.year)
            = public.media_reaction_work_key(new.type::text, new.title, new.year)
        order by m.updated_at desc nulls last, m.id limit 1;
      end if;
      rating_changed := prior_rating is distinct from new.star_rating;
    end if;
  else
    if (old.deleted_at is null) <> (new.deleted_at is null) then
      perform public.append_media_activity(case when new.deleted_at is null then 'media_restored' else 'media_removed' end,
        stamp, new, null, null, null);
    end if;
    if old.library_id is distinct from new.library_id then
      perform public.append_media_activity('media_library_moved', stamp, new, null, null, null,
        to_jsonb(old.library_id), to_jsonb(new.library_id));
    end if;
    prior_rating := old.star_rating;
    rating_changed := not in_rating_sync
      and pg_trigger_depth() = 1
      and old.star_rating is distinct from new.star_rating
      and old.collection_id = new.collection_id
      and public.media_reaction_work_key(old.type::text, old.title, old.year)
        = public.media_reaction_work_key(new.type::text, new.title, new.year);
  end if;

  if (tg_op = 'INSERT' and new.owned and new.deleted_at is null)
    or (tg_op = 'UPDATE' and ((old.owned is distinct from new.owned)
      or (new.owned and (old.format is distinct from new.format
        or not (old.platforms @> new.platforms and old.platforms <@ new.platforms))))) then
    perform public.append_media_activity(
      case when not new.owned then 'ownership_removed'
           when tg_op = 'INSERT' or not old.owned then 'ownership_added' else 'ownership_changed' end,
      stamp, new, null, null, null,
      case when tg_op = 'UPDATE' then jsonb_build_object('owned', old.owned, 'format', old.format, 'platforms', old.platforms) end,
      jsonb_build_object('owned', new.owned, 'format', new.format, 'platforms', new.platforms)
    );
  end if;
  if rating_changed then
    rating_kind := case when new.star_rating is null then 'rating_removed'
      when prior_rating is null then 'rating_added' else 'rating_changed' end;
    perform public.append_media_activity(rating_kind, stamp, new, null, null, null,
      to_jsonb(prior_rating), to_jsonb(new.star_rating));
  end if;
  return null;
end;
$$;

create or replace function public.capture_media_reaction_activity()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := statement_timestamp();
  reaction public.media_reactions;
  ev_id uuid;
  linked_title uuid;
begin
  if stamp < public.media_activity_starts_at() then return null; end if;
  reaction := case when tg_op = 'DELETE' then old else new end;
  if exists (
    select 1 from media_catalogue.reaction_sync_context ctx
    where ctx.transaction_id = pg_current_xact_id_if_assigned()
      and ctx.user_id = reaction.user_id
      and ctx.kind = reaction.kind
      and ctx.work_key = reaction.work_key
  ) then
    return null;
  end if;
  if auth.uid() is distinct from reaction.user_id or not public.profile_is_active(auth.uid()) then return null; end if;
  insert into public.media_activity_events (
    actor_id, activity_type, media_type, work_key, work_snapshot, occurred_on, recorded_at
  ) values (
    reaction.user_id,
    case when reaction.kind = 'like' then 'love' else 'priority' end
      || case when tg_op = 'DELETE' then '_removed' else '_added' end,
    reaction.media_type, reaction.work_key,
    jsonb_strip_nulls(jsonb_build_object('title', reaction.media_title, 'year', reaction.media_year)),
    (stamp at time zone 'Australia/Sydney')::date, stamp
  )
  returning id into ev_id;

  select im.title_id into linked_title
  from public.media_social_reaction_sources srs
  join media_catalogue.item_map im on im.item_id = srs.media_item_id
  where srs.user_id = reaction.user_id and srs.kind = reaction.kind and srs.work_key = reaction.work_key
  limit 1;
  if ev_id is not null and linked_title is not null then
    insert into media_catalogue.activity_event_titles (event_id, title_id)
    values (ev_id, linked_title)
    on conflict (event_id) do nothing;
  end if;
  return null;
end;
$$;

-- 6. Reactions & Item Social (dual-write to title_reactions + legacy tables).
-- While legacy matching is selected, maintain only an existing, evidenced
-- mirror. A missing row or a shared title/year key alone proves nothing.
-- Call before deleting the legacy row (its source pointer cascades away).
create function media_catalogue.sync_legacy_reaction_mirror(
  actor_id uuid, reaction_kind text, legacy_key text, next_state text, expected_title uuid default null
)
returns void language plpgsql security invoker set search_path = '' as $$
declare
  matched_title uuid;
begin
  select tr.title_id into matched_title
  from media_catalogue.title_reactions tr
  join public.media_reactions mr
    on (mr.user_id, mr.kind, mr.work_key) = (tr.user_id, tr.kind, tr.legacy_work_key)
  join public.media_social_reaction_sources src
    on (src.user_id, src.kind, src.work_key) = (mr.user_id, mr.kind, mr.work_key)
  join public.media_items m on m.id = src.media_item_id
  where tr.user_id = actor_id and tr.kind = reaction_kind and tr.legacy_work_key = legacy_key
    and tr.title_id = coalesce(media_catalogue.resolve_item_title_id(m), m.id)
    and (expected_title is null or tr.title_id = expected_title)
  for update of tr, mr;

  if matched_title is null then return; end if;
  if next_state is null then
    delete from media_catalogue.title_reactions
    where user_id = actor_id and kind = reaction_kind and title_id = matched_title;
  else
    update media_catalogue.title_reactions
    set state = next_state, updated_at = statement_timestamp()
    where user_id = actor_id and kind = reaction_kind and title_id = matched_title
      and state is distinct from next_state;
  end if;
end;
$$;

drop function if exists public.set_media_reaction(uuid, text, boolean);
create function public.set_media_reaction(
  target_media_item_id uuid,
  reaction_kind text,
  reaction_enabled boolean,
  identity_preview boolean default false
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  target_item public.media_items%rowtype;
  target_key text;
  effective_details jsonb;
  target_title text;
  target_year integer;
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
  resolved_title_id uuid;
  txid xid8 := pg_current_xact_id();
  prior_active boolean := false;
  had_row boolean := false;
  stamp timestamptz := statement_timestamp();
  ev_id uuid;
  alias_keys text[] := array[]::text[];
begin
  if actor is null or not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  if reaction_kind not in ('like', 'priority') then
    raise invalid_parameter_value using message = 'Unsupported reaction kind.';
  end if;

  select * into target_item from public.media_items where id = target_media_item_id and deleted_at is null;
  if not found or not public.can_view_media_item(target_item.id) then
    raise insufficient_privilege using message = 'Visible media item required.';
  end if;
  if reaction_kind = 'priority' and target_item.type not in ('film', 'television') then
    raise invalid_parameter_value using message = 'Priority Stamps apply only to Film & TV.';
  end if;

  if not identity_active then
    target_key := public.media_reaction_work_key(target_item.type::text, target_item.title, target_item.year::integer);
    if reaction_enabled then
      insert into public.media_reactions (user_id, kind, work_key, media_type, media_title, media_year, state, updated_at)
      values (actor, reaction_kind, target_key, target_item.type::text, target_item.title, target_item.year::integer, 'active', now())
      on conflict (user_id, kind, work_key) do update set
        media_type = excluded.media_type,
        media_title = excluded.media_title,
        media_year = excluded.media_year,
        state = 'active',
        updated_at = now();
      insert into public.media_social_reaction_sources (user_id, kind, work_key, media_item_id)
      values (actor, reaction_kind, target_key, target_item.id)
      on conflict (user_id, kind, work_key) do update set media_item_id = excluded.media_item_id;
      perform media_catalogue.sync_legacy_reaction_mirror(actor, reaction_kind, target_key, 'active');
      if reaction_kind = 'priority' then
        update public.watchlist_requests set status = 'declined', final_response = 'keep_stamp', resolved_at = now(), updated_at = now()
        where request_type = 'priority_stamp_removal' and target_user_id = actor and stamp_work_key = target_key and status = 'pending';
      end if;
    else
      perform media_catalogue.sync_legacy_reaction_mirror(actor, reaction_kind, target_key, null,
        coalesce(media_catalogue.resolve_item_title_id(target_item), target_item.id));
      delete from public.media_reactions where user_id = actor and kind = reaction_kind and work_key = target_key;
      if reaction_kind = 'priority' then
        update public.watchlist_requests set status = 'accepted', final_response = 'clear_stamp', resolved_at = now(), updated_at = now()
        where request_type = 'priority_stamp_removal' and target_user_id = actor and stamp_work_key = target_key and status = 'pending';
      end if;
    end if;

    if reaction_kind = 'priority' then
      delete from public.media_interest i using public.media_items m
      where i.media_item_id = m.id and i.user_id = actor
        and public.media_reaction_work_key(m.type::text, m.title, m.year::integer) = target_key;
      if reaction_enabled then
        insert into public.media_interest (media_item_id, user_id)
        values (target_item.id, actor)
        on conflict do nothing;
      end if;
    end if;
    return;
  end if;

  -- Canonical identity path (dual-write to title_reactions + legacy tables).
  effective_details := media_catalogue.resolve_descriptive_details(target_item);
  target_title := coalesce(effective_details->>'title', target_item.title);
  target_year := case when jsonb_typeof(effective_details->'year') = 'number' then (effective_details->>'year')::integer end;
  target_key := public.media_reaction_work_key(target_item.type::text, target_title, target_year);
  resolved_title_id := media_catalogue.resolve_or_provisional_title_id(target_item);

  select true, (tr.state = 'active') into had_row, prior_active
  from media_catalogue.title_reactions tr
  where tr.user_id = actor and tr.kind = reaction_kind and tr.title_id = resolved_title_id
  for update;

  select coalesce(array_agg(distinct k), array[]::text[]) into alias_keys
  from (
    select target_key as k
    union all
    select public.media_reaction_work_key(target_item.type::text, target_item.title, target_item.year::integer)
    union all
    select tr.legacy_work_key from media_catalogue.title_reactions tr
    where tr.user_id = actor and tr.kind = reaction_kind and tr.title_id = resolved_title_id
      and tr.legacy_work_key is not null
    union all
    select public.media_reaction_work_key(m.type::text, m.title, m.year::integer)
    from media_catalogue.item_map im
    join public.media_items m on m.id = im.item_id
    where im.title_id = resolved_title_id
  ) keys
  where k is not null;

  insert into media_catalogue.reaction_sync_context (transaction_id, user_id, kind, work_key)
  select txid, actor, reaction_kind, unnest(alias_keys)
  on conflict do nothing;

  if reaction_enabled then
    insert into media_catalogue.title_reactions (
      user_id, kind, title_id, state, source_media_item_id, legacy_work_key, created_at, updated_at
    ) values (
      actor, reaction_kind, resolved_title_id, 'active', target_item.id, target_key, stamp, stamp
    )
    on conflict (user_id, kind, title_id) do update set
      state = 'active',
      source_media_item_id = excluded.source_media_item_id,
      legacy_work_key = excluded.legacy_work_key,
      updated_at = stamp;

    insert into public.media_reactions (user_id, kind, work_key, media_type, media_title, media_year, state, updated_at)
    values (actor, reaction_kind, target_key, target_item.type::text, target_title, target_year, 'active', stamp)
    on conflict (user_id, kind, work_key) do update set
      media_type = excluded.media_type,
      media_title = excluded.media_title,
      media_year = excluded.media_year,
      state = 'active',
      updated_at = stamp;

    insert into public.media_social_reaction_sources (user_id, kind, work_key, media_item_id)
    values (actor, reaction_kind, target_key, target_item.id)
    on conflict (user_id, kind, work_key) do update set media_item_id = excluded.media_item_id;

    if reaction_kind = 'priority' then
      update public.watchlist_requests wr
      set status = 'declined', final_response = 'keep_stamp', resolved_at = stamp, updated_at = stamp
      where wr.request_type = 'priority_stamp_removal'
        and wr.target_user_id = actor
        and wr.status = 'pending'
        and (
          wr.stamp_work_key = any(alias_keys)
          or exists (
            select 1 from media_catalogue.watchlist_request_titles wrt
            where wrt.request_id = wr.id and wrt.title_id = resolved_title_id
          )
        );
    end if;
  else
    delete from media_catalogue.title_reactions
    where user_id = actor and kind = reaction_kind and title_id = resolved_title_id;

    delete from public.media_reactions mr
    where mr.user_id = actor and mr.kind = reaction_kind
      and (
        mr.work_key = target_key
        or exists (
          select 1 from public.media_social_reaction_sources srs
          join media_catalogue.item_map im on im.item_id = srs.media_item_id
          where srs.user_id = mr.user_id and srs.kind = mr.kind and srs.work_key = mr.work_key
            and im.title_id = resolved_title_id
        )
      );

    if reaction_kind = 'priority' then
      update public.watchlist_requests wr
      set status = 'accepted', final_response = 'clear_stamp', resolved_at = stamp, updated_at = stamp
      where wr.request_type = 'priority_stamp_removal'
        and wr.target_user_id = actor
        and wr.status = 'pending'
        and (
          wr.stamp_work_key = any(alias_keys)
          or exists (
            select 1 from media_catalogue.watchlist_request_titles wrt
            where wrt.request_id = wr.id and wrt.title_id = resolved_title_id
          )
        );
    end if;
  end if;

  if reaction_kind = 'priority' then
    delete from public.media_interest i using public.media_items m
    where i.media_item_id = m.id and i.user_id = actor
      and (
        public.media_reaction_work_key(m.type::text, m.title, m.year::integer) = any(alias_keys)
        or exists (
          select 1 from media_catalogue.item_map im
          where im.item_id = m.id and im.title_id = resolved_title_id
        )
      );
    if reaction_enabled then
      insert into public.media_interest (media_item_id, user_id)
      values (target_item.id, actor)
      on conflict do nothing;
    end if;
  end if;

  delete from media_catalogue.reaction_sync_context
  where transaction_id = txid and user_id = actor and kind = reaction_kind and work_key = any(alias_keys);

  -- Emit exactly one activity event when reaction presence actually toggles.
  if stamp >= public.media_activity_starts_at() and (
    (reaction_enabled and not coalesce(had_row, false))
    or (not reaction_enabled and coalesce(had_row, false))
  ) then
    insert into public.media_activity_events (
      actor_id, activity_type, media_type, work_key, work_snapshot, occurred_on, recorded_at
    ) values (
      actor,
      case when reaction_kind = 'like' then 'love' else 'priority' end
        || case when reaction_enabled then '_added' else '_removed' end,
      target_item.type::text, target_key,
      jsonb_strip_nulls(jsonb_build_object('title', target_title, 'year', target_year)),
      (stamp at time zone 'Australia/Sydney')::date, stamp
    )
    returning id into ev_id;
    if ev_id is not null and resolved_title_id is not null then
      insert into media_catalogue.activity_event_titles (event_id, title_id)
      values (ev_id, resolved_title_id)
      on conflict (event_id) do nothing;
    end if;
  end if;
end;
$$;

drop function if exists public.set_media_love_batch(jsonb);
create function public.set_media_love_batch(
  reaction_changes jsonb,
  identity_preview boolean default false
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  entry jsonb;
  target_id uuid;
begin
  if reaction_changes is null or jsonb_typeof(reaction_changes) <> 'array' then
    raise invalid_parameter_value using message = 'Provide a list of love updates.';
  end if;
  if jsonb_array_length(reaction_changes) < 1 or jsonb_array_length(reaction_changes) > 200 then
    raise invalid_parameter_value using message = 'Love batch must contain between 1 and 200 updates.';
  end if;

  for entry in select value from jsonb_array_elements(reaction_changes)
  loop
    target_id := nullif(entry->>'media_item_id', '')::uuid;
    perform public.set_media_reaction(target_id, 'like', coalesce((entry->>'enabled')::boolean, false), identity_preview);
  end loop;
end;
$$;

drop function if exists public.load_media_social(uuid);
create function public.load_media_social(
  target_media_item_id uuid,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  target public.media_items%rowtype;
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
  target_title_id uuid;
  target_is_verified boolean := false;
begin
  if actor is null or not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  select * into target from public.media_items where id = target_media_item_id;
  if not found or not public.media_social_item_is_visible(target) then
    raise insufficient_privilege using message = 'Visible media item required.';
  end if;

  if not identity_active then
    return (
      with people as materialized (
        select p.id, p.display_name, p.username,
          public.are_friends(p.id) as friend,
          public.shares_club_with(p.id) as shared_club
        from public.profiles p
        where public.can_view_media_reaction(p.id)
      ),
      copies as materialized (
        select c.owner_id, m.id, m.star_rating, nullif(btrim(m.notes), '') as notes,
          public.media_social_match_rank(target, m) as match_rank,
          m.updated_at
        from public.media_items m
        join public.collections c on c.id = m.collection_id
        join people p on p.id = c.owner_id
        where public.media_social_item_is_visible(m)
          and public.media_social_match_rank(target, m) > 0
      ),
      ratings as (
        select distinct on (owner_id) owner_id, star_rating
        from copies where star_rating is not null
        order by owner_id, match_rank desc, updated_at desc, id
      ),
      notes as (
        select distinct on (owner_id) owner_id, notes
        from copies where notes is not null
        order by owner_id, match_rank desc, updated_at desc, id
      ),
      reactions as (
        select r.user_id,
          bool_or(r.kind = 'like') as loved,
          bool_or(r.kind = 'priority') as priority
        from public.media_reactions r
        join people p on p.id = r.user_id
        left join public.media_social_reaction_sources s
          on s.user_id = r.user_id and s.kind = r.kind and s.work_key = r.work_key
        left join public.media_items src on src.id = s.media_item_id
        where r.state = 'active' and r.media_type = target.type::text
          and (
            (s.user_id is not null and src.id is not null
              and public.media_social_item_is_visible(src)
              and public.media_social_match_rank(target, src) > 0)
            or (s.user_id is null and (
              exists (
                select 1 from copies c
                where c.owner_id = r.user_id
                  and exists (
                    select 1 from public.media_items m
                    where m.id = c.id
                      and public.media_reaction_work_key(m.type::text, m.title, m.year) = r.work_key
                  )
              )
              or (
                target.year is not null
                and r.work_key = public.media_reaction_work_key(target.type::text, target.title, target.year)
                and not exists (
                  select 1 from public.media_items m
                  join public.collections c on c.id = m.collection_id
                  where c.owner_id = r.user_id and public.media_social_item_is_visible(m)
                    and public.media_reaction_work_key(m.type::text, m.title, m.year) = r.work_key
                    and public.media_social_match_rank(target, m) = 0
                )
              )
            ))
          )
        group by r.user_id
      ),
      activity as (
        select p.id, p.display_name, p.username, p.friend, p.shared_club,
          rt.star_rating as rating, nt.notes,
          coalesce(rx.loved, false) as loved,
          coalesce(rx.priority, false) as priority
        from people p
        left join ratings rt on rt.owner_id = p.id
        left join notes nt on nt.owner_id = p.id
        left join reactions rx on rx.user_id = p.id
        where rt.star_rating is not null or nt.notes is not null or rx.loved or rx.priority
      )
      select jsonb_build_object(
        'average_rating', (select round(avg(rating)::numeric, 2) from activity where rating is not null),
        'rating_count', (select count(*) from activity where rating is not null),
        'love_count', (select count(*) from activity where loved),
        'priority_count', (select count(*) from activity where priority),
        'activity', coalesce((
          select jsonb_agg(to_jsonb(a) order by a.notes is null, lower(a.display_name), a.id)
          from activity a
        ), '[]'::jsonb)
      )
    );
  end if;

  -- Canonical identity path: strict viewer+friend+shared-club audience, provisional isolation.
  target_title_id := media_catalogue.resolve_item_title_id(target);
  target_is_verified := target_title_id is not null and media_catalogue.is_verified_title(target_title_id);

  return (
    with people as materialized (
      select p.id, p.display_name, p.username,
        public.are_friends(p.id) as friend,
        public.shares_club_with(p.id) as shared_club
      from public.profiles p
      where public.can_view_media_reaction(p.id)
    ),
    copies as materialized (
      select c.owner_id, m.id,
        media_catalogue.resolve_effective_star_rating(m, true) as star_rating,
        nullif(btrim(m.notes), '') as notes,
        case
          when target_title_id is not null and im.title_id = target_title_id then 3
          when target_title_id is not null and im.title_id is not null and im.title_id <> target_title_id then 0
          when target_is_verified then public.media_social_match_rank(target, m)
          when target_title_id is not null then case when m.id = target.id then 3 else 0 end
          else public.media_social_match_rank(target, m)
        end as match_rank,
        m.updated_at
      from public.media_items m
      join public.collections c on c.id = m.collection_id
      join people p on p.id = c.owner_id
      left join media_catalogue.item_map im on im.item_id = m.id
      where public.media_social_item_is_visible(m)
        and (
          (target_title_id is not null and im.title_id = target_title_id)
          or (target_title_id is not null and target_is_verified and im.title_id is null
              and public.media_social_match_rank(target, m) > 0)
          or (target_title_id is null and (im.title_id is null or not media_catalogue.is_verified_title(im.title_id))
              and public.media_social_match_rank(target, m) > 0)
          or m.id = target.id
        )
    ),
    ratings as (
      select distinct on (owner_id) owner_id, star_rating
      from copies where star_rating is not null and match_rank > 0
      order by owner_id, match_rank desc, updated_at desc, id
    ),
    notes as (
      select distinct on (owner_id) owner_id, notes
      from copies where notes is not null and match_rank > 0
      order by owner_id, match_rank desc, updated_at desc, id
    ),
    canonical_rx as (
      select tr.user_id, tr.kind
      from media_catalogue.title_reactions tr
      join people p on p.id = tr.user_id
      left join public.media_items src on src.id = tr.source_media_item_id
      where tr.state = 'active'
        and target_title_id is not null
        and tr.title_id = target_title_id
        and (
          (tr.source_media_item_id is null and exists (select 1 from copies c where c.owner_id = tr.user_id and c.match_rank > 0))
          or (src.id is not null and public.media_social_item_is_visible(src))
        )
    ),
    legacy_rx as (
      select r.user_id, r.kind
      from public.media_reactions r
      join people p on p.id = r.user_id
      left join public.media_social_reaction_sources s
        on s.user_id = r.user_id and s.kind = r.kind and s.work_key = r.work_key
      left join public.media_items src on src.id = s.media_item_id
      left join media_catalogue.item_map sim on sim.item_id = s.media_item_id
      where r.state = 'active' and r.media_type = target.type::text
        and not exists (
          select 1 from media_catalogue.title_reactions tr
          where tr.user_id = r.user_id and tr.kind = r.kind
            and (tr.legacy_work_key = r.work_key or (sim.title_id is not null and tr.title_id = sim.title_id))
        )
        and (
          (target_title_id is not null and sim.title_id = target_title_id
            and src.id is not null and public.media_social_item_is_visible(src))
          or (target_title_id is not null and sim.title_id is not null and sim.title_id <> target_title_id and false)
          or (s.user_id is not null and src.id is not null and (sim.title_id is null or target_is_verified)
            and (sim.title_id is null or sim.title_id = target_title_id)
            and public.media_social_item_is_visible(src)
            and public.media_social_match_rank(target, src) > 0)
          or (s.user_id is null and (
            exists (
              select 1 from copies c
              where c.owner_id = r.user_id and c.match_rank > 0
                and exists (
                  select 1 from public.media_items m
                  where m.id = c.id
                    and public.media_reaction_work_key(m.type::text, m.title, m.year) = r.work_key
                )
            )
            or (
              target.year is not null and target_title_id is null
              and r.work_key = public.media_reaction_work_key(target.type::text, target.title, target.year)
              and not exists (
                select 1 from public.media_items m
                join public.collections c on c.id = m.collection_id
                where c.owner_id = r.user_id and public.media_social_item_is_visible(m)
                  and public.media_reaction_work_key(m.type::text, m.title, m.year) = r.work_key
                  and public.media_social_match_rank(target, m) = 0
              )
            )
          ))
        )
    ),
    reactions as (
      select user_id,
        bool_or(kind = 'like') as loved,
        bool_or(kind = 'priority') as priority
      from (select user_id, kind from canonical_rx union select user_id, kind from legacy_rx) combined
      group by user_id
    ),
    activity as (
      select p.id, p.display_name, p.username, p.friend, p.shared_club,
        rt.star_rating as rating, nt.notes,
        coalesce(rx.loved, false) as loved,
        coalesce(rx.priority, false) as priority
      from people p
      left join ratings rt on rt.owner_id = p.id
      left join notes nt on nt.owner_id = p.id
      left join reactions rx on rx.user_id = p.id
      where rt.star_rating is not null or nt.notes is not null or rx.loved or rx.priority
    )
    select jsonb_build_object(
      'average_rating', (select round(avg(rating)::numeric, 2) from activity where rating is not null),
      'rating_count', (select count(*) from activity where rating is not null),
      'love_count', (select count(*) from activity where loved),
      'priority_count', (select count(*) from activity where priority),
      'activity', coalesce((
        select jsonb_agg(to_jsonb(a) order by a.notes is null, lower(a.display_name), a.id)
        from activity a
      ), '[]'::jsonb)
    )
  );
end;
$$;

-- 7. Collection & effective reads (plus reaction/interest privacy fix in load_collection_library).
drop function if exists public.load_collection_library(uuid, uuid, boolean);
create function public.load_collection_library(
  target_collection_id uuid,
  target_library_id uuid default null,
  catalogue_preview boolean default false,
  identity_preview boolean default false
)
returns jsonb language sql stable security definer set search_path = '' as $$
  with flags as materialized (
    select
      public.feature_available('canonical_titles', catalogue_preview or identity_preview) as catalogue_active,
      public.feature_available('canonical_identity', identity_preview) as identity_active
  ), visible_collection as materialized (
    select c.* from public.collections c where c.id = target_collection_id and public.can_view_collection(c.id) limit 1
  ), active_libraries as materialized (
    select l.* from public.libraries l join visible_collection c on c.id = l.collection_id where l.deleted_at is null
  ), chosen as materialized (
    select l.* from active_libraries l order by (l.id = target_library_id) desc,
      (l.is_protected and l.type = 'screen') desc, l.is_protected desc, l.position, l.created_at, l.id limit 1
  ), library_shelves as materialized (
    select s.*,
      public.shelf_collaboration_is_active(s.id, auth.uid()) as can_collaborate,
      exists(select 1 from public.shelf_collaborations sc where sc.shelf_id = s.id and sc.active
        and public.collaboration_socially_eligible((select owner_id from visible_collection), sc.collaborator_id)) as collaborative,
      case when (select owner_id from visible_collection) = auth.uid() or public.is_admin() then coalesce((
        select jsonb_agg(sc.collaborator_id order by sc.invited_at)
        from public.shelf_collaborations sc where sc.shelf_id = s.id and sc.active
          and public.collaboration_socially_eligible((select owner_id from visible_collection), sc.collaborator_id)
      ), '[]'::jsonb) else '[]'::jsonb end as collaborator_ids
    from public.shelves s join chosen l on l.id = s.library_id
  ), library_media as materialized (
    select m.* from public.media_items m
    join chosen l on l.collection_id = m.collection_id
    join active_libraries home on home.id = m.library_id and home.type = l.type
    where m.library_id = l.id or (m.deleted_at is null and exists (
      select 1 from public.shelf_media_items sm join library_shelves s on s.id = sm.shelf_id
      where sm.media_item_id = m.id and s.deleted_at is null
    ))
  ), memberships as materialized (
    select sm.* from public.shelf_media_items sm
    join library_media m on m.id = sm.media_item_id
    join public.shelves s on s.id = sm.shelf_id and s.deleted_at is null
    join active_libraries l on l.id = s.library_id
    join chosen library on library.type = l.type
  ), interests as materialized (
    select i.* from public.media_interest i
    join library_media m on m.id = i.media_item_id
    where public.can_view_interest(i.media_item_id, i.user_id)
  ), media_keys as materialized (
    select m.id as media_item_id,
      media_catalogue.resolve_item_title_id(m) as title_id,
      media_catalogue.effective_work_key(m, (select catalogue_active from flags)) as eff_key,
      public.media_reaction_work_key(m.type::text, m.title, m.year::integer) as raw_key
    from library_media m
  ), reactions_canonical as (
    select distinct on (tr.user_id, tr.kind, tr.title_id)
      jsonb_build_object(
        'user_id', tr.user_id,
        'kind', tr.kind,
        'work_key', mk.eff_key,
        'state', tr.state
      ) || case when media_catalogue.is_verified_title(tr.title_id)
        then jsonb_build_object('title_id', tr.title_id) else '{}'::jsonb end as row_data,
      tr.user_id
    from media_catalogue.title_reactions tr
    join media_keys mk on mk.title_id = tr.title_id
    where (select identity_active from flags)
      and auth.uid() is not null
      and tr.state = 'active'
      and public.can_view_media_reaction(tr.user_id)
    order by tr.user_id, tr.kind, tr.title_id, mk.media_item_id
  ), reactions_legacy as (
    select jsonb_build_object(
      'user_id', r.user_id,
      'kind', r.kind,
      'work_key', r.work_key,
      'state', r.state
    ) as row_data,
    r.user_id
    from public.media_reactions r
    where auth.uid() is not null
      and r.state = 'active'
      and public.can_view_media_reaction(r.user_id)
      and exists (
        select 1 from media_keys mk
        where (mk.raw_key = r.work_key or ((select identity_active from flags) and mk.eff_key = r.work_key))
      )
      and not (
        (select identity_active from flags)
        and exists (
          select 1 from media_catalogue.title_reactions tr
          join media_keys mk on mk.title_id = tr.title_id
          where tr.user_id = r.user_id and tr.kind = r.kind
            and (tr.legacy_work_key = r.work_key or mk.raw_key = r.work_key or mk.eff_key = r.work_key)
        )
      )
  ), reactions as materialized (
    select row_data, user_id from reactions_canonical
    union all
    select row_data, user_id from reactions_legacy
  )
  select case when not exists(select 1 from visible_collection) then null else jsonb_build_object(
    'collection', (select to_jsonb(c) from visible_collection c),
    'libraries', coalesce((select jsonb_agg(to_jsonb(l) order by l.is_protected desc, l.position, l.created_at, l.id) from active_libraries l), '[]'::jsonb),
    'library', (select to_jsonb(l) from chosen l),
    'shelves', coalesce((select jsonb_agg(to_jsonb(s) order by s.position, s.id) from library_shelves s), '[]'::jsonb),
    'media', coalesce((select jsonb_agg(
      media_catalogue.effective_media_json(
        m,
        (select catalogue_active from flags),
        (select owner_id from visible_collection) = auth.uid(),
        false,
        (select identity_active from flags)
      ) order by m.created_at, m.id
    ) from library_media m), '[]'::jsonb),
    'memberships', coalesce((select jsonb_agg(to_jsonb(sm) order by sm.position, sm.media_item_id) from memberships sm), '[]'::jsonb),
    'interests', coalesce((select jsonb_agg(to_jsonb(i)) from interests i), '[]'::jsonb),
    'reactions', coalesce((select jsonb_agg(r.row_data) from reactions r), '[]'::jsonb),
    'profiles', coalesce((select jsonb_agg(to_jsonb(p)) from public.public_profiles p where exists(
      select 1 from interests i where i.user_id = p.id
      union all select 1 from reactions r where r.user_id = p.id
      union all select 1 from library_media m where m.contributor_id = p.id
    )), '[]'::jsonb)
  ) end;
$$;

drop function if exists public.load_collection_section(uuid, public.media_section, boolean);
create function public.load_collection_section(
  target_collection_id uuid,
  target_section public.media_section,
  catalogue_preview boolean default false,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  apply_effective boolean := public.feature_available('canonical_titles', catalogue_preview or identity_preview);
  apply_identity boolean := public.feature_available('canonical_identity', identity_preview);
  is_owner boolean;
  payload jsonb;
  reaction_rows jsonb := '[]'::jsonb;
  reaction_profiles jsonb := '[]'::jsonb;
begin
  select (c.owner_id = auth.uid()) into is_owner
  from public.collections c
  where c.id = target_collection_id and public.can_view_collection(c.id);
  if not found then
    return null;
  end if;

  with visible_collection as materialized (
    select c.* from public.collections c
    where c.id = target_collection_id and public.can_view_collection(c.id)
    limit 1
  ), section_shelves as materialized (
    select s.id, s.section, s.name, s.subtitle, s.is_queue_list, s.is_numbered, s.is_dated, s.position,
      s.deleted_at, s.is_required, s.show_in_main_watchlist, s.main_watchlist_position
    from public.shelves s join visible_collection c on c.id = s.collection_id
    where s.section = target_section
      and (public.can_manage_collection(s.collection_id) or (
        s.deleted_at is null and exists (select 1 from public.libraries l where l.id = s.library_id and l.deleted_at is null)
      ))
  ), section_media as materialized (
    select m.*
    from public.media_items m join visible_collection c on c.id = m.collection_id
    where case target_section when 'screen' then m.type in ('film', 'television')
      when 'book' then m.type = 'book' when 'game' then m.type = 'game' end
      and (public.can_manage_collection(m.collection_id) or (
        m.deleted_at is null and exists (select 1 from public.libraries l where l.id = m.library_id and l.deleted_at is null)
      ))
  ), section_memberships as materialized (
    select smi.shelf_id, smi.media_item_id, smi.position
    from public.shelf_media_items smi join section_shelves s on s.id = smi.shelf_id
    join section_media m on m.id = smi.media_item_id
  ), section_interests as materialized (
    select i.media_item_id, i.user_id from public.media_interest i
    join section_media m on m.id = i.media_item_id
    where public.can_view_interest(i.media_item_id, i.user_id)
  )
  select jsonb_build_object(
    'collection', (select to_jsonb(c) from visible_collection c),
    'shelves', coalesce((select jsonb_agg(to_jsonb(s) order by s.position, s.id) from section_shelves s), '[]'::jsonb),
    'media', coalesce((select jsonb_agg(
      (select jsonb_build_object(
        'id', e->>'id', 'legacy_id', e->'legacy_id', 'collection_id', e->>'collection_id',
        'type', e->>'type', 'title', e->>'title', 'year', e->'year',
        'status', e->'status', 'priority', e->'priority', 'poster_url', e->'poster_url',
        'creator', e->'creator', 'format', e->'format', 'platforms', e->'platforms',
        'rating', e->'rating', 'star_rating', e->'star_rating', 'owned', e->'owned',
        'logged_on', e->'logged_on', 'deleted_at', e->'deleted_at',
        'created_at', e->'created_at', 'updated_at', e->'updated_at'
      ) || case when e ? 'canonical_title_id' then jsonb_build_object('canonical_title_id', e->'canonical_title_id') else '{}'::jsonb end
      from (select media_catalogue.effective_media_json(m, apply_effective, is_owner, false, apply_identity) as e) projected)
      order by m.created_at, m.id
    ) from section_media m), '[]'::jsonb),
    'memberships', coalesce((select jsonb_agg(to_jsonb(sm) order by sm.position, sm.media_item_id) from section_memberships sm), '[]'::jsonb),
    'interests', coalesce((select jsonb_agg(to_jsonb(i)) from section_interests i), '[]'::jsonb),
    'reactions', '[]'::jsonb,
    'profiles', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name))
      from public.public_profiles p where exists (select 1 from section_interests i where i.user_id = p.id)), '[]'::jsonb)
  ) into payload;

  if payload is null or auth.uid() is null then return payload; end if;

  with section_keys as materialized (
    select m.id as media_item_id,
      media_catalogue.resolve_item_title_id(m) as title_id,
      media_catalogue.effective_work_key(m, apply_effective) as eff_key,
      public.media_reaction_work_key(m.type::text, m.title, m.year::integer) as raw_key
    from public.media_items m
    where m.collection_id = target_collection_id
      and (public.can_manage_collection(m.collection_id) or (
        m.deleted_at is null and exists (select 1 from public.libraries l where l.id = m.library_id and l.deleted_at is null)
      ))
      and case target_section when 'screen' then m.type in ('film', 'television')
        when 'book' then m.type = 'book' when 'game' then m.type = 'game' end
  ), rx_canonical as (
    select distinct on (tr.user_id, tr.kind, tr.title_id)
      jsonb_build_object('user_id', tr.user_id, 'kind', tr.kind, 'work_key', sk.eff_key, 'state', tr.state)
      || case when media_catalogue.is_verified_title(tr.title_id)
        then jsonb_build_object('title_id', tr.title_id) else '{}'::jsonb end as row_data
    from media_catalogue.title_reactions tr
    join section_keys sk on sk.title_id = tr.title_id
    where apply_identity and tr.state = 'active' and public.can_view_media_reaction(tr.user_id)
    order by tr.user_id, tr.kind, tr.title_id, sk.media_item_id
  ), rx_legacy as (
    select jsonb_build_object('user_id', r.user_id, 'kind', r.kind, 'work_key', r.work_key, 'state', r.state) as row_data
    from public.media_reactions r
    where r.state = 'active' and public.can_view_media_reaction(r.user_id)
      and exists (select 1 from section_keys sk where sk.raw_key = r.work_key or (apply_identity and sk.eff_key = r.work_key))
      and not (
        apply_identity and exists (
          select 1 from media_catalogue.title_reactions tr
          join section_keys sk on sk.title_id = tr.title_id
          where tr.user_id = r.user_id and tr.kind = r.kind
            and (tr.legacy_work_key = r.work_key or sk.raw_key = r.work_key or sk.eff_key = r.work_key)
        )
      )
  )
  select coalesce(jsonb_agg(row_data), '[]'::jsonb) into reaction_rows
  from (select row_data from rx_canonical union all select row_data from rx_legacy) combined;

  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name)), '[]'::jsonb)
  into reaction_profiles from public.public_profiles p
  where exists (select 1 from jsonb_array_elements(reaction_rows) reaction where reaction->>'user_id' = p.id::text);

  return payload || jsonb_build_object(
    'reactions', reaction_rows,
    'profiles', coalesce(payload->'profiles', '[]'::jsonb) || reaction_profiles
  );
end;
$$;

create or replace function public.sanitized_collection_library_snapshot(target_collection_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'collection', jsonb_build_object(
      'id', c.id, 'owner_id', c.owner_id, 'title', c.title, 'description', c.description,
      'book_description', c.book_description, 'game_description', c.game_description, 'updated_at', c.updated_at
    ),
    'libraries', coalesce((select jsonb_agg(to_jsonb(l) order by l.is_protected desc, l.position, l.created_at, l.id)
      from public.libraries l where l.collection_id = c.id and l.deleted_at is null), '[]'::jsonb),
    'shelves', coalesce((select jsonb_agg(to_jsonb(s) order by s.library_id, s.position, s.id)
      from public.shelves s join public.libraries l on l.id = s.library_id and l.deleted_at is null
      where s.collection_id = c.id and s.deleted_at is null), '[]'::jsonb),
    'media', coalesce((select jsonb_agg(
      media_catalogue.effective_media_json(
        m,
        public.feature_available('canonical_titles', false),
        false,
        true,
        public.feature_available('canonical_identity', false)
      )
      order by m.library_id, m.created_at, m.id
    ) from public.media_items m join public.libraries l on l.id = m.library_id and l.deleted_at is null
      where m.collection_id = c.id and m.deleted_at is null), '[]'::jsonb),
    'memberships', coalesce((select jsonb_agg(to_jsonb(sm) order by sm.shelf_id, sm.position, sm.media_item_id)
      from public.shelf_media_items sm
      join public.shelves s on s.id = sm.shelf_id and s.collection_id = c.id and s.deleted_at is null
      join public.media_items m on m.id = sm.media_item_id and m.collection_id = c.id and m.deleted_at is null
      join public.libraries l on l.id = s.library_id and l.deleted_at is null), '[]'::jsonb)
  ) from public.collections c where c.id = target_collection_id;
$$;

drop function if exists public.load_effective_media_items(uuid[], boolean);
create function public.load_effective_media_items(
  target_media_item_ids uuid[],
  catalogue_preview boolean default false,
  identity_preview boolean default false
)
returns jsonb language sql stable security definer set search_path = '' as $$
  with flags as materialized (
    select
      public.feature_available('canonical_titles', catalogue_preview or identity_preview) as catalogue_active,
      public.feature_available('canonical_identity', identity_preview) as identity_active
  )
  select coalesce(jsonb_agg(
    media_catalogue.effective_media_json(
      m,
      (select catalogue_active from flags),
      (c.owner_id = auth.uid()),
      false,
      (select identity_active from flags)
    ) order by m.created_at, m.id
  ), '[]'::jsonb)
  from public.media_items m
  join public.collections c on c.id = m.collection_id
  where m.id = any(coalesce(target_media_item_ids, array[]::uuid[]))
    and (
      public.can_manage_collection(m.collection_id)
      or (
        m.deleted_at is null
        and public.can_view_collection(m.collection_id)
        and exists (select 1 from public.libraries l where l.id = m.library_id and l.deleted_at is null)
      )
    );
$$;

drop function if exists public.load_effective_media_details(uuid, boolean);
create function public.load_effective_media_details(
  target_media_item_id uuid,
  catalogue_preview boolean default false,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  apply_effective boolean := public.feature_available('canonical_titles', catalogue_preview or identity_preview);
  apply_identity boolean := public.feature_available('canonical_identity', identity_preview);
  item public.media_items%rowtype;
  owner_id uuid;
  projected jsonb;
begin
  select m.* into item
  from public.media_items m
  where m.id = target_media_item_id
    and (
      public.can_manage_collection(m.collection_id)
      or (
        m.deleted_at is null
        and public.can_view_collection(m.collection_id)
        and exists (select 1 from public.libraries l where l.id = m.library_id and l.deleted_at is null)
      )
    );
  if not found then
    return null;
  end if;

  select c.owner_id into owner_id from public.collections c where c.id = item.collection_id;
  projected := media_catalogue.effective_media_json(item, apply_effective, owner_id = auth.uid(), false, apply_identity);

  return jsonb_build_object(
    'id', projected->'id',
    'title', projected->'title',
    'year', projected->'year',
    'notes', projected->'notes',
    'creator', projected->'creator',
    'director', projected->'director',
    'description', projected->'description',
    'poster_url', projected->'poster_url',
    'genres', projected->'genres',
    'runtime', projected->'runtime',
    'external_ids', projected->'external_ids',
    'star_rating', projected->'star_rating',
    'details_loaded', true
  ) || case when projected ? 'canonical_title_id'
    then jsonb_build_object('canonical_title_id', projected->'canonical_title_id')
    else '{}'::jsonb end;
end;
$$;

drop function if exists public.load_effective_section_details(uuid, public.media_section, uuid, boolean);
create function public.load_effective_section_details(
  target_collection_id uuid,
  target_section public.media_section default null,
  target_library_id uuid default null,
  catalogue_preview boolean default false,
  identity_preview boolean default false
)
returns jsonb language sql stable security definer set search_path = '' as $$
  with flags as materialized (
    select
      public.feature_available('canonical_titles', catalogue_preview or identity_preview) as catalogue_active,
      public.feature_available('canonical_identity', identity_preview) as identity_active
  ), visible_collection as materialized (
    select c.id, c.owner_id from public.collections c
    where c.id = target_collection_id and public.can_view_collection(c.id)
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', p.data->'id', 'title', p.data->'title', 'year', p.data->'year',
      'notes', p.data->'notes', 'creator', p.data->'creator', 'director', p.data->'director',
      'description', p.data->'description', 'poster_url', p.data->'poster_url',
      'genres', p.data->'genres', 'runtime', p.data->'runtime',
      'external_ids', p.data->'external_ids', 'star_rating', p.data->'star_rating',
      'details_loaded', true
    ) || case when p.data ? 'canonical_title_id'
      then jsonb_build_object('canonical_title_id', p.data->'canonical_title_id')
      else '{}'::jsonb end
    order by m.created_at, m.id
  ), '[]'::jsonb)
  from public.media_items m
  join visible_collection c on c.id = m.collection_id
  cross join lateral (
    select media_catalogue.effective_media_json(
      m, (select catalogue_active from flags), c.owner_id = auth.uid(), false, (select identity_active from flags)
    ) as data
  ) p
  where (
      public.can_manage_collection(m.collection_id)
      or (m.deleted_at is null and exists (select 1 from public.libraries l where l.id = m.library_id and l.deleted_at is null))
    )
    and (
      (target_library_id is not null and m.library_id = target_library_id)
      or (target_library_id is null and (
        (target_section = 'screen' and m.type in ('film', 'television'))
        or (target_section = 'book' and m.type = 'book')
        or (target_section = 'game' and m.type = 'game')
      ))
    );
$$;

-- Server-authorized canonical Main Watchlist context for club/personal owner sets.
create or replace function public.load_club_main_watchlist_context(
  target_owner_ids uuid[],
  catalogue_preview boolean default false,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  catalogue_active boolean := public.feature_available('canonical_titles', catalogue_preview or identity_preview);
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
begin
  if actor is null or not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  if not identity_active then
    raise insufficient_privilege using message = 'Canonical identity is not enabled.';
  end if;

  return (
    with scoped_owners as materialized (
      select distinct u.id as owner_id
      from unnest(coalesce(target_owner_ids, array[]::uuid[])) as u(id)
      where public.profile_is_active(u.id)
    ), visible_collections as materialized (
      select c.id, c.owner_id, c.title, c.description, c.book_description, c.game_description, c.updated_at
      from public.collections c
      join scoped_owners o on o.owner_id = c.owner_id
      where public.can_view_collection(c.id)
    ), mirrored_shelves as materialized (
      select s.id, s.collection_id, s.library_id, s.section, s.name, s.subtitle, s.is_queue_list,
        s.is_numbered, s.is_dated, s.date_order, s.position, s.deleted_at, s.is_required,
        s.show_in_main_watchlist, s.main_watchlist_position
      from public.shelves s
      join visible_collections c on c.id = s.collection_id
      join public.libraries l on l.id = s.library_id and l.deleted_at is null
      where s.section = 'screen' and s.deleted_at is null and s.show_in_main_watchlist
    ), mirrored_memberships as materialized (
      select sm.shelf_id, sm.media_item_id, sm.position
      from public.shelf_media_items sm
      join mirrored_shelves s on s.id = sm.shelf_id
    ), visible_screen_media as materialized (
      select m.*
      from public.media_items m
      join visible_collections c on c.id = m.collection_id
      join public.libraries l on l.id = m.library_id and l.deleted_at is null
      where m.deleted_at is null and m.type in ('film', 'television')
    ), stamped_item_ids as materialized (
      select distinct i.media_item_id
      from public.media_interest i
      join scoped_owners o on o.owner_id = i.user_id
      join visible_screen_media m on m.id = i.media_item_id
      union
      select distinct tr.source_media_item_id
      from media_catalogue.title_reactions tr
      join scoped_owners o on o.owner_id = tr.user_id
      join visible_screen_media m on m.id = tr.source_media_item_id
      where tr.kind = 'priority' and tr.state = 'active' and tr.source_media_item_id is not null
    ), chosen_media as materialized (
      select m.* from visible_screen_media m
      where exists (select 1 from mirrored_memberships mm where mm.media_item_id = m.id)
        or exists (select 1 from stamped_item_ids si where si.media_item_id = m.id)
    ), media_keys as materialized (
      select m.id as media_item_id,
        media_catalogue.resolve_item_title_id(m) as title_id,
        media_catalogue.effective_work_key(m, catalogue_active) as eff_key,
        public.media_reaction_work_key(m.type::text, m.title, m.year::integer) as raw_key
      from chosen_media m
    ), rx_canonical as (
      select distinct on (tr.user_id, tr.kind, tr.title_id)
        jsonb_build_object(
          'user_id', tr.user_id, 'kind', tr.kind, 'work_key', mk.eff_key, 'state', tr.state
        ) || case when media_catalogue.is_verified_title(tr.title_id)
          then jsonb_build_object('title_id', tr.title_id) else '{}'::jsonb end as row_data,
        tr.user_id
      from media_catalogue.title_reactions tr
      join scoped_owners o on o.owner_id = tr.user_id
      join media_keys mk on mk.title_id = tr.title_id
      where tr.state = 'active' and public.can_view_media_reaction(tr.user_id)
      order by tr.user_id, tr.kind, tr.title_id, mk.media_item_id
    ), rx_legacy as (
      select jsonb_build_object(
        'user_id', r.user_id, 'kind', r.kind, 'work_key', r.work_key, 'state', r.state
      ) as row_data,
      r.user_id
      from public.media_reactions r
      join scoped_owners o on o.owner_id = r.user_id
      where r.state = 'active' and public.can_view_media_reaction(r.user_id)
        and exists (select 1 from media_keys mk where mk.raw_key = r.work_key or mk.eff_key = r.work_key)
        and not exists (
          select 1 from media_catalogue.title_reactions tr
          join media_keys mk on mk.title_id = tr.title_id
          where tr.user_id = r.user_id and tr.kind = r.kind
            and (tr.legacy_work_key = r.work_key or mk.raw_key = r.work_key or mk.eff_key = r.work_key)
        )
    ), reactions as materialized (
      select row_data, user_id from rx_canonical
      union all
      select row_data, user_id from rx_legacy
    ), interests as materialized (
      select i.media_item_id, i.user_id
      from public.media_interest i
      join scoped_owners o on o.owner_id = i.user_id
      join chosen_media m on m.id = i.media_item_id
      where public.can_view_interest(i.media_item_id, i.user_id)
    )
    select jsonb_build_object(
      'collections', coalesce((select jsonb_agg(to_jsonb(c) order by c.owner_id) from visible_collections c), '[]'::jsonb),
      'shelves', coalesce((select jsonb_agg(to_jsonb(s) order by s.main_watchlist_position nulls last, s.position, s.id) from mirrored_shelves s), '[]'::jsonb),
      'memberships', coalesce((select jsonb_agg(to_jsonb(mm) order by mm.shelf_id, mm.position, mm.media_item_id) from mirrored_memberships mm), '[]'::jsonb),
      'media', coalesce((select jsonb_agg(
        media_catalogue.effective_media_json(m, catalogue_active, false, false, true)
        order by m.created_at, m.id
      ) from chosen_media m), '[]'::jsonb),
      'reactions', coalesce((select jsonb_agg(r.row_data) from reactions r), '[]'::jsonb),
      'interests', coalesce((select jsonb_agg(to_jsonb(i)) from interests i), '[]'::jsonb),
      'profiles', coalesce((select jsonb_agg(to_jsonb(p)) from public.public_profiles p where exists (
        select 1 from visible_collections c where c.owner_id = p.id
        union all select 1 from reactions r where r.user_id = p.id
        union all select 1 from interests i where i.user_id = p.id
      )), '[]'::jsonb)
    )
  );
end;
$$;

-- 8. Watchlist requests (canonical title matching across localised copies).
drop function if exists public.club_work_is_topmost(uuid, text);
create function public.club_work_is_topmost(
  target_club_id uuid,
  target_work_key text,
  target_title_id uuid default null,
  identity_preview boolean default false
)
returns boolean language sql stable security definer set search_path = '' as $$
  with members as (
    select cm.user_id
    from public.club_memberships cm
    join public.profiles p on p.id = cm.user_id
    where cm.club_id = target_club_id
      and p.approved_at is not null and p.rejected_at is null and p.deactivated_at is null
  ), identity_flag as (
    select public.feature_available('canonical_identity', identity_preview) as active
  ), stamped as (
    select r.user_id
    from public.media_reactions r
    join members m on m.user_id = r.user_id
    where r.kind = 'priority' and r.state = 'active' and r.work_key = target_work_key
    union
    select tr.user_id
    from media_catalogue.title_reactions tr
    join members m on m.user_id = tr.user_id
    where (select active from identity_flag) and target_title_id is not null
      and tr.kind = 'priority' and tr.state = 'active' and tr.title_id = target_title_id
  ), demand as (
    select user_id from stamped
    union
    select c.owner_id
    from public.collections c
    join members m on m.user_id = c.owner_id
    join public.shelves s on s.collection_id = c.id and s.show_in_main_watchlist and s.deleted_at is null
    join public.shelf_media_items smi on smi.shelf_id = s.id
    join public.media_items mi on mi.id = smi.media_item_id and mi.deleted_at is null
    where public.media_reaction_work_key(mi.type::text, mi.title, mi.year::integer) = target_work_key
      or (
        (select active from identity_flag) and target_title_id is not null
        and media_catalogue.resolve_item_title_id(mi) = target_title_id
      )
  )
  select exists (select 1 from stamped) or (select count(*) > 1 from demand);
$$;

drop function if exists public.request_priority_stamp_removal(uuid, uuid);
create function public.request_priority_stamp_removal(
  target_media_item_id uuid,
  target_club_id uuid default null,
  identity_preview boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  target_media public.media_items%rowtype;
  owner_id uuid;
  target_key text;
  target_title_id uuid;
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
  is_on_main_watchlist boolean;
  stamp_user uuid;
  stamp_key text;
  created_count integer := 0;
  awaiting_count integer := 0;
  cleared_count integer := 0;
  req_id uuid;
  stamp_now timestamptz := statement_timestamp();
begin
  if not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  select * into target_media from public.media_items where id = target_media_item_id and deleted_at is null;
  if not found or not public.can_view_media_item(target_media.id) then
    raise insufficient_privilege using message = 'Visible active media item required.';
  end if;
  select c.owner_id into owner_id from public.collections c where c.id = target_media.collection_id;
  if target_media.type not in ('film', 'television') then
    raise invalid_parameter_value using message = 'Priority Stamps apply only to Film & TV.';
  end if;

  target_title_id := case when identity_active then media_catalogue.resolve_item_title_id(target_media) end;
  target_key := public.media_reaction_work_key(target_media.type::text, target_media.title, target_media.year::integer);

  select exists (
    select 1 from public.shelf_media_items smi
    join public.shelves s on s.id = smi.shelf_id
    where smi.media_item_id = target_media.id and s.deleted_at is null and s.show_in_main_watchlist
  ) into is_on_main_watchlist;

  if owner_id = actor and not is_on_main_watchlist then
    target_club_id := null;
  elsif target_club_id is not null then
    if not exists (select 1 from public.clubs cl where cl.id = target_club_id and cl.owner_id = actor) then
      raise insufficient_privilege using message = 'Only the Club owner can request stamp removal from Topmost Watchlist.';
    end if;
    if not public.club_work_is_topmost(target_club_id, target_key, target_title_id, identity_preview) then
      raise invalid_parameter_value using message = 'That title is not on Topmost Watchlist.';
    end if;
  else
    raise insufficient_privilege using message = 'Not permitted to request stamp removal here.';
  end if;

  for stamp_user, stamp_key in
    select distinct user_id, min(work_key) as work_key
    from (
      select r.user_id, r.work_key
      from public.media_reactions r
      where r.kind = 'priority' and r.state = 'active' and r.user_id <> actor
        and (
          r.work_key = target_key
          or (identity_active and target_title_id is not null and exists (
            select 1 from public.media_social_reaction_sources srs
            join media_catalogue.item_map im on im.item_id = srs.media_item_id
            where srs.user_id = r.user_id and srs.kind = r.kind and srs.work_key = r.work_key
              and im.title_id = target_title_id
          ))
        )
      union
      select tr.user_id, coalesce(tr.legacy_work_key, target_key)
      from media_catalogue.title_reactions tr
      where identity_active and target_title_id is not null
        and tr.kind = 'priority' and tr.state = 'active' and tr.user_id <> actor
        and tr.title_id = target_title_id
    ) candidates
    where (
      (target_club_id is null and public.can_view_media_reaction(user_id))
      or (target_club_id is not null and exists (
        select 1 from public.club_memberships cm where cm.club_id = target_club_id and cm.user_id = candidates.user_id
      ))
    )
    group by user_id
  loop
    insert into public.watchlist_requests (
      request_type, requester_id, target_user_id, media_item_id, club_id, stamp_user_id, stamp_work_key
    ) values (
      'priority_stamp_removal', actor, stamp_user, target_media.id, target_club_id, stamp_user, stamp_key
    )
    on conflict (target_user_id, media_item_id, stamp_user_id, stamp_work_key)
      where request_type = 'priority_stamp_removal' and status = 'pending'
    do nothing
    returning id into req_id;

    if req_id is not null then
      created_count := created_count + 1;
      if target_title_id is not null then
        insert into media_catalogue.watchlist_request_titles (request_id, title_id)
        values (req_id, target_title_id)
        on conflict (request_id) do nothing;
      end if;
    end if;

    if not identity_active then
      perform media_catalogue.sync_legacy_reaction_mirror(stamp_user, 'priority', stamp_key, 'removal_requested');
    end if;
    update public.media_reactions
    set state = 'removal_requested', updated_at = stamp_now
    where user_id = stamp_user and kind = 'priority' and work_key = stamp_key;

    if identity_active and target_title_id is not null then
      update media_catalogue.title_reactions
      set state = 'removal_requested', updated_at = stamp_now
      where user_id = stamp_user and kind = 'priority' and title_id = target_title_id;
    end if;

    delete from public.media_interest i using public.media_items m
    where i.media_item_id = m.id and i.user_id = stamp_user
      and (
        public.media_reaction_work_key(m.type::text, m.title, m.year::integer) = stamp_key
        or (identity_active and target_title_id is not null and exists (
          select 1 from media_catalogue.item_map im where im.item_id = m.id and im.title_id = target_title_id
        ))
      );
  end loop;

  select count(*)::integer into awaiting_count
  from public.watchlist_requests wr
  where wr.request_type = 'priority_stamp_removal'
    and wr.status = 'pending'
    and (
      wr.stamp_work_key = target_key
      or (identity_active and target_title_id is not null and exists (
        select 1 from media_catalogue.watchlist_request_titles wrt
        where wrt.request_id = wr.id and wrt.title_id = target_title_id
      ))
    );

  return jsonb_build_object(
    'created', created_count,
    'awaiting', awaiting_count,
    'cleared', cleared_count,
    'message', case when created_count > 0 then 'Priority Stamp removal requested.' else 'No active Priority Stamps needed a new request.' end
  );
end;
$$;

create or replace function public.request_watched_item_move(
  target_club_id uuid,
  target_media_item_id uuid,
  target_source_shelf_id uuid
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  target_user uuid;
  target_name text;
  shelf_name text;
  req_id uuid;
  target_item public.media_items%rowtype;
  resolved_title uuid;
begin
  if not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  if not exists (select 1 from public.clubs where id = target_club_id and owner_id = actor) then
    raise insufficient_privilege using message = 'Only the Club owner can request moving a watched item.';
  end if;

  select c.owner_id, p.display_name, s.name
  into target_user, target_name, shelf_name
  from public.shelf_media_items smi
  join public.shelves s on s.id = smi.shelf_id
  join public.collections c on c.id = s.collection_id
  join public.profiles p on p.id = c.owner_id
  join public.media_items m on m.id = smi.media_item_id
  join public.club_memberships cm on cm.club_id = target_club_id and cm.user_id = c.owner_id
  where smi.shelf_id = target_source_shelf_id
    and smi.media_item_id = target_media_item_id
    and s.deleted_at is null and s.show_in_main_watchlist
    and m.deleted_at is null and c.owner_id <> actor;

  if not found then
    raise invalid_parameter_value using message = 'That item is not on an eligible member watchlist.';
  end if;

  select * into target_item from public.media_items where id = target_media_item_id;

  insert into public.watchlist_requests (
    request_type, requester_id, target_user_id, media_item_id, club_id, source_shelf_id
  ) values (
    'move_watched_item', actor, target_user, target_media_item_id, target_club_id, target_source_shelf_id
  )
  on conflict (club_id, target_user_id, media_item_id, source_shelf_id)
    where request_type = 'move_watched_item' and status = 'pending'
  do update set updated_at = now()
  returning id into req_id;

  resolved_title := media_catalogue.resolve_item_title_id(target_item);
  if req_id is not null and resolved_title is not null then
    insert into media_catalogue.watchlist_request_titles (request_id, title_id)
    values (req_id, resolved_title)
    on conflict (request_id) do nothing;
  end if;

  return jsonb_build_object('id', req_id, 'target_name', target_name, 'source_shelf_name', shelf_name);
end;
$$;

drop function if exists public.respond_watchlist_request(uuid, text, uuid);
create function public.respond_watchlist_request(
  target_request_id uuid,
  response text,
  destination_shelf_id uuid default null,
  identity_preview boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  wr public.watchlist_requests%rowtype;
  target_media public.media_items%rowtype;
  destination public.shelves%rowtype;
  next_position numeric(12,6);
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
  req_title_id uuid;
  txid xid8 := pg_current_xact_id();
  stamp_now timestamptz := statement_timestamp();
begin
  select * into wr from public.watchlist_requests
  where id = target_request_id and target_user_id = auth.uid() and status = 'pending'
  for update;
  if not found then raise exception 'Pending request not found'; end if;
  select * into target_media from public.media_items where id = wr.media_item_id and deleted_at is null;
  if not found then raise exception 'Active media item required'; end if;

  select wrt.title_id into req_title_id
  from media_catalogue.watchlist_request_titles wrt
  where wrt.request_id = wr.id;
  if req_title_id is null and identity_active then
    req_title_id := media_catalogue.resolve_item_title_id(target_media);
  end if;

  if wr.request_type = 'priority_stamp_removal' then
    if response = 'keep_stamp' then
      if not identity_active then
        perform media_catalogue.sync_legacy_reaction_mirror(auth.uid(), 'priority', wr.stamp_work_key, 'active');
      end if;
      update public.media_reactions set state = 'active', updated_at = stamp_now
      where user_id = auth.uid() and kind = 'priority' and work_key = wr.stamp_work_key;
      if identity_active and req_title_id is not null then
        update media_catalogue.title_reactions set state = 'active', updated_at = stamp_now
        where user_id = auth.uid() and kind = 'priority' and title_id = req_title_id;
      end if;
      insert into public.media_interest(media_item_id, user_id)
      values(wr.media_item_id, auth.uid()) on conflict do nothing;
      update public.watchlist_requests r set status = 'declined', final_response = response,
        resolved_at = stamp_now, updated_at = stamp_now
      where r.request_type = 'priority_stamp_removal' and r.target_user_id = auth.uid()
        and r.status = 'pending'
        and (
          r.stamp_work_key = wr.stamp_work_key
          or (identity_active and req_title_id is not null and exists (
            select 1 from media_catalogue.watchlist_request_titles wrt
            where wrt.request_id = r.id and wrt.title_id = req_title_id
          ))
        );
    elsif response = 'clear_stamp' then
      if not identity_active then
        perform media_catalogue.sync_legacy_reaction_mirror(auth.uid(), 'priority', wr.stamp_work_key, null);
      end if;
      insert into media_catalogue.reaction_sync_context (transaction_id, user_id, kind, work_key)
      select txid, auth.uid(), 'priority', mr.work_key
      from public.media_reactions mr
      where mr.user_id = auth.uid() and mr.kind = 'priority'
        and (
          mr.work_key = wr.stamp_work_key
          or (identity_active and req_title_id is not null and exists (
            select 1 from public.media_social_reaction_sources srs
            join media_catalogue.item_map im on im.item_id = srs.media_item_id
            where srs.user_id = mr.user_id and srs.kind = mr.kind and srs.work_key = mr.work_key
              and im.title_id = req_title_id
          ))
        )
      on conflict do nothing;

      delete from public.media_reactions mr
      where mr.user_id = auth.uid() and mr.kind = 'priority'
        and (
          mr.work_key = wr.stamp_work_key
          or (identity_active and req_title_id is not null and exists (
            select 1 from public.media_social_reaction_sources srs
            join media_catalogue.item_map im on im.item_id = srs.media_item_id
            where srs.user_id = mr.user_id and srs.kind = mr.kind and srs.work_key = mr.work_key
              and im.title_id = req_title_id
          ))
        );

      delete from media_catalogue.reaction_sync_context where transaction_id = txid and user_id = auth.uid() and kind = 'priority';

      if identity_active and req_title_id is not null then
        delete from media_catalogue.title_reactions
        where user_id = auth.uid() and kind = 'priority' and title_id = req_title_id;
      end if;

      delete from public.media_interest i using public.media_items m
      where i.media_item_id = m.id and i.user_id = auth.uid()
        and (
          public.media_reaction_work_key(m.type::text, m.title, m.year::integer) = wr.stamp_work_key
          or (identity_active and req_title_id is not null and exists (
            select 1 from media_catalogue.item_map im where im.item_id = m.id and im.title_id = req_title_id
          ))
        );

      update public.watchlist_requests r set status = 'accepted', final_response = response,
        resolved_at = stamp_now, updated_at = stamp_now
      where r.request_type = 'priority_stamp_removal' and r.target_user_id = auth.uid()
        and r.status = 'pending'
        and (
          r.stamp_work_key = wr.stamp_work_key
          or (identity_active and req_title_id is not null and exists (
            select 1 from media_catalogue.watchlist_request_titles wrt
            where wrt.request_id = r.id and wrt.title_id = req_title_id
          ))
        );
    else raise exception 'Unsupported Priority Stamp response'; end if;
  else
    if response = 'not_now' then
      return jsonb_build_object('status', 'pending');
    elsif response = 'keep_in_watchlist' then
      update public.watchlist_requests set status = 'declined', final_response = response,
        resolved_at = stamp_now, updated_at = stamp_now where id = wr.id;
    elsif response = 'move_to_shelf' then
      select s.* into destination from public.shelves s
      join public.collections c on c.id = s.collection_id
      where s.id = destination_shelf_id and c.owner_id = auth.uid()
        and s.deleted_at is null and not s.show_in_main_watchlist
        and s.section = case target_media.type
          when 'film' then 'screen'::public.media_section
          when 'television' then 'screen'::public.media_section
          when 'book' then 'book'::public.media_section
          else 'game'::public.media_section end;
      if not found then raise exception 'Choose a non-watchlist shelf in your collection'; end if;
      if not exists (
        select 1 from public.shelf_media_items smi join public.shelves s on s.id = smi.shelf_id
        join public.collections c on c.id = s.collection_id
        where smi.shelf_id = wr.source_shelf_id and smi.media_item_id = wr.media_item_id
          and s.show_in_main_watchlist and c.owner_id = auth.uid()
      ) then raise exception 'The requested source shelf membership no longer exists'; end if;
      select coalesce(max(position), 0) + 1000 into next_position
      from public.shelf_media_items where shelf_id = destination.id;
      insert into public.shelf_media_items(shelf_id, media_item_id, position)
      values(destination.id, wr.media_item_id, next_position)
      on conflict (shelf_id, media_item_id) do nothing;
      delete from public.shelf_media_items
      where shelf_id = wr.source_shelf_id and media_item_id = wr.media_item_id;
      if not found then raise exception 'The source shelf membership could not be moved'; end if;
      perform public.append_media_activity(
        'media_shelf_moved', stamp_now, target_media, null, destination.id, destination.library_id,
        jsonb_build_object('shelf_id', wr.source_shelf_id),
        jsonb_build_object('shelf_id', destination.id, 'library_id', destination.library_id)
      );
      update public.watchlist_requests set status = 'accepted', final_response = response,
        resolved_at = stamp_now, updated_at = stamp_now where id = wr.id;
    else raise exception 'Unsupported watched-item response'; end if;
  end if;
  return jsonb_build_object('status', (select status from public.watchlist_requests where id = wr.id));
end;
$$;

drop function if exists public.list_watchlist_requests();
create function public.list_watchlist_requests(identity_preview boolean default false)
returns jsonb language sql stable security definer set search_path = '' as $$
  with flags as materialized (
    select public.feature_available('canonical_titles', identity_preview) as catalogue_active
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', wr.id,
    'request_type', wr.request_type,
    'requester_id', wr.requester_id,
    'requester_name', p.display_name,
    'target_user_id', wr.target_user_id,
    'media_item_id', wr.media_item_id,
    'media_item_key', coalesce(m.legacy_id, m.id::text),
    'collection_id', m.collection_id,
    'media_type', m.type,
    'media_title', case when (select catalogue_active from flags)
      then coalesce(media_catalogue.resolve_descriptive_details(m)->>'title', m.title)
      else m.title end,
    'club_id', wr.club_id,
    'club_name', cl.name,
    'source_shelf_id', wr.source_shelf_id,
    'source_shelf_name', s.name,
    'status', wr.status,
    'created_at', wr.created_at
  ) order by wr.created_at), '[]'::jsonb)
  from public.watchlist_requests wr
  join public.profiles p on p.id = wr.requester_id
  join public.media_items m on m.id = wr.media_item_id
  left join public.clubs cl on cl.id = wr.club_id
  left join public.shelves s on s.id = wr.source_shelf_id
  where wr.target_user_id = auth.uid() and wr.status = 'pending';
$$;

drop function if exists public.watchlist_request_actions(uuid, uuid);
create function public.watchlist_request_actions(
  target_media_item_id uuid,
  target_club_id uuid default null,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  target_media public.media_items%rowtype;
  owner_id uuid;
  target_key text;
  target_title_id uuid;
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
  is_on_main_watchlist boolean;
  can_request boolean := false;
  active_stamps integer := 0;
  awaiting_count integer := 0;
  move_opts jsonb := '[]'::jsonb;
begin
  if actor is null or not public.profile_is_active(actor) then
    return '{}'::jsonb;
  end if;
  select * into target_media from public.media_items where id = target_media_item_id and deleted_at is null;
  if not found or not public.can_view_media_item(target_media.id) then
    return '{}'::jsonb;
  end if;

  select c.owner_id into owner_id from public.collections c where c.id = target_media.collection_id;
  target_title_id := case when identity_active then media_catalogue.resolve_item_title_id(target_media) end;
  target_key := public.media_reaction_work_key(target_media.type::text, target_media.title, target_media.year::integer);

  select exists (
    select 1 from public.shelf_media_items smi
    join public.shelves s on s.id = smi.shelf_id
    where smi.media_item_id = target_media.id and s.deleted_at is null and s.show_in_main_watchlist
  ) into is_on_main_watchlist;

  if target_media.type in ('film', 'television') then
    if owner_id = actor and not is_on_main_watchlist then
      can_request := true;
    elsif target_club_id is not null and exists (select 1 from public.clubs cl where cl.id = target_club_id and cl.owner_id = actor)
      and public.club_work_is_topmost(target_club_id, target_key, target_title_id, identity_preview)
    then
      can_request := true;
    end if;

    select count(distinct user_id)::integer into active_stamps
    from (
      select r.user_id from public.media_reactions r
      where r.kind = 'priority' and r.state = 'active' and r.user_id <> actor
        and (
          r.work_key = target_key
          or (identity_active and target_title_id is not null and exists (
            select 1 from public.media_social_reaction_sources srs
            join media_catalogue.item_map im on im.item_id = srs.media_item_id
            where srs.user_id = r.user_id and srs.kind = r.kind and srs.work_key = r.work_key
              and im.title_id = target_title_id
          ))
        )
      union
      select tr.user_id from media_catalogue.title_reactions tr
      where identity_active and target_title_id is not null
        and tr.kind = 'priority' and tr.state = 'active' and tr.user_id <> actor
        and tr.title_id = target_title_id
    ) s
    where (
      (owner_id = actor and not is_on_main_watchlist and public.can_view_media_reaction(s.user_id))
      or (target_club_id is not null and exists (
        select 1 from public.club_memberships cm where cm.club_id = target_club_id and cm.user_id = s.user_id
      ))
    );

    select count(*)::integer into awaiting_count
    from public.watchlist_requests wr
    where wr.request_type = 'priority_stamp_removal' and wr.status = 'pending'
      and (
        wr.stamp_work_key = target_key
        or (identity_active and target_title_id is not null and exists (
          select 1 from media_catalogue.watchlist_request_titles wrt
          where wrt.request_id = wr.id and wrt.title_id = target_title_id
        ))
      );
  end if;

  if target_club_id is not null and exists (select 1 from public.clubs cl where cl.id = target_club_id and cl.owner_id = actor) then
    select coalesce(jsonb_agg(jsonb_build_object(
      'club_id', target_club_id,
      'target_user_id', c.owner_id,
      'target_name', p.display_name,
      'source_shelf_id', s.id,
      'source_shelf_name', s.name
    ) order by p.display_name, s.name), '[]'::jsonb) into move_opts
    from public.shelf_media_items smi
    join public.shelves s on s.id = smi.shelf_id
    join public.collections c on c.id = s.collection_id
    join public.profiles p on p.id = c.owner_id
    join public.club_memberships cm on cm.club_id = target_club_id and cm.user_id = c.owner_id
    where smi.media_item_id = target_media.id
      and s.deleted_at is null and s.show_in_main_watchlist and c.owner_id <> actor;
  end if;

  return jsonb_build_object(
    'can_request_stamp_removal', can_request and active_stamps > 0,
    'active_stamps', active_stamps,
    'awaiting', awaiting_count,
    'cleared', 0,
    'move_options', move_opts
  );
end;
$$;

-- 9. Club Favourites & Club Activity.
create or replace function public.club_home_card(item public.media_items)
returns jsonb language sql stable set search_path = '' as $$
  select media_catalogue.club_home_card_json(
    item,
    public.feature_available('canonical_titles', false),
    public.feature_available('canonical_identity', false)
  );
$$;

drop function if exists public.set_club_favourite(uuid, uuid, boolean);
create function public.set_club_favourite(
  target_club_id uuid,
  target_media_id uuid,
  device_preview boolean default false,
  identity_preview boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  selected public.media_items%rowtype;
  catalogue_active boolean := public.feature_available('canonical_titles', identity_preview);
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
  resolved_title uuid;
begin
  if public.club_home_feature_allowed(target_club_id, 'club_favourites', device_preview) is not true then
    raise insufficient_privilege using message = 'Club Favourites is unavailable.';
  end if;

  select m.* into selected
  from public.media_items m
  join public.libraries l on l.id = m.library_id and l.collection_id = m.collection_id
  join public.collections c on c.id = m.collection_id
  where m.id = target_media_id
    and c.owner_id = auth.uid()
    and m.deleted_at is null
    and l.deleted_at is null
    and m.type in ('film', 'television', 'book', 'game')
  for share of m, l, c;

  if not found then
    raise insufficient_privilege using message = 'Choose an active item in your own collection.';
  end if;

  insert into public.club_favourites (user_id, media_item_id)
  values (auth.uid(), selected.id)
  on conflict (user_id) do update set media_item_id = excluded.media_item_id;

  -- The legacy upsert locks this user's choice before we update its existing
  -- private mirror. First-time legacy choices can still be seeded by rehearsal.
  if identity_active or exists (
    select 1 from media_catalogue.title_favourites where user_id = auth.uid()
  ) then
    resolved_title := media_catalogue.resolve_or_provisional_title_id(selected);
    insert into media_catalogue.title_favourites (user_id, title_id, preferred_media_item_id, updated_at)
    values (auth.uid(), resolved_title, selected.id, statement_timestamp())
    on conflict (user_id) do update set
      title_id = excluded.title_id,
      preferred_media_item_id = excluded.preferred_media_item_id,
      updated_at = excluded.updated_at
    where (title_favourites.title_id, title_favourites.preferred_media_item_id)
      is distinct from (excluded.title_id, excluded.preferred_media_item_id);
  end if;

  return media_catalogue.club_home_card_json(selected, catalogue_active, identity_active);
end;
$$;

drop function if exists public.get_club_favourites(uuid, boolean);
create function public.get_club_favourites(
  target_club_id uuid,
  device_preview boolean default false,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  catalogue_active boolean := public.feature_available('canonical_titles', identity_preview);
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
begin
  if public.club_home_feature_allowed(target_club_id, 'club_favourites', device_preview) is not true then
    raise insufficient_privilege using message = 'Club Favourites is unavailable.';
  end if;

  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'user_id', p.id,
      'member_name', p.display_name,
      'media', case when chosen.id is not null
        then media_catalogue.club_home_card_json(chosen, catalogue_active, identity_active)
        else null end
    ) order by p.id)
    from public.club_memberships cm
    join public.profiles p on p.id = cm.user_id
    left join public.club_favourites cf on cf.user_id = p.id
    left join media_catalogue.title_favourites tf on identity_active and tf.user_id = p.id
    left join lateral (
      select m.*
      from public.media_items m
      join public.libraries l on l.id = m.library_id and l.collection_id = m.collection_id
      join public.collections c on c.id = m.collection_id
      left join media_catalogue.item_map im on im.item_id = m.id
      where m.deleted_at is null
        and l.deleted_at is null
        and public.can_view_collection(c.id)
        and m.type in ('film', 'television', 'book', 'game')
        and (
          m.id = cf.media_item_id
          or (identity_active and tf.title_id is not null and c.owner_id = p.id and im.title_id = tf.title_id)
        )
      order by (m.id = coalesce(tf.preferred_media_item_id, cf.media_item_id)) desc,
        (m.poster_url is not null) desc, m.updated_at desc nulls last, m.id
      limit 1
    ) chosen on true
    where cm.club_id = target_club_id
      and p.approved_at is not null and p.rejected_at is null and p.deactivated_at is null
  ), '[]'::jsonb);
end;
$$;

drop function if exists public.browse_club_favourite_choices(uuid, boolean, uuid, uuid, text, text, integer);
create function public.browse_club_favourite_choices(
  target_club_id uuid,
  device_preview boolean default false,
  target_library_id uuid default null,
  target_shelf_id uuid default null,
  title_query text default '',
  sort_by text default 'title',
  page_offset integer default 0,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  catalogue_active boolean := public.feature_available('canonical_titles', identity_preview);
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
begin
  if public.club_home_feature_allowed(target_club_id, 'club_favourites', device_preview) is not true then
    raise insufficient_privilege using message = 'Club Favourites is unavailable.';
  end if;

  return (
    with own_libraries as materialized (
      select l.id, l.collection_id, l.name, l.type
      from public.libraries l join public.collections c on c.id = l.collection_id
      where c.owner_id = auth.uid() and l.deleted_at is null and l.type in ('screen', 'book', 'game')
    ), own_shelves as materialized (
      select s.id, s.library_id, s.name, l.collection_id, l.type
      from public.shelves s join own_libraries l on l.id = s.library_id and l.collection_id = s.collection_id
      where s.deleted_at is null and s.section::text = l.type::text
    ), catalogue as materialized (
      select m as item, m.id,
        case when catalogue_active
          then coalesce(media_catalogue.resolve_descriptive_details(m)->>'title', m.title)
          else m.title end as display_title,
        media_catalogue.resolve_effective_star_rating(m, identity_active) as eff_rating,
        media_catalogue.resolve_item_title_id(m) as canonical_title_id,
        m.created_at,
        case when catalogue_active and jsonb_typeof(media_catalogue.resolve_descriptive_details(m)->'year') = 'number'
          then (media_catalogue.resolve_descriptive_details(m)->>'year')::integer
          else m.year::integer end as eff_year,
        public.media_reaction_work_key(m.type::text, m.title, m.year) as reaction_key,
        public.media_social_provider_ids(m.type::text, m.external_ids) as providers,
        lower(btrim(coalesce(nullif(btrim(m.director), ''), m.creator, ''))) as credit
      from public.media_items m
      join own_libraries l on l.id = m.library_id and l.collection_id = m.collection_id
      where m.deleted_at is null and m.type in ('film', 'television', 'book', 'game')
        and (
          (target_shelf_id is null and (target_library_id is null or l.id = target_library_id))
          or exists (
            select 1 from own_shelves s join public.shelf_media_items sm on sm.shelf_id = s.id
            where s.collection_id = l.collection_id and s.type = l.type and sm.media_item_id = m.id
              and (target_library_id is null or s.library_id = target_library_id)
              and (target_shelf_id is null or s.id = target_shelf_id)
          )
        )
        and strpos(
          lower(case when catalogue_active then coalesce(media_catalogue.resolve_descriptive_details(m)->>'title', m.title) else m.title end),
          lower(left(btrim(coalesce(title_query, '')), 120))
        ) > 0
    ), identities as (
      select *,
        lower(display_title) as title,
        coalesce(
          'tmdb:' || (providers->>'tmdb'), 'imdb:' || (providers->>'imdb'),
          'open_library_work:' || (providers->>'open_library_work'),
          'open_library_edition:' || (providers->>'open_library_edition'), 'google_books:' || (providers->>'google_books'),
          'steam:' || (providers->>'steam'), 'rawg:' || (providers->>'rawg'),
          'steamgriddb:' || (providers->>'steamgriddb')
        ) as provider_key,
        case when eff_year is not null or ((item).type::text = 'book' and credit <> '')
          then jsonb_build_array(reaction_key, credit)::text end as title_key
      from catalogue
    ), provider_aliases as (
      select (i.item).type as type, alias.key || ':' || alias.value as secondary,
        min(i.provider_key) as primary_key
      from identities i
      cross join lateral jsonb_each_text(i.providers) alias
      where alias.key || ':' || alias.value <> i.provider_key
      group by (i.item).type, alias.key, alias.value
      having count(distinct i.provider_key) = 1
    ), resolved as (
      select i.*, coalesce(a.primary_key, i.provider_key) as canonical_provider
      from identities i left join provider_aliases a on a.type = (i.item).type and a.secondary = i.provider_key
    ), unambiguous as (
      select title_key, min(canonical_provider) as provider_key from resolved
      where title_key is not null group by title_key
      having count(distinct canonical_provider) = 1
    ), keyed as (
      select i.*,
        case
          when identity_active and i.canonical_title_id is not null then 'canonical:' || i.canonical_title_id::text
          else coalesce(i.canonical_provider, u.provider_key, 'title:' || i.title_key, 'item:' || i.id)
        end as work_identity
      from resolved i left join unambiguous u using (title_key)
    ), ranked as (
      select k.*, row_number() over (
        partition by (k.item).type, k.work_identity
        order by
          (k.id = favourite.media_item_id or (identity_active and tf.title_id is not null and k.canonical_title_id = tf.title_id)) desc nulls last,
          k.eff_rating desc nulls last,
          ((k.item).poster_url is not null) desc,
          k.created_at desc nulls last,
          k.id
      ) as choice,
      max(k.eff_rating) over work_copies as best_rating,
      max(k.created_at) over work_copies as last_added
      from keyed k
      left join public.club_favourites favourite on favourite.user_id = auth.uid()
      left join media_catalogue.title_favourites tf on identity_active and tf.user_id = auth.uid()
      window work_copies as (partition by (k.item).type, k.work_identity)
    ), page as (
      select media_catalogue.club_home_card_json(r.item, catalogue_active, identity_active) || jsonb_build_object(
        'star_rating', r.best_rating,
        'loved', (
          exists (
            select 1 from media_catalogue.title_reactions tr
            where identity_active and r.canonical_title_id is not null
              and tr.user_id = auth.uid() and tr.kind = 'like'
              and tr.state = 'active' and tr.title_id = r.canonical_title_id
          )
          or exists (
            select 1 from public.media_reactions loved
            where loved.user_id = auth.uid() and loved.kind = 'like'
              and loved.state = 'active' and loved.work_key = r.reaction_key
              and not (identity_active and r.canonical_title_id is not null and exists (
                select 1 from media_catalogue.title_reactions tr2
                where tr2.user_id = auth.uid() and tr2.kind = 'like' and tr2.legacy_work_key = loved.work_key
                  and tr2.title_id <> r.canonical_title_id
              ))
          )
        )
      ) as card, row_number() over (order by
        case when sort_by = 'rating' then best_rating end desc nulls last,
        case when sort_by = 'recent' then last_added end desc nulls last,
        case when sort_by = 'year' then eff_year end desc nulls last,
        title, id
      ) as position
      from ranked r where choice = 1
      order by position
      limit 36 offset greatest(coalesce(page_offset, 0), 0)
    )
    select jsonb_build_object(
      'libraries', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by lower(name), id), '[]'::jsonb) from own_libraries),
      'shelves', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'library_id', library_id, 'name', name) order by lower(name), id), '[]'::jsonb) from own_shelves s),
      'total', (select count(*) from ranked where choice = 1),
      'items', (select coalesce(jsonb_agg(card order by position), '[]'::jsonb) from page)
    )
  );
end;
$$;

drop function if exists public.get_club_activity(uuid, boolean, date, timestamptz, uuid);
create function public.get_club_activity(
  target_club_id uuid,
  device_preview boolean default false,
  before_day date default null,
  before_recorded_at timestamptz default null,
  before_id uuid default null,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  catalogue_active boolean := public.feature_available('canonical_titles', identity_preview);
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
begin
  if public.club_home_feature_allowed(target_club_id, 'club_activity', device_preview) is not true then
    raise insufficient_privilege using message = 'Club Activity is unavailable.';
  end if;

  return coalesce((
    with latest as materialized (
      select e.id, e.actor_id, p.display_name as member_name, e.activity_type, e.occurred_on, e.recorded_at,
        coalesce(e.occurred_on, (e.recorded_at at time zone 'Australia/Sydney')::date) as sort_day,
        media_catalogue.club_home_card_json(m, catalogue_active, identity_active) as media
      from public.media_activity_events e
      join public.club_memberships actor on actor.club_id = target_club_id and actor.user_id = e.actor_id
      join public.profiles p on p.id = e.actor_id
      join public.media_items m on m.id = e.media_item_id and m.deleted_at is null
      join public.libraries l on l.id = m.library_id and l.collection_id = m.collection_id and l.deleted_at is null
      join public.collections c on c.id = m.collection_id
      join public.club_memberships owner on owner.club_id = target_club_id and owner.user_id = c.owner_id
      where e.activity_type in ('media_added', 'watched', 'rewatched', 'reading_started', 'reading_finished', 'reread', 'playing_started', 'played', 'completed', 'replayed')
        and m.type in ('film', 'television', 'book', 'game')
        and public.profile_is_active(e.actor_id)
        and public.can_view_collection(c.id)
      order by sort_day desc, e.recorded_at desc, e.id desc
      limit 64
    )
    select jsonb_agg(jsonb_build_object(
      'id', l.id, 'actor_id', l.actor_id, 'member_name', l.member_name,
      'activity_type', l.activity_type, 'occurred_on', l.occurred_on,
      'recorded_at', l.recorded_at, 'media', l.media
    ) order by l.sort_day desc, l.recorded_at desc, l.id desc)
    from latest l
    where before_recorded_at is null
      or (l.sort_day, l.recorded_at, l.id) < (
        coalesce(before_day, (before_recorded_at at time zone 'Australia/Sydney')::date),
        before_recorded_at,
        before_id
      )
  ), '[]'::jsonb);
end;
$$;

-- 10. Seasonal classifications, overrides & Home catalogue.
drop function if exists public.get_christmas_shelf(uuid, boolean, date);
create function public.get_christmas_shelf(
  target_club_id uuid,
  admin_preview boolean default false,
  simulated_day date default null,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  day_value date;
  catalogue_active boolean := public.feature_available('canonical_titles', identity_preview);
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
begin
  if not public.can_open_seasonal_club(target_club_id) then
    raise insufficient_privilege using message = 'Club access is required.';
  end if;
  if admin_preview then
    if not public.can_manage_home_features() then
      raise insufficient_privilege using message = 'An active administrator is required to preview.';
    end if;
    day_value := coalesce(simulated_day, (now() at time zone 'Australia/Sydney')::date);
  else
    if not public.feature_available('home_redesign', false) or not public.feature_available('christmas_shelf', false) then
      return '[]'::jsonb;
    end if;
    day_value := (now() at time zone 'Australia/Sydney')::date;
  end if;

  if extract(month from day_value) <> 12 or extract(day from day_value) > 27 then
    return '[]'::jsonb;
  end if;

  return coalesce((
    with catalogue as materialized (
      select c.item, c.work_key, c.watchlisted,
        case when identity_active then media_catalogue.resolve_item_title_id(c.item) end as title_id,
        case when identity_active then media_catalogue.verified_tmdb_id(
          media_catalogue.resolve_item_title_id(c.item), (c.item).type, (c.item).external_ids
        ) else c.tmdb_id end as raw_tmdb_id,
        cached.tmdb_id as cached_tmdb_id,
        cached.christmas_match as cached_match,
        cached.include_override as cached_override,
        provider.christmas_match as provider_match,
        provider.include_override as provider_override,
        stm.christmas_match as title_match,
        stm.include_override as title_override,
        stm.tmdb_id as title_tmdb_id,
        case when catalogue_active
          then media_catalogue.resolve_descriptive_details(c.item)
          else media_catalogue.item_descriptive_json(c.item) end as eff_details,
        media_catalogue.resolve_effective_star_rating(c.item, identity_active) as eff_rating
      from public.seasonal_catalogue_candidates(target_club_id) c
      left join public.seasonal_media_metadata cached on cached.work_key = c.work_key
      left join public.seasonal_media_metadata provider
        on provider.work_key = (c.item).type::text || ':tmdb:' || coalesce(c.tmdb_id, cached.tmdb_id)
      left join media_catalogue.seasonal_title_metadata stm
        on identity_active and stm.title_id = media_catalogue.resolve_item_title_id(c.item)
    ), resolved as (
      select *,
        coalesce(title_tmdb_id, raw_tmdb_id, cached_tmdb_id) as tmdb_id,
        case
          when identity_active and title_id is not null and media_catalogue.is_verified_title(title_id)
            then 'canonical:' || title_id::text
          else coalesce((item).type::text || ':tmdb:' || coalesce(raw_tmdb_id, cached_tmdb_id), work_key)
        end as canonical_key,
        coalesce(
          title_override, cached_override, provider_override,
          coalesce(title_match, false) or coalesce(cached_match, false) or coalesce(provider_match, false)
            or coalesce(eff_details->>'title', (item).title) ~* '\m(christmas|santa claus|noël)\M'
        ) as christmas_match
      from catalogue
    ), ranked as (
      select *,
        bool_or(watchlisted) over (partition by canonical_key) as any_watchlist,
        bool_or(christmas_match) over (partition by canonical_key) as any_match,
        row_number() over (
          partition by canonical_key
          order by (item).owned desc nulls last, watchlisted desc,
            (eff_details->>'poster_url' is not null) desc, (item).id
        ) as pick
      from resolved
    )
    select jsonb_agg(jsonb_build_object(
      'id', (item).id,
      'watchlisted', any_watchlist,
      'card', jsonb_build_object(
        'collection_id', (item).collection_id,
        'library_id', (item).library_id,
        'title', coalesce(eff_details->>'title', (item).title),
        'type', (item).type,
        'year', case when jsonb_typeof(eff_details->'year') = 'number' then (eff_details->>'year')::smallint end,
        'owned', (item).owned,
        'poster_url', eff_details->>'poster_url',
        'format', (item).format,
        'platforms', (item).platforms,
        'genres', coalesce(eff_details->'genres', '[]'::jsonb),
        'star_rating', eff_rating,
        'external_ids', jsonb_strip_nulls(jsonb_build_object('tmdb', tmdb_id))
      ) || case when identity_active and title_id is not null and media_catalogue.is_verified_title(title_id)
        then jsonb_build_object('canonical_title_id', title_id) else '{}'::jsonb end
    ) order by any_watchlist desc, lower(coalesce(eff_details->>'title', (item).title)), canonical_key)
    from ranked
    where pick = 1 and any_match
  ), '[]'::jsonb);
end;
$$;

drop function if exists public.get_home_shelf_catalogue(uuid, boolean);
create function public.get_home_shelf_catalogue(
  target_club_id uuid,
  device_preview boolean default false,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  catalogue_active boolean := public.feature_available('canonical_titles', identity_preview);
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
begin
  if not public.can_open_seasonal_club(target_club_id)
    or not public.feature_available('seasonal_spotlights', device_preview) then
    raise insufficient_privilege using message = 'Home shelf matches are unavailable.';
  end if;

  return (
    with catalogue as materialized (
      select c.item, c.work_key, c.watchlisted,
        case when identity_active then media_catalogue.resolve_item_title_id(c.item) end as title_id,
        coalesce(
          stm.tmdb_id,
          case when identity_active then media_catalogue.verified_tmdb_id(
            media_catalogue.resolve_item_title_id(c.item), (c.item).type, (c.item).external_ids
          ) end,
          c.tmdb_id,
          cached.tmdb_id
        ) as tmdb_id,
        coalesce(stm.shelf_metadata, provider.shelf_metadata, cached.shelf_metadata, '{}'::jsonb) as metadata,
        coalesce(
          stm.include_override, cached.include_override, provider.include_override,
          coalesce(stm.christmas_match, false) or coalesce(cached.christmas_match, false)
            or coalesce(provider.christmas_match, false)
            or coalesce(
              case when catalogue_active then media_catalogue.resolve_descriptive_details(c.item)->>'title' end,
              (c.item).title
            ) ~* '\m(christmas|santa claus|noël)\M'
        ) as christmas_match,
        case when catalogue_active
          then media_catalogue.resolve_descriptive_details(c.item)
          else media_catalogue.item_descriptive_json(c.item) end as eff_details,
        media_catalogue.resolve_effective_star_rating(c.item, identity_active) as eff_rating
      from public.seasonal_catalogue_candidates(target_club_id) c
      left join public.seasonal_media_metadata cached on cached.work_key = c.work_key
      left join public.seasonal_media_metadata provider
        on provider.work_key = (c.item).type::text || ':tmdb:' || coalesce(c.tmdb_id, cached.tmdb_id)
      left join media_catalogue.seasonal_title_metadata stm
        on identity_active and stm.title_id = media_catalogue.resolve_item_title_id(c.item)
    ), keyed as (
      select *,
        coalesce((item).type::text || ':tmdb:' || tmdb_id, work_key) as canonical_key
      from catalogue
    ), overrides as (
      select o.work_key, jsonb_object_agg(o.shelf_id, o.included) as matches
      from public.home_shelf_overrides o
      where exists (select 1 from keyed k where o.work_key in (k.canonical_key, k.work_key))
      group by o.work_key
    ), title_overrides as (
      select hsto.title_id, jsonb_object_agg(hsto.shelf_id, hsto.included) as matches
      from media_catalogue.home_shelf_title_overrides hsto
      where identity_active and exists (select 1 from keyed k where k.title_id = hsto.title_id)
      group by hsto.title_id
    )
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', (item).id,
      'workKey', canonical_key,
      'watchlisted', watchlisted,
      'metadata', metadata,
      'christmasMatch', christmas_match,
      'overrides', coalesce(alias.matches, '{}'::jsonb) || coalesce(canonical.matches, '{}'::jsonb) || coalesce(tov.matches, '{}'::jsonb),
      'card', jsonb_build_object(
        'collection_id', (item).collection_id,
        'library_id', (item).library_id,
        'title', coalesce(eff_details->>'title', (item).title),
        'type', (item).type,
        'year', case when jsonb_typeof(eff_details->'year') = 'number' then (eff_details->>'year')::smallint end,
        'owned', (item).owned,
        'poster_url', eff_details->>'poster_url',
        'format', (item).format,
        'platforms', (item).platforms,
        'genres', coalesce(eff_details->'genres', '[]'::jsonb),
        'star_rating', eff_rating,
        'external_ids', jsonb_strip_nulls(jsonb_build_object('tmdb', tmdb_id))
      ) || case when identity_active and k.title_id is not null and media_catalogue.is_verified_title(k.title_id)
        then jsonb_build_object('canonical_title_id', k.title_id) else '{}'::jsonb end
    ) || case when identity_active and k.title_id is not null and media_catalogue.is_verified_title(k.title_id)
      then jsonb_build_object('canonicalTitleId', k.title_id) else '{}'::jsonb end), '[]'::jsonb)
    from keyed k
    left join overrides alias on alias.work_key = k.work_key
    left join overrides canonical on canonical.work_key = k.canonical_key
    left join title_overrides tov on tov.title_id = k.title_id
  );
end;
$$;

-- Service-role-only mirror from seasonal Edge Functions into seasonal_title_metadata.
create or replace function public.sync_seasonal_title_metadata(
  target_work_key text,
  target_tmdb_id text,
  is_christmas boolean,
  metadata jsonb default null,
  checked_ts timestamptz default statement_timestamp()
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  resolved_kind public.media_type;
  resolved_title uuid;
begin
  if target_tmdb_id is null or btrim(target_tmdb_id) = '' then
    return;
  end if;
  if target_work_key like 'film:%' then
    resolved_kind := 'film';
  elsif target_work_key like 'television:%' then
    resolved_kind := 'television';
  else
    return;
  end if;

  select ti.title_id into resolved_title
  from media_catalogue.title_identities ti
  join media_catalogue.media_titles mt on mt.id = ti.title_id and mt.provisional_item_id is null
  where ti.media_type = resolved_kind and ti.provider = 'tmdb' and ti.work_id = btrim(target_tmdb_id)
  limit 1;

  if resolved_title is null then
    return;
  end if;

  insert into media_catalogue.seasonal_title_metadata (
    title_id, tmdb_id, christmas_match, checked_at, shelf_metadata, shelf_checked_at
  ) values (
    resolved_title, btrim(target_tmdb_id), coalesce(is_christmas, false), checked_ts,
    metadata, case when metadata is not null then checked_ts else null end
  )
  on conflict (title_id) do update set
    tmdb_id = coalesce(excluded.tmdb_id, media_catalogue.seasonal_title_metadata.tmdb_id),
    christmas_match = excluded.christmas_match,
    checked_at = excluded.checked_at,
    shelf_metadata = coalesce(excluded.shelf_metadata, media_catalogue.seasonal_title_metadata.shelf_metadata),
    shelf_checked_at = coalesce(excluded.shelf_checked_at, media_catalogue.seasonal_title_metadata.shelf_checked_at);
end;
$$;

-- Admin-only canonical editorial override (dual-writes legacy home_shelf_overrides when verified TMDB exists).
create or replace function public.set_home_shelf_title_override(
  target_title_id uuid,
  target_shelf_id text,
  is_included boolean,
  override_reason text,
  identity_preview boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  canonical media_catalogue.media_titles%rowtype;
  tmdb_key text;
begin
  if not public.can_manage_home_features() then
    raise insufficient_privilege using message = 'An active administrator account is required.';
  end if;
  if not public.feature_available('canonical_identity', identity_preview) then
    raise insufficient_privilege using message = 'Canonical identity is not enabled.';
  end if;
  if target_shelf_id is null or target_shelf_id !~ '^(seasonal|spotlight)-[a-z0-9-]+$' then
    raise invalid_parameter_value using message = 'Choose a valid seasonal or spotlight shelf ID.';
  end if;
  if override_reason is null or btrim(override_reason) = '' then
    raise invalid_parameter_value using message = 'Provide a brief reason for this shelf override.';
  end if;

  select * into canonical from media_catalogue.media_titles
  where id = target_title_id and provisional_item_id is null;
  if not found then
    raise invalid_parameter_value using message = 'Only verified canonical titles support global shelf overrides.';
  end if;

  insert into media_catalogue.home_shelf_title_overrides (title_id, shelf_id, included, reason, updated_at)
  values (canonical.id, target_shelf_id, coalesce(is_included, false), btrim(override_reason), statement_timestamp())
  on conflict (title_id, shelf_id) do update set
    included = excluded.included,
    reason = excluded.reason,
    updated_at = statement_timestamp();

  select canonical.media_type::text || ':tmdb:' || ti.work_id into tmdb_key
  from media_catalogue.title_identities ti
  where ti.title_id = canonical.id and ti.provider = 'tmdb'
  limit 1;

  if tmdb_key is not null then
    insert into public.home_shelf_overrides (work_key, shelf_id, included, reason)
    values (tmdb_key, target_shelf_id, coalesce(is_included, false), btrim(override_reason))
    on conflict (work_key, shelf_id) do update set
      included = excluded.included,
      reason = excluded.reason;
  end if;

  return jsonb_build_object(
    'title_id', canonical.id,
    'shelf_id', target_shelf_id,
    'included', coalesce(is_included, false),
    'reason', btrim(override_reason),
    'legacy_work_key', tmdb_key
  );
end;
$$;

-- 11. Media Activity RPCs with canonical cross-copy history lookup.
drop function if exists public.get_media_activity(uuid, boolean);
create function public.get_media_activity(
  target_media_item_id uuid,
  device_preview boolean default false,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  item public.media_items := public.owned_media_for_activity(target_media_item_id, device_preview);
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
  item_title_id uuid;
begin
  item_title_id := case when identity_active then media_catalogue.resolve_item_title_id(item) end;
  return (
    with shelves as materialized (
      select * from public.media_activity_shelf_options(item)
    ), work as (
      select public.media_reaction_work_key(item.type::text, item.title, item.year) as key,
        public.media_social_provider_ids(item.type::text, item.external_ids) as providers,
        lower(nullif(btrim(coalesce(nullif(btrim(item.director), ''), item.creator)), '')) as creator
    ), events as (
      select e.id, e.activity_type, e.occurred_on, e.recorded_at,
        coalesce(e.occurred_on, (e.recorded_at at time zone 'Australia/Sydney')::date) as sort_day
      from public.media_activity_events e
      cross join work
      left join media_catalogue.activity_event_titles aet on aet.event_id = e.id
      cross join lateral (
        select bool_or(a.value = b.value) as same, bool_or(a.value <> b.value) as conflict,
          bool_or(a.key = 'open_library_work' and a.value = b.value) as same_book
        from jsonb_each_text(work.providers) a
        join jsonb_each_text(e.work_snapshot->'providers') b using (key)
      ) ids
      cross join lateral (
        select lower(nullif(btrim(coalesce(nullif(btrim(e.work_snapshot->>'director'), ''),
          e.work_snapshot->>'creator')), '')) as creator
      ) historical
      where e.actor_id = auth.uid()
        and e.collection_id = item.collection_id
        and e.request_id is not null
        and e.media_type = item.type::text
        and (
          e.media_item_id = item.id
          or (identity_active and item_title_id is not null and aet.title_id = item_title_id)
          or (
            not (identity_active and item_title_id is not null and aet.title_id is not null and aet.title_id <> item_title_id)
            and (
              ids.same_book
              or (not coalesce(ids.conflict, false) and (ids.same or (
                e.work_key = work.key and (work.creator is null or historical.creator is null or work.creator = historical.creator)
              )))
            )
          )
        )
    )
    select jsonb_build_object(
      'recording_starts_at', public.media_activity_starts_at(),
      'recording_active', statement_timestamp() >= public.media_activity_starts_at(),
      'logged_on', item.logged_on,
      'destination', public.preferred_media_activity_destination(item),
      'events', (select coalesce(jsonb_agg(to_jsonb(e) - 'sort_day' order by sort_day desc, recorded_at desc, id), '[]'::jsonb) from events e),
      'watchlists', (select coalesce(jsonb_agg(to_jsonb(s) order by name, id), '[]'::jsonb) from shelves s where kind = 'watchlist'),
      'related_shelves', (select coalesce(jsonb_agg(to_jsonb(s) order by name, year, id), '[]'::jsonb) from shelves s where kind <> 'watchlist')
    )
  );
end;
$$;

drop function if exists public.log_media_item(uuid, text, date, uuid, uuid, uuid, boolean, boolean);
create function public.log_media_item(
  target_media_item_id uuid, activity_type text, occurred_on date, request_id uuid,
  remove_from_shelf_id uuid default null, add_to_shelf_id uuid default null,
  device_preview boolean default false, placement_preview boolean default false,
  identity_preview boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := statement_timestamp();
  item public.media_items := public.owned_media_for_activity(target_media_item_id, device_preview);
  item_category public.library_type;
  prior public.media_activity_events%rowtype;
  request_options jsonb := jsonb_build_object(
    'removed_from_shelf_id', remove_from_shelf_id, 'added_to_shelf_id', add_to_shelf_id
  );
  result_details jsonb;
  origin public.shelves%rowtype;
  destination public.shelves%rowtype;
  affected_libraries uuid[];
begin
  if stamp < public.media_activity_starts_at() then
    raise check_violation using message = 'Activity recording begins on 1 January 2027 (Sydney time).';
  end if;
  if request_id is null then
    raise invalid_parameter_value using message = 'An activity request ID is required.';
  end if;
  if occurred_on is not null and occurred_on not between date '0001-01-01' and (stamp at time zone 'Australia/Sydney')::date then
    raise invalid_parameter_value using message = 'Choose today or an earlier date.';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('media_activity:' || auth.uid()::text || ':' || request_id::text, 0));
  select e.* into prior from public.media_activity_events e
  where e.actor_id = auth.uid() and e.request_id = log_media_item.request_id;
  if found then
    if (prior.media_item_id, prior.activity_type, prior.occurred_on, prior.new_value - 'result')
      is distinct from (item.id, activity_type, occurred_on, request_options) then
      raise invalid_parameter_value using message = 'That request was already used for another activity.';
    end if;
    return public.get_media_activity(item.id, device_preview, identity_preview) || (prior.new_value -> 'result');
  end if;

  perform m.id from public.media_items m where m.id = item.id and m.deleted_at is null for update;
  if not found then raise insufficient_privilege using message = 'An active item in your collection is required.'; end if;
  item := public.owned_media_for_activity(target_media_item_id, device_preview);
  item_category := (case when item.type in ('film','television') then 'screen' else item.type::text end)::public.library_type;
  if not coalesce(case item_category
    when 'screen' then activity_type in ('watched', 'rewatched')
    when 'book' then activity_type in ('reading_started', 'reading_finished', 'reread')
    when 'game' then activity_type in ('playing_started', 'played', 'completed', 'replayed')
    else false end, false)
  then
    raise invalid_parameter_value using message = 'Choose an activity that applies to this title.';
  end if;

  perform s.id from public.shelves s
  where s.collection_id = item.collection_id and s.deleted_at is null and (
    s.id in (remove_from_shelf_id, add_to_shelf_id) or (
      occurred_on is not null and s.is_dated and s.date_order in ('recent', 'earliest')
      and exists (
        select 1 from public.shelf_media_items sm where sm.shelf_id = s.id and sm.media_item_id = item.id
      )
    )
  )
  order by s.id for update;

  if add_to_shelf_id is not null then
    select s.* into destination from public.shelves s
    join public.eligible_media_activity_destinations() eligible on eligible.id = s.id
    where s.id = add_to_shelf_id and eligible.category = item_category;
    if not found then
      raise invalid_parameter_value using message = 'Choose an active compatible destination shelf in your collection.';
    end if;
  end if;

  if remove_from_shelf_id is not null and remove_from_shelf_id is distinct from add_to_shelf_id then
    select s.* into origin from public.shelves s
    join public.eligible_media_activity_destinations() eligible on eligible.id = s.id
    join public.shelf_media_items sm on sm.shelf_id = s.id and sm.media_item_id = item.id
    where s.id = remove_from_shelf_id and eligible.category = item_category
    for update of sm;
    if not found then
      raise invalid_parameter_value using message = 'Choose a shelf in your collection that still contains this title.';
    end if;
  end if;

  select array_agg(distinct library_id order by library_id) into affected_libraries from (
    select item.library_id as library_id
    union all select destination.library_id where destination.id is not null
    union all select origin.library_id where origin.id is not null
    union all
    select s.library_id from public.shelf_media_items sm
    join public.shelves s on s.id = sm.shelf_id and s.deleted_at is null
    join public.libraries l on l.id = s.library_id and l.deleted_at is null
    where sm.media_item_id = item.id and occurred_on is not null
  ) affected;

  if occurred_on is not null and occurred_on is distinct from item.logged_on then
    update public.media_items m set logged_on = occurred_on where m.id = item.id returning * into item;
  end if;
  if destination.id is not null then
    perform public.insert_media_shelf_memberships(item.id, array[destination.id], placement_preview);
  end if;
  if origin.id is not null then
    delete from public.shelf_media_items sm where sm.shelf_id = origin.id and sm.media_item_id = item.id;
    if public.activity_is_watchlist(origin) then
      update public.watchlist_requests wr set status = 'accepted', final_response = 'removed_from_watchlist',
        resolved_at = stamp
      where wr.target_user_id = auth.uid() and wr.media_item_id = item.id and wr.status = 'pending'
        and wr.request_type = 'move_watched_item' and wr.source_shelf_id = origin.id;
    end if;
  end if;

  if occurred_on is not null then
    perform public.reconcile_dated_shelf_positions(s.id)
    from public.shelves s
    join public.shelf_media_items sm on sm.shelf_id = s.id and sm.media_item_id = item.id
    where s.is_dated and s.deleted_at is null and s.date_order in ('recent', 'earliest')
      and s.id is distinct from destination.id
    order by s.id;
  end if;

  result_details := jsonb_build_object(
    'destination_library_id', destination.library_id,
    'affected_library_ids', affected_libraries
  );
  perform public.append_media_activity(activity_type, stamp, item, null, destination.id, destination.library_id,
    null, request_options || jsonb_build_object('result', result_details), occurred_on, request_id);
  return public.get_media_activity(item.id, device_preview, identity_preview) || result_details;
end;
$$;

drop function if exists public.record_media_activity(uuid, text, date, uuid, uuid, uuid, boolean);
create function public.record_media_activity(
  target_media_item_id uuid, activity_type text, occurred_on date, request_id uuid,
  remove_from_watchlist_id uuid default null, add_to_shelf_id uuid default null,
  device_preview boolean default false, identity_preview boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := statement_timestamp();
  eligible_days date := (stamp at time zone 'Australia/Sydney')::date;
  item public.media_items := public.owned_media_for_activity(target_media_item_id, device_preview);
  retry public.media_activity_events%rowtype;
  options jsonb := jsonb_build_object('removed_from_watchlist_id', remove_from_watchlist_id, 'added_to_shelf_id', add_to_shelf_id);
  allowed_destinations text[];
begin
  if stamp < public.media_activity_starts_at() then
    raise check_violation using message = 'Activity recording begins on 1 January 2027 (Sydney time).';
  end if;
  if request_id is null or occurred_on is null or occurred_on not between date '0001-01-01' and eligible_days then
    raise invalid_parameter_value using message = 'Choose today or an earlier date.';
  end if;
  allowed_destinations := case
    when item.type::text in ('film', 'television') and activity_type in ('watched', 'rewatched')
      then array['watched', 'watched_history', 'previous']
    when item.type::text = 'book' and activity_type in ('reading_started') then array['current']
    when item.type::text = 'book' and activity_type in ('reading_finished', 'reread') then array['read']
    when item.type::text = 'game' and activity_type in ('playing_started') then array['current']
    when item.type::text = 'game' and activity_type in ('played', 'completed', 'replayed') then array['played']
  end;
  if allowed_destinations is null then
    raise invalid_parameter_value using message = 'Choose an activity that applies to this title.';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('media_activity:' || auth.uid()::text || ':' || request_id::text, 0));
  select e.* into retry from public.media_activity_events e
  where e.actor_id = auth.uid() and e.request_id = record_media_activity.request_id;
  if found then
    if (retry.media_item_id, retry.activity_type, retry.occurred_on, retry.new_value)
      is distinct from (item.id, activity_type, occurred_on, options) then
      raise invalid_parameter_value using message = 'That request was already used for another activity.';
    end if;
    return public.get_media_activity(item.id, device_preview, identity_preview);
  end if;
  perform m.id from public.media_items m where m.id = item.id and m.deleted_at is null for update;
  if not found then raise insufficient_privilege using message = 'An active item in your collection is required.'; end if;
  item := public.owned_media_for_activity(target_media_item_id, device_preview);
  perform s.id from public.shelves s where s.id in (remove_from_watchlist_id, add_to_shelf_id) order by s.id for update;
  if remove_from_watchlist_id is not null and (
    activity_type not in ('watched', 'rewatched') or not exists (
      select 1 from public.media_activity_shelf_options(item) s
      where s.id = remove_from_watchlist_id and s.kind = 'watchlist'
    )
  ) then raise invalid_parameter_value using message = 'Choose a Watchlist containing this title in your collection.'; end if;
  if add_to_shelf_id is not null and (
    add_to_shelf_id = remove_from_watchlist_id or not exists (
      select 1 from public.media_activity_shelf_options(item) s
      where s.id = add_to_shelf_id and s.kind = any(allowed_destinations)
        and (s.year = 0 or s.year = extract(year from occurred_on))
    )
  ) then raise invalid_parameter_value using message = 'Choose a recognised shelf that applies to this activity and date.'; end if;

  perform public.append_media_activity(activity_type, stamp, item, null, null, null, null, options, occurred_on, request_id);
  if add_to_shelf_id is not null then
    perform public.insert_media_shelf_memberships(item.id, array[add_to_shelf_id], false);
  end if;
  if remove_from_watchlist_id is not null then
    delete from public.shelf_media_items sm where sm.shelf_id = remove_from_watchlist_id and sm.media_item_id = item.id;
    update public.watchlist_requests wr set status = 'accepted', final_response = 'removed_from_watchlist',
      resolved_at = stamp
    where wr.target_user_id = auth.uid() and wr.media_item_id = item.id and wr.status = 'pending'
      and wr.request_type = 'move_watched_item' and wr.source_shelf_id = remove_from_watchlist_id;
  end if;
  return public.get_media_activity(item.id, device_preview, identity_preview);
end;
$$;

-- 12. Backups: fix post-custom-libraries shelf matching (no more 42P10), restore
-- libraries/logged_on/external_ids, validate canonical_title_id, sync canonical ratings.
drop function if exists public.import_collection_backup(uuid, jsonb);
create function public.import_collection_backup(
  target_collection_id uuid,
  backup jsonb,
  identity_preview boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  lib_entry jsonb;
  lib_key text;
  lib_type public.library_type;
  lib_map jsonb := '{}'::jsonb;
  restored_lib_id uuid;
  library_count integer := 0;
  shelf_entry jsonb;
  shelf_key text;
  shelf_section public.media_section;
  shelf_lib_id uuid;
  shelf_name text;
  restored_shelf_id uuid;
  shelf_map jsonb := '{}'::jsonb;
  entry jsonb;
  item_key text;
  item_type public.media_type;
  item_lib_id uuid;
  backup_database_id uuid;
  restored_media_id uuid;
  restored_item public.media_items%rowtype;
  req_title_id uuid;
  valid_title_id uuid;
  membership_key text;
  membership_position numeric(12, 6);
  shelf_count integer := 0;
  media_count integer := 0;
  membership_count integer := 0;
  catalogue_active boolean := public.feature_available('canonical_titles', identity_preview);
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
  rating_groups jsonb := '{}'::jsonb;
  rating_key text;
  entry_rating numeric;
  seen_rating jsonb;
  mapped_res jsonb;
begin
  begin
    if backup->>'format' is distinct from 'media-room/v1'
      or jsonb_typeof(backup->'shelves') is distinct from 'array'
      or jsonb_typeof(backup->'media') is distinct from 'array'
    then raise exception 'Invalid Media Room backup'; end if;

    if jsonb_array_length(backup->'shelves') > 500
      or jsonb_array_length(backup->'media') > 10000
    then raise exception 'Backup exceeds the safe import limit'; end if;

    if not exists (
      select 1 from public.collections c
      join public.profiles p on p.id = c.owner_id
      where c.id = target_collection_id
        and c.owner_id = auth.uid()
        and p.approved_at is not null
        and p.rejected_at is null
        and p.deactivated_at is null
    ) then raise exception 'Only the active collection owner can import a backup'; end if;

    if jsonb_typeof(backup#>'{collection,descriptions}') = 'object' then
      update public.collections
      set description = coalesce(backup#>>'{collection,descriptions,screen}', description),
          book_description = coalesce(backup#>>'{collection,descriptions,book}', book_description),
          game_description = coalesce(backup#>>'{collection,descriptions,game}', game_description)
      where id = target_collection_id;
    end if;

    -- Restore optional custom/default libraries cleanly.
    if jsonb_typeof(backup->'libraries') = 'array' then
      for lib_entry in select value from jsonb_array_elements(backup->'libraries')
      loop
        lib_key := trim(coalesce(lib_entry->>'id', lib_entry->>'library_id', ''));
        if lib_key = '' or trim(coalesce(lib_entry->>'name', '')) = '' then continue; end if;
        begin lib_type := (lib_entry->>'type')::public.library_type;
        exception when others then continue; end;

        select l.id into restored_lib_id
        from public.libraries l
        where l.collection_id = target_collection_id
          and l.deleted_at is null
          and (
            (lib_key ~* '^[0-9a-f-]{36}$' and l.id = lib_key::uuid)
            or (coalesce((lib_entry->>'protected')::boolean, false) and l.is_protected and l.type = lib_type)
            or lower(trim(l.name)) = lower(trim(lib_entry->>'name'))
          )
        order by (lib_key ~* '^[0-9a-f-]{36}$' and l.id = lib_key::uuid) desc, l.is_protected desc, l.id
        limit 1;

        if restored_lib_id is null then
          insert into public.libraries (
            collection_id, name, type, position, is_protected,
            item_term_singular, item_term_plural, creator_term
          ) values (
            target_collection_id,
            trim(lib_entry->>'name'),
            lib_type,
            coalesce((lib_entry->>'position')::numeric, 1000),
            false,
            coalesce(nullif(trim(lib_entry->>'singular'), ''), case lib_type when 'book' then 'Book' when 'game' then 'Game' when 'other' then 'Item' else 'Title' end),
            coalesce(nullif(trim(lib_entry->>'plural'), ''), case lib_type when 'book' then 'Books' when 'game' then 'Games' when 'other' then 'Items' else 'Titles' end),
            coalesce(nullif(trim(lib_entry->>'creator'), ''), case lib_type when 'book' then 'Author' when 'game' then 'Studio' else 'Creator' end)
          )
          returning id into restored_lib_id;
          library_count := library_count + 1;
        end if;
        lib_map := lib_map || jsonb_build_object(lib_key, restored_lib_id::text);
      end loop;
    end if;

    -- Restore shelves matching (library_id, lower(trim(name))) to avoid obsolete constraint 42P10.
    for shelf_entry in select value from jsonb_array_elements(backup->'shelves')
    loop
      shelf_key := trim(shelf_entry->>'shelf_id');
      shelf_name := trim(coalesce(shelf_entry->>'name', ''));
      if shelf_key is null or shelf_key = '' or shelf_name = '' then
        raise exception 'Backup contains an invalid shelf';
      end if;
      begin shelf_section := (shelf_entry->>'section')::public.media_section;
      exception when others then raise exception 'Backup contains an invalid shelf section'; end;

      shelf_lib_id := null;
      if nullif(trim(coalesce(shelf_entry->>'library_id', '')), '') is not null then
        shelf_lib_id := nullif(lib_map->>trim(shelf_entry->>'library_id'), '')::uuid;
        if shelf_lib_id is null and trim(shelf_entry->>'library_id') ~* '^[0-9a-f-]{36}$' then
          select l.id into shelf_lib_id from public.libraries l
          where l.id = trim(shelf_entry->>'library_id')::uuid
            and l.collection_id = target_collection_id and l.deleted_at is null;
        end if;
      end if;
      if shelf_lib_id is null then
        select l.id into shelf_lib_id from public.libraries l
        where l.collection_id = target_collection_id and l.deleted_at is null
          and l.type = shelf_section::text::public.library_type
        order by l.is_protected desc, l.position, l.id
        limit 1;
      end if;

      select s.id into restored_shelf_id
      from public.shelves s
      where s.collection_id = target_collection_id
        and s.library_id = shelf_lib_id
        and lower(trim(s.name)) = lower(shelf_name)
        and (s.deleted_at is null or (shelf_entry->>'deleted_at') is not null)
      order by (s.deleted_at is null) desc, s.is_required desc, s.id
      limit 1;

      if restored_shelf_id is not null then
        update public.shelves as current_shelf set
          name = shelf_name,
          subtitle = case when shelf_entry ? 'subtitle' then nullif(trim(shelf_entry->>'subtitle'), '') else current_shelf.subtitle end,
          position = coalesce((shelf_entry->>'position')::numeric, current_shelf.position),
          deleted_at = case when current_shelf.is_required or coalesce((shelf_entry->>'required')::boolean, false) then null else (shelf_entry->>'deleted_at')::timestamptz end,
          is_required = current_shelf.is_required or coalesce((shelf_entry->>'required')::boolean, false),
          is_numbered = case when shelf_entry ? 'numbered' then coalesce((shelf_entry->>'numbered')::boolean, false) else current_shelf.is_numbered end,
          is_dated = case when shelf_entry ? 'datedItems' then coalesce((shelf_entry->>'datedItems')::boolean, false) else current_shelf.is_dated end,
          date_order = case when shelf_entry ? 'dateOrder' and (shelf_entry->>'dateOrder') in ('manual', 'recent', 'earliest') then shelf_entry->>'dateOrder' else current_shelf.date_order end,
          is_queue_list = case when shelf_entry ? 'queueList' then coalesce((shelf_entry->>'queueList')::boolean, false) else current_shelf.is_queue_list end,
          show_in_main_watchlist = case when shelf_entry ? 'showInMainWatchlist' then (shelf_section = 'screen' and coalesce((shelf_entry->>'showInMainWatchlist')::boolean, false)) else current_shelf.show_in_main_watchlist end,
          main_watchlist_position = case when shelf_entry ? 'mainWatchlistPosition' then (shelf_entry->>'mainWatchlistPosition')::numeric else current_shelf.main_watchlist_position end
        where current_shelf.id = restored_shelf_id;
      else
        insert into public.shelves as current_shelf (
          collection_id, library_id, section, name, subtitle, position, deleted_at,
          is_required, is_numbered, is_dated, date_order, is_queue_list,
          show_in_main_watchlist, main_watchlist_position
        ) values (
          target_collection_id,
          shelf_lib_id,
          shelf_section,
          shelf_name,
          nullif(trim(coalesce(shelf_entry->>'subtitle', '')), ''),
          coalesce((shelf_entry->>'position')::numeric, 1000),
          case when coalesce((shelf_entry->>'required')::boolean, false) then null else (shelf_entry->>'deleted_at')::timestamptz end,
          coalesce((shelf_entry->>'required')::boolean, false),
          coalesce((shelf_entry->>'numbered')::boolean, false),
          coalesce((shelf_entry->>'datedItems')::boolean, false),
          case when (shelf_entry->>'dateOrder') in ('manual', 'recent', 'earliest') then shelf_entry->>'dateOrder' else 'manual' end,
          coalesce((shelf_entry->>'queueList')::boolean, false),
          shelf_section = 'screen' and coalesce((shelf_entry->>'showInMainWatchlist')::boolean, false),
          (shelf_entry->>'mainWatchlistPosition')::numeric
        )
        returning id into restored_shelf_id;
      end if;

      shelf_map := shelf_map || jsonb_build_object(shelf_key, restored_shelf_id::text);
      shelf_count := shelf_count + 1;
    end loop;

    for entry in select value from jsonb_array_elements(backup->'media')
    loop
      item_key := trim(coalesce(entry->>'item_id', entry->>'database_id'));
      if item_key is null or item_key = '' or trim(coalesce(entry->>'title', '')) = '' then
        raise exception 'Backup contains an invalid media item';
      end if;
      begin item_type := (entry->>'type')::public.media_type;
      exception when others then raise exception 'Backup contains an invalid media type'; end;

      item_lib_id := null;
      if nullif(trim(coalesce(entry->>'library_id', '')), '') is not null then
        item_lib_id := nullif(lib_map->>trim(entry->>'library_id'), '')::uuid;
        if item_lib_id is null and trim(entry->>'library_id') ~* '^[0-9a-f-]{36}$' then
          select l.id into item_lib_id from public.libraries l
          where l.id = trim(entry->>'library_id')::uuid
            and l.collection_id = target_collection_id and l.deleted_at is null;
        end if;
      end if;
      if item_lib_id is null then
        select l.id into item_lib_id from public.libraries l
        where l.collection_id = target_collection_id and l.deleted_at is null
          and l.type = (case when item_type in ('film', 'television') then 'screen' else item_type::text end)::public.library_type
        order by l.is_protected desc, l.position, l.id
        limit 1;
      end if;

      backup_database_id := null;
      begin backup_database_id := nullif(entry->>'database_id', '')::uuid;
      exception when others then backup_database_id := null; end;

      if backup_database_id is not null then
        update public.media_items
        set legacy_id = coalesce(legacy_id, item_key)
        where id = backup_database_id and collection_id = target_collection_id;
      end if;

      insert into public.media_items as current_media (
        collection_id, library_id, legacy_id, type, title, year, status, priority, notes,
        poster_url, creator, director, description, format, platforms, genres,
        rating, star_rating, owned, runtime, external_ids, logged_on, deleted_at
      ) values (
        target_collection_id,
        item_lib_id,
        item_key,
        item_type,
        trim(entry->>'title'),
        (entry->>'year')::smallint,
        entry->>'status',
        entry->>'priority',
        entry->>'notes',
        entry->>'poster_url',
        entry->>'creator',
        entry->>'director',
        entry->>'description',
        entry->>'format',
        case when jsonb_typeof(entry->'platforms') = 'array' then array(select jsonb_array_elements_text(entry->'platforms')) else '{}'::text[] end,
        case when jsonb_typeof(entry->'genres') = 'array' then array(select jsonb_array_elements_text(entry->'genres')) else '{}'::text[] end,
        (entry->>'rating')::numeric,
        (entry->>'star_rating')::numeric,
        coalesce((entry->>'owned')::boolean, false),
        (entry->>'runtime')::integer,
        case when jsonb_typeof(entry->'external_ids') = 'object' then entry->'external_ids' else '{}'::jsonb end,
        nullif(entry->>'logged_on', '')::date,
        (entry->>'deleted_at')::timestamptz
      )
      on conflict (collection_id, legacy_id) do update set
        library_id = coalesce(excluded.library_id, current_media.library_id),
        type = excluded.type,
        title = excluded.title,
        year = excluded.year,
        status = excluded.status,
        priority = excluded.priority,
        notes = excluded.notes,
        poster_url = excluded.poster_url,
        creator = excluded.creator,
        director = excluded.director,
        description = excluded.description,
        format = excluded.format,
        platforms = excluded.platforms,
        genres = excluded.genres,
        rating = excluded.rating,
        star_rating = case when entry ? 'star_rating' then excluded.star_rating else current_media.star_rating end,
        owned = case when entry ? 'owned' then excluded.owned else current_media.owned end,
        runtime = excluded.runtime,
        external_ids = case when jsonb_typeof(entry->'external_ids') = 'object' then excluded.external_ids else current_media.external_ids end,
        logged_on = case when entry ? 'logged_on' then excluded.logged_on else current_media.logged_on end,
        deleted_at = excluded.deleted_at
      returning * into restored_item;
      restored_media_id := restored_item.id;

      -- Only accept canonical_title_id when it is a verified title matching item_type.
      req_title_id := null;
      valid_title_id := null;
      begin req_title_id := nullif(entry->>'canonical_title_id', '')::uuid;
      exception when others then req_title_id := null; end;
      if req_title_id is not null then
        select mt.id into valid_title_id
        from media_catalogue.media_titles mt
        where mt.id = req_title_id and mt.media_type = item_type and mt.provisional_item_id is null;
      end if;

      if catalogue_active and not exists (select 1 from media_catalogue.item_map where item_id = restored_media_id) then
        mapped_res := media_catalogue.ensure_item_mapped(
          restored_item, valid_title_id, false, 'keep_existing', auth.uid(), 'import_create'
        );
        valid_title_id := (mapped_res->>'title_id')::uuid;
      elsif valid_title_id is null then
        valid_title_id := media_catalogue.resolve_item_title_id(restored_item);
      end if;

      -- Track per-title star ratings inside this backup to detect disagreements cleanly.
      if identity_active and valid_title_id is not null and (entry ? 'star_rating') then
        rating_key := valid_title_id::text;
        entry_rating := (entry->>'star_rating')::numeric;
        seen_rating := rating_groups -> rating_key;
        if seen_rating is null then
          rating_groups := rating_groups || jsonb_build_object(rating_key, jsonb_build_object('value', to_jsonb(entry_rating), 'conflict', false, 'item_id', restored_media_id));
        elsif (seen_rating->>'conflict')::boolean is not true and (seen_rating->'value') is distinct from to_jsonb(entry_rating) then
          rating_groups := rating_groups || jsonb_build_object(rating_key, jsonb_build_object('value', null, 'conflict', true, 'item_id', restored_media_id));
        end if;
      end if;

      if jsonb_typeof(entry->'lists') = 'array' then
        for membership_key in select jsonb_array_elements_text(entry->'lists')
        loop
          restored_shelf_id := nullif(shelf_map->>membership_key, '')::uuid;
          if restored_shelf_id is null then continue; end if;
          membership_position := coalesce((entry->'list_positions'->>membership_key)::numeric, 1000);
          insert into public.shelf_media_items (shelf_id, media_item_id, position)
          values (restored_shelf_id, restored_media_id, membership_position)
          on conflict (shelf_id, media_item_id) do update set position = excluded.position;
          membership_count := membership_count + 1;
        end loop;
      end if;

      media_count := media_count + 1;
    end loop;

    -- Apply per-title backup rating reconciliation when canonical_identity is active.
    if identity_active and rating_groups <> '{}'::jsonb then
      for rating_key, seen_rating in select key, value from jsonb_each(rating_groups)
      loop
        if (seen_rating->>'conflict')::boolean then
          update media_catalogue.user_media_titles
          set star_rating = null, rating_status = 'conflict', managed_by_app = true, updated_at = statement_timestamp()
          where user_id = auth.uid() and title_id = rating_key::uuid;
          insert into media_catalogue.reconciliation_conflicts (item_id, kind, evidence)
          values ((seen_rating->>'item_id')::uuid, 'rating_disagreement', jsonb_build_object('source', 'backup_import'))
          on conflict (item_id, kind) do nothing;
        else
          select * into restored_item from public.media_items where id = (seen_rating->>'item_id')::uuid;
          perform media_catalogue.apply_canonical_star_rating(
            auth.uid(),
            rating_key::uuid,
            case when jsonb_typeof(seen_rating->'value') = 'number' then (seen_rating->>'value')::numeric else null end,
            restored_item,
            false
          );
        end if;
      end loop;
    end if;

    return jsonb_build_object(
      'ok', true,
      'libraries', library_count,
      'shelves', shelf_count,
      'media', media_count,
      'memberships', membership_count
    );
  exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm, 'code', sqlstate);
  end;
end;
$$;

-- 13. Strict privileges: keep media_catalogue completely private, grant minimal public RPCs.
revoke all on all tables in schema media_catalogue from public, anon, authenticated, service_role;
revoke all on all sequences in schema media_catalogue from public, anon, authenticated, service_role;
revoke all on all functions in schema media_catalogue from public, anon, authenticated, service_role;

revoke all on function public.inherit_matching_star_rating() from public, anon, authenticated;
revoke all on function public.sync_matching_star_ratings() from public, anon, authenticated;
revoke all on function public.capture_media_item_activity() from public, anon, authenticated;
revoke all on function public.capture_media_reaction_activity() from public, anon, authenticated;
revoke all on function public.append_media_activity(text, timestamptz, public.media_items, uuid, uuid, uuid, jsonb, jsonb, date, uuid) from public, anon, authenticated;
revoke all on function public.club_home_card(public.media_items) from public, anon, authenticated;
revoke all on function public.club_work_is_topmost(uuid, text, uuid, boolean) from public, anon, authenticated;

revoke all on function public.load_collection_library(uuid, uuid, boolean, boolean) from public;
grant execute on function public.load_collection_library(uuid, uuid, boolean, boolean) to anon, authenticated;

revoke all on function public.load_collection_section(uuid, public.media_section, boolean, boolean) from public;
grant execute on function public.load_collection_section(uuid, public.media_section, boolean, boolean) to anon, authenticated;

revoke all on function public.load_effective_media_items(uuid[], boolean, boolean) from public;
grant execute on function public.load_effective_media_items(uuid[], boolean, boolean) to anon, authenticated;

revoke all on function public.load_effective_media_details(uuid, boolean, boolean) from public;
grant execute on function public.load_effective_media_details(uuid, boolean, boolean) to anon, authenticated;

revoke all on function public.load_effective_section_details(uuid, public.media_section, uuid, boolean, boolean) from public;
grant execute on function public.load_effective_section_details(uuid, public.media_section, uuid, boolean, boolean) to anon, authenticated;

revoke all on function public.load_club_main_watchlist_context(uuid[], boolean, boolean) from public, anon;
grant execute on function public.load_club_main_watchlist_context(uuid[], boolean, boolean) to authenticated;

revoke all on function public.set_media_star_rating(uuid, numeric, boolean) from public, anon;
grant execute on function public.set_media_star_rating(uuid, numeric, boolean) to authenticated;

revoke all on function public.set_media_reaction(uuid, text, boolean, boolean) from public, anon;
grant execute on function public.set_media_reaction(uuid, text, boolean, boolean) to authenticated;

revoke all on function public.set_media_love_batch(jsonb, boolean) from public, anon;
grant execute on function public.set_media_love_batch(jsonb, boolean) to authenticated;

revoke all on function public.load_media_social(uuid, boolean) from public, anon;
grant execute on function public.load_media_social(uuid, boolean) to authenticated;

revoke all on function public.request_priority_stamp_removal(uuid, uuid, boolean) from public, anon;
grant execute on function public.request_priority_stamp_removal(uuid, uuid, boolean) to authenticated;

revoke all on function public.request_watched_item_move(uuid, uuid, uuid) from public, anon;
grant execute on function public.request_watched_item_move(uuid, uuid, uuid) to authenticated;

revoke all on function public.respond_watchlist_request(uuid, text, uuid, boolean) from public, anon;
grant execute on function public.respond_watchlist_request(uuid, text, uuid, boolean) to authenticated;

revoke all on function public.list_watchlist_requests(boolean) from public, anon;
grant execute on function public.list_watchlist_requests(boolean) to authenticated;

revoke all on function public.watchlist_request_actions(uuid, uuid, boolean) from public, anon;
grant execute on function public.watchlist_request_actions(uuid, uuid, boolean) to authenticated;

revoke all on function public.set_club_favourite(uuid, uuid, boolean, boolean) from public, anon;
grant execute on function public.set_club_favourite(uuid, uuid, boolean, boolean) to authenticated;

revoke all on function public.get_club_favourites(uuid, boolean, boolean) from public, anon;
grant execute on function public.get_club_favourites(uuid, boolean, boolean) to authenticated;

revoke all on function public.browse_club_favourite_choices(uuid, boolean, uuid, uuid, text, text, integer, boolean) from public, anon;
grant execute on function public.browse_club_favourite_choices(uuid, boolean, uuid, uuid, text, text, integer, boolean) to authenticated;

revoke all on function public.get_club_activity(uuid, boolean, date, timestamptz, uuid, boolean) from public, anon;
grant execute on function public.get_club_activity(uuid, boolean, date, timestamptz, uuid, boolean) to authenticated;

revoke all on function public.get_christmas_shelf(uuid, boolean, date, boolean) from public, anon;
grant execute on function public.get_christmas_shelf(uuid, boolean, date, boolean) to authenticated;

revoke all on function public.get_home_shelf_catalogue(uuid, boolean, boolean) from public, anon;
grant execute on function public.get_home_shelf_catalogue(uuid, boolean, boolean) to authenticated;

revoke all on function public.sync_seasonal_title_metadata(text, text, boolean, jsonb, timestamptz) from public, anon, authenticated;
grant execute on function public.sync_seasonal_title_metadata(text, text, boolean, jsonb, timestamptz) to service_role;

revoke all on function public.set_home_shelf_title_override(uuid, text, boolean, text, boolean) from public, anon;
grant execute on function public.set_home_shelf_title_override(uuid, text, boolean, text, boolean) to authenticated;

revoke all on function public.get_media_activity(uuid, boolean, boolean) from public, anon;
grant execute on function public.get_media_activity(uuid, boolean, boolean) to authenticated;

revoke all on function public.log_media_item(uuid, text, date, uuid, uuid, uuid, boolean, boolean, boolean) from public, anon;
grant execute on function public.log_media_item(uuid, text, date, uuid, uuid, uuid, boolean, boolean, boolean) to authenticated;

revoke all on function public.record_media_activity(uuid, text, date, uuid, uuid, uuid, boolean, boolean) from public, anon;
grant execute on function public.record_media_activity(uuid, text, date, uuid, uuid, uuid, boolean, boolean) to authenticated;

revoke all on function public.import_collection_backup(uuid, jsonb, boolean) from public, anon;
grant execute on function public.import_collection_backup(uuid, jsonb, boolean) to authenticated;

notify pgrst, 'reload schema';
commit;
