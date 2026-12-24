-- Phase 2 of #244 (#246). Application integration for canonical titles and
-- per-user media versions, gated behind the disabled `canonical_titles` flag.
-- Makes no changes to public.media_items columns, Wrapped tables, or Phase 3
-- identity consumers.
begin;

-- 1. Feature flag (disabled by default; active admins may preview per session).
insert into public.home_feature_flags(id)
values ('canonical_titles')
on conflict (id) do nothing;

-- 2. Additive private columns and audit tables inside media_catalogue.
alter table media_catalogue.user_media_titles
  add column if not exists managed_by_app boolean not null default false,
  add column if not exists updated_at timestamptz not null default statement_timestamp();

alter table media_catalogue.item_map
  add column if not exists entry_overrides jsonb not null default '{}'
    check (media_catalogue.valid_title_details(entry_overrides));

alter table media_catalogue.reconciliation_conflicts
  add column if not exists resolved_fields text[] not null default '{}',
  add column if not exists resolved_at timestamptz;

create table if not exists media_catalogue.version_history (
  id bigint generated always as identity primary key,
  user_id uuid not null,
  title_id uuid not null references media_catalogue.media_titles(id),
  actor_id uuid,
  action text not null check (action in (
    'owner_edit',
    'owner_reset_field',
    'owner_reset_version',
    'import_replace',
    'import_create',
    'enrichment_owner',
    'legacy_sync'
  )),
  source_item_id uuid,
  prior_overrides jsonb not null,
  next_overrides jsonb not null,
  prior_entry_snapshots jsonb not null default '[]',
  recorded_at timestamptz not null default statement_timestamp()
);

create index if not exists version_history_owner_title_idx
  on media_catalogue.version_history (user_id, title_id, recorded_at desc);

create table if not exists media_catalogue.title_revisions (
  id bigint generated always as identity primary key,
  title_id uuid not null references media_catalogue.media_titles(id),
  actor_id uuid,
  reason text not null check (btrim(reason) <> ''),
  prior_defaults jsonb not null,
  next_defaults jsonb not null,
  recorded_at timestamptz not null default statement_timestamp()
);

create index if not exists title_revisions_title_idx
  on media_catalogue.title_revisions (title_id, recorded_at desc);

create table if not exists media_catalogue.internal_sync_context (
  transaction_id xid8 not null,
  media_item_id uuid not null,
  primary key (transaction_id, media_item_id)
);

alter table media_catalogue.version_history enable row level security;
alter table media_catalogue.title_revisions enable row level security;
alter table media_catalogue.internal_sync_context enable row level security;

-- 3. Private SECURITY INVOKER helpers (media_catalogue stays inaccessible directly).
create or replace function media_catalogue.descriptive_field_names()
returns text[] language sql immutable set search_path = '' as $$
  select array['title', 'year', 'creator', 'director', 'description', 'poster_url', 'genres', 'runtime'];
$$;

create or replace function media_catalogue.item_descriptive_json(item public.media_items)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object(
    'title', item.title,
    'year', item.year,
    'creator', item.creator,
    'director', item.director,
    'description', item.description,
    'poster_url', item.poster_url,
    'genres', to_jsonb(coalesce(item.genres, array[]::text[])),
    'runtime', item.runtime
  );
$$;

create or replace function media_catalogue.unresolved_metadata_fields(target_item_id uuid)
returns text[] language sql stable set search_path = '' as $$
  select coalesce(array_agg(distinct f.field_name order by f.field_name), array[]::text[])
  from media_catalogue.reconciliation_conflicts rc
  cross join lateral jsonb_array_elements_text(
    case when jsonb_typeof(rc.evidence->'fields') = 'array' then rc.evidence->'fields' else '[]'::jsonb end
  ) as f(field_name)
  where rc.item_id = target_item_id
    and rc.kind = 'metadata_disagreement'
    and not (f.field_name = any(rc.resolved_fields));
$$;

create or replace function media_catalogue.resolve_descriptive_details(item public.media_items)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  legacy_json jsonb := media_catalogue.item_descriptive_json(item);
  mapped media_catalogue.item_map%rowtype;
  personal media_catalogue.user_media_titles%rowtype;
  canonical media_catalogue.media_titles%rowtype;
  unresolved text[];
  result jsonb := '{}'::jsonb;
  field_name text;
  field_value jsonb;
begin
  select * into mapped from media_catalogue.item_map where item_id = item.id;
  if not found then
    return legacy_json;
  end if;

  select * into personal from media_catalogue.user_media_titles
  where user_id = mapped.user_id and title_id = mapped.title_id;
  select * into canonical from media_catalogue.media_titles where id = mapped.title_id;
  unresolved := media_catalogue.unresolved_metadata_fields(item.id);

  foreach field_name in array media_catalogue.descriptive_field_names() loop
    if mapped.entry_overrides ? field_name then
      field_value := mapped.entry_overrides -> field_name;
    elsif field_name = any(unresolved) then
      field_value := coalesce(mapped.legacy_details -> field_name, legacy_json -> field_name);
    elsif personal.metadata_overrides ? field_name then
      field_value := personal.metadata_overrides -> field_name;
    elsif canonical.provisional_item_id is null and canonical.defaults ? field_name then
      field_value := canonical.defaults -> field_name;
    elsif canonical.provisional_item_id is not null then
      field_value := legacy_json -> field_name;
    elsif field_name = 'genres' then
      field_value := '[]'::jsonb;
    elsif field_name = 'title' then
      field_value := to_jsonb(item.title);
    else
      field_value := 'null'::jsonb;
    end if;

    if field_name = 'title' and (field_value is null or jsonb_typeof(field_value) <> 'string' or btrim(field_value #>> '{}') = '') then
      field_value := to_jsonb(item.title);
    elsif field_name = 'genres' and (field_value is null or jsonb_typeof(field_value) <> 'array') then
      field_value := '[]'::jsonb;
    elsif field_value is null then
      field_value := 'null'::jsonb;
    end if;

    result := result || jsonb_build_object(field_name, field_value);
  end loop;

  return result;
end;
$$;

create or replace function media_catalogue.effective_media_json(
  item public.media_items,
  apply_effective boolean,
  include_owner_meta boolean default false,
  sanitized boolean default false
)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  details jsonb;
  base jsonb;
  mapped_title_id uuid;
begin
  details := case when apply_effective
    then media_catalogue.resolve_descriptive_details(item)
    else media_catalogue.item_descriptive_json(item)
  end;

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
    'star_rating', item.star_rating,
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

  if apply_effective and include_owner_meta and not sanitized then
    select im.title_id into mapped_title_id
    from media_catalogue.item_map im
    where im.item_id = item.id;
    if mapped_title_id is not null then
      base := base || jsonb_build_object('canonical_title_id', mapped_title_id);
    end if;
  end if;

  return base;
end;
$$;

create or replace function media_catalogue.clean_external_ids(kind public.media_type, raw_ids jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  with hints as (
    select public.media_social_provider_ids(kind::text, coalesce(raw_ids, '{}'::jsonb)) as ids
  ), candidates as (
    select 'tmdb'::text as key, hints.ids->>'tmdb' as value from hints
      where kind in ('film', 'television') and hints.ids ? 'tmdb'
        and media_catalogue.valid_provider_key(kind, 'tmdb', hints.ids->>'tmdb')
    union all
    select 'imdb', hints.ids->>'imdb' from hints
      where kind in ('film', 'television') and hints.ids ? 'imdb'
        and media_catalogue.valid_provider_key(kind, 'imdb', hints.ids->>'imdb')
    union all
    select 'open_library_work', hints.ids->>'open_library_work' from hints
      where kind = 'book' and hints.ids ? 'open_library_work'
        and media_catalogue.valid_provider_key(kind, 'open_library_work', hints.ids->>'open_library_work')
  )
  select coalesce(jsonb_object_agg(key, value), '{}'::jsonb) from candidates;
$$;

create or replace function media_catalogue.resolve_verified_title_from_external_ids(
  kind public.media_type, raw_ids jsonb
)
returns uuid language plpgsql stable set search_path = '' as $$
declare
  cleaned jsonb := media_catalogue.clean_external_ids(kind, raw_ids);
  matched_ids uuid[];
begin
  if cleaned = '{}'::jsonb then
    return null;
  end if;

  select array_agg(distinct ti.title_id) into matched_ids
  from jsonb_each_text(cleaned) as c(provider, work_id)
  join media_catalogue.title_identities ti
    on ti.media_type = kind and ti.provider = c.provider and ti.work_id = c.work_id
  join media_catalogue.media_titles mt
    on mt.id = ti.title_id and mt.provisional_item_id is null;

  if coalesce(cardinality(matched_ids), 0) = 1 then
    return matched_ids[1];
  end if;
  return null;
end;
$$;

create or replace function media_catalogue.minimal_overrides_for_defaults(
  desired jsonb, canonical_defaults jsonb
)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  result jsonb := '{}'::jsonb;
  field_name text;
  desired_val jsonb;
  default_val jsonb;
begin
  foreach field_name in array media_catalogue.descriptive_field_names() loop
    desired_val := coalesce(desired -> field_name, case when field_name = 'genres' then '[]'::jsonb else 'null'::jsonb end);
    default_val := case
      when canonical_defaults ? field_name then canonical_defaults -> field_name
      when field_name = 'genres' then '[]'::jsonb
      else 'null'::jsonb
    end;
    if desired_val is distinct from default_val then
      result := result || jsonb_build_object(field_name, desired_val);
    end if;
  end loop;
  return result;
end;
$$;

create or replace function media_catalogue.capture_entry_snapshots(owner_user_id uuid, target_title_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'item_id', im.item_id,
    'legacy_details', im.legacy_details,
    'entry_overrides', im.entry_overrides,
    'effective_details', case when m.id is not null then media_catalogue.resolve_descriptive_details(m) end
  ) order by im.item_id), '[]'::jsonb)
  from media_catalogue.item_map im
  left join public.media_items m on m.id = im.item_id
  where im.user_id = owner_user_id and im.title_id = target_title_id;
$$;

create or replace function media_catalogue.resolve_conflict_fields(
  owner_user_id uuid, target_title_id uuid, fields text[]
)
returns void language plpgsql volatile set search_path = '' as $$
begin
  if coalesce(cardinality(fields), 0) = 0 then
    return;
  end if;

  update media_catalogue.reconciliation_conflicts rc
  set resolved_fields = (
        select coalesce(array_agg(distinct f order by f), array[]::text[])
        from unnest(rc.resolved_fields || array(
          select e.field_name
          from jsonb_array_elements_text(
            case when jsonb_typeof(rc.evidence->'fields') = 'array' then rc.evidence->'fields' else '[]'::jsonb end
          ) as e(field_name)
          where e.field_name = any(fields)
        )) as f
      ),
      resolved_at = case
        when not exists (
          select 1
          from jsonb_array_elements_text(
            case when jsonb_typeof(rc.evidence->'fields') = 'array' then rc.evidence->'fields' else '[]'::jsonb end
          ) as e(field_name)
          where not (e.field_name = any(rc.resolved_fields || fields))
        ) then coalesce(rc.resolved_at, statement_timestamp())
        else rc.resolved_at
      end
  from media_catalogue.item_map im
  where rc.item_id = im.item_id
    and im.user_id = owner_user_id
    and im.title_id = target_title_id
    and rc.kind = 'metadata_disagreement';

  update media_catalogue.item_map im
  set entry_overrides = im.entry_overrides - fields
  where im.user_id = owner_user_id
    and im.title_id = target_title_id
    and im.entry_overrides ?| fields;
end;
$$;

create or replace function media_catalogue.mirror_effective_to_media_items(
  owner_user_id uuid, target_title_id uuid, only_item_id uuid default null
)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  txid xid8 := pg_current_xact_id();
  item_ids uuid[] := array[]::uuid[];
  library_ids uuid[] := array[]::uuid[];
  entry public.media_items%rowtype;
  desired jsonb;
  next_title text;
  next_year smallint;
  next_creator text;
  next_director text;
  next_description text;
  next_poster text;
  next_genres text[];
  next_runtime integer;
begin
  select coalesce(array_agg(m.id order by m.id), array[]::uuid[]),
         coalesce(array_agg(distinct m.library_id), array[]::uuid[])
  into item_ids, library_ids
  from media_catalogue.item_map im
  join public.media_items m on m.id = im.item_id
  where im.user_id = owner_user_id
    and im.title_id = target_title_id
    and (only_item_id is null or m.id = only_item_id);

  if cardinality(item_ids) = 0 then
    return jsonb_build_object('affected_item_ids', '[]'::jsonb, 'affected_library_ids', '[]'::jsonb);
  end if;

  insert into media_catalogue.internal_sync_context (transaction_id, media_item_id)
  select txid, unnest(item_ids)
  on conflict do nothing;

  for entry in
    select m.* from public.media_items m where m.id = any(item_ids) order by m.id for update
  loop
    desired := media_catalogue.resolve_descriptive_details(entry);
    next_title := desired->>'title';
    next_year := case when jsonb_typeof(desired->'year') = 'number' then (desired->>'year')::smallint end;
    next_creator := desired->>'creator';
    next_director := desired->>'director';
    next_description := desired->>'description';
    next_poster := desired->>'poster_url';
    next_genres := coalesce(
      array(select value from jsonb_array_elements_text(desired->'genres') as g(value) where value is not null),
      array[]::text[]
    );
    next_runtime := case when jsonb_typeof(desired->'runtime') = 'number' then (desired->>'runtime')::integer end;

    if (entry.title, entry.year, entry.creator, entry.director, entry.description, entry.poster_url, entry.genres, entry.runtime)
       is distinct from
       (next_title, next_year, next_creator, next_director, next_description, next_poster, next_genres, next_runtime)
    then
      update public.media_items
      set title = next_title,
          year = next_year,
          creator = next_creator,
          director = next_director,
          description = next_description,
          poster_url = next_poster,
          genres = next_genres,
          runtime = next_runtime
      where id = entry.id;
    end if;
  end loop;

  delete from media_catalogue.internal_sync_context
  where transaction_id = txid and media_item_id = any(item_ids);

  return jsonb_build_object(
    'affected_item_ids', to_jsonb(item_ids),
    'affected_library_ids', to_jsonb(library_ids)
  );
end;
$$;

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

    -- Preserve any existing owner personal version when a collaborator adds an entry.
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
      target_item.id,
      owner_user_id,
      resolved_title_id,
      jsonb_build_object(
        'collection_id', target_item.collection_id,
        'contributor_id', target_item.contributor_id,
        'type', target_item.type,
        'title', target_item.title,
        'year', target_item.year,
        'external_ids', target_item.external_ids
      ),
      desired,
      target_item.star_rating,
      entry_diff
    );

    return jsonb_build_object(
      'title_id', resolved_title_id,
      'affected_item_ids', jsonb_build_array(target_item.id),
      'affected_library_ids', jsonb_build_array(target_item.library_id)
    );
  end if;

  -- Owner mapping path.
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
      target_item.id,
      owner_user_id,
      resolved_title_id,
      jsonb_build_object(
        'collection_id', target_item.collection_id,
        'contributor_id', target_item.contributor_id,
        'type', target_item.type,
        'title', target_item.title,
        'year', target_item.year,
        'external_ids', target_item.external_ids
      ),
      desired,
      target_item.star_rating,
      '{}'::jsonb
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
      target_item.id,
      owner_user_id,
      resolved_title_id,
      jsonb_build_object(
        'collection_id', target_item.collection_id,
        'contributor_id', target_item.contributor_id,
        'type', target_item.type,
        'title', target_item.title,
        'year', target_item.year,
        'external_ids', target_item.external_ids
      ),
      desired,
      target_item.star_rating,
      '{}'::jsonb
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
    -- keep_existing: keep owner's existing personal version untouched.
    insert into media_catalogue.item_map (
      item_id, user_id, title_id, legacy_evidence, legacy_details, legacy_star_rating, entry_overrides
    ) values (
      target_item.id,
      owner_user_id,
      resolved_title_id,
      jsonb_build_object(
        'collection_id', target_item.collection_id,
        'contributor_id', target_item.contributor_id,
        'type', target_item.type,
        'title', target_item.title,
        'year', target_item.year,
        'external_ids', target_item.external_ids
      ),
      desired,
      target_item.star_rating,
      '{}'::jsonb
    );

    mirror_result := media_catalogue.mirror_effective_to_media_items(owner_user_id, resolved_title_id, target_item.id);
  end if;

  return jsonb_build_object('title_id', resolved_title_id) || mirror_result;
