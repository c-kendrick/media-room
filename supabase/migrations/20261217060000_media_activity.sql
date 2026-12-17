-- Prospective, append-only facts. UUID references are deliberately retained
-- after the source row is gone. Only verified writes and the owner RPC append.
insert into public.home_feature_flags(id) values ('media_activity');

create function public.media_activity_starts_at()
returns timestamptz language sql immutable set search_path = '' as $$
  select timestamptz '2026-12-31 13:00:00+00';
$$;

create table public.media_activity_events (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid not null,
  collection_id uuid,
  media_item_id uuid,
  shelf_id uuid,
  library_id uuid,
  activity_type text not null,
  media_type text,
  work_key text,
  work_snapshot jsonb,
  previous_value jsonb,
  new_value jsonb,
  occurred_on date not null,
  recorded_at timestamptz not null,
  request_id uuid,
  unique (actor_id, request_id)
);
alter table public.media_activity_events enable row level security;
revoke all on public.media_activity_events from public, anon, authenticated;
create index media_activity_actor_type_date_idx
  on public.media_activity_events(actor_id, media_type, occurred_on desc, recorded_at desc)
  where request_id is not null;
create index media_activity_recorded_idx on public.media_activity_events(recorded_at);

comment on column public.media_activity_events.occurred_on is
  'Sydney calendar date of the action, or the member-entered occurrence date for explicit consumption.';
comment on column public.media_activity_events.recorded_at is
  'Server recording time. Use its Australia/Sydney calendar year for logging activity and occurred_on for actual engagement.';

create function public.append_media_activity(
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
    )) end, before_value, after_value, coalesce(occurrence, (stamp at time zone 'Australia/Sydney')::date),
    stamp, request
  where stamp >= public.media_activity_starts_at() and public.profile_is_active(auth.uid())
  on conflict (actor_id, request_id) do nothing;
$$;

create function public.capture_media_item_activity()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := statement_timestamp();
  prior_rating numeric;
  rating_changed boolean := false;
  rating_kind text;
begin
  if stamp < public.media_activity_starts_at() or auth.uid() is null then return null; end if;
  if tg_op = 'DELETE' then
    if old.deleted_at is null then
      perform public.append_media_activity('media_removed', stamp, old, null, null, null);
    end if;
    return null;
  end if;

  if tg_op = 'INSERT' then
    if new.deleted_at is null then
      perform public.append_media_activity('media_added', stamp, new, null, new.contributed_to_shelf_id, null);
    end if;
    if new.star_rating is not null then
      -- This trigger runs before the existing sync trigger. An inherited rating
      -- has the same canonical prior value and should produce no rating event.
      select m.star_rating into prior_rating from public.media_items m
      where m.collection_id = new.collection_id and m.id <> new.id and m.type = new.type
        and m.year is not distinct from new.year
        and public.media_reaction_work_key(m.type::text,m.title,m.year)
          = public.media_reaction_work_key(new.type::text,new.title,new.year)
      order by m.updated_at desc nulls last, m.id limit 1;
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
    rating_changed := pg_trigger_depth() = 1
      and old.star_rating is distinct from new.star_rating
      and old.collection_id = new.collection_id
      and public.media_reaction_work_key(old.type::text,old.title,old.year)
        = public.media_reaction_work_key(new.type::text,new.title,new.year);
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

create trigger media_items_capture_activity
after insert or delete or update of deleted_at, library_id, star_rating, owned, format, platforms
on public.media_items for each row execute function public.capture_media_item_activity();

create function public.activity_is_watchlist(shelf public.shelves)
returns boolean language sql stable set search_path = '' as $$
  select shelf.section::text = 'screen' and (
    shelf.is_required or shelf.show_in_main_watchlist or exists (
      select 1 from public.wrapped_shelf_sources w
      where w.shelf_id = shelf.id and w.classification = 'watchlist'
    )
  );
$$;

create function public.capture_media_membership_activity()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := statement_timestamp();
  membership public.shelf_media_items;
  change record;
  shelf public.shelves;
  item public.media_items;
