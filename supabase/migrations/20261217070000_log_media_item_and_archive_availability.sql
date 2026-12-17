begin;

-- Consumption logs can omit the occurrence date. Automatically captured
-- actions still have a Sydney occurrence date derived from the server clock.
alter table public.media_activity_events alter column occurred_on drop not null;
alter table public.media_activity_events add constraint automatic_activity_has_date
  check (request_id is not null or occurred_on is not null);
comment on column public.media_activity_events.occurred_on is
  'Known Sydney occurrence date. NULL means an explicit log did not assert a date. Use occurred_on for streaks and occurrence statistics, and recorded_at for logging statistics.';

create table public.media_activity_destinations (
  user_id uuid not null references public.profiles(id) on delete cascade,
  category public.library_type not null check (category in ('screen', 'book', 'game')),
  shelf_id uuid not null references public.shelves(id) on delete cascade,
  primary key (user_id, category)
);
alter table public.media_activity_destinations enable row level security;
revoke all on public.media_activity_destinations from public, anon, authenticated;

create function public.eligible_media_activity_destinations()
returns table(id uuid, name text, library_id uuid, library_name text, category public.library_type)
language sql stable set search_path = '' as $$
  select s.id, s.name, l.id, l.name, l.type
  from public.collections c
  join public.libraries l on l.collection_id = c.id and l.deleted_at is null
  join public.shelves s on s.library_id = l.id and s.collection_id = c.id and s.deleted_at is null
    and s.section::text = l.type::text
  where c.owner_id = auth.uid() and l.type in ('screen', 'book', 'game');
$$;

