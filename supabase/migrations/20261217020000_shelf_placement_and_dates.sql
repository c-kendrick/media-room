-- Serialize new positions on the destination shelf row. The actor's
-- preference applies to public releases, including collaborative additions.
create function public.prepend_on_shelf(target_is_dated boolean, placement_preview boolean)
returns boolean language sql stable set search_path = '' as $$
  select not target_is_dated and public.feature_available('new_item_placement', placement_preview)
    and coalesce((select p.new_item_placement from public.media_room_preferences p where p.user_id = auth.uid()), 'beginning') = 'beginning';
$$;

create function public.next_media_shelf_position(target_shelf_id uuid, device_preview boolean)
returns numeric language sql stable set search_path = '' as $$
  select case
    when public.prepend_on_shelf(s.is_dated, device_preview)
      then coalesce(min(sm.position), 1) - 1
    else coalesce(max(sm.position), 0) + 1
  end
  from public.shelves s left join public.shelf_media_items sm on sm.shelf_id = s.id
  where s.id = target_shelf_id
  group by s.id, s.is_dated;
$$;

create function public.reconcile_dated_shelf_positions(target_shelf_id uuid)
returns void language sql set search_path = '' as $$
  with ordered as (
    select sm.media_item_id, row_number() over (
      order by case when s.date_order = 'earliest' then m.logged_on end asc nulls last,
        case when s.date_order = 'recent' then m.logged_on end desc nulls last,
        sm.position, sm.created_at, sm.media_item_id
    ) as new_position
    from public.shelf_media_items sm
    join public.shelves s on s.id = sm.shelf_id and s.is_dated and s.date_order in ('earliest', 'recent')
    join public.media_items m on m.id = sm.media_item_id
    where sm.shelf_id = target_shelf_id
  )
  update public.shelf_media_items sm set position = ordered.new_position
  from ordered
  where sm.shelf_id = target_shelf_id and sm.media_item_id = ordered.media_item_id
    and sm.position is distinct from ordered.new_position;
$$;

create function public.assign_shelf_logged_date(item_id uuid, destination_ids uuid[], chosen_date date, device_preview boolean)
returns void language plpgsql set search_path = '' as $$
begin
  if not public.feature_available('date_logged_prompt', device_preview)
    or (device_preview and not public.feature_available('date_logged_prompt', false) and not exists (
      select 1 from public.media_items m join public.collections c on c.id = m.collection_id
      where m.id = item_id and c.owner_id = auth.uid()
    ))
    or not exists (
      select 1 from public.shelves s where s.id = any(destination_ids) and s.is_dated
        and s.deleted_at is null
    ) then
    raise insufficient_privilege using message = 'The Date Logged prompt is unavailable for this operation.';
  end if;
  update public.media_items m set logged_on = chosen_date where m.id = item_id and m.logged_on is distinct from chosen_date;
end;
$$;

create function public.insert_media_shelf_memberships(
  target_media_item_id uuid,
  target_shelf_ids uuid[], device_preview boolean
)
returns void language plpgsql security definer set search_path=public as $$
declare
  media_row public.media_items%rowtype;
  library_type public.library_type;
begin
  if coalesce(cardinality(target_shelf_ids), 0) = 0 then return; end if;
  if cardinality(target_shelf_ids) <> (select count(distinct shelf_id) from unnest(target_shelf_ids) selected(shelf_id)) then
    raise exception 'A shelf can only be selected once';
  end if;

  select * into media_row
  from public.media_items
  where id = target_media_item_id and deleted_at is null for update;

  if media_row.id is null or not public.can_manage_collection(media_row.collection_id) then
    raise exception 'Collection access required';
  end if;

  select type into library_type from public.libraries where id=media_row.library_id and deleted_at is null;
  perform s.id from public.shelves s where s.id=any(target_shelf_ids) order by s.id for update;

  if exists (
    select 1 from unnest(target_shelf_ids) selected(shelf_id)
    where not exists (
      select 1 from public.shelves s join public.libraries l on l.id=s.library_id
      where s.id=selected.shelf_id and s.collection_id=media_row.collection_id
        and s.deleted_at is null and l.deleted_at is null and l.type=library_type
    )
  ) then raise exception 'Every selected shelf must be in a compatible library in the same collection'; end if;

  insert into public.shelf_media_items (shelf_id, media_item_id, position)
  select s.id, target_media_item_id, public.next_media_shelf_position(s.id, device_preview and exists (
    select 1 from public.collections c where c.id = media_row.collection_id and c.owner_id = auth.uid()
  ))
  from public.shelves s where s.id = any(target_shelf_ids)
  on conflict (shelf_id, media_item_id) do nothing;

  perform public.reconcile_dated_shelf_positions(s.id)
  from public.shelves s where s.id = any(target_shelf_ids) and s.is_dated and s.date_order <> 'manual'
  order by s.id;
end $$;