begin
  if stamp < public.media_activity_starts_at() or auth.uid() is null then return null; end if;
  if tg_op = 'UPDATE' and (old.shelf_id, old.media_item_id) = (new.shelf_id, new.media_item_id) then return null; end if;
  for change in
    select old as membership, 'removed'::text as kind where tg_op <> 'INSERT'
    union all select new, 'added'::text where tg_op <> 'DELETE'
  loop
    membership := change.membership;
    select s.* into shelf from public.shelves s where s.id = membership.shelf_id and s.deleted_at is null;
    select m.* into item from public.media_items m where m.id = membership.media_item_id and m.deleted_at is null;
    if shelf.id is not null and item.id is not null then
      perform public.append_media_activity(
        case when public.activity_is_watchlist(shelf) then 'watchlist_' else 'shelf_item_' end || change.kind,
        stamp, item, null, shelf.id, shelf.library_id);
    end if;
  end loop;
  return null;
end;
$$;

create trigger shelf_memberships_capture_activity
after insert or delete or update of shelf_id, media_item_id on public.shelf_media_items
for each row execute function public.capture_media_membership_activity();

create function public.capture_media_container_activity()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := statement_timestamp();
  shelf uuid;
  library uuid;
  kind text;
  container_name text := case when tg_table_name = 'shelves' then 'shelf' else 'library' end;
  container_row jsonb;
begin
  if stamp < public.media_activity_starts_at() or auth.uid() is null then return null; end if;
  container_row := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  shelf := case when container_name = 'shelf' then (container_row->>'id')::uuid end;
  library := coalesce((container_row->>'library_id')::uuid, (container_row->>'id')::uuid);
  kind := case
    when tg_op = 'INSERT' and new.deleted_at is null then '_created'
    when tg_op = 'DELETE' and old.deleted_at is null then '_removed'
    when tg_op = 'UPDATE' and old.deleted_at is null and new.deleted_at is not null then '_removed'
    when tg_op = 'UPDATE' and old.deleted_at is not null and new.deleted_at is null then '_restored'
  end;
  if kind is not null then
    perform public.append_media_activity(container_name || kind, stamp, null, (container_row->>'collection_id')::uuid,
      shelf, library);
  end if;
  if tg_op = 'UPDATE' and container_name = 'shelf' then
    if old.show_in_main_watchlist is distinct from new.show_in_main_watchlist then
      perform public.append_media_activity('watchlist_participation_changed', stamp, null, new.collection_id, shelf,
        library, to_jsonb(old.show_in_main_watchlist), to_jsonb(new.show_in_main_watchlist));
    end if;
    if old.library_id is distinct from new.library_id then
      perform public.append_media_activity('shelf_library_moved', stamp, null, new.collection_id, shelf,
        library, to_jsonb(old.library_id), to_jsonb(new.library_id));
    end if;
  end if;
  return null;
end;
$$;

create trigger shelves_capture_activity
after insert or delete or update of deleted_at, show_in_main_watchlist, library_id on public.shelves
for each row execute function public.capture_media_container_activity();
create trigger libraries_capture_activity
after insert or delete or update of deleted_at on public.libraries
for each row execute function public.capture_media_container_activity();

create function public.capture_media_reaction_activity()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := statement_timestamp();
  reaction public.media_reactions;
begin
  if stamp < public.media_activity_starts_at() then return null; end if;
  reaction := case when tg_op = 'DELETE' then old else new end;
  -- A temporarily hidden stamp still exists while its removal is requested.
  -- Only an explicit insertion/deletion by the stamp owner is a new action.
  if auth.uid() is distinct from reaction.user_id or not public.profile_is_active(auth.uid()) then return null; end if;
  insert into public.media_activity_events(
    actor_id, activity_type, media_type, work_key, work_snapshot, occurred_on, recorded_at
  ) values (
    reaction.user_id, case when reaction.kind = 'like' then 'love' else 'priority' end
      || case when tg_op = 'DELETE' then '_removed' else '_added' end,
    reaction.media_type, reaction.work_key,
    jsonb_strip_nulls(jsonb_build_object('title', reaction.media_title, 'year', reaction.media_year)),
    (stamp at time zone 'Australia/Sydney')::date, stamp
  );
  return null;