create function public.get_media_activity_availability(device_preview boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.profile_is_active(auth.uid()) or not public.feature_available('media_activity', device_preview) then
    raise insufficient_privilege using message = 'Activity history is unavailable.';
  end if;
  return jsonb_build_object(
    'recording_active', statement_timestamp() >= public.media_activity_starts_at(),
    'recording_starts_at', public.media_activity_starts_at(),
    'checked_at', statement_timestamp()
  );
end;
$$;

create function public.get_media_activity_destinations(device_preview boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.get_media_activity_availability(device_preview);
  return (
    with shelves as materialized (select * from public.eligible_media_activity_destinations())
    select jsonb_build_object(
      'defaults', (select jsonb_object_agg(categories.category, s.id)
        from unnest(array['screen','book','game']::public.library_type[]) as categories(category)
        left join public.media_activity_destinations d on d.category = categories.category and d.user_id = auth.uid()
        left join shelves s on s.id = d.shelf_id and s.category = categories.category),
      'shelves', (select coalesce(jsonb_agg(to_jsonb(s) order by s.library_name, s.name, s.id), '[]'::jsonb) from shelves s)
    )
  );
end;
$$;

create function public.save_media_activity_destination(
  category public.library_type, target_shelf_id uuid, device_preview boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.get_media_activity_availability(device_preview);
  if category is null or category not in ('screen', 'book', 'game') then
    raise invalid_parameter_value using message = 'Choose a supported media category.';
  end if;
  if target_shelf_id is null then
    delete from public.media_activity_destinations d
    where d.user_id = auth.uid() and d.category = save_media_activity_destination.category;
  else
    perform s.id from public.shelves s where s.id = target_shelf_id
      and exists (
        select 1 from public.eligible_media_activity_destinations() eligible
        where eligible.id = s.id and eligible.category = save_media_activity_destination.category
      )
    for update;
    if not found then
      raise invalid_parameter_value using message = 'Choose an active compatible shelf in your collection.';
    end if;
    insert into public.media_activity_destinations(user_id, category, shelf_id)
    values (auth.uid(), category, target_shelf_id)
    on conflict on constraint media_activity_destinations_pkey do update set shelf_id = excluded.shelf_id;
  end if;
  return public.get_media_activity_destinations(device_preview);
end;
$$;

create function public.preferred_media_activity_destination(item public.media_items)
returns jsonb language sql stable set search_path = '' as $$
  select to_jsonb(s)
  from public.media_activity_destinations d
  join public.eligible_media_activity_destinations() s on s.id = d.shelf_id and s.category = d.category
  where d.user_id = auth.uid()
    and d.category::text = case when item.type in ('film','television') then 'screen' else item.type::text end;
$$;

create or replace function public.append_media_activity(
  kind text, stamp timestamptz, item public.media_items, target_collection uuid, target_shelf uuid,
  target_library uuid, before_value jsonb default null, after_value jsonb default null,
  occurrence date default null, request uuid default null
)
returns void language sql set search_path = '' as $$
  insert into public.media_activity_events(
    actor_id, collection_id, media_item_id, shelf_id, library_id, activity_type, media_type,
    work_key, work_snapshot, previous_value, new_value, occurred_on, recorded_at, request_id
  )
  select auth.uid(), coalesce(target_collection, item.collection_id), item.id, target_shelf,
    coalesce(target_library, item.library_id), kind, item.type::text,
    case when item.type is not null then public.media_reaction_work_key(item.type::text, item.title, item.year) end,
    case when item.type is not null then jsonb_strip_nulls(jsonb_build_object(
      'title', item.title, 'year', item.year, 'runtime', item.runtime, 'genres', item.genres,
      'creator', item.creator, 'director', item.director,
      'providers', public.media_social_provider_ids(item.type::text, item.external_ids)
    )) end, before_value, after_value, case when request is not null then occurrence else (stamp at time zone 'Australia/Sydney')::date end,
    stamp, request
  where stamp >= public.media_activity_starts_at() and public.profile_is_active(auth.uid())
  on conflict (actor_id, request_id) do nothing;
$$;

create or replace function public.get_media_activity(target_media_item_id uuid, device_preview boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare item public.media_items := public.owned_media_for_activity(target_media_item_id, device_preview);
begin
  return (
    with shelves as materialized (
      select * from public.media_activity_shelf_options(item)
    ), work as (
      select public.media_reaction_work_key(item.type::text,item.title,item.year) as key,
        public.media_social_provider_ids(item.type::text,item.external_ids) as providers,
        lower(nullif(btrim(coalesce(nullif(btrim(item.director), ''), item.creator)), '')) as creator
    ), events as (
      select e.id, e.activity_type, e.occurred_on, e.recorded_at, coalesce(e.occurred_on, (e.recorded_at at time zone 'Australia/Sydney')::date) as sort_day
      from public.media_activity_events e cross join work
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
      where e.actor_id = auth.uid() and e.collection_id = item.collection_id and e.request_id is not null
        and e.media_type = item.type::text and (
          e.media_item_id = item.id or ids.same_book
          or (not coalesce(ids.conflict, false) and (ids.same or (
            e.work_key = work.key and (work.creator is null or historical.creator is null or work.creator = historical.creator)
          )))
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

create function public.log_media_item(
  target_media_item_id uuid, activity_type text, occurred_on date, request_id uuid,
  remove_from_shelf_id uuid default null, add_to_shelf_id uuid default null,
  device_preview boolean default false, placement_preview boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := statement_timestamp();
  item public.media_items := public.owned_media_for_activity(target_media_item_id, device_preview);
  item_category public.library_type;
  prior public.media_activity_events;
  request_options jsonb := jsonb_build_object(
    'removed_from_shelf_id', remove_from_shelf_id, 'added_to_shelf_id', add_to_shelf_id
  );
  result_details jsonb;
  origin public.shelves;
  destination public.shelves;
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
    return public.get_media_activity(item.id, device_preview) || (prior.new_value -> 'result');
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
  return public.get_media_activity(item.id, device_preview) || result_details;
end;
$$;

-- Reuse the edition reader's exact visibility checks for discovery. Edition
-- contents stay inside wrapped_history during these metadata requests.
create function wrapped_history.accessible_edition_metadata(target_club_id uuid, edition_year integer)
returns jsonb language plpgsql stable set search_path = '' as $$
declare edition jsonb;
begin
  edition := wrapped_history.read_edition(target_club_id, edition_year);
  if edition is null then return null; end if;
  return jsonb_build_object('year', edition_year, 'clubName', edition ->> 'clubName');
exception when insufficient_privilege then
  return null;
end;
$$;

create function wrapped_history.archive_years(target_club_id uuid)
returns table(year integer) language sql stable set search_path = '' as $$
  select distinct e.year from wrapped_history.edition_payloads e
  where e.club_id = target_club_id
    and e.audience_id in (auth.uid(), '00000000-0000-0000-0000-000000000000'::uuid);
$$;

create function public.has_accessible_wrapped_archive(target_club_id uuid, device_preview boolean default false)
returns boolean language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.can_open_seasonal_club(target_club_id)
    or not public.feature_available('wrapped_archive', device_preview) then
    return false;
  end if;
  return exists (
    select 1 from wrapped_history.archive_years(target_club_id) e
    where wrapped_history.accessible_edition_metadata(target_club_id, e.year) is not null
  );
end;
$$;

create or replace function public.list_wrapped_archive(target_club_id uuid, device_preview boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.can_open_seasonal_club(target_club_id)
    or not public.feature_available('wrapped_archive', device_preview) then
    raise insufficient_privilege using message = 'The archive is unavailable for this account or club.';
  end if;
  return (
    with editions as materialized (
      select e.year, wrapped_history.accessible_edition_metadata(target_club_id, e.year) as metadata
      from wrapped_history.archive_years(target_club_id) e
    )
    select coalesce(jsonb_agg(metadata order by year desc) filter (where metadata is not null), '[]'::jsonb)
    from editions
  );
end;
$$;

revoke all on function public.eligible_media_activity_destinations(),
  public.preferred_media_activity_destination(public.media_items),
  wrapped_history.accessible_edition_metadata(uuid,integer), wrapped_history.archive_years(uuid),
  public.get_media_activity_availability(boolean), public.get_media_activity_destinations(boolean),
  public.save_media_activity_destination(public.library_type,uuid,boolean),
  public.log_media_item(uuid,text,date,uuid,uuid,uuid,boolean,boolean),
  public.has_accessible_wrapped_archive(uuid,boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.get_media_activity_availability(boolean),
  public.get_media_activity_destinations(boolean), public.save_media_activity_destination(public.library_type,uuid,boolean),
  public.log_media_item(uuid,text,date,uuid,uuid,uuid,boolean,boolean),
  public.has_accessible_wrapped_archive(uuid,boolean) to authenticated;

notify pgrst, 'reload schema';

commit;