end;
$$;

-- 4. Disable Phase 1 reconcile_legacy() derivation once canonical_titles is live or app-managed.
create or replace function media_catalogue.reconcile_legacy()
returns jsonb language plpgsql volatile set search_path = '' as $$
declare
  new_links bigint;
  new_conflicts bigint;
  added_conflicts bigint;
begin
  perform pg_advisory_xact_lock(244, 1);
  if public.feature_available('canonical_titles', false)
    or exists (select 1 from media_catalogue.user_media_titles where managed_by_app)
  then
    raise exception 'Phase 1 reconciliation derivation is disabled while canonical title application writes are active';
  end if;

  lock table public.collections, public.media_items, media_catalogue.reviewed_links in share mode;
  if exists (
    select from public.media_items m left join public.collections c on c.id = m.collection_id where c.id is null
  ) then
    raise exception 'Legacy media without a collection cannot be mapped safely';
  end if;

  create temporary table pg_temp.canonical_title_candidates on commit drop as
  select e.*, t.id as verified_id,
    case when t.id is not null then to_jsonb(r) end as review_evidence,
    case when t.id is not null then null
      when r.item_id is null then 'review_required'
      when r.expected_evidence <> e.identity_evidence then 'review_evidence_changed'
      else 'conflicting_or_unverified_work_claim'
    end as unresolved_reason,
    count(*) over (partition by e.legacy_work_key) as same_legacy_key_count
  from media_catalogue.legacy_evidence e
  left join media_catalogue.reviewed_links r on r.item_id = e.item_id
  left join media_catalogue.media_titles t on t.id = r.title_id and t.media_type = e.media_type
    and t.provisional_item_id is null and r.expected_evidence = e.identity_evidence
    and exists (select from media_catalogue.title_identities i where i.title_id = t.id)
    and not exists (
      select from jsonb_to_recordset(e.work_claims) as claim(provider text, work_id text)
      where not exists (
        select from media_catalogue.title_identities i
        where i.title_id = t.id and i.provider = claim.provider and i.work_id = claim.work_id
      )
    );

  insert into media_catalogue.media_titles (id, media_type, provisional_item_id)
  select e.item_id, e.media_type, e.item_id
  from pg_temp.canonical_title_candidates e
  left join media_catalogue.item_map old on old.item_id = e.item_id
  where e.verified_id is null and old.item_id is null
  on conflict (id) do nothing;

  if exists (
    select from pg_temp.canonical_title_candidates e
    join media_catalogue.media_titles t on t.id = e.item_id
    where e.verified_id is null and (t.provisional_item_id, t.media_type) is distinct from (e.item_id, e.media_type)
      and not exists (select from media_catalogue.item_map old where old.item_id = e.item_id)
  ) then
    raise exception 'Legacy item UUID collides with a different registered title';
  end if;

  insert into media_catalogue.user_media_titles (user_id, title_id)
  select distinct e.user_id, coalesce(e.verified_id, e.item_id)
  from pg_temp.canonical_title_candidates e
  where not exists (select from media_catalogue.item_map old where old.item_id = e.item_id)
  on conflict do nothing;

  with inserted as (
    insert into media_catalogue.item_map (
      item_id, user_id, title_id, legacy_evidence, legacy_details, legacy_star_rating, review_evidence
    )
    select e.item_id, e.user_id, coalesce(e.verified_id, e.item_id), e.identity_evidence,
      e.details, e.star_rating, e.review_evidence
    from pg_temp.canonical_title_candidates e
    on conflict (item_id) do nothing
    returning item_id
  )
  select count(*) into new_links from inserted;

  insert into media_catalogue.reconciliation_conflicts (item_id, kind, evidence)
  select e.item_id, 'unresolved_identity', jsonb_build_object(
    'reason', e.unresolved_reason, 'legacy_work_key', e.legacy_work_key,
    'same_legacy_key_count', e.same_legacy_key_count, 'provider_hints', e.provider_hints,
    'work_claims', e.work_claims, 'reviewed_title_id', r.title_id
  )
  from pg_temp.canonical_title_candidates e
  join media_catalogue.item_map source on source.item_id = e.item_id
  join media_catalogue.media_titles t on t.id = source.title_id and t.provisional_item_id is not null
  left join media_catalogue.reviewed_links r on r.item_id = e.item_id
  where e.unresolved_reason is not null
  on conflict do nothing;
  get diagnostics new_conflicts = row_count;

  insert into media_catalogue.reconciliation_conflicts (item_id, kind, evidence)
  select original.item_id, 'source_drift', jsonb_build_object(
    'source_missing', e.item_id is null, 'owner_changed', original.user_id is distinct from e.user_id,
    'observed_evidence', e.identity_evidence, 'observed_details', e.details, 'observed_star_rating', e.star_rating,
    'observed_title_id', coalesce(e.verified_id, e.item_id)
  )
  from media_catalogue.item_map original
  left join pg_temp.canonical_title_candidates e on e.item_id = original.item_id
  where (original.user_id, original.title_id, original.legacy_evidence, original.legacy_details, original.legacy_star_rating)
    is distinct from (e.user_id, coalesce(e.verified_id, e.item_id), e.identity_evidence, e.details, e.star_rating)
  on conflict do nothing;
  get diagnostics added_conflicts = row_count;
  new_conflicts := new_conflicts + added_conflicts;

  create temporary table pg_temp.canonical_title_versions on commit drop as
  with ratings as (
    select user_id, title_id, count(distinct legacy_star_rating)
        + (count(*) filter (where legacy_star_rating is null) > 0)::integer as distinct_ratings,
      max(legacy_star_rating) as agreed_rating
    from media_catalogue.item_map group by user_id, title_id
  ), fields as (
    select m.user_id, m.title_id, field.key, count(distinct field.value) as value_count,
      min(field.value::text)::jsonb as agreed_value
    from media_catalogue.item_map m cross join lateral jsonb_each(m.legacy_details) as field(key, value)
    group by m.user_id, m.title_id, field.key
  )
  select r.user_id, r.title_id, r.distinct_ratings, r.agreed_rating,
    coalesce(jsonb_object_agg(f.key, f.agreed_value) filter (where f.value_count = 1), '{}'::jsonb) as agreed_overrides,
    coalesce(jsonb_agg(f.key order by f.key) filter (where f.value_count > 1), '[]'::jsonb) as disputed_fields
  from ratings r join fields f using (user_id, title_id)
  group by r.user_id, r.title_id, r.distinct_ratings, r.agreed_rating;

  update media_catalogue.user_media_titles v
  set metadata_overrides = proposed.agreed_overrides, star_rating = proposed.star_rating,
      rating_status = proposed.rating_status
  from (
    select user_id, title_id, agreed_overrides,
      case when distinct_ratings = 1 then agreed_rating end as star_rating,
      case when distinct_ratings > 1 then 'conflict'
        when agreed_rating is not null then 'consistent' else 'unrated' end as rating_status
    from pg_temp.canonical_title_versions
  ) proposed
  where (v.user_id, v.title_id) = (proposed.user_id, proposed.title_id)
    and (v.metadata_overrides, v.star_rating, v.rating_status)
    is distinct from (proposed.agreed_overrides, proposed.star_rating, proposed.rating_status);

  insert into media_catalogue.reconciliation_conflicts (item_id, kind, evidence)
  select m.item_id, issue.kind, issue.evidence
  from media_catalogue.item_map m join pg_temp.canonical_title_versions v using (user_id, title_id)
  cross join lateral (
    select 'metadata_disagreement' as kind, jsonb_build_object('fields', v.disputed_fields) as evidence
    where v.disputed_fields <> '[]'::jsonb
    union all
    select 'rating_disagreement', jsonb_build_object('distinct_ratings', v.distinct_ratings)
    where v.distinct_ratings > 1
  ) issue
  on conflict do nothing;
  get diagnostics added_conflicts = row_count;
  new_conflicts := new_conflicts + added_conflicts;

  drop table pg_temp.canonical_title_versions, pg_temp.canonical_title_candidates;
  return jsonb_build_object('new_links', new_links, 'new_conflicts', new_conflicts);