end;
$$;

create trigger media_reactions_capture_activity
after insert or delete on public.media_reactions for each row execute function public.capture_media_reaction_activity();

revoke all on function public.media_activity_starts_at(),
  public.append_media_activity(text,timestamptz,public.media_items,uuid,uuid,uuid,jsonb,jsonb,date,uuid),
  public.capture_media_item_activity(), public.activity_is_watchlist(public.shelves),
  public.capture_media_membership_activity(), public.capture_media_container_activity(),
  public.capture_media_reaction_activity() from public, anon, authenticated;

create function public.owned_media_for_activity(target_item uuid, device_preview boolean)
returns public.media_items language plpgsql stable set search_path = '' as $$
declare item public.media_items;
begin
  if not public.profile_is_active(auth.uid()) or not public.feature_available('media_activity', device_preview) then
    raise insufficient_privilege using message = 'Activity history is unavailable.';
  end if;
  select m.* into item from public.media_items m
  join public.collections c on c.id = m.collection_id and c.owner_id = auth.uid()
  join public.libraries l on l.id = m.library_id and l.deleted_at is null
  where m.id = target_item and m.deleted_at is null;
  if item.id is null then raise insufficient_privilege using message = 'An item in your collection is required.'; end if;
  return item;
end;
$$;

create function public.media_activity_shelf_options(item public.media_items)
returns table(id uuid, name text, library_id uuid, kind text, year integer, contains_item boolean)
language sql stable set search_path = '' as $$
  select s.id, s.name, s.library_id, source.kind, source.year, sm.media_item_id is not null
  from public.shelves s
  join public.libraries l on l.id = s.library_id and l.deleted_at is null
  left join public.shelf_media_items sm on sm.shelf_id = s.id and sm.media_item_id = item.id
  cross join lateral (
    select w.classification as kind, w.history_year as year
    from public.wrapped_shelf_sources w where w.shelf_id = s.id and (
      (s.section::text = 'screen' and w.classification in ('watched', 'watched_history', 'previous'))
      or (s.section::text = 'book' and w.classification = 'read')
      or (s.section::text = 'game' and w.classification = 'played')
      or (s.section::text in ('book', 'game') and w.classification in ('current', 'queue'))
    ) and s.library_id = item.library_id
    union
    select 'watchlist', 0 where sm.media_item_id is not null and public.activity_is_watchlist(s)
  ) source
  where s.collection_id = item.collection_id and s.deleted_at is null
    and s.section::text = case when item.type::text in ('film', 'television') then 'screen' else item.type::text end;
$$;

create function public.get_media_activity(target_media_item_id uuid, device_preview boolean default false)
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
      select e.id, e.activity_type, e.occurred_on, e.recorded_at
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
      order by e.occurred_on desc, e.recorded_at desc, e.id
    )
    select jsonb_build_object(
      'recording_starts_at', public.media_activity_starts_at(),
      'recording_active', statement_timestamp() >= public.media_activity_starts_at(),
      'events', (select coalesce(jsonb_agg(to_jsonb(e) order by occurred_on desc, recorded_at desc, id), '[]'::jsonb) from events e),
      'watchlists', (select coalesce(jsonb_agg(to_jsonb(s) order by name, id), '[]'::jsonb) from shelves s where kind = 'watchlist'),
      'related_shelves', (select coalesce(jsonb_agg(to_jsonb(s) order by name, year, id), '[]'::jsonb) from shelves s where kind <> 'watchlist')
    )
  );
end;
$$;

