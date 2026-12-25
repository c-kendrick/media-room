begin;

create or replace function media_catalogue.valid_title_details(details jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select case when jsonb_typeof(details) = 'object' then not exists (
    select from jsonb_each(details) as field(key, value)
    where case field.key
      when 'title' then jsonb_typeof(value) <> 'string' or btrim(value #>> '{}') = ''
      when 'year' then value <> 'null' and not (value #>> '{}' ~ '^[0-9]{4}$' and jsonb_typeof(value) = 'number')
      when 'runtime' then case
        when value = 'null' then false
        when jsonb_typeof(value) = 'number' and value #>> '{}' ~ '^[1-9][0-9]{0,9}$'
          then (value #>> '{}')::numeric > 2147483647
        else true
      end
      when 'genres' then case when jsonb_typeof(value) = 'array'
        then exists (select from jsonb_array_elements(value) as genre(entry) where jsonb_typeof(entry) <> 'string')
        else true end
      when 'alternate_titles' then case when jsonb_typeof(value) = 'array'
        then exists (select from jsonb_array_elements(value) as title(entry) where jsonb_typeof(entry) <> 'string')
        else true end
      else field.key not in ('creator', 'director', 'description', 'poster_url')
        or jsonb_typeof(value) not in ('string', 'null')
    end
  ) else false end;
$$;

create or replace function public.import_collection_backup(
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
        elsif (seen_rating->>'conflict')::boolean is not true and (seen_rating->'value') is distinct from coalesce(to_jsonb(entry_rating), 'null'::jsonb) then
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
  escaped_query text := replace(replace(replace(cleaned_query, chr(92), chr(92) || chr(92)), '%', chr(92) || '%'), '_', chr(92) || '_');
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
    with ranked as materialized (
      select mt.*,
        mt.defaults->>'title' as title_text,
        case
          when lower(mt.defaults->>'title') = lower(cleaned_query) then 0
          when lower(mt.defaults->>'title') like lower(escaped_query) || '%' escape chr(92) then 1
          else 2
        end as match_rank
      from media_catalogue.media_titles mt
      where mt.provisional_item_id is null
        and (target_types is null or cardinality(target_types) = 0 or mt.media_type = any(target_types))
        and (
          mt.defaults->>'title' ilike '%' || escaped_query || '%' escape chr(92)
          or exists (
            select 1 from jsonb_array_elements_text(
              case when jsonb_typeof(mt.defaults->'alternate_titles') = 'array' then mt.defaults->'alternate_titles' else '[]'::jsonb end
            ) as alt(val)
            where alt.val ilike '%' || escaped_query || '%' escape chr(92)
          )
        )
      order by match_rank, lower(mt.defaults->>'title'), mt.id
      limit limit_count
    )
    select jsonb_agg(row_data order by match_rank, lower(title_text), title_id)
    from (
      select mt.id as title_id, mt.title_text, mt.match_rank,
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
      from ranked mt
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
    ) hydrated
  ), '[]'::jsonb);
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

  -- Lock the shared owner version before any sibling row. The rating RPC already
  -- locks this row before updating the same set of entries.
  if catalogue_active then
    perform 1 from media_catalogue.item_map im
    join media_catalogue.user_media_titles uv using (user_id, title_id)
    where im.item_id = target_media_item_id and im.user_id = actor
    for update of uv;
  end if;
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
    'item', media_catalogue.effective_media_json(updated_item, true, is_owner, false, public.feature_available('canonical_identity', false)),
    'scope', case when is_owner then 'owner' when is_collaborator then 'collaborator' else 'admin_entry' end,
    'title_id', case when is_owner then mapped.title_id end,
    'affected_item_ids', affected_item_ids,
    'affected_library_ids', affected_library_ids
  );
end;
$$;

-- Keep automatic enrichment distinct from explicit poster replacement.
create or replace function public.save_enrichment_if_blank(
  target_media_item_id uuid,
  changes jsonb,
  catalogue_preview boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  item public.media_items%rowtype;
  owner_id uuid;
  effective jsonb;
  applicable jsonb;
  catalogue_active boolean := public.feature_available('canonical_titles', catalogue_preview);
begin
  if not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  if jsonb_typeof(changes) <> 'object' or changes is null or exists (
    select 1 from jsonb_object_keys(changes) k
    where k not in ('year', 'creator', 'director', 'description', 'poster_url', 'format', 'platforms', 'genres', 'runtime')
  ) then
    raise invalid_parameter_value using message = 'Invalid enrichment fields.';
  end if;

  if catalogue_active then
    perform 1 from media_catalogue.item_map im
    join media_catalogue.user_media_titles uv using (user_id, title_id)
    where im.item_id = target_media_item_id and im.user_id = actor
    for update of uv;
  end if;
  select * into item from public.media_items m where m.id = target_media_item_id for update of m;
  if not found or not public.media_social_item_is_visible(item) then
    raise insufficient_privilege using message = 'Visible active media item required.';
  end if;
  select c.owner_id into strict owner_id from public.collections c where c.id = item.collection_id;
  if actor <> owner_id and not public.is_admin() and not coalesce(
    actor = item.contributor_id and item.contributed_to_shelf_id is not null
      and public.shelf_collaboration_is_active(item.contributed_to_shelf_id, actor)
      and public.collaborative_media_membership_is_valid(item.id, item.contributed_to_shelf_id, actor),
    false
  ) then
    raise insufficient_privilege using message = 'Item enrichment access is required.';
  end if;

  effective := media_catalogue.effective_media_json(item, catalogue_active, false, false);
  select coalesce(jsonb_object_agg(field.key, field.value), '{}'::jsonb) into applicable
  from jsonb_each(changes) field
  where (effective->field.key is null or effective->field.key in ('null'::jsonb, '[]'::jsonb)
    or (jsonb_typeof(effective->field.key) = 'string' and btrim(effective->>field.key) = ''))
    and field.value not in ('null'::jsonb, '[]'::jsonb)
    and (jsonb_typeof(field.value) <> 'string' or btrim(field.value #>> '{}') <> '');

  if applicable = '{}'::jsonb then
    return '{"applied":{},"affected_item_ids":[],"affected_library_ids":[]}'::jsonb;
  end if;
  return public.save_media_item_details(item.id, applicable, array[]::text[], false, catalogue_preview)
    || jsonb_build_object('applied', applicable);
end;
$$;

revoke all on function public.save_enrichment_if_blank(uuid, jsonb, boolean) from public, anon;
grant execute on function public.save_enrichment_if_blank(uuid, jsonb, boolean) to authenticated;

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
  rating_result jsonb;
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
      rating_result := media_catalogue.apply_canonical_star_rating(
        owner_user_id, resolved_title_id, target_item.star_rating, target_item, false
      );
    end if;
  end if;

  return jsonb_build_object('title_id', resolved_title_id) || mirror_result
    || case when rating_result is not null
      then jsonb_build_object('rating_affected_item_ids', rating_result->'affected_item_ids') else '{}'::jsonb end;
end;
$$;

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

  response := media_catalogue.effective_media_json(created, catalogue_active, true, false, public.feature_available('canonical_identity', false)) || jsonb_build_object(
    'replayed', replayed,
    'memberships', coalesce((select jsonb_agg(to_jsonb(sm) order by sm.shelf_id)
      from public.shelf_media_items sm where sm.media_item_id = created.id), '[]'::jsonb)
  );
  if map_result is not null then
    response := response || jsonb_build_object(
      'affected_item_ids', map_result->'affected_item_ids',
      'affected_library_ids', map_result->'affected_library_ids',
      'rating_affected_item_ids', map_result->'rating_affected_item_ids'
    );
  end if;
  return response;
end;
$$;

create or replace function public.respond_watchlist_request(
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
  removed_legacy integer := 0;
  removed_canonical integer := 0;
  removed_event uuid;
  txid xid8 := pg_current_xact_id();
  stamp_now timestamptz := statement_timestamp();
begin
  if not public.profile_is_active(auth.uid()) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  select * into wr from public.watchlist_requests
  where id = target_request_id and target_user_id = auth.uid() and status = 'pending'
  for update;
  if not found then raise exception 'Pending request not found'; end if;
  select * into target_media from public.media_items where id = wr.media_item_id and deleted_at is null;
  if not found or not public.media_social_item_is_visible(target_media) then
    raise insufficient_privilege using message = 'Visible active media item required.';
  end if;
  if wr.club_id is not null and not exists (
    select 1 from public.club_memberships mine
    join public.club_memberships theirs using (club_id)
    join public.clubs cl on cl.id = mine.club_id and cl.owner_id = theirs.user_id
    where mine.club_id = wr.club_id and mine.user_id = auth.uid() and theirs.user_id = wr.requester_id
      and public.profile_is_active(theirs.user_id)
  ) then
    raise insufficient_privilege using message = 'Club participation is required.';
  end if;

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
      where user_id = auth.uid() and kind = 'priority' and work_key = wr.stamp_work_key
        and (not identity_active or not coalesce(media_catalogue.is_verified_title(req_title_id), false)
          or media_catalogue.legacy_mirror_matches_title(auth.uid(), 'priority', wr.stamp_work_key, req_title_id));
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
        and case when identity_active and media_catalogue.is_verified_title(req_title_id)
          then exists (
            select 1 from media_catalogue.watchlist_request_titles t where t.request_id = r.id and t.title_id = req_title_id
          ) or r.id = wr.id
          else r.stamp_work_key = wr.stamp_work_key
        end;
    elsif response = 'clear_stamp' then
      if not identity_active then
        perform media_catalogue.sync_legacy_reaction_mirror(auth.uid(), 'priority', wr.stamp_work_key, null);
      end if;
      insert into media_catalogue.reaction_sync_context (transaction_id, user_id, kind, work_key)
      select txid, auth.uid(), 'priority', mr.work_key
      from public.media_reactions mr
      where mr.user_id = auth.uid() and mr.kind = 'priority'
        and case when identity_active and media_catalogue.is_verified_title(req_title_id)
          then media_catalogue.legacy_mirror_matches_title(auth.uid(), 'priority', mr.work_key, req_title_id)
          else mr.work_key = wr.stamp_work_key
        end
      on conflict do nothing;

      delete from public.media_reactions mr
      where mr.user_id = auth.uid() and mr.kind = 'priority'
        and case when identity_active and media_catalogue.is_verified_title(req_title_id)
          then media_catalogue.legacy_mirror_matches_title(auth.uid(), 'priority', mr.work_key, req_title_id)
          else mr.work_key = wr.stamp_work_key
        end;

      get diagnostics removed_legacy = row_count;

      delete from media_catalogue.reaction_sync_context where transaction_id = txid and user_id = auth.uid() and kind = 'priority';

      if identity_active and req_title_id is not null then
        delete from media_catalogue.title_reactions
        where user_id = auth.uid() and kind = 'priority' and title_id = req_title_id;
        get diagnostics removed_canonical = row_count;
      end if;

      if removed_legacy + removed_canonical > 0 and stamp_now >= public.media_activity_starts_at() then
        insert into public.media_activity_events (
          actor_id, activity_type, media_type, work_key, work_snapshot, occurred_on, recorded_at
        ) values (
          auth.uid(), 'priority_removed', target_media.type::text, wr.stamp_work_key,
          jsonb_strip_nulls(jsonb_build_object('title', target_media.title, 'year', target_media.year)),
          (stamp_now at time zone 'Australia/Sydney')::date, stamp_now
        ) returning id into removed_event;
        if req_title_id is not null then
          insert into media_catalogue.activity_event_titles (event_id, title_id) values (removed_event, req_title_id)
          on conflict (event_id) do nothing;
        end if;
      end if;

      delete from public.media_interest i using public.media_items m
      where i.media_item_id = m.id and i.user_id = auth.uid()
        and case when identity_active and media_catalogue.is_verified_title(req_title_id)
          then media_catalogue.resolve_item_title_id(m) = req_title_id
          else public.media_reaction_work_key(m.type::text, m.title, m.year) = wr.stamp_work_key
        end;

      update public.watchlist_requests r set status = 'accepted', final_response = response,
        resolved_at = stamp_now, updated_at = stamp_now
      where r.request_type = 'priority_stamp_removal' and r.target_user_id = auth.uid()
        and r.status = 'pending'
        and case when identity_active and media_catalogue.is_verified_title(req_title_id)
          then exists (
            select 1 from media_catalogue.watchlist_request_titles t where t.request_id = r.id and t.title_id = req_title_id
          ) or r.id = wr.id
          else r.stamp_work_key = wr.stamp_work_key
        end;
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

-- Compare provider-style lists of full names without guessing about initials,
-- single names, surname-first punctuation or mismatched memberships.
create or replace function media_catalogue.comparable_director_set(directors text)
returns text[] language sql immutable set search_path = '' as $$
  select array_agg(name order by name)
  from (
    select media_catalogue.normalize_match_text(part) as name
    from regexp_split_to_table(directors, '\s*[,;]\s*') part
  ) names
  having count(*) > 1 and count(distinct name) = count(*)
    and bool_and(name ~ '[^[:space:]]+[[:space:]]+[^[:space:]]+');
$$;
revoke all on function media_catalogue.comparable_director_set(text) from public, anon, authenticated;

create or replace function media_catalogue.item_matches_canonical_corroboration(
  item public.media_items,
  target_defaults jsonb
)
returns boolean
language sql
immutable
set search_path = ''
as $$
  with norm as (
    select
      media_catalogue.normalize_match_text(item.title) as item_title,
      media_catalogue.normalize_match_text(target_defaults->>'title') as canon_title,
      media_catalogue.normalize_match_text(coalesce(nullif(btrim(item.director), ''), item.creator)) as item_creator,
      media_catalogue.normalize_match_text(coalesce(nullif(btrim(target_defaults->>'director'), ''), target_defaults->>'creator')) as canon_creator,
      media_catalogue.tmdb_poster_path(item.poster_url) as item_poster,
      media_catalogue.tmdb_poster_path(target_defaults->>'poster_url') as canon_poster
  ), evidence as (
    select norm.*, coalesce(norm.item_creator = norm.canon_creator, false)
      or coalesce(media_catalogue.comparable_director_set(item.director) =
        media_catalogue.comparable_director_set(target_defaults->>'director'), false) as creator_matches
    from norm
  )
  select
    item.year is not null
    and jsonb_typeof(target_defaults->'year') = 'number'
    and (target_defaults->>'year')::integer = item.year
    and norm.item_title is not null
    and (
      norm.item_title = norm.canon_title
      or (
        jsonb_typeof(target_defaults->'alternate_titles') = 'array'
        and exists (
          select 1
          from jsonb_array_elements_text(target_defaults->'alternate_titles') as alt(val)
          where media_catalogue.normalize_match_text(alt.val) = norm.item_title
        )
      )
    )
    and not (norm.item_creator is not null and norm.canon_creator is not null and not norm.creator_matches)
    and (
      (norm.item_creator is not null and norm.canon_creator is not null and norm.creator_matches)
      or (norm.item_poster is not null and norm.canon_poster is not null and norm.item_poster = norm.canon_poster)
    )
  from evidence norm;
$$;

create or replace function media_catalogue.relink_reviewed_provisional_items(
  target_item_ids uuid[] default null,
  acting_user_id uuid default null
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  grp record;
  target_mt media_catalogue.media_titles%rowtype;
  target_umt media_catalogue.user_media_titles%rowtype;
  has_target_umt boolean;
  prior_overrides jsonb;
  next_overrides jsonb;
  desired_agreed jsonb;
  disputed_fields text[];
  field_name text;
  distinct_vals jsonb;
  distinct_ratings text[];
  single_rating numeric;
  next_rating numeric;
  next_rating_status text;
  prior_snapshots jsonb;
  relinked_item_ids uuid[];
  old_title_ids uuid[];
  first_item_id uuid;
  old_id uuid;
  total_relinked integer := 0;
  total_merged_versions integer := 0;
  total_meta_conflicts integer := 0;
  total_rating_conflicts integer := 0;
  total_migrated_reactions integer := 0;
  total_migrated_activity integer := 0;
  total_removed_provisionals integer := 0;
  affected_rows integer;
begin
  perform pg_advisory_xact_lock(244, 2);

  for grp in
    select
      im.user_id,
      r.title_id as target_title_id,
      array_agg(im.item_id order by im.item_id) as item_ids,
      array_agg(distinct im.title_id order by im.title_id) as old_ids
    from media_catalogue.reviewed_links r
    join media_catalogue.item_map im on im.item_id = r.item_id
    join media_catalogue.media_titles old_mt
      on old_mt.id = im.title_id and old_mt.provisional_item_id = im.item_id
    join media_catalogue.media_titles t_mt
      on t_mt.id = r.title_id and t_mt.provisional_item_id is null
    join public.media_items m
      on m.id = r.item_id and m.type = t_mt.media_type
    join media_catalogue.legacy_evidence le
      on le.item_id = r.item_id and le.identity_evidence = r.expected_evidence
    where (target_item_ids is null or r.item_id = any(target_item_ids))
      and exists (
        select 1 from media_catalogue.title_identities ti where ti.title_id = t_mt.id
      )
      and not exists (
        select 1
        from jsonb_to_recordset(coalesce(le.work_claims, '[]'::jsonb)) as claim(provider text, work_id text)
        where not exists (
          select 1
          from media_catalogue.title_identities ti
          where ti.title_id = t_mt.id
            and ti.provider = claim.provider
            and ti.work_id = claim.work_id
        )
      )
    group by im.user_id, r.title_id
    order by im.user_id, r.title_id
  loop
    relinked_item_ids := grp.item_ids;
    old_title_ids := grp.old_ids;
    first_item_id := relinked_item_ids[1];

    select * into strict target_mt
    from media_catalogue.media_titles
    where id = grp.target_title_id
    for update;

    select * into target_umt
    from media_catalogue.user_media_titles
    where user_id = grp.user_id and title_id = grp.target_title_id
    for update;
    has_target_umt := found;
    prior_overrides := case when has_target_umt then target_umt.metadata_overrides else '{}'::jsonb end;

    perform 1
    from media_catalogue.item_map
    where item_id = any(relinked_item_ids)
    order by item_id
    for update;

    perform 1
    from media_catalogue.user_media_titles
    where user_id = grp.user_id and title_id = any(old_title_ids)
    order by title_id
    for update;

    select coalesce(jsonb_agg(
      jsonb_build_object(
        'item_id', im.item_id,
        'old_title_id', im.title_id,
        'legacy_details', im.legacy_details,
        'legacy_star_rating', im.legacy_star_rating,
        'current_star_rating', m.star_rating,
        'review_evidence', r.evidence_ref
      ) order by im.item_id
    ), '[]'::jsonb)
    into prior_snapshots
    from media_catalogue.item_map im
    join media_catalogue.reviewed_links r on r.item_id = im.item_id
    join public.media_items m on m.id = im.item_id
    where im.item_id = any(relinked_item_ids);

    if has_target_umt and target_umt.managed_by_app then
      next_overrides := target_umt.metadata_overrides;
      next_rating := target_umt.star_rating;
      next_rating_status := target_umt.rating_status;

      if target_umt.rating_status = 'unrated' then
        select array_agg(distinct coalesce(m.star_rating::text, '__NULL__'))
        into distinct_ratings
        from public.media_items m
        where m.id = any(relinked_item_ids);

        if coalesce(array_length(distinct_ratings, 1), 0) = 1 and distinct_ratings[1] <> '__NULL__' then
          next_rating := distinct_ratings[1]::numeric;
          next_rating_status := 'consistent';
        elsif cardinality(distinct_ratings) > 1 then
          next_rating := null;
          next_rating_status := 'conflict';
        end if;
      end if;

      update media_catalogue.user_media_titles
      set star_rating = next_rating,
          rating_status = next_rating_status,
          updated_at = statement_timestamp()
      where user_id = grp.user_id and title_id = grp.target_title_id
        and (star_rating is distinct from next_rating or rating_status is distinct from next_rating_status);
    else
      desired_agreed := '{}'::jsonb;
      disputed_fields := array[]::text[];

      foreach field_name in array media_catalogue.descriptive_field_names() loop
        with combined_items as (
          select
            case
              when has_target_umt and target_umt.metadata_overrides ? field_name then target_umt.metadata_overrides -> field_name
              when im.legacy_details ? field_name then im.legacy_details -> field_name
              when field_name = 'genres' then '[]'::jsonb
              else 'null'::jsonb
            end as val
          from media_catalogue.item_map im
          join public.media_items existing on existing.id = im.item_id
          where im.user_id = grp.user_id and im.title_id = grp.target_title_id
          union all
          select
            case
              when old_umt.managed_by_app and old_umt.metadata_overrides ? field_name then old_umt.metadata_overrides -> field_name
              when im.legacy_details ? field_name then im.legacy_details -> field_name
              when field_name = 'genres' then '[]'::jsonb
              else 'null'::jsonb
            end as val
          from media_catalogue.item_map im
          left join media_catalogue.user_media_titles old_umt
            on old_umt.user_id = im.user_id and old_umt.title_id = im.title_id
          where im.item_id = any(relinked_item_ids)
        )
        select coalesce(jsonb_agg(distinct val), '[]'::jsonb)
        into distinct_vals
        from combined_items;

        if jsonb_array_length(distinct_vals) = 1 then
          desired_agreed := desired_agreed || jsonb_build_object(field_name, distinct_vals -> 0);
        elsif jsonb_array_length(distinct_vals) > 1 then
          disputed_fields := array_append(disputed_fields, field_name);
        end if;
      end loop;

      next_overrides := '{}'::jsonb;
      if desired_agreed <> '{}'::jsonb then
        select coalesce(jsonb_object_agg(entry.key, entry.value), '{}'::jsonb)
        into next_overrides
        from jsonb_each(media_catalogue.minimal_overrides_for_defaults(desired_agreed, target_mt.defaults)) as entry(key, value)
        where desired_agreed ? entry.key;
      end if;

      with combined_ratings as (
        select m.star_rating
        from media_catalogue.item_map im
        join public.media_items m on m.id = im.item_id
        where im.user_id = grp.user_id and im.title_id = grp.target_title_id
        union all
        select m.star_rating
        from public.media_items m
        where m.id = any(relinked_item_ids)
      )
      select array_agg(distinct coalesce(star_rating::text, '__NULL__'))
      into distinct_ratings
      from combined_ratings;

      if coalesce(array_length(distinct_ratings, 1), 0) = 0
        or (array_length(distinct_ratings, 1) = 1 and distinct_ratings[1] = '__NULL__') then
        next_rating := null;
        next_rating_status := 'unrated';
      elsif array_length(distinct_ratings, 1) = 1 then
        single_rating := distinct_ratings[1]::numeric;
        next_rating := single_rating;
        next_rating_status := 'consistent';
      else
        next_rating := null;
        next_rating_status := 'conflict';
      end if;

      insert into media_catalogue.user_media_titles (
        user_id, title_id, metadata_overrides, star_rating, rating_status, managed_by_app, updated_at
      ) values (
        grp.user_id, grp.target_title_id, next_overrides, next_rating, next_rating_status, false, statement_timestamp()
      )
      on conflict (user_id, title_id) do update set
        metadata_overrides = excluded.metadata_overrides,
        star_rating = excluded.star_rating,
        rating_status = excluded.rating_status,
        updated_at = statement_timestamp();
    end if;

    update media_catalogue.item_map im
    set title_id = grp.target_title_id,
        review_evidence = jsonb_build_object(
          'evidence_ref', r.evidence_ref,
          'relinked_from', im.title_id,
          'relinked_at', statement_timestamp()
        )
    from media_catalogue.reviewed_links r
    where im.item_id = r.item_id
      and im.item_id = any(relinked_item_ids);
    get diagnostics affected_rows = row_count;
    total_relinked := total_relinked + affected_rows;
    total_merged_versions := total_merged_versions + 1;

    if not (has_target_umt and target_umt.managed_by_app) then
      if coalesce(array_length(disputed_fields, 1), 0) > 0 then
        insert into media_catalogue.reconciliation_conflicts (item_id, kind, evidence, recorded_at, resolved_fields, resolved_at)
        select item_id, 'metadata_disagreement',
          jsonb_build_object('fields', disputed_fields, 'title_id', grp.target_title_id),
          statement_timestamp(), array[]::text[], null
        from media_catalogue.item_map
        where user_id = grp.user_id and title_id = grp.target_title_id
        on conflict (item_id, kind) do update set
          evidence = excluded.evidence,
          resolved_fields = array[]::text[],
          resolved_at = null;
        get diagnostics affected_rows = row_count;
        total_meta_conflicts := total_meta_conflicts + affected_rows;
      end if;

      if next_rating_status = 'conflict' then
        insert into media_catalogue.reconciliation_conflicts (item_id, kind, evidence, recorded_at, resolved_fields, resolved_at)
        select item_id, 'rating_disagreement',
          jsonb_build_object('ratings', distinct_ratings, 'title_id', grp.target_title_id),
          statement_timestamp(), array[]::text[], null
        from media_catalogue.item_map
        where user_id = grp.user_id and title_id = grp.target_title_id
        on conflict (item_id, kind) do update set
          evidence = excluded.evidence,
          resolved_fields = array[]::text[],
          resolved_at = null;
        get diagnostics affected_rows = row_count;
        total_rating_conflicts := total_rating_conflicts + affected_rows;
      end if;
    end if;

    insert into media_catalogue.version_history (
      user_id, title_id, actor_id, action, source_item_id, prior_overrides, next_overrides, prior_entry_snapshots
    ) values (
      grp.user_id, grp.target_title_id, acting_user_id, 'relink', first_item_id, prior_overrides, next_overrides, prior_snapshots
    );

    foreach old_id in array old_title_ids loop
      if old_id = grp.target_title_id then
        continue;
      end if;

      insert into media_catalogue.title_reactions (
        user_id, kind, title_id, state, source_media_item_id, legacy_work_key, created_at, updated_at
      )
      select
        tr.user_id, tr.kind, grp.target_title_id, tr.state,
        tr.source_media_item_id, tr.legacy_work_key, tr.created_at, tr.updated_at
      from media_catalogue.title_reactions tr
      where tr.title_id = old_id
      on conflict (user_id, kind, title_id) do update set
        state = case
          when title_reactions.state = 'active' or excluded.state = 'active' then 'active'
          else excluded.state
        end,
        source_media_item_id = coalesce(title_reactions.source_media_item_id, excluded.source_media_item_id),
        updated_at = greatest(title_reactions.updated_at, excluded.updated_at);
      get diagnostics affected_rows = row_count;
      total_migrated_reactions := total_migrated_reactions + affected_rows;

      delete from media_catalogue.title_reactions where title_id = old_id;

      update media_catalogue.title_favourites
      set title_id = grp.target_title_id
      where title_id = old_id;

      update media_catalogue.watchlist_request_titles
      set title_id = grp.target_title_id
      where title_id = old_id;

      update media_catalogue.activity_event_titles
      set title_id = grp.target_title_id
      where title_id = old_id;
      get diagnostics affected_rows = row_count;
      total_migrated_activity := total_migrated_activity + affected_rows;
    end loop;

    update media_catalogue.reconciliation_conflicts
    set resolved_at = statement_timestamp()
    where item_id = any(relinked_item_ids)
      and kind = 'unresolved_identity'
      and resolved_at is null;

    foreach old_id in array old_title_ids loop
      if old_id = grp.target_title_id then
        continue;
      end if;

      delete from media_catalogue.user_media_titles umt
      where umt.title_id = old_id
        and not exists (
          select 1 from media_catalogue.item_map im
          where im.user_id = umt.user_id and im.title_id = umt.title_id
        );

      delete from media_catalogue.media_titles mt
      where mt.id = old_id
        and mt.provisional_item_id is not null
        and not exists (select 1 from media_catalogue.item_map where title_id = old_id)
        and not exists (select 1 from media_catalogue.user_media_titles where title_id = old_id)
        and not exists (select 1 from media_catalogue.title_identities where title_id = old_id)
        and not exists (select 1 from media_catalogue.title_reactions where title_id = old_id)
        and not exists (select 1 from media_catalogue.title_favourites where title_id = old_id)
        and not exists (select 1 from media_catalogue.watchlist_request_titles where title_id = old_id)
        and not exists (select 1 from media_catalogue.activity_event_titles where title_id = old_id)
        and not exists (select 1 from media_catalogue.version_history where title_id = old_id)
        and not exists (select 1 from media_catalogue.title_revisions where title_id = old_id)
        and not exists (select 1 from media_catalogue.seasonal_title_metadata where title_id = old_id)
        and not exists (select 1 from media_catalogue.home_shelf_title_overrides where title_id = old_id)
        and not exists (select 1 from media_catalogue.reviewed_links where title_id = old_id);
      get diagnostics affected_rows = row_count;
      total_removed_provisionals := total_removed_provisionals + affected_rows;
    end loop;
  end loop;

  return jsonb_build_object(
    'relinked_items', total_relinked,
    'merged_versions', total_merged_versions,
    'metadata_conflicts', total_meta_conflicts,
    'rating_conflicts', total_rating_conflicts,
    'migrated_reactions', total_migrated_reactions,
    'migrated_activity_links', total_migrated_activity,
    'removed_provisional_titles', total_removed_provisionals
  );
end;
$$;

create or replace function public.relink_provider_provisional_items(
  target_club_id uuid,
  acting_user_id uuid,
  kind public.media_type,
  provider_name text,
  provider_work_id text,
  target_title_id uuid,
  target_work_key text default null,
  evidence_reference text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  target_mt media_catalogue.media_titles%rowtype;
  matched_ids uuid[] := array[]::uuid[];
begin
  if target_club_id is null
    or acting_user_id is null
    or not public.profile_is_active(acting_user_id)
    or not exists (
      select 1 from public.profiles p
      where p.id = acting_user_id and p.role = 'admin'
    )
    or not exists (
      select 1 from public.clubs cl
      where cl.id = target_club_id
    )
    or not exists (
      select 1 from public.club_memberships cm
      where cm.club_id = target_club_id and cm.user_id = acting_user_id
    )
  then
    raise insufficient_privilege using message = 'An active administrator in this club is required.';
  end if;

  if kind not in ('film', 'television')
    or media_catalogue.valid_provider_key(kind, provider_name, provider_work_id) is not true
    or target_title_id is null
    or nullif(btrim(evidence_reference), '') is null
  then
    raise invalid_parameter_value using message = 'A valid typed provider work key, target title ID and evidence reference are required.';
  end if;

  select mt.* into target_mt
  from media_catalogue.title_identities ti
  join media_catalogue.media_titles mt on mt.id = ti.title_id
  where ti.media_type = kind
    and ti.provider = provider_name
    and ti.work_id = provider_work_id
    and ti.title_id = target_title_id
    and mt.provisional_item_id is null;

  if not found then
    raise invalid_parameter_value using message = 'Verified canonical title identity mismatch.';
  end if;

  select coalesce(array_agg(distinct m.id order by m.id), array[]::uuid[])
  into matched_ids
  from public.club_memberships cm
  join public.collections c on c.owner_id = cm.user_id
  join public.libraries l on l.collection_id = c.id and l.deleted_at is null and l.type = 'screen'
  join public.media_items m on m.library_id = l.id and m.collection_id = c.id and m.deleted_at is null
  join media_catalogue.item_map im on im.item_id = m.id
  join media_catalogue.media_titles old_mt
    on old_mt.id = im.title_id and old_mt.provisional_item_id = m.id
  join media_catalogue.legacy_evidence le on le.item_id = m.id
  where cm.club_id = target_club_id
    and public.profile_is_active(cm.user_id)
    and m.type = kind
    and not exists (
      select 1
      from jsonb_to_recordset(coalesce(le.work_claims, '[]'::jsonb)) as claim(provider text, work_id text)
      where not exists (
        select 1
        from media_catalogue.title_identities ti
        where ti.title_id = target_title_id
          and ti.provider = claim.provider
          and ti.work_id = claim.work_id
      )
    )
    and (
      public.media_social_provider_ids(m.type::text, m.external_ids)->>provider_name = provider_work_id
      or (
        provider_name = 'tmdb'
        and target_work_key is not null
        and public.media_social_provider_ids(m.type::text, m.external_ids)->>'tmdb' is null
        and coalesce(jsonb_array_length(le.work_claims), 0) = 0
        and m.year is not null
        and 'title:' || md5(concat_ws(
          '|',
          m.type,
          lower(regexp_replace(btrim(replace(replace(m.title, '’', chr(39)), '‘', chr(39))), '\s+', ' ', 'g')),
          m.year
        )) = target_work_key
        and media_catalogue.item_matches_canonical_corroboration(m, target_mt.defaults)
        and not exists (
          select 1
          from media_catalogue.media_titles other_mt
          where other_mt.id <> target_title_id
            and other_mt.provisional_item_id is null
            and other_mt.media_type = kind
            and other_mt.defaults->'year' = to_jsonb(m.year)
            and media_catalogue.item_matches_canonical_corroboration(m, other_mt.defaults)
        )
      )
    );

  if coalesce(array_length(matched_ids, 1), 0) = 0 then
    return jsonb_build_object(
      'relinked_items', 0,
      'merged_versions', 0,
      'metadata_conflicts', 0,
      'rating_conflicts', 0,
      'migrated_reactions', 0,
      'migrated_activity_links', 0,
      'removed_provisional_titles', 0
    );
  end if;

  insert into media_catalogue.reviewed_links (item_id, title_id, expected_evidence, evidence_ref)
  select le.item_id, target_title_id, le.identity_evidence, btrim(evidence_reference)
  from media_catalogue.legacy_evidence le
  where le.item_id = any(matched_ids)
  on conflict (item_id) do nothing;

  return media_catalogue.relink_reviewed_provisional_items(matched_ids, acting_user_id);
end;
$$;

create or replace function media_catalogue.effective_media_json(
  item public.media_items,
  apply_effective boolean,
  include_owner_meta boolean default false,
  sanitized boolean default false,
  apply_identity boolean default false
)
returns jsonb
language plpgsql
stable
set search_path = ''
as $$
declare
  details jsonb;
  base jsonb;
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
    'runtime', case when jsonb_typeof(details->'runtime') = 'number' then
      case when (details->'runtime') between '1'::jsonb and '2147483647'::jsonb
        then (details->>'runtime')::integer else item.runtime end
      end,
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

  -- Never emit canonical_title_id on sanitized shares or for provisional items.
  if not sanitized and ((apply_effective and include_owner_meta) or (apply_identity and auth.uid() is not null)) then
    verified_title_id := media_catalogue.resolve_item_title_id(item);
    if verified_title_id is not null and media_catalogue.is_verified_title(verified_title_id) then
      base := base || jsonb_build_object('canonical_title_id', verified_title_id);
    end if;
  end if;

  return base;
end;
$$;

notify pgrst, 'reload schema';

commit;