end;
$$;

-- 5. Guard star rating inheritance during internal descriptive mirroring.
create or replace function public.inherit_matching_star_rating()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  target_key text := public.media_reaction_work_key(new.type::text, new.title, new.year::integer);
  matching_rating numeric;
begin
  if tg_op = 'UPDATE' and exists (
    select 1 from media_catalogue.internal_sync_context ctx
    where ctx.transaction_id = pg_current_xact_id_if_assigned() and ctx.media_item_id = new.id
  ) then
    return new;
  end if;

  if tg_op = 'UPDATE' and new.collection_id = old.collection_id
    and target_key = public.media_reaction_work_key(old.type::text, old.title, old.year::integer) then
    return new;
  end if;

  perform pg_advisory_xact_lock(hashtextextended(new.collection_id::text || ':' || target_key, 0));
  if tg_op = 'INSERT' and new.star_rating is not null then return new; end if;

  select item.star_rating into matching_rating
  from public.media_items item
  where item.collection_id = new.collection_id and item.id <> new.id and item.type = new.type
    and item.year is not distinct from new.year
    and public.media_reaction_work_key(item.type::text, item.title, item.year::integer) = target_key
  order by item.updated_at desc nulls last, item.id limit 1;
  if found then new.star_rating := matching_rating; end if;
  return new;
end;
$$;

-- 6. Updated backward-compatible read RPCs (drop old signatures to avoid overload ambiguity).
drop function if exists public.load_collection_library(uuid, uuid);
create function public.load_collection_library(
  target_collection_id uuid,
  target_library_id uuid default null,
  catalogue_preview boolean default false
)
returns jsonb language sql stable security definer set search_path = '' as $$
  with effective as materialized (
    select public.feature_available('canonical_titles', catalogue_preview) as active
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
    select i.* from public.media_interest i join library_media m on m.id = i.media_item_id
  ), reactions as materialized (
    select r.* from public.media_reactions r where r.state = 'active' and exists (
      select 1 from library_media m where public.media_reaction_work_key(m.type::text, m.title, m.year::integer) = r.work_key
    )
  )
  select case when not exists(select 1 from visible_collection) then null else jsonb_build_object(
    'collection', (select to_jsonb(c) from visible_collection c),
    'libraries', coalesce((select jsonb_agg(to_jsonb(l) order by l.is_protected desc, l.position, l.created_at, l.id) from active_libraries l), '[]'::jsonb),
    'library', (select to_jsonb(l) from chosen l),
    'shelves', coalesce((select jsonb_agg(to_jsonb(s) order by s.position, s.id) from library_shelves s), '[]'::jsonb),
    'media', coalesce((select jsonb_agg(
      media_catalogue.effective_media_json(
        m,
        (select active from effective),
        (select owner_id from visible_collection) = auth.uid(),
        false
      ) order by m.created_at, m.id
    ) from library_media m), '[]'::jsonb),
    'memberships', coalesce((select jsonb_agg(to_jsonb(sm) order by sm.position, sm.media_item_id) from memberships sm), '[]'::jsonb),
    'interests', coalesce((select jsonb_agg(to_jsonb(i)) from interests i), '[]'::jsonb),
    'reactions', coalesce((select jsonb_agg(to_jsonb(r)) from reactions r), '[]'::jsonb),
    'profiles', coalesce((select jsonb_agg(to_jsonb(p)) from public.public_profiles p where exists(
      select 1 from interests i where i.user_id = p.id
      union all select 1 from reactions r where r.user_id = p.id
      union all select 1 from library_media m where m.contributor_id = p.id
    )), '[]'::jsonb)
  ) end;
$$;

drop function if exists public.load_collection_section(uuid, public.media_section);
create function public.load_collection_section(
  target_collection_id uuid,
  target_section public.media_section,
  catalogue_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  apply_effective boolean := public.feature_available('canonical_titles', catalogue_preview);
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
  )
  select jsonb_build_object(
    'collection', (select to_jsonb(c) from visible_collection c),
    'shelves', coalesce((select jsonb_agg(to_jsonb(s) order by s.position, s.id) from section_shelves s), '[]'::jsonb),
    'media', coalesce((select jsonb_agg(
      (select jsonb_build_object(
        'id', e->>'id',
        'legacy_id', e->'legacy_id',
        'collection_id', e->>'collection_id',
        'type', e->>'type',
        'title', e->>'title',
        'year', e->'year',
        'status', e->'status',
        'priority', e->'priority',
        'poster_url', e->'poster_url',
        'creator', e->'creator',
        'format', e->'format',
        'platforms', e->'platforms',
        'rating', e->'rating',
        'star_rating', e->'star_rating',
        'owned', e->'owned',
        'logged_on', e->'logged_on',
        'deleted_at', e->'deleted_at',
        'created_at', e->'created_at',
        'updated_at', e->'updated_at'
      ) || case when e ? 'canonical_title_id' then jsonb_build_object('canonical_title_id', e->'canonical_title_id') else '{}'::jsonb end
      from (select media_catalogue.effective_media_json(m, apply_effective, is_owner, false) as e) projected)
      order by m.created_at, m.id
    ) from section_media m), '[]'::jsonb),
    'memberships', coalesce((select jsonb_agg(to_jsonb(sm) order by sm.position, sm.media_item_id) from section_memberships sm), '[]'::jsonb),
    'interests', coalesce((select jsonb_agg(to_jsonb(i)) from section_interests i), '[]'::jsonb),
    'reactions', '[]'::jsonb,
    'profiles', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name))
      from public.public_profiles p where exists (select 1 from section_interests i where i.user_id = p.id)), '[]'::jsonb)
  ) into payload;

  if payload is null or auth.uid() is null then return payload; end if;

  select coalesce(jsonb_agg(jsonb_build_object(
    'user_id', r.user_id, 'kind', r.kind, 'work_key', r.work_key, 'state', r.state
  )), '[]'::jsonb) into reaction_rows
  from public.media_reactions r
  where r.state = 'active'
    and public.can_view_media_reaction(r.user_id)
    and exists (
      select 1 from public.media_items m
      where m.collection_id = target_collection_id
        and (public.can_manage_collection(m.collection_id) or (
          m.deleted_at is null and exists (select 1 from public.libraries l where l.id = m.library_id and l.deleted_at is null)
        ))
        and case target_section when 'screen' then m.type in ('film', 'television')
          when 'book' then m.type = 'book' when 'game' then m.type = 'game' end
        and r.work_key = public.media_reaction_work_key(m.type::text, m.title, m.year::integer)
    );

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
      media_catalogue.effective_media_json(m, public.feature_available('canonical_titles', false), false, true)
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

-- 7. New server-authorized read RPCs.
create or replace function public.load_effective_media_items(
  target_media_item_ids uuid[],
  catalogue_preview boolean default false
)
returns jsonb language sql stable security definer set search_path = '' as $$
  with effective as materialized (
    select public.feature_available('canonical_titles', catalogue_preview) as active
  )
  select coalesce(jsonb_agg(
    media_catalogue.effective_media_json(
      m,
      (select active from effective),
      (c.owner_id = auth.uid()),
      false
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

create or replace function public.load_effective_media_details(
  target_media_item_id uuid,
  catalogue_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  apply_effective boolean := public.feature_available('canonical_titles', catalogue_preview);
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
  projected := media_catalogue.effective_media_json(item, apply_effective, owner_id = auth.uid(), false);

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
    'details_loaded', true
  ) || case when projected ? 'canonical_title_id'
    then jsonb_build_object('canonical_title_id', projected->'canonical_title_id')
    else '{}'::jsonb end;
end;
$$;

create or replace function public.load_effective_section_details(
  target_collection_id uuid,
  target_section public.media_section default null,
  target_library_id uuid default null,
  catalogue_preview boolean default false
)
returns jsonb language sql stable security definer set search_path = '' as $$
  with effective as materialized (
    select public.feature_available('canonical_titles', catalogue_preview) as active
  ), visible_collection as materialized (
    select c.id, c.owner_id from public.collections c
    where c.id = target_collection_id and public.can_view_collection(c.id)
  )
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'id', p.data->'id',
      'title', p.data->'title',
      'year', p.data->'year',
      'notes', p.data->'notes',
      'creator', p.data->'creator',
      'director', p.data->'director',
      'description', p.data->'description',
      'poster_url', p.data->'poster_url',
      'genres', p.data->'genres',
      'runtime', p.data->'runtime',
      'external_ids', p.data->'external_ids',
      'details_loaded', true
    ) || case when p.data ? 'canonical_title_id'
      then jsonb_build_object('canonical_title_id', p.data->'canonical_title_id')
      else '{}'::jsonb end
    order by m.created_at, m.id
  ), '[]'::jsonb)
  from public.media_items m
  join visible_collection c on c.id = m.collection_id
  cross join lateral (
    select media_catalogue.effective_media_json(m, (select active from effective), c.owner_id = auth.uid(), false) as data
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
      'linked_item_ids', jsonb_build_array(item.id)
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
    'linked_item_ids', to_jsonb(linked_items)
  );
end;
$$;