create function public.record_media_activity(
  target_media_item_id uuid, activity_type text, occurred_on date, request_id uuid,
  remove_from_watchlist_id uuid default null, add_to_shelf_id uuid default null, device_preview boolean default false
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := statement_timestamp();
  item public.media_items := public.owned_media_for_activity(target_media_item_id, device_preview);
  retry public.media_activity_events;
  options jsonb := jsonb_build_object('removed_from_watchlist_id', remove_from_watchlist_id, 'added_to_shelf_id', add_to_shelf_id);
  eligible_days date := (stamp at time zone 'Australia/Sydney')::date;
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
  -- Serialize exact retries even when requests for different items share a key.
  perform pg_advisory_xact_lock(hashtextextended('media_activity:' || auth.uid()::text || ':' || request_id::text, 0));
  select e.* into retry from public.media_activity_events e
  where e.actor_id = auth.uid() and e.request_id = record_media_activity.request_id;
  if found then
    if (retry.media_item_id, retry.activity_type, retry.occurred_on, retry.new_value)
      is distinct from (item.id, activity_type, occurred_on, options) then
      raise invalid_parameter_value using message = 'That request was already used for another activity.';
    end if;
    return public.get_media_activity(item.id, device_preview);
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
  return public.get_media_activity(item.id, device_preview);
end;
$$;

revoke all on function public.owned_media_for_activity(uuid,boolean), public.media_activity_shelf_options(public.media_items),
  public.get_media_activity(uuid,boolean), public.record_media_activity(uuid,text,date,uuid,uuid,uuid,boolean)
  from public, anon, authenticated;
grant execute on function public.get_media_activity(uuid,boolean),
  public.record_media_activity(uuid,text,date,uuid,uuid,uuid,boolean) to authenticated;

-- Capture intent where row transitions alone cannot distinguish a copy or move.
create or replace function public.clone_media_to_library(
  source_media_id uuid, destination_library uuid, include_private boolean, preserve_deleted boolean default false
)
returns uuid language plpgsql security definer set search_path=public as $$
declare copied_id uuid; destination_collection uuid; source public.media_items;
begin
  select * into source from public.media_items where id=source_media_id;
  if not found then raise exception 'Source item is unavailable'; end if;
  select collection_id into destination_collection from public.libraries where id=destination_library;
  insert into public.media_items(
    collection_id,library_id,type,title,year,status,priority,notes,poster_url,creator,director,
    description,format,platforms,genres,rating,star_rating,owned,runtime,external_ids,logged_on,deleted_at
  ) values (
    destination_collection,destination_library,source.type,source.title,source.year,source.status,
    case when include_private then source.priority else null end,
    case when include_private then source.notes else null end,
    source.poster_url,source.creator,source.director,source.description,source.format,source.platforms,
    source.genres,source.rating,case when include_private then source.star_rating else null end,
    case when include_private then source.owned else false end,source.runtime,source.external_ids,
    case when include_private then source.logged_on else null end,
    case when preserve_deleted then source.deleted_at else null end
  ) returning id into copied_id;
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

create or replace function public.move_media_with_logged_date(
  target_media_item_id uuid, source_shelf_id uuid, destination_shelf_id uuid,
  chosen_date date, date_preview boolean, placement_preview boolean
)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  item public.media_items%rowtype;
  source public.shelves%rowtype;
  destination public.shelves%rowtype;
begin
  select * into item from public.media_items
  where id=target_media_item_id and deleted_at is null for update;
  if not found or not public.can_manage_collection(item.collection_id) then
    raise exception 'Collection access required';
  end if;
  if source_shelf_id=destination_shelf_id then raise exception 'Choose a different shelf'; end if;

  perform id from public.shelves where id in (source_shelf_id,destination_shelf_id) order by id for update;
  select s.* into source from public.shelves s join public.libraries l on l.id=s.library_id
  where s.id=source_shelf_id and s.collection_id=item.collection_id and s.deleted_at is null and l.deleted_at is null;
  select s.* into destination from public.shelves s join public.libraries l on l.id=s.library_id
  where s.id=destination_shelf_id and s.collection_id=item.collection_id and s.deleted_at is null and l.deleted_at is null;
  if source.id is null or destination.id is null then raise exception 'Choose active shelves in this collection'; end if;

  if exists (select 1 from public.shelf_media_items where shelf_id=source.id and media_item_id=item.id) then
    if chosen_date is not null then
      perform public.assign_shelf_logged_date(item.id, array[destination.id], chosen_date, date_preview);
    end if;
    perform public.insert_media_shelf_memberships(item.id, array[destination.id], placement_preview);
    perform public.append_media_activity(
      'media_shelf_moved', statement_timestamp(), item, null, destination.id, destination.library_id,
      jsonb_build_object('shelf_id', source.id, 'library_id', source.library_id),
      jsonb_build_object('shelf_id', destination.id, 'library_id', destination.library_id)
    );
    delete from public.shelf_media_items where shelf_id=source.id and media_item_id=item.id;
    if item.library_id<>destination.library_id and not exists (
      select 1 from public.shelf_media_items sm join public.shelves s on s.id=sm.shelf_id
      where sm.media_item_id=item.id and s.library_id=item.library_id and s.deleted_at is null
    ) then
      update public.media_items set library_id=destination.library_id where id=item.id returning * into item;
    end if;
  elsif not exists (select 1 from public.shelf_media_items where shelf_id=destination.id and media_item_id=item.id) then
    raise exception 'This item is no longer on the source shelf';
  end if;

  return jsonb_build_object('library_id',item.library_id,'logged_on',(select logged_on from public.media_items where id = item.id),'memberships',coalesce((
    select jsonb_agg(to_jsonb(sm) order by sm.shelf_id) from public.shelf_media_items sm
    join public.shelves s on s.id=sm.shelf_id and s.deleted_at is null
    join public.libraries l on l.id=s.library_id and l.deleted_at is null
    where sm.media_item_id=item.id
  ),'[]'::jsonb));
end $$;

create or replace function public.respond_watchlist_request(
  target_request_id uuid,
  response text,
  destination_shelf_id uuid default null
)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  wr public.watchlist_requests;
  target_media public.media_items;
  destination public.shelves;
  next_position numeric(12,6);
begin
  select * into wr from public.watchlist_requests
  where id = target_request_id and target_user_id = auth.uid() and status = 'pending'
  for update;
  if not found then raise exception 'Pending request not found'; end if;
  select * into target_media from public.media_items where id = wr.media_item_id and deleted_at is null;
  if not found then raise exception 'Active media item required'; end if;

  if wr.request_type = 'priority_stamp_removal' then
    if response = 'keep_stamp' then
      update public.media_reactions set state = 'active', updated_at = now()
      where user_id = auth.uid() and kind = 'priority' and work_key = wr.stamp_work_key;
      insert into public.media_interest(media_item_id, user_id)
      values(wr.media_item_id, auth.uid()) on conflict do nothing;
      update public.watchlist_requests set status = 'declined', final_response = response,
        resolved_at = now(), updated_at = now()
      where request_type = 'priority_stamp_removal' and target_user_id = auth.uid()
        and stamp_work_key = wr.stamp_work_key and status = 'pending';
    elsif response = 'clear_stamp' then
      delete from public.media_reactions
      where user_id = auth.uid() and kind = 'priority' and work_key = wr.stamp_work_key;
      delete from public.media_interest i using public.media_items m
      where i.media_item_id = m.id and i.user_id = auth.uid()
        and public.media_reaction_work_key(m.type::text, m.title, m.year::integer) = wr.stamp_work_key;
      update public.watchlist_requests set status = 'accepted', final_response = response,
        resolved_at = now(), updated_at = now()
      where request_type = 'priority_stamp_removal' and target_user_id = auth.uid()
        and stamp_work_key = wr.stamp_work_key and status = 'pending';
    else raise exception 'Unsupported Priority Stamp response'; end if;
  else
    if response = 'not_now' then
      return jsonb_build_object('status', 'pending');
    elsif response = 'keep_in_watchlist' then
      update public.watchlist_requests set status = 'declined', final_response = response,
        resolved_at = now(), updated_at = now() where id = wr.id;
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
        'media_shelf_moved', statement_timestamp(), target_media, null, destination.id, destination.library_id,
        jsonb_build_object('shelf_id', wr.source_shelf_id),
        jsonb_build_object('shelf_id', destination.id, 'library_id', destination.library_id)
      );
      update public.watchlist_requests set status = 'accepted', final_response = response,
        resolved_at = now(), updated_at = now() where id = wr.id;
    else raise exception 'Unsupported watched-item response'; end if;
  end if;
  return jsonb_build_object('status', (select status from public.watchlist_requests where id = wr.id));
end $$;

notify pgrst, 'reload schema';