create or replace function public.append_media_shelf_memberships(target_media_item_id uuid, target_shelf_ids uuid[])
returns void language sql security definer set search_path = '' as $$
  select public.insert_media_shelf_memberships(target_media_item_id, target_shelf_ids, false);
$$;

create function public.change_media_shelf_memberships(
  target_media_item_id uuid, additions uuid[], removals uuid[], chosen_date date, date_preview boolean, placement_preview boolean
)
returns void language plpgsql security definer set search_path = '' as $$
declare
  target_collection_id uuid;
begin
  select collection_id into target_collection_id from public.media_items
  where id = target_media_item_id and deleted_at is null for update;
  if not found or not public.can_manage_collection(target_collection_id) then
    raise insufficient_privilege using message = 'Collection access required.';
  end if;
  perform id from public.shelves
  where id = any(additions) or id = any(removals) order by id for update;
  if chosen_date is not null then
    perform public.assign_shelf_logged_date(target_media_item_id, additions, chosen_date, date_preview);
  end if;
  perform public.insert_media_shelf_memberships(target_media_item_id, additions, placement_preview);
  delete from public.shelf_media_items sm
  where sm.media_item_id = target_media_item_id and sm.shelf_id = any(removals)
    and not (sm.shelf_id = any(additions));
end;
$$;

