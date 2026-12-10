-- The display preference belongs to the shelf; the date belongs to the item
-- and remains intact when that item is moved or the display preference is off.
alter table public.shelves add column if not exists is_dated boolean not null default false;
alter table public.media_items add column if not exists logged_on date
  check (logged_on between date '0001-01-01' and date '9999-12-31');

-- Keep personal log dates with owner copies and protected moves that clone a
-- shared item, while leaving visitor copies without another member's log.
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
  return copied_id;
end;
$$;

create or replace function public.copy_shelf_to_library(
  source_shelf_id uuid, destination_library_id uuid, destination_name text, share_token text default null
) returns jsonb language plpgsql security definer set search_path=public as $$
declare source public.shelves; source_library public.libraries; destination public.libraries;
  source_owner uuid; destination_owner uuid;
  copied_shelf uuid; membership record; copied_media uuid; affected integer:=0; include_private boolean;
begin
  if not public.profile_is_active(auth.uid()) then raise exception 'Approved active account required'; end if;
  select s.* into source from public.shelves s join public.libraries l on l.id=s.library_id
    where s.id=source_shelf_id and s.deleted_at is null and l.deleted_at is null;
  if not found then raise exception 'Source shelf is unavailable'; end if;
  select * into source_library from public.libraries where id=source.library_id;
  select * into destination from public.libraries where id=destination_library_id and deleted_at is null for update;
  if not found then raise exception 'Destination library is unavailable'; end if;
  select owner_id into source_owner from public.collections where id=source.collection_id;
  select owner_id into destination_owner from public.collections where id=destination.collection_id;
  if destination_owner<>auth.uid() then raise exception 'You must own the destination library'; end if;
  if destination.type<>source_library.type then raise exception 'Shelf copies require the same library type'; end if;
  include_private:=source_owner=auth.uid();
  if not include_private and not (
    public.can_view_collection(source.collection_id) or exists(
      select 1 from public.collection_share_links link
      where link.collection_id=source.collection_id and link.enabled and link.token=share_token
    ) or exists(
      select 1 from public.collections c join public.profiles p on p.id=c.owner_id
      where c.id=source.collection_id and p.public_collection_enabled
        and p.approved_at is not null and p.rejected_at is null and p.deactivated_at is null
    )
  ) then raise exception 'Source collection access is required'; end if;
  insert into public.shelves(
    collection_id,library_id,section,name,subtitle,is_queue_list,is_reading_list,is_numbered,is_dated,
    position,is_required,show_in_main_watchlist,main_watchlist_position
  ) values (
    destination.collection_id,destination.id,source.section,trim(destination_name),source.subtitle,
    source.is_queue_list,source.is_reading_list,source.is_numbered,source.is_dated,
    (select coalesce(max(position),0)+1000 from public.shelves where library_id=destination.id),
    false,false,null
  ) returning id into copied_shelf;
  for membership in select sm.media_item_id,sm.position from public.shelf_media_items sm
    join public.media_items m on m.id=sm.media_item_id
    where sm.shelf_id=source.id and m.deleted_at is null order by sm.position,sm.media_item_id
  loop
    affected:=affected+1;
    copied_media:=public.clone_media_to_library(membership.media_item_id,destination.id,include_private,false);
    insert into public.shelf_media_items(shelf_id,media_item_id,position)
      values(copied_shelf,copied_media,membership.position);
  end loop;
  return jsonb_build_object('shelf_id',copied_shelf,'library_id',destination.id,'collection_id',destination.collection_id,'item_count',affected);
end;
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
  select * into target_shelf from public.shelves where id=target_shelf_id and deleted_at is null for share;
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
    coalesce((select max(position) from public.shelf_media_items where shelf_id=target_shelf_id),0)+1000);
  return to_jsonb(created);
end $$;

create or replace function public.load_collection_section(
  target_collection_id uuid,
  target_section public.media_section
)
returns jsonb language plpgsql stable security invoker set search_path=public as $$
declare
  payload jsonb;
  reaction_rows jsonb := '[]'::jsonb;
  reaction_profiles jsonb := '[]'::jsonb;
begin
  with visible_collection as materialized (
    select c.* from public.collections c where c.id = target_collection_id limit 1
  ), section_shelves as materialized (
    select s.id, s.section, s.name, s.subtitle, s.is_queue_list, s.is_numbered, s.is_dated, s.position,
      s.deleted_at, s.is_required, s.show_in_main_watchlist, s.main_watchlist_position
    from public.shelves s join visible_collection c on c.id = s.collection_id
    where s.section = target_section
  ), section_media as materialized (
    select m.id, m.legacy_id, m.collection_id, m.type, m.title, m.year, m.status,
      m.priority, m.poster_url, m.creator, m.format, m.platforms, m.rating,
      m.star_rating, m.owned, m.logged_on, m.deleted_at, m.created_at, m.updated_at
    from public.media_items m join visible_collection c on c.id = m.collection_id
    where case target_section when 'screen' then m.type in ('film', 'television')
      when 'book' then m.type = 'book' when 'game' then m.type = 'game' end
  ), section_memberships as materialized (
    select smi.shelf_id, smi.media_item_id, smi.position
    from public.shelf_media_items smi join section_shelves s on s.id = smi.shelf_id
    join section_media m on m.id = smi.media_item_id
  ), section_interests as materialized (
    select i.media_item_id, i.user_id from public.media_interest i
    join section_media m on m.id = i.media_item_id
  )
  select case when not exists (select 1 from visible_collection) then null else jsonb_build_object(
    'collection', (select to_jsonb(c) from visible_collection c),
    'shelves', coalesce((select jsonb_agg(to_jsonb(s) order by s.position, s.id) from section_shelves s), '[]'::jsonb),
    'media', coalesce((select jsonb_agg(to_jsonb(m) order by m.created_at, m.id) from section_media m), '[]'::jsonb),
    'memberships', coalesce((select jsonb_agg(to_jsonb(sm) order by sm.position, sm.media_item_id) from section_memberships sm), '[]'::jsonb),
    'interests', coalesce((select jsonb_agg(to_jsonb(i)) from section_interests i), '[]'::jsonb),
    'reactions', '[]'::jsonb,
    'profiles', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name))
      from public.public_profiles p where exists (select 1 from section_interests i where i.user_id = p.id)), '[]'::jsonb)
  ) end into payload;
  if payload is null or auth.uid() is null then return payload; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
    'user_id', r.user_id, 'kind', r.kind, 'work_key', r.work_key, 'state', r.state
  )), '[]'::jsonb) into reaction_rows
  from public.media_reactions r
  where r.state = 'active' and exists (
    select 1 from public.media_items m where m.collection_id = target_collection_id
      and case target_section when 'screen' then m.type in ('film', 'television')
        when 'book' then m.type = 'book' when 'game' then m.type = 'game' end
      and r.work_key = public.media_reaction_work_key(m.type::text, m.title, m.year::integer)
  );
  select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'username', p.username, 'display_name', p.display_name)), '[]'::jsonb)
  into reaction_profiles from public.public_profiles p
  where exists (select 1 from jsonb_array_elements(reaction_rows) reaction where reaction->>'user_id' = p.id::text);
  return payload || jsonb_build_object('reactions', reaction_rows,
    'profiles', coalesce(payload->'profiles', '[]'::jsonb) || reaction_profiles);
end $$;

notify pgrst, 'reload schema';