create or replace function public.search_canonical_titles(
  search_query text,
  target_types public.media_type[] default null,
  max_results integer default 12,
  catalogue_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  cleaned_query text := btrim(coalesce(search_query, ''));
  limit_count integer := least(greatest(coalesce(max_results, 12), 1), 25);
begin
  if not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  if not public.feature_available('canonical_titles', catalogue_preview) then
    raise insufficient_privilege using message = 'Canonical titles are not enabled.';
  end if;
  if char_length(cleaned_query) = 0 or char_length(cleaned_query) > 300 then
    return '[]'::jsonb;
  end if;

  return coalesce((
    select jsonb_agg(row_data order by match_rank, lower(title_text), title_id)
    from (
      select mt.id as title_id,
        mt.defaults->>'title' as title_text,
        case
          when lower(mt.defaults->>'title') = lower(cleaned_query) then 0
          when lower(mt.defaults->>'title') like lower(cleaned_query) || '%' then 1
          else 2
        end as match_rank,
        jsonb_build_object(
          'title_id', mt.id,
          'media_type', mt.media_type,
          'defaults', mt.defaults,
          'identities', coalesce((
            select jsonb_agg(jsonb_build_object('provider', ti.provider, 'work_id', ti.work_id) order by ti.provider)
            from media_catalogue.title_identities ti where ti.title_id = mt.id
          ), '[]'::jsonb),
          'viewer_has_version', viewer.has_version,
          'viewer_entry_count', viewer.entry_count,
          'viewer_details', viewer.details
        ) as row_data
      from media_catalogue.media_titles mt
      cross join lateral (
        select
          (uv.title_id is not null or entry_stats.total_count > 0) as has_version,
          entry_stats.total_count as entry_count,
          case when uv.title_id is not null then (
            select coalesce(jsonb_object_agg(
              f.name,
              case
                when uv.metadata_overrides ? f.name then uv.metadata_overrides -> f.name
                when mt.defaults ? f.name then mt.defaults -> f.name
                when f.name = 'genres' then '[]'::jsonb
                else 'null'::jsonb
              end
            ), '{}'::jsonb)
            from unnest(media_catalogue.descriptive_field_names()) as f(name)
          ) end as details
        from (select 1) anchor
        left join media_catalogue.user_media_titles uv on uv.user_id = actor and uv.title_id = mt.id
        cross join lateral (
          select count(*)::integer as total_count
          from media_catalogue.item_map im
          join public.media_items m on m.id = im.item_id and m.deleted_at is null
          where im.user_id = actor and im.title_id = mt.id
        ) entry_stats
      ) viewer
      where mt.provisional_item_id is null
        and (target_types is null or cardinality(target_types) = 0 or mt.media_type = any(target_types))
        and (
          mt.defaults->>'title' ilike '%' || cleaned_query || '%'
          or exists (
            select 1 from jsonb_array_elements_text(
              case when jsonb_typeof(mt.defaults->'alternate_titles') = 'array' then mt.defaults->'alternate_titles' else '[]'::jsonb end
            ) as alt(val)
            where alt.val ilike '%' || cleaned_query || '%'
          )
        )
      order by match_rank, lower(mt.defaults->>'title'), mt.id
      limit limit_count
    ) ranked
  ), '[]'::jsonb);
end;
$$;

create or replace function public.get_canonical_title_for_viewer(
  target_title_id uuid,
  catalogue_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  mt media_catalogue.media_titles%rowtype;
  uv media_catalogue.user_media_titles%rowtype;
  has_uv boolean := false;
  entry_count integer := 0;
  viewer_details jsonb := null;
begin
  if not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  if not public.feature_available('canonical_titles', catalogue_preview) then
    raise insufficient_privilege using message = 'Canonical titles are not enabled.';
  end if;

  select * into mt from media_catalogue.media_titles
  where id = target_title_id and provisional_item_id is null;
  if not found then
    return null;
  end if;

  select * into uv from media_catalogue.user_media_titles
  where user_id = actor and title_id = mt.id;
  has_uv := found;

  select count(*)::integer into entry_count
  from media_catalogue.item_map im
  join public.media_items m on m.id = im.item_id and m.deleted_at is null
  where im.user_id = actor and im.title_id = mt.id;

  if has_uv then
    select coalesce(jsonb_object_agg(
      f.name,
      case
        when uv.metadata_overrides ? f.name then uv.metadata_overrides -> f.name
        when mt.defaults ? f.name then mt.defaults -> f.name
        when f.name = 'genres' then '[]'::jsonb
        else 'null'::jsonb
      end
    ), '{}'::jsonb) into viewer_details
    from unnest(media_catalogue.descriptive_field_names()) as f(name);
  end if;

  return jsonb_build_object(
    'title_id', mt.id,
    'media_type', mt.media_type,
    'defaults', mt.defaults,
    'identities', coalesce((
      select jsonb_agg(jsonb_build_object('provider', ti.provider, 'work_id', ti.work_id) order by ti.provider)
      from media_catalogue.title_identities ti where ti.title_id = mt.id
    ), '[]'::jsonb),
    'viewer_has_version', (has_uv or entry_count > 0),
    'viewer_entry_count', entry_count,
    'viewer_details', viewer_details
  );
end;
$$;

create or replace function public.inspect_import_source(
  source_media_item_id uuid,
  share_token text default null,
  catalogue_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  source_item public.media_items%rowtype;
  source_authorized boolean := false;
  source_details jsonb;
  source_mapped media_catalogue.item_map%rowtype;
  canonical media_catalogue.media_titles%rowtype;
  has_canonical boolean := false;
  canonical_defaults jsonb := null;
  recipient_uv media_catalogue.user_media_titles%rowtype;
  recipient_has_uv boolean := false;
  recipient_entry_count integer := 0;
  recipient_details jsonb := null;
  recipient_has_overrides boolean := false;
  differs boolean := false;
  field_name text;
begin
  if not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  if not public.feature_available('canonical_titles', catalogue_preview) then
    raise insufficient_privilege using message = 'Canonical titles are not enabled.';
  end if;

  select m.* into source_item
  from public.media_items m
  join public.libraries l on l.id = m.library_id and l.deleted_at is null
  where m.id = source_media_item_id and m.deleted_at is null;
  if not found then
    raise insufficient_privilege using message = 'Source item is unavailable.';
  end if;

  source_authorized := public.can_view_collection(source_item.collection_id)
    or exists (
      select 1 from public.collection_share_links link
      join public.collections c on c.id = link.collection_id
      join public.profiles p on p.id = c.owner_id
      where link.collection_id = source_item.collection_id
        and link.enabled
        and share_token is not null
        and link.token = share_token
        and p.approved_at is not null and p.rejected_at is null and p.deactivated_at is null
    )
    or exists (
      select 1 from public.collections c
      join public.profiles p on p.id = c.owner_id
      where c.id = source_item.collection_id
        and p.public_collection_enabled
        and p.approved_at is not null and p.rejected_at is null and p.deactivated_at is null
    );

  if not source_authorized then
    raise insufficient_privilege using message = 'Source collection access is required.';
  end if;

  source_details := media_catalogue.resolve_descriptive_details(source_item);

  select * into source_mapped from media_catalogue.item_map where item_id = source_item.id;
  if found then
    select * into canonical from media_catalogue.media_titles
    where id = source_mapped.title_id and provisional_item_id is null;
    has_canonical := found;
  else
    declare
      matched_id uuid := media_catalogue.resolve_verified_title_from_external_ids(source_item.type, source_item.external_ids);
    begin
      if matched_id is not null then
        select * into canonical from media_catalogue.media_titles
        where id = matched_id and provisional_item_id is null;
        has_canonical := found;
      end if;
    end;
  end if;

  if has_canonical then
    canonical_defaults := canonical.defaults;
    foreach field_name in array media_catalogue.descriptive_field_names() loop
      if coalesce(source_details -> field_name, (case when field_name = 'genres' then '[]'::jsonb else 'null'::jsonb end))
         is distinct from
         (case when canonical.defaults ? field_name then canonical.defaults -> field_name
               when field_name = 'genres' then '[]'::jsonb else 'null'::jsonb end)
      then
        differs := true;
      end if;
    end loop;

    select * into recipient_uv from media_catalogue.user_media_titles
    where user_id = actor and title_id = canonical.id;
    recipient_has_uv := found;

    select count(*)::integer into recipient_entry_count
    from media_catalogue.item_map im
    join public.media_items m on m.id = im.item_id and m.deleted_at is null
    where im.user_id = actor and im.title_id = canonical.id;

    if recipient_has_uv then
      recipient_has_overrides := coalesce(recipient_uv.metadata_overrides, '{}'::jsonb) <> '{}'::jsonb;
      select coalesce(jsonb_object_agg(
        f.name,
        case
          when recipient_uv.metadata_overrides ? f.name then recipient_uv.metadata_overrides -> f.name
          when canonical.defaults ? f.name then canonical.defaults -> f.name
          when f.name = 'genres' then '[]'::jsonb
          else 'null'::jsonb
        end
      ), '{}'::jsonb) into recipient_details
      from unnest(media_catalogue.descriptive_field_names()) as f(name);
    end if;
  end if;

  return jsonb_build_object(
    'source_media_item_id', source_item.id,
    'media_type', source_item.type,
    'canonical_title_id', case when has_canonical then canonical.id end,
    'has_canonical_defaults', has_canonical,
    'canonical_defaults', canonical_defaults,
    'source_snapshot', source_details,
    'source_differs_from_defaults', differs,
    'recipient_has_version', (recipient_has_uv or recipient_entry_count > 0),
    'recipient_entry_count', recipient_entry_count,
    'recipient_has_overrides', recipient_has_overrides,
    'recipient_details', recipient_details
  );
end;
$$;

-- 8. Server-authorized write RPCs and legacy compatibility trigger.
create or replace function public.ensure_provider_canonical_title(
  kind public.media_type,
  provider_name text,
  provider_work_id text,
  canonical_defaults jsonb,
  source_reference text
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  registered_id uuid;
  created_new boolean := false;
begin
  if media_catalogue.valid_provider_key(kind, provider_name, provider_work_id) is not true
    or media_catalogue.valid_title_details(canonical_defaults) is not true
    or not canonical_defaults ? 'title'
    or nullif(btrim(source_reference), '') is null
  then
    raise invalid_parameter_value using message = 'A valid typed provider work key, defaults and source reference are required.';
  end if;

  perform pg_advisory_xact_lock(244, 1);
  select ti.title_id into registered_id
  from media_catalogue.title_identities ti
  where (ti.media_type, ti.provider, ti.work_id) = (kind, provider_name, provider_work_id);

  if not found then
    insert into media_catalogue.media_titles (media_type, defaults)
    values (kind, canonical_defaults)
    returning id into registered_id;

    insert into media_catalogue.title_identities (media_type, provider, work_id, title_id, evidence_ref)
    values (kind, provider_name, provider_work_id, registered_id, btrim(source_reference));
    created_new := true;
  end if;

  return jsonb_build_object('title_id', registered_id, 'created', created_new);
end;
$$;

create or replace function public.update_canonical_title_defaults(
  target_title_id uuid,
  next_defaults jsonb,
  edit_reason text,
  catalogue_preview boolean default false
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  existing media_catalogue.media_titles%rowtype;
begin
  if not public.can_manage_home_features() then
    raise insufficient_privilege using message = 'An active administrator account is required.';
  end if;
  if not public.feature_available('canonical_titles', catalogue_preview) then
    raise insufficient_privilege using message = 'Canonical titles are not enabled.';
  end if;
  if nullif(btrim(coalesce(edit_reason, '')), '') is null then
    raise invalid_parameter_value using message = 'Provide a brief reason for editing canonical defaults.';
  end if;
  if media_catalogue.valid_title_details(next_defaults) is not true or not next_defaults ? 'title' then
    raise invalid_parameter_value using message = 'Canonical defaults must be valid title metadata with a non-empty title.';
  end if;

  perform pg_advisory_xact_lock(244, 1);
  select * into existing from media_catalogue.media_titles
  where id = target_title_id and provisional_item_id is null
  for update;
  if not found then
    raise invalid_parameter_value using message = 'Only verified canonical titles can be edited globally.';
  end if;

  if existing.defaults is distinct from next_defaults then
    update media_catalogue.media_titles
    set defaults = next_defaults
    where id = existing.id;

    insert into media_catalogue.title_revisions (title_id, actor_id, reason, prior_defaults, next_defaults)
    values (existing.id, actor, btrim(edit_reason), existing.defaults, next_defaults);
  end if;

  return jsonb_build_object('title_id', existing.id, 'defaults', next_defaults);
end;
$$;

create or replace function public.save_media_item_details(
  target_media_item_id uuid,
  changes jsonb,
  reset_fields text[] default array[]::text[],
  reset_all_overrides boolean default false,
  catalogue_preview boolean default false
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  item public.media_items%rowtype;
  owner_id uuid;
  is_owner boolean;
  is_collaborator boolean;
  is_admin boolean := public.can_manage_home_features();
  catalogue_active boolean := public.feature_available('canonical_titles', catalogue_preview);
  descriptive_keys text[] := media_catalogue.descriptive_field_names();
  forbidden_keys text[] := array[
    'id', 'collection_id', 'library_id', 'legacy_id', 'contributor_id',
    'contributed_to_shelf_id', 'star_rating', 'deleted_at', 'created_at', 'updated_at'
  ];
  key_name text;
  txid xid8 := pg_current_xact_id();
  requested_resets text[] := coalesce(reset_fields, array[]::text[]);
  descriptive_changes jsonb := '{}'::jsonb;
  mapped media_catalogue.item_map%rowtype;
  canonical media_catalogue.media_titles%rowtype;
  personal media_catalogue.user_media_titles%rowtype;
  prior_overrides jsonb := '{}'::jsonb;
  next_overrides jsonb := '{}'::jsonb;
  prior_snapshots jsonb := '[]'::jsonb;
  touched_fields text[] := array[]::text[];
  field_value jsonb;
  default_value jsonb;
  affected_item_ids jsonb := jsonb_build_array(target_media_item_id);
  affected_library_ids jsonb;
  mirror_result jsonb;
  updated_item public.media_items%rowtype;
  next_type public.media_type;
  next_owned boolean;
  next_format text;
  next_platforms text[];
  next_notes text;
  next_logged_on date;
  next_status text;
  next_priority text;
  next_rating numeric(3,1);
  next_external_ids jsonb;
  entry_updated boolean := false;
begin
  if not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  if jsonb_typeof(coalesce(changes, '{}'::jsonb)) <> 'object' then
    raise invalid_parameter_value using message = 'Changes must be a JSON object.';
  end if;
  changes := coalesce(changes, '{}'::jsonb);

  select * into item from public.media_items where id = target_media_item_id for update;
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
    raise insufficient_privilege using message = 'You do not have permission to edit this item.';
  end if;

  for key_name in select jsonb_object_keys(changes) loop
    if key_name = any(forbidden_keys) then
      raise invalid_parameter_value using message = format('Field %s cannot be updated through this endpoint.', key_name);
    end if;
  end loop;

  if not is_owner then
    if changes ? 'owned' then
      raise insufficient_privilege using message = 'Only the active collection owner can change owned status.';
    end if;
    if coalesce(cardinality(requested_resets), 0) > 0 or reset_all_overrides then
      raise insufficient_privilege using message = 'Only the collection owner can reset personal title overrides.';
    end if;
  end if;

  if (coalesce(cardinality(requested_resets), 0) > 0 or reset_all_overrides) and not catalogue_active then
    raise insufficient_privilege using message = 'Canonical titles are not enabled.';
  end if;

  for key_name in select jsonb_object_keys(changes) loop
    if key_name = any(descriptive_keys) then
      descriptive_changes := descriptive_changes || jsonb_build_object(key_name, changes -> key_name);
    end if;
  end loop;

  if descriptive_changes <> '{}'::jsonb and media_catalogue.valid_title_details(descriptive_changes) is not true then
    raise invalid_parameter_value using message = 'One or more descriptive metadata values are invalid.';
  end if;

  if changes ? 'type' then
    next_type := (changes->>'type')::public.media_type;
    if catalogue_active and next_type is distinct from item.type then
      if exists (
        select 1 from media_catalogue.item_map im
        join media_catalogue.media_titles mt on mt.id = im.title_id
        where im.item_id = item.id and mt.provisional_item_id is null
      ) then
        raise check_violation using message = 'Cannot change media type of an entry linked to a verified canonical title.';
      end if;
    end if;
  else
    next_type := item.type;
  end if;

  next_owned := case when changes ? 'owned' then coalesce((changes->>'owned')::boolean, false) else item.owned end;
  next_format := case when changes ? 'format' then changes->>'format' else item.format end;
  next_platforms := case
    when changes ? 'platforms' and jsonb_typeof(changes->'platforms') = 'array' then
      coalesce(array(select value from jsonb_array_elements_text(changes->'platforms') as p(value) where value is not null), array[]::text[])
    when changes ? 'platforms' and changes->'platforms' = 'null'::jsonb then array[]::text[]
    else item.platforms
  end;
  next_notes := case when changes ? 'notes' then changes->>'notes' else item.notes end;
  next_logged_on := case when changes ? 'logged_on' then nullif(changes->>'logged_on', '')::date else item.logged_on end;
  next_status := case when changes ? 'status' then changes->>'status' else item.status end;
  next_priority := case when changes ? 'priority' then changes->>'priority' else item.priority end;
  next_rating := case when changes ? 'rating' then nullif(changes->>'rating', '')::numeric(3,1) else item.rating end;
  next_external_ids := case when changes ? 'external_ids' and jsonb_typeof(changes->'external_ids') = 'object'
    then changes->'external_ids' else item.external_ids end;

  if not catalogue_active then
    -- Flag disabled: perform safe entry-only update without modifying media_catalogue.
    update public.media_items
    set type = next_type,
        owned = next_owned,
        format = next_format,
        platforms = next_platforms,
        notes = next_notes,
        logged_on = next_logged_on,
        status = next_status,
        priority = next_priority,
        rating = next_rating,
        external_ids = next_external_ids,
        title = case when descriptive_changes ? 'title' then descriptive_changes->>'title' else title end,
        year = case when descriptive_changes ? 'year' then (descriptive_changes->>'year')::smallint else year end,
        creator = case when descriptive_changes ? 'creator' then descriptive_changes->>'creator' else creator end,
        director = case when descriptive_changes ? 'director' then descriptive_changes->>'director' else director end,
        description = case when descriptive_changes ? 'description' then descriptive_changes->>'description' else description end,
        poster_url = case when descriptive_changes ? 'poster_url' then descriptive_changes->>'poster_url' else poster_url end,
        genres = case when descriptive_changes ? 'genres' then coalesce(array(select value from jsonb_array_elements_text(descriptive_changes->'genres') where value is not null), array[]::text[]) else genres end,
        runtime = case when descriptive_changes ? 'runtime' then (descriptive_changes->>'runtime')::integer else runtime end
    where id = item.id
    returning * into updated_item;

    return jsonb_build_object(
      'item', media_catalogue.effective_media_json(updated_item, false, is_owner, false),
      'scope', case when is_owner then 'owner' when is_collaborator then 'collaborator' else 'admin_entry' end,
      'title_id', null,
      'affected_item_ids', jsonb_build_array(updated_item.id),
      'affected_library_ids', jsonb_build_array(updated_item.library_id)
    );
  end if;

  -- Entry-only column update (never affects sibling entries).
  if changes ?| array['type', 'owned', 'format', 'platforms', 'notes', 'logged_on', 'status', 'priority', 'rating', 'external_ids'] then
    insert into media_catalogue.internal_sync_context (transaction_id, media_item_id)
    values (txid, item.id) on conflict do nothing;

    update public.media_items
    set type = next_type,
        owned = next_owned,
        format = next_format,
        platforms = next_platforms,
        notes = next_notes,
        logged_on = next_logged_on,
        status = next_status,
        priority = next_priority,
        rating = next_rating,
        external_ids = next_external_ids
    where id = item.id
    returning * into item;

    delete from media_catalogue.internal_sync_context
    where transaction_id = txid and media_item_id = item.id;
    entry_updated := true;
  end if;

  affected_library_ids := jsonb_build_array(item.library_id);

  if descriptive_changes <> '{}'::jsonb or coalesce(cardinality(requested_resets), 0) > 0 or reset_all_overrides then
    if is_owner then
      select * into mapped from media_catalogue.item_map where item_id = item.id;
      if not found then
        perform media_catalogue.ensure_item_mapped(item, null, false, 'keep_existing', actor, 'owner_edit');
        select * into mapped from media_catalogue.item_map where item_id = item.id;
      end if;

      select * into canonical from media_catalogue.media_titles where id = mapped.title_id;
      select * into personal from media_catalogue.user_media_titles
      where user_id = owner_id and title_id = mapped.title_id
      for update;

      prior_overrides := coalesce(personal.metadata_overrides, '{}'::jsonb);
      prior_snapshots := media_catalogue.capture_entry_snapshots(owner_id, mapped.title_id);
      next_overrides := prior_overrides;

      if reset_all_overrides then
        if canonical.provisional_item_id is not null then
          raise check_violation using message = 'Provisional titles have no canonical defaults to reset to.';
        end if;
        next_overrides := '{}'::jsonb;
        touched_fields := descriptive_keys;
      else
        for key_name in select jsonb_object_keys(descriptive_changes) loop
          field_value := descriptive_changes -> key_name;
          if canonical.provisional_item_id is null then
            default_value := case
              when canonical.defaults ? key_name then canonical.defaults -> key_name
              when key_name = 'genres' then '[]'::jsonb
              else 'null'::jsonb
            end;
            if field_value is distinct from default_value then
              next_overrides := next_overrides || jsonb_build_object(key_name, field_value);
            else
              next_overrides := next_overrides - key_name;
            end if;
          else
            next_overrides := next_overrides || jsonb_build_object(key_name, field_value);
          end if;
          touched_fields := array_append(touched_fields, key_name);
        end loop;

        foreach key_name in array requested_resets loop
          if not (key_name = any(descriptive_keys)) then
            raise invalid_parameter_value using message = format('Field %s cannot be reset.', key_name);
          end if;
          if canonical.provisional_item_id is not null then
            raise check_violation using message = 'Provisional titles have no canonical defaults to reset to.';
          end if;
          next_overrides := next_overrides - key_name;
          touched_fields := array_append(touched_fields, key_name);
        end loop;
      end if;

      update media_catalogue.user_media_titles
      set metadata_overrides = next_overrides,
          managed_by_app = true,
          updated_at = statement_timestamp()
      where user_id = owner_id and title_id = mapped.title_id;

      perform media_catalogue.resolve_conflict_fields(owner_id, mapped.title_id, touched_fields);

      insert into media_catalogue.version_history (
        user_id, title_id, actor_id, action, source_item_id, prior_overrides, next_overrides, prior_entry_snapshots
      ) values (
        owner_id, mapped.title_id, actor,
        case
          when reset_all_overrides then 'owner_reset_version'
          when coalesce(cardinality(requested_resets), 0) > 0 and descriptive_changes = '{}'::jsonb then 'owner_reset_field'
          else 'owner_edit'
        end,
        item.id, prior_overrides, next_overrides, prior_snapshots
      );

      mirror_result := media_catalogue.mirror_effective_to_media_items(owner_id, mapped.title_id, null);
      affected_item_ids := mirror_result->'affected_item_ids';
      affected_library_ids := mirror_result->'affected_library_ids';
    else
      -- Collaborator or non-owner admin edit: stay strictly scoped to this entry.
      select * into mapped from media_catalogue.item_map where item_id = item.id;
      if found then
        update media_catalogue.item_map
        set entry_overrides = entry_overrides || descriptive_changes
        where item_id = item.id;
      end if;

      insert into media_catalogue.internal_sync_context (transaction_id, media_item_id)
      values (txid, item.id) on conflict do nothing;

      update public.media_items
      set title = case when descriptive_changes ? 'title' then descriptive_changes->>'title' else title end,
          year = case when descriptive_changes ? 'year' then (descriptive_changes->>'year')::smallint else year end,
          creator = case when descriptive_changes ? 'creator' then descriptive_changes->>'creator' else creator end,
          director = case when descriptive_changes ? 'director' then descriptive_changes->>'director' else director end,
          description = case when descriptive_changes ? 'description' then descriptive_changes->>'description' else description end,
          poster_url = case when descriptive_changes ? 'poster_url' then descriptive_changes->>'poster_url' else poster_url end,
          genres = case when descriptive_changes ? 'genres' then coalesce(array(select value from jsonb_array_elements_text(descriptive_changes->'genres') where value is not null), array[]::text[]) else genres end,
          runtime = case when descriptive_changes ? 'runtime' then (descriptive_changes->>'runtime')::integer else runtime end
      where id = item.id;

      delete from media_catalogue.internal_sync_context
      where transaction_id = txid and media_item_id = item.id;
    end if;
  end if;

  select * into updated_item from public.media_items where id = target_media_item_id;
  select title_id into mapped.title_id from media_catalogue.item_map where item_id = target_media_item_id;

  return jsonb_build_object(
    'item', media_catalogue.effective_media_json(updated_item, true, is_owner, false),
    'scope', case when is_owner then 'owner' when is_collaborator then 'collaborator' else 'admin_entry' end,
    'title_id', case when is_owner then mapped.title_id end,
    'affected_item_ids', affected_item_ids,
    'affected_library_ids', affected_library_ids
  );
end;
$$;

-- Legacy direct PATCH compatibility trigger: keeps old clients writing to
-- public.media_items synchronized with canonical personal versions.
create or replace function public.sync_legacy_media_edit_to_catalogue()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  owner_id uuid;
  mapped media_catalogue.item_map%rowtype;
  canonical media_catalogue.media_titles%rowtype;
  personal media_catalogue.user_media_titles%rowtype;
  old_json jsonb;
  new_json jsonb;
  changed_fields text[] := array[]::text[];
  changed_values jsonb := '{}'::jsonb;
  field_name text;
  prior_overrides jsonb;
  next_overrides jsonb;
  prior_snapshots jsonb;
  default_value jsonb;
begin
  if pg_trigger_depth() > 1 or not public.feature_available('canonical_titles', false) then
    return null;
  end if;
  if exists (
    select 1 from media_catalogue.internal_sync_context ctx
    where ctx.transaction_id = pg_current_xact_id_if_assigned() and ctx.media_item_id = new.id
  ) then
    return null;
  end if;

  select * into mapped from media_catalogue.item_map where item_id = new.id;
  if not found then
    return null;
  end if;

  old_json := media_catalogue.item_descriptive_json(old);
  new_json := media_catalogue.item_descriptive_json(new);
  foreach field_name in array media_catalogue.descriptive_field_names() loop
    if (old_json -> field_name) is distinct from (new_json -> field_name) then
      changed_fields := array_append(changed_fields, field_name);
      changed_values := changed_values || jsonb_build_object(field_name, new_json -> field_name);
    end if;
  end loop;
  if coalesce(cardinality(changed_fields), 0) = 0 then
    return null;
  end if;

  select c.owner_id into owner_id from public.collections c where c.id = new.collection_id;
  if owner_id = actor and public.profile_is_active(actor) then
    select * into canonical from media_catalogue.media_titles where id = mapped.title_id;
    select * into personal from media_catalogue.user_media_titles
    where user_id = owner_id and title_id = mapped.title_id
    for update;

    prior_overrides := coalesce(personal.metadata_overrides, '{}'::jsonb);
    prior_snapshots := media_catalogue.capture_entry_snapshots(owner_id, mapped.title_id);
    next_overrides := prior_overrides;

    foreach field_name in array changed_fields loop
      if canonical.provisional_item_id is null then
        default_value := case
          when canonical.defaults ? field_name then canonical.defaults -> field_name
          when field_name = 'genres' then '[]'::jsonb
          else 'null'::jsonb
        end;
        if (changed_values -> field_name) is distinct from default_value then
          next_overrides := next_overrides || jsonb_build_object(field_name, changed_values -> field_name);
        else
          next_overrides := next_overrides - field_name;
        end if;
      else
        next_overrides := next_overrides || jsonb_build_object(field_name, changed_values -> field_name);
      end if;
    end loop;

    update media_catalogue.user_media_titles
    set metadata_overrides = next_overrides,
        managed_by_app = true,
        updated_at = statement_timestamp()
    where user_id = owner_id and title_id = mapped.title_id;

    perform media_catalogue.resolve_conflict_fields(owner_id, mapped.title_id, changed_fields);

    insert into media_catalogue.version_history (
      user_id, title_id, actor_id, action, source_item_id, prior_overrides, next_overrides, prior_entry_snapshots
    ) values (
      owner_id, mapped.title_id, actor, 'legacy_sync', new.id, prior_overrides, next_overrides, prior_snapshots
    );

    perform media_catalogue.mirror_effective_to_media_items(owner_id, mapped.title_id, null);
  else
    -- Collaborator or non-owner legacy edit stays scoped to this entry.
    update media_catalogue.item_map
    set entry_overrides = entry_overrides || changed_values
    where item_id = new.id;
  end if;

  return null;
end;
$$;

drop trigger if exists media_items_sync_legacy_edit_to_catalogue on public.media_items;
create trigger media_items_sync_legacy_edit_to_catalogue
after update of title, year, creator, director, description, poster_url, genres, runtime on public.media_items
for each row execute function public.sync_legacy_media_edit_to_catalogue();

-- 9. Updated Add Item, collaborative add, shelf copy, bulk import and backup RPCs.
create or replace function public.create_media_on_shelves(
  item_payload jsonb,
  shelf_ids uuid[],
  placement_preview boolean
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  draft public.media_items;
  created public.media_items;
  replayed boolean;
  catalogue_preview boolean := coalesce((item_payload->>'catalogue_preview')::boolean, false);
  catalogue_active boolean := public.feature_available('canonical_titles', catalogue_preview);
  requested_title_id uuid := nullif(item_payload->>'canonical_title_id', '')::uuid;
  requested_mode text := coalesce(nullif(item_payload->>'version_mode', ''), 'keep_existing');
  map_result jsonb := null;
  response jsonb;
begin
  draft := jsonb_populate_record(null::public.media_items, item_payload);
  if not public.can_manage_collection(draft.collection_id) then
    raise insufficient_privilege using message = 'Collection access required.';
  end if;
  if requested_mode not in ('keep_existing', 'replace_existing', 'use_defaults') then
    raise invalid_parameter_value using message = 'Unsupported version mode.';
  end if;

  insert into public.media_items(
    id, collection_id, library_id, title, type, year, creator, director,
    description, notes, poster_url, format, platforms, genres, runtime, owned, logged_on, star_rating, external_ids
  )
  values (
    coalesce(draft.id, gen_random_uuid()), draft.collection_id, draft.library_id, draft.title, draft.type, draft.year,
    draft.creator, draft.director, draft.description, draft.notes, draft.poster_url, draft.format,
    coalesce(draft.platforms, '{}'), coalesce(draft.genres, '{}'), draft.runtime, coalesce(draft.owned, false),
    draft.logged_on, draft.star_rating,
    media_catalogue.clean_external_ids(draft.type, draft.external_ids)
  )
  on conflict (id) do nothing
  returning * into created;

  replayed := not found;
  if replayed then
    select * into created from public.media_items
    where id = draft.id and collection_id = draft.collection_id and library_id = draft.library_id
      and contributor_id is null and public.can_manage_collection(collection_id);
    if not found then
      raise insufficient_privilege using message = 'Item could not be added to this collection.';
    end if;
  else
    perform public.change_media_shelf_memberships(created.id, shelf_ids, array[]::uuid[], null, false, placement_preview);
    if catalogue_active then
      map_result := media_catalogue.ensure_item_mapped(
        created,
        requested_title_id,
        false,
        requested_mode,
        auth.uid(),
        case when requested_mode = 'replace_existing' then 'import_replace' else 'import_create' end
      );
      select * into created from public.media_items where id = created.id;
    end if;
  end if;

  response := media_catalogue.effective_media_json(created, catalogue_active, true, false) || jsonb_build_object(
    'replayed', replayed,
    'memberships', coalesce((select jsonb_agg(to_jsonb(sm) order by sm.shelf_id)
      from public.shelf_media_items sm where sm.media_item_id = created.id), '[]'::jsonb)
  );
  if map_result is not null then
    response := response || jsonb_build_object(
      'affected_item_ids', map_result->'affected_item_ids',
      'affected_library_ids', map_result->'affected_library_ids'
    );
  end if;
  return response;
end;
$$;

create or replace function public.create_collaborative_shelf_item(target_shelf_id uuid, item_payload jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  target_shelf public.shelves;
  target_library public.libraries;
  item_type public.media_type;
  item_id uuid := (item_payload->>'id')::uuid;
  created public.media_items;
  replayed boolean;
  catalogue_preview boolean := coalesce((item_payload->>'catalogue_preview')::boolean, false);
  catalogue_active boolean := public.feature_available('canonical_titles', catalogue_preview);
  requested_title_id uuid := nullif(item_payload->>'canonical_title_id', '')::uuid;
begin
  if not public.profile_is_active(auth.uid()) then raise exception 'Approved active account required'; end if;
  select * into target_shelf from public.shelves where id = target_shelf_id and deleted_at is null for update;
  if not found then raise exception 'Active shelf collaboration required'; end if;
  perform 1 from public.shelf_collaborations collaboration
  where collaboration.shelf_id = target_shelf_id and collaboration.collaborator_id = auth.uid() and collaboration.active
  for update;
  if not found or not public.shelf_collaboration_is_active(target_shelf_id, auth.uid()) then
    raise exception 'Active shelf collaboration required';
  end if;
  select * into target_library from public.libraries
  where id = target_shelf.library_id and collection_id = target_shelf.collection_id and deleted_at is null;
  if not found then raise exception 'Active destination library required'; end if;
  begin item_type := (item_payload->>'type')::public.media_type;
  exception when others then raise exception 'Unsupported media type'; end;
  if trim(coalesce(item_payload->>'title', '')) = '' then raise exception 'Media title required'; end if;
  if not ((target_library.type = 'screen' and item_type in ('film', 'television'))
    or target_library.type::text = item_type::text
    or (target_library.type = 'other' and item_type = 'other')) then
    raise exception 'Media type is incompatible with this shelf';
  end if;

  insert into public.media_items(
    id, collection_id, library_id, type, title, year, notes, poster_url, creator, director, description,
    format, platforms, genres, runtime, owned, logged_on, external_ids, contributor_id, contributed_to_shelf_id
  ) values (
    coalesce(item_id, gen_random_uuid()), target_shelf.collection_id, target_shelf.library_id, item_type,
    trim(item_payload->>'title'),
    nullif(item_payload->>'year', '')::smallint, nullif(item_payload->>'notes', ''),
    nullif(item_payload->>'poster_url', ''), nullif(item_payload->>'creator', ''),
    nullif(item_payload->>'director', ''), nullif(item_payload->>'description', ''),
    nullif(item_payload->>'format', ''),
    case when jsonb_typeof(item_payload->'platforms') = 'array'
      then array(select jsonb_array_elements_text(item_payload->'platforms')) else '{}'::text[] end,
    case when jsonb_typeof(item_payload->'genres') = 'array'
      then array(select jsonb_array_elements_text(item_payload->'genres')) else '{}'::text[] end,
    nullif(item_payload->>'runtime', '')::integer, coalesce((item_payload->>'owned')::boolean, false),
    case when target_shelf.is_dated then nullif(item_payload->>'logged_on', '')::date end,
    media_catalogue.clean_external_ids(item_type, item_payload->'external_ids'),
    auth.uid(), target_shelf_id
  ) on conflict (id) do nothing returning * into created;

  replayed := not found;
  if replayed then
    select * into created from public.media_items
    where id = item_id and collection_id = target_shelf.collection_id
      and contributor_id = auth.uid() and contributed_to_shelf_id = target_shelf_id;
    if not found then raise insufficient_privilege using message = 'Item could not be added to this shelf.'; end if;
  else
    insert into public.shelf_media_items(shelf_id, media_item_id, position)
    values (target_shelf_id, created.id, public.next_media_shelf_position(target_shelf_id, false));
    perform public.reconcile_dated_shelf_positions(target_shelf_id);
    if catalogue_active then
      -- Collaborator contributions never overwrite the collection owner's personal version.
      perform media_catalogue.ensure_item_mapped(created, requested_title_id, true, 'keep_existing', auth.uid(), 'import_create');
    end if;
  end if;

  return media_catalogue.effective_media_json(created, catalogue_active, false, false) || jsonb_build_object(
    'replayed', replayed,
    'memberships', coalesce((select jsonb_agg(to_jsonb(sm))
      from public.shelf_media_items sm where sm.media_item_id = created.id and sm.shelf_id = target_shelf_id), '[]'::jsonb)
  );
end;
$$;

create or replace function public.import_media_to_shelves(
  source_media_item_id uuid,
  destination_collection_id uuid,
  destination_library_id uuid,
  shelf_ids uuid[],
  metadata_source text,
  existing_version_action text,
  overrides jsonb default '{}'::jsonb,
  share_token text default null,
  placement_preview boolean default false,
  catalogue_preview boolean default false,
  request_item_id uuid default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  inspection jsonb;
  dest_collection public.collections%rowtype;
  dest_library public.libraries%rowtype;
  base_details jsonb;
  safe_overrides jsonb := coalesce(overrides, '{}'::jsonb);
  descriptive_overrides jsonb := '{}'::jsonb;
  field_name text;
  merged_details jsonb := '{}'::jsonb;
  external_ids jsonb := '{}'::jsonb;
  item_payload jsonb;
  source_type public.media_type;
  version_mode text;
  has_canonical boolean;
  recipient_has_version boolean;
  canonical_title_id uuid;
  source_row public.media_items%rowtype;
begin
  if not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  if not public.feature_available('canonical_titles', catalogue_preview) then
    raise insufficient_privilege using message = 'Canonical titles are not enabled.';
  end if;
  if metadata_source not in ('canonical_default', 'source_snapshot') then
    raise invalid_parameter_value using message = 'Choose either canonical defaults or the source snapshot.';
  end if;
  if existing_version_action not in ('keep_existing', 'replace_existing') then
    raise invalid_parameter_value using message = 'Choose how to handle your existing version.';
  end if;
  if jsonb_typeof(safe_overrides) <> 'object' then
    raise invalid_parameter_value using message = 'Overrides must be a JSON object.';
  end if;

  select * into dest_collection from public.collections
  where id = destination_collection_id and owner_id = actor;
  if not found then
    raise insufficient_privilege using message = 'You must own the destination collection.';
  end if;

  select * into dest_library from public.libraries
  where id = destination_library_id and collection_id = destination_collection_id and deleted_at is null;
  if not found then
    raise invalid_parameter_value using message = 'Choose an active destination library.';
  end if;

  inspection := public.inspect_import_source(source_media_item_id, share_token, catalogue_preview);
  source_type := (inspection->>'media_type')::public.media_type;
  if not ((dest_library.type = 'screen' and source_type in ('film', 'television'))
    or dest_library.type::text = source_type::text
    or (dest_library.type = 'other' and source_type = 'other')) then
    raise invalid_parameter_value using message = 'The selected library does not match this media type.';
  end if;

  has_canonical := coalesce((inspection->>'has_canonical_defaults')::boolean, false);
  recipient_has_version := coalesce((inspection->>'recipient_has_version')::boolean, false);
  canonical_title_id := nullif(inspection->>'canonical_title_id', '')::uuid;

  base_details := case
    when metadata_source = 'canonical_default' and has_canonical then inspection->'canonical_defaults'
    else inspection->'source_snapshot'
  end;

  foreach field_name in array media_catalogue.descriptive_field_names() loop
    if safe_overrides ? field_name then
      descriptive_overrides := descriptive_overrides || jsonb_build_object(field_name, safe_overrides -> field_name);
    end if;
  end loop;
  if descriptive_overrides <> '{}'::jsonb and media_catalogue.valid_title_details(descriptive_overrides) is not true then
    raise invalid_parameter_value using message = 'Imported descriptive fields are invalid.';
  end if;

  foreach field_name in array media_catalogue.descriptive_field_names() loop
    if descriptive_overrides ? field_name then
      merged_details := merged_details || jsonb_build_object(field_name, descriptive_overrides -> field_name);
    elsif base_details ? field_name then
      merged_details := merged_details || jsonb_build_object(field_name, base_details -> field_name);
    elsif field_name = 'genres' then
      merged_details := merged_details || jsonb_build_object('genres', '[]'::jsonb);
    else
      merged_details := merged_details || jsonb_build_object(field_name, 'null'::jsonb);
    end if;
  end loop;

  select * into source_row from public.media_items where id = source_media_item_id;
  external_ids := media_catalogue.clean_external_ids(source_type, source_row.external_ids);

  version_mode := case
    when recipient_has_version and existing_version_action = 'keep_existing' then 'keep_existing'
    when recipient_has_version and existing_version_action = 'replace_existing'
      and metadata_source = 'canonical_default' and has_canonical and descriptive_overrides = '{}'::jsonb then 'use_defaults'
    when recipient_has_version and existing_version_action = 'replace_existing' then 'replace_existing'
    when metadata_source = 'canonical_default' and has_canonical and descriptive_overrides = '{}'::jsonb then 'use_defaults'
    else 'keep_existing'
  end;

  -- Strictly exclude source private state (notes, star_rating, owned, format,
  -- platforms, logged_on, priority, status). Only explicit recipient values pass.
  item_payload := jsonb_strip_nulls(jsonb_build_object(
    'id', request_item_id,
    'collection_id', destination_collection_id,
    'library_id', destination_library_id,
    'type', source_type,
    'canonical_title_id', canonical_title_id,
    'version_mode', version_mode,
    'catalogue_preview', catalogue_preview,
    'external_ids', external_ids,
    'notes', safe_overrides->'notes',
    'format', safe_overrides->'format',
    'platforms', case when jsonb_typeof(safe_overrides->'platforms') = 'array' then safe_overrides->'platforms' else '[]'::jsonb end,
    'owned', coalesce((safe_overrides->>'owned')::boolean, false),
    'logged_on', safe_overrides->'logged_on',
    'star_rating', safe_overrides->'star_rating'
  )) || merged_details;

  return public.create_media_on_shelves(item_payload, shelf_ids, placement_preview);
end;
$$;

create or replace function public.clone_media_to_library(
  source_media_id uuid,
  destination_library uuid,
  include_private boolean,
  preserve_deleted boolean default false
)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  copied_id uuid;
  destination_collection uuid;
  source public.media_items;
  source_details jsonb;
  catalogue_active boolean := public.feature_available('canonical_titles', false);
  source_title_id uuid;
  verified_title_id uuid;
begin
  select * into source from public.media_items where id = source_media_id;
  if not found then raise exception 'Source item is unavailable'; end if;
  select collection_id into destination_collection from public.libraries where id = destination_library;

  source_details := case when catalogue_active
    then media_catalogue.resolve_descriptive_details(source)
    else media_catalogue.item_descriptive_json(source)
  end;

  insert into public.media_items(
    collection_id, library_id, type, title, year, status, priority, notes, poster_url, creator, director,
    description, format, platforms, genres, rating, star_rating, owned, runtime, external_ids, logged_on, deleted_at
  ) values (
    destination_collection,
    destination_library,
    source.type,
    source_details->>'title',
    case when jsonb_typeof(source_details->'year') = 'number' then (source_details->>'year')::smallint end,
    case when include_private then source.status else null end,
    case when include_private then source.priority else null end,
    case when include_private then source.notes else null end,
    source_details->>'poster_url',
    source_details->>'creator',
    source_details->>'director',
    source_details->>'description',
    case when include_private then source.format else null end,
    case when include_private then source.platforms else '{}'::text[] end,
    coalesce(array(select value from jsonb_array_elements_text(source_details->'genres') where value is not null), '{}'::text[]),
    case when include_private then source.rating else null end,
    case when include_private then source.star_rating else null end,
    case when include_private then source.owned else false end,
    case when jsonb_typeof(source_details->'runtime') = 'number' then (source_details->>'runtime')::integer end,
    source.external_ids,
    case when include_private then source.logged_on else null end,
    case when preserve_deleted then source.deleted_at else null end
  ) returning id into copied_id;

  if catalogue_active then
    select im.title_id into source_title_id from media_catalogue.item_map im where im.item_id = source.id;
    if include_private and source_title_id is not null then
      -- Same owner copy/move: preserve link to the owner's title & version.
      insert into media_catalogue.item_map (
        item_id, user_id, title_id, legacy_evidence, legacy_details, legacy_star_rating, entry_overrides
      )
      select copied_id, im.user_id, im.title_id, im.legacy_evidence, source_details, source.star_rating, '{}'::jsonb
      from media_catalogue.item_map im where im.item_id = source.id;
      perform media_catalogue.mirror_effective_to_media_items(
        (select owner_id from public.collections where id = destination_collection),
        source_title_id,
        copied_id
      );
    else
      -- Cross-user copy: share verified canonical work only, never overwrite recipient's version.
      if source_title_id is not null then
        select id into verified_title_id from media_catalogue.media_titles
        where id = source_title_id and provisional_item_id is null;
      end if;
      perform media_catalogue.ensure_item_mapped(
        (select m from public.media_items m where m.id = copied_id),
        verified_title_id,
        false,
        'keep_existing',
        auth.uid(),
        'import_create'
      );
    end if;
  end if;

  perform public.append_media_activity(
    case when preserve_deleted then 'media_library_moved' else 'media_copied' end,
    statement_timestamp(), (select m from public.media_items m where m.id = copied_id),
    null, null, destination_library,
    case when include_private then jsonb_build_object('media_item_id', source.id, 'library_id', source.library_id) end,
    jsonb_build_object('media_item_id', copied_id, 'library_id', destination_library)
  );
  return copied_id;
end;
$$;

create or replace function public.bulk_import_media_with_placement(
  target_collection_id uuid,
  target_shelf_ids uuid[],
  target_section public.media_section,
  import_items jsonb,
  placement_preview boolean
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  entry jsonb;
  item_title text;
  item_type public.media_type;
  created_id uuid;
  target_library uuid;
  imported_ids uuid[] := array[]::uuid[];
  skipped_count integer := 0;
  catalogue_active boolean := public.feature_available('canonical_titles', false);
begin
  if jsonb_typeof(import_items) <> 'array' or jsonb_array_length(import_items) = 0 then
    raise exception 'Import must contain at least one item';
  end if;
  if jsonb_array_length(import_items) > 250 then
    raise exception 'A single import is limited to 250 items';
  end if;
  if coalesce(cardinality(target_shelf_ids), 0) = 0 then
    raise exception 'Choose at least one shelf';
  end if;
  if cardinality(target_shelf_ids) <> (select count(distinct id) from unnest(target_shelf_ids) selected(id)) then
    raise exception 'A shelf can only be selected once';
  end if;
  if not public.owns_active_collection(target_collection_id) then
    raise exception 'Only the active collection owner can import media';
  end if;
  perform s.id from public.shelves s where s.id = any(target_shelf_ids) order by s.id for update;
  select library_id into target_library from public.shelves where id = target_shelf_ids[1] and deleted_at is null;
  if target_library is null or exists(
    select 1 from unnest(target_shelf_ids) selected(id) where not exists(
      select 1 from public.shelves s where s.id = selected.id and s.collection_id = target_collection_id
        and s.library_id = target_library and s.deleted_at is null
    )
  ) then
    raise exception 'Every selected shelf must belong to the same active library';
  end if;

  for entry in select value from jsonb_array_elements(import_items) loop
    item_title := trim(entry->>'title');
    begin item_type := (entry->>'type')::public.media_type;
    exception when others then raise exception 'Invalid media type in import'; end;
    if item_title is null or item_title = '' then raise exception 'Every imported item needs a title'; end if;
    if not exists(select 1 from public.libraries l where l.id = target_library and (
      (l.type = 'screen' and item_type in ('film', 'television')) or l.type::text = item_type::text
    )) then raise exception 'Import contains a media type outside the destination library'; end if;
    if exists(
      select 1 from public.media_items m
      where m.library_id = target_library and m.type = item_type and m.deleted_at is null
        and lower(trim(case when catalogue_active
          then media_catalogue.resolve_descriptive_details(m)->>'title'
          else m.title end)) = lower(item_title)
    ) then
      skipped_count := skipped_count + 1;
      continue;
    end if;

    insert into public.media_items(collection_id, library_id, type, title, platforms, genres)
    values (target_collection_id, target_library, item_type, item_title, '{}', '{}')
    returning id into created_id;

    if catalogue_active then
      perform media_catalogue.ensure_item_mapped(
        (select m from public.media_items m where m.id = created_id),
        null, false, 'keep_existing', auth.uid(), 'import_create'
      );
    end if;
    imported_ids := array_append(imported_ids, created_id);
  end loop;

  insert into public.shelf_media_items(shelf_id, media_item_id, position)
  select s.id, incoming.id,
    case when public.prepend_on_shelf(s.is_dated, placement_preview)
      then public.next_media_shelf_position(s.id, placement_preview) - cardinality(imported_ids)
      else public.next_media_shelf_position(s.id, placement_preview) - 1 end + incoming.ordinal
  from public.shelves s
  cross join unnest(imported_ids) with ordinality incoming(id, ordinal)
  where s.id = any(target_shelf_ids);

  perform public.reconcile_dated_shelf_positions(s.id)
  from public.shelves s where s.id = any(target_shelf_ids) and s.is_dated and s.date_order <> 'manual'
  order by s.id;

  return jsonb_build_object('imported', cardinality(imported_ids), 'skipped', skipped_count);
end;
$$;

create or replace function public.import_collection_backup(
  target_collection_id uuid,
  backup jsonb
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  entry jsonb;
  shelf_entry jsonb;
  shelf_key text;
  shelf_section public.media_section;
  restored_shelf_id uuid;
  shelf_map jsonb := '{}'::jsonb;
  item_key text;
  item_type public.media_type;
  backup_database_id uuid;
  restored_media_id uuid;
  membership_key text;
  membership_position numeric(12, 6);
  shelf_count integer := 0;
  media_count integer := 0;
  membership_count integer := 0;
  catalogue_active boolean := public.feature_available('canonical_titles', false);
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

    for shelf_entry in select value from jsonb_array_elements(backup->'shelves')
    loop
      shelf_key := trim(shelf_entry->>'shelf_id');
      if shelf_key is null or shelf_key = '' or trim(coalesce(shelf_entry->>'name', '')) = '' then
        raise exception 'Backup contains an invalid shelf';
      end if;
      begin shelf_section := (shelf_entry->>'section')::public.media_section;
      exception when others then raise exception 'Backup contains an invalid shelf section'; end;

      insert into public.shelves as current_shelf (
        collection_id, section, name, position, deleted_at,
        is_required, show_in_main_watchlist, main_watchlist_position
      ) values (
        target_collection_id,
        shelf_section,
        trim(shelf_entry->>'name'),
        coalesce((shelf_entry->>'position')::numeric, 1000),
        case when coalesce((shelf_entry->>'required')::boolean, false) then null else (shelf_entry->>'deleted_at')::timestamptz end,
        coalesce((shelf_entry->>'required')::boolean, false),
        shelf_section = 'screen' and coalesce((shelf_entry->>'showInMainWatchlist')::boolean, false),
        (shelf_entry->>'mainWatchlistPosition')::numeric
      )
      on conflict (collection_id, section, name) do update set
        position = excluded.position,
        deleted_at = case when current_shelf.is_required or excluded.is_required then null else excluded.deleted_at end,
        is_required = current_shelf.is_required or excluded.is_required,
        show_in_main_watchlist = case when shelf_entry ? 'showInMainWatchlist' then excluded.show_in_main_watchlist else current_shelf.show_in_main_watchlist end,
        main_watchlist_position = case when shelf_entry ? 'mainWatchlistPosition' then excluded.main_watchlist_position else current_shelf.main_watchlist_position end
      returning id into restored_shelf_id;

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

      backup_database_id := null;
      begin backup_database_id := nullif(entry->>'database_id', '')::uuid;
      exception when others then backup_database_id := null; end;

      if backup_database_id is not null then
        update public.media_items
        set legacy_id = coalesce(legacy_id, item_key)
        where id = backup_database_id and collection_id = target_collection_id;
      end if;

      insert into public.media_items as current_media (
        collection_id, legacy_id, type, title, year, status, priority, notes,
        poster_url, creator, director, description, format, platforms, genres,
        rating, star_rating, owned, runtime, external_ids, deleted_at
      ) values (
        target_collection_id,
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
        (entry->>'deleted_at')::timestamptz
      )
      on conflict (collection_id, legacy_id) do update set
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
        deleted_at = excluded.deleted_at
      returning id into restored_media_id;

      if catalogue_active and not exists (select 1 from media_catalogue.item_map where item_id = restored_media_id) then
        perform media_catalogue.ensure_item_mapped(
          (select m from public.media_items m where m.id = restored_media_id),
          null, false, 'keep_existing', auth.uid(), 'import_create'
        );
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

    return jsonb_build_object(
      'ok', true,
      'shelves', shelf_count,
      'media', media_count,
      'memberships', membership_count
    );
  exception when others then
    return jsonb_build_object('ok', false, 'error', sqlerrm, 'code', sqlstate);
  end;
end;
$$;

-- 10. Strict privileges: keep media_catalogue completely private, grant only public RPCs.
revoke all on all tables in schema media_catalogue from public, anon, authenticated, service_role;
revoke all on all sequences in schema media_catalogue from public, anon, authenticated, service_role;
revoke all on all functions in schema media_catalogue from public, anon, authenticated, service_role;

revoke all on function public.sync_legacy_media_edit_to_catalogue() from public, anon, authenticated;
revoke all on function public.clone_media_to_library(uuid, uuid, boolean, boolean) from public, anon, authenticated;
revoke all on function public.ensure_provider_canonical_title(public.media_type, text, text, jsonb, text) from public, anon, authenticated;
grant execute on function public.ensure_provider_canonical_title(public.media_type, text, text, jsonb, text) to service_role;

revoke all on function public.load_collection_library(uuid, uuid, boolean) from public;
grant execute on function public.load_collection_library(uuid, uuid, boolean) to anon, authenticated;

revoke all on function public.load_collection_section(uuid, public.media_section, boolean) from public;
grant execute on function public.load_collection_section(uuid, public.media_section, boolean) to anon, authenticated;

revoke all on function public.sanitized_collection_library_snapshot(uuid) from public, anon, authenticated;

revoke all on function public.load_effective_media_items(uuid[], boolean) from public;
grant execute on function public.load_effective_media_items(uuid[], boolean) to anon, authenticated;

revoke all on function public.load_effective_media_details(uuid, boolean) from public;
grant execute on function public.load_effective_media_details(uuid, boolean) to anon, authenticated;

revoke all on function public.load_effective_section_details(uuid, public.media_section, uuid, boolean) from public;
grant execute on function public.load_effective_section_details(uuid, public.media_section, uuid, boolean) to anon, authenticated;

revoke all on function public.get_media_item_version_context(uuid, boolean) from public, anon;
grant execute on function public.get_media_item_version_context(uuid, boolean) to authenticated;

revoke all on function public.search_canonical_titles(text, public.media_type[], integer, boolean) from public, anon;
grant execute on function public.search_canonical_titles(text, public.media_type[], integer, boolean) to authenticated;

revoke all on function public.get_canonical_title_for_viewer(uuid, boolean) from public, anon;
grant execute on function public.get_canonical_title_for_viewer(uuid, boolean) to authenticated;

revoke all on function public.inspect_import_source(uuid, text, boolean) from public, anon;
grant execute on function public.inspect_import_source(uuid, text, boolean) to authenticated;

revoke all on function public.update_canonical_title_defaults(uuid, jsonb, text, boolean) from public, anon;
grant execute on function public.update_canonical_title_defaults(uuid, jsonb, text, boolean) to authenticated;

revoke all on function public.save_media_item_details(uuid, jsonb, text[], boolean, boolean) from public, anon;
grant execute on function public.save_media_item_details(uuid, jsonb, text[], boolean, boolean) to authenticated;

revoke all on function public.create_media_on_shelves(jsonb, uuid[], boolean) from public, anon;
grant execute on function public.create_media_on_shelves(jsonb, uuid[], boolean) to authenticated;

revoke all on function public.create_collaborative_shelf_item(uuid, jsonb) from public, anon;
grant execute on function public.create_collaborative_shelf_item(uuid, jsonb) to authenticated;

revoke all on function public.import_media_to_shelves(uuid, uuid, uuid, uuid[], text, text, jsonb, text, boolean, boolean, uuid) from public, anon;
grant execute on function public.import_media_to_shelves(uuid, uuid, uuid, uuid[], text, text, jsonb, text, boolean, boolean, uuid) to authenticated;

revoke all on function public.bulk_import_media_with_placement(uuid, uuid[], public.media_section, jsonb, boolean) from public, anon;
grant execute on function public.bulk_import_media_with_placement(uuid, uuid[], public.media_section, jsonb, boolean) to authenticated;

revoke all on function public.import_collection_backup(uuid, jsonb) from public, anon;
grant execute on function public.import_collection_backup(uuid, jsonb) to authenticated;

notify pgrst, 'reload schema';
commit;