create function public.move_media_with_logged_date(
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

create or replace function public.move_media_to_shelf(target_media_item_id uuid, source_shelf_id uuid, destination_shelf_id uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select public.move_media_with_logged_date(target_media_item_id, source_shelf_id, destination_shelf_id, null, false, false);
$$;

create or replace function public.create_collaborative_shelf_item(target_shelf_id uuid, item_payload jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  target_shelf public.shelves;
  target_library public.libraries;
  item_type public.media_type;
  created public.media_items;
begin
  if not public.profile_is_active(auth.uid()) then raise exception 'Approved active account required'; end if;
  select * into target_shelf from public.shelves where id=target_shelf_id and deleted_at is null for update;
  if not found then raise exception 'Active shelf collaboration required'; end if;
  perform 1 from public.shelf_collaborations collaboration
  where collaboration.shelf_id=target_shelf_id and collaboration.collaborator_id=auth.uid() and collaboration.active
  for update;
  if not found or not public.shelf_collaboration_is_active(target_shelf_id,auth.uid()) then
    raise exception 'Active shelf collaboration required';
  end if;
  select * into target_library from public.libraries
  where id=target_shelf.library_id and collection_id=target_shelf.collection_id and deleted_at is null;
  if not found then raise exception 'Active destination library required'; end if;
  begin item_type := (item_payload->>'type')::public.media_type;
  exception when others then raise exception 'Unsupported media type'; end;
  if trim(coalesce(item_payload->>'title',''))='' then raise exception 'Media title required'; end if;
  if not ((target_library.type='screen' and item_type in ('film','television'))
    or target_library.type::text=item_type::text
    or (target_library.type='other' and item_type='other')) then
    raise exception 'Media type is incompatible with this shelf';
  end if;

  insert into public.media_items(
    collection_id,library_id,type,title,year,notes,poster_url,creator,director,description,
    format,platforms,genres,runtime,owned,logged_on,contributor_id,contributed_to_shelf_id
  ) values (
    target_shelf.collection_id,target_shelf.library_id,item_type,trim(item_payload->>'title'),
    nullif(item_payload->>'year','')::smallint,nullif(item_payload->>'notes',''),
    nullif(item_payload->>'poster_url',''),nullif(item_payload->>'creator',''),
    nullif(item_payload->>'director',''),nullif(item_payload->>'description',''),
    nullif(item_payload->>'format',''),
    case when jsonb_typeof(item_payload->'platforms')='array'
      then array(select jsonb_array_elements_text(item_payload->'platforms')) else '{}'::text[] end,
    case when jsonb_typeof(item_payload->'genres')='array'
      then array(select jsonb_array_elements_text(item_payload->'genres')) else '{}'::text[] end,
    nullif(item_payload->>'runtime','')::integer,coalesce((item_payload->>'owned')::boolean,false),
    case when target_shelf.is_dated then nullif(item_payload->>'logged_on','')::date end,
    auth.uid(),target_shelf_id
  ) returning * into created;
  insert into public.shelf_media_items(shelf_id,media_item_id,position)
  values(target_shelf_id,created.id,
    public.next_media_shelf_position(target_shelf_id, false));
  perform public.reconcile_dated_shelf_positions(target_shelf_id);
  return to_jsonb(created);
end $$;

revoke all on function public.prepend_on_shelf(boolean,boolean), public.next_media_shelf_position(uuid,boolean), public.reconcile_dated_shelf_positions(uuid),
  public.assign_shelf_logged_date(uuid,uuid[],date,boolean), public.insert_media_shelf_memberships(uuid,uuid[],boolean),
  public.change_media_shelf_memberships(uuid,uuid[],uuid[],date,boolean,boolean),
  public.move_media_with_logged_date(uuid,uuid,uuid,date,boolean,boolean)
  from public, anon, authenticated;
grant execute on function public.change_media_shelf_memberships(uuid,uuid[],uuid[],date,boolean,boolean),
  public.move_media_with_logged_date(uuid,uuid,uuid,date,boolean,boolean) to authenticated;

create function public.bulk_import_media_with_placement(
  target_collection_id uuid, target_shelf_ids uuid[], target_section public.media_section, import_items jsonb, placement_preview boolean
) returns jsonb language plpgsql security definer set search_path=public as $$
declare entry jsonb; item_title text; item_type public.media_type; created_id uuid;
  target_library uuid; imported_ids uuid[] := array[]::uuid[]; skipped_count integer:=0;
begin
  if jsonb_typeof(import_items)<>'array' or jsonb_array_length(import_items)=0 then raise exception 'Import must contain at least one item'; end if;
  if jsonb_array_length(import_items)>250 then raise exception 'A single import is limited to 250 items'; end if;
  if coalesce(cardinality(target_shelf_ids),0)=0 then raise exception 'Choose at least one shelf'; end if;
  if cardinality(target_shelf_ids)<>(select count(distinct id) from unnest(target_shelf_ids) selected(id)) then raise exception 'A shelf can only be selected once'; end if;
  if not public.owns_active_collection(target_collection_id) then raise exception 'Only the active collection owner can import media'; end if;
  perform s.id from public.shelves s where s.id = any(target_shelf_ids) order by s.id for update;
  select library_id into target_library from public.shelves where id=target_shelf_ids[1] and deleted_at is null;
  if target_library is null or exists(select 1 from unnest(target_shelf_ids) selected(id) where not exists(
    select 1 from public.shelves s where s.id=selected.id and s.collection_id=target_collection_id
      and s.library_id=target_library and s.deleted_at is null
  )) then raise exception 'Every selected shelf must belong to the same active library'; end if;
  for entry in select value from jsonb_array_elements(import_items) loop
    item_title:=trim(entry->>'title');
    begin item_type:=(entry->>'type')::public.media_type; exception when others then raise exception 'Invalid media type in import'; end;
    if item_title is null or item_title='' then raise exception 'Every imported item needs a title'; end if;
    if not exists(select 1 from public.libraries l where l.id=target_library and (
      (l.type='screen' and item_type in ('film','television')) or l.type::text=item_type::text
    )) then raise exception 'Import contains a media type outside the destination library'; end if;
    if exists(select 1 from public.media_items m where m.library_id=target_library and m.type=item_type
      and lower(trim(m.title))=lower(item_title) and m.deleted_at is null) then skipped_count:=skipped_count+1; continue; end if;
    insert into public.media_items(collection_id,library_id,type,title,platforms,genres)
      values(target_collection_id,target_library,item_type,item_title,'{}','{}') returning id into created_id;
    imported_ids := array_append(imported_ids, created_id);
  end loop;
  -- Treat a text import as one ordered batch. The first row remains first
  -- regardless of the selected end of the shelf.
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

create or replace function public.bulk_import_media_to_shelves(
  target_collection_id uuid, target_shelf_ids uuid[], target_section public.media_section, import_items jsonb
)
returns jsonb language sql security definer set search_path = '' as $$
  select public.bulk_import_media_with_placement(target_collection_id, target_shelf_ids, target_section, import_items, false);
$$;

-- Use the same row-level insert permissions and validation as the ordinary
-- media insert, but commit the new record and its memberships together.
create function public.create_media_on_shelves(item_payload jsonb, shelf_ids uuid[], placement_preview boolean)
returns jsonb language plpgsql set search_path = '' as $$
declare
  draft public.media_items;
  created public.media_items;
begin
  draft := jsonb_populate_record(null::public.media_items, item_payload);
  insert into public.media_items(collection_id, library_id, title, type, year, creator, director,
    description, notes, poster_url, format, platforms, genres, runtime, owned, logged_on, star_rating)
  values (draft.collection_id, draft.library_id, draft.title, draft.type, draft.year, draft.creator, draft.director,
    draft.description, draft.notes, draft.poster_url, draft.format, coalesce(draft.platforms, '{}'),
    coalesce(draft.genres, '{}'), draft.runtime, coalesce(draft.owned, false), draft.logged_on, draft.star_rating)
  returning * into created;
  perform public.change_media_shelf_memberships(created.id, shelf_ids, array[]::uuid[], null, false, placement_preview);
  return to_jsonb(created);
end;
$$;

revoke all on function public.bulk_import_media_with_placement(uuid,uuid[],public.media_section,jsonb,boolean),
  public.create_media_on_shelves(jsonb,uuid[],boolean) from public, anon, authenticated;
grant execute on function public.bulk_import_media_with_placement(uuid,uuid[],public.media_section,jsonb,boolean),
  public.create_media_on_shelves(jsonb,uuid[],boolean) to authenticated;
