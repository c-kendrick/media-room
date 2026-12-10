-- The legacy position remains available to older clients. A navigation
-- position is assigned only when the owner saves a custom library order.
alter table public.libraries add column if not exists navigation_position integer;

create or replace function public.reorder_collection_libraries(target_collection_id uuid, ordered_library_ids uuid[])
returns void language plpgsql security definer set search_path=public as $$
begin
  if not public.can_manage_collection(target_collection_id) then
    raise exception 'Collection access required';
  end if;

  perform 1 from public.collections where id=target_collection_id for update;
  perform id from public.libraries where collection_id=target_collection_id order by id for update;

  if coalesce(cardinality(ordered_library_ids), 0) <>
      (select count(*) from public.libraries where collection_id=target_collection_id and deleted_at is null)
    or coalesce(cardinality(ordered_library_ids), 0) <>
      (select count(distinct id) from unnest(ordered_library_ids) as requested(id))
    or exists (
      select 1 from unnest(ordered_library_ids) as requested(id)
      where not exists (
        select 1 from public.libraries l
        where l.id=requested.id and l.collection_id=target_collection_id and l.deleted_at is null
      )
    ) then raise exception 'The available libraries changed. Reopen the library editor and try again'; end if;

  update public.libraries l set navigation_position=requested.position
  from unnest(ordered_library_ids) with ordinality as requested(id, position)
  where l.id=requested.id;
  update public.libraries set navigation_position=null
  where collection_id=target_collection_id and deleted_at is not null and navigation_position is not null;
end $$;

revoke all on function public.reorder_collection_libraries(uuid,uuid[]) from public,anon;
grant execute on function public.reorder_collection_libraries(uuid,uuid[]) to authenticated;

-- An item still has one home library. Its shelf memberships can span active
-- libraries of the same type in the same collection.
create or replace function public.valid_shelf_membership()
returns trigger language plpgsql set search_path=public as $$
begin
  if not exists (
    select 1 from public.shelves shelf
    join public.media_items item on item.id=new.media_item_id
    join public.libraries destination on destination.id=shelf.library_id
    join public.libraries home on home.id=item.library_id
    where shelf.id=new.shelf_id
      and shelf.collection_id=item.collection_id
      and destination.type=home.type
      and destination.deleted_at is null
  ) then raise exception 'Item and shelf must belong to compatible libraries in the same collection'; end if;
  return new;
end $$;

create or replace function public.append_media_shelf_memberships(
  target_media_item_id uuid,
  target_shelf_ids uuid[]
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
  select s.id, target_media_item_id, coalesce(max(existing.position), 0) + 1000
  from public.shelves s
  left join public.shelf_media_items existing on existing.shelf_id = s.id
  where s.id = any(target_shelf_ids)
  group by s.id
  on conflict (shelf_id, media_item_id) do nothing;
end $$;

create or replace function public.move_media_to_shelf(target_media_item_id uuid, source_shelf_id uuid, destination_shelf_id uuid)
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
    perform public.append_media_shelf_memberships(item.id, array[destination.id]);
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

  return jsonb_build_object('library_id',item.library_id,'memberships',coalesce((
    select jsonb_agg(to_jsonb(sm) order by sm.shelf_id) from public.shelf_media_items sm
    join public.shelves s on s.id=sm.shelf_id and s.deleted_at is null
    join public.libraries l on l.id=s.library_id and l.deleted_at is null
    where sm.media_item_id=item.id
  ),'[]'::jsonb));
end $$;

revoke all on function public.move_media_to_shelf(uuid,uuid,uuid) from public,anon;
grant execute on function public.move_media_to_shelf(uuid,uuid,uuid) to authenticated;

-- Rehome shared items when their home library goes to the Bin, so its
-- shelves can still be restored and other libraries retain the original item.
create or replace function public.preserve_shared_library_items()
returns trigger language plpgsql set search_path=public as $$
begin
  update public.media_items item set library_id=destination.library_id
  from (
    select distinct on (sm.media_item_id) sm.media_item_id, l.id as library_id
    from public.shelf_media_items sm
    join public.media_items m on m.id=sm.media_item_id and m.library_id=old.id
    join public.shelves s on s.id=sm.shelf_id and s.deleted_at is null
    join public.libraries l on l.id=s.library_id and l.id<>old.id and l.deleted_at is null
    order by sm.media_item_id,l.created_at,l.id
  ) destination
  where item.id=destination.media_item_id and item.library_id=old.id;
  return new;
end $$;

drop trigger if exists libraries_preserve_shared_items on public.libraries;
create trigger libraries_preserve_shared_items before update of deleted_at on public.libraries
for each row when (old.deleted_at is null and new.deleted_at is not null)
execute function public.preserve_shared_library_items();

create or replace function public.load_collection_library(target_collection_id uuid, target_library_id uuid default null)
returns jsonb language sql stable security definer set search_path=public as $$
  with visible_collection as materialized (
    select c.* from public.collections c where c.id=target_collection_id and public.can_view_collection(c.id) limit 1
  ), active_libraries as materialized (
    select l.* from public.libraries l join visible_collection c on c.id=l.collection_id where l.deleted_at is null
  ), chosen as materialized (
    select l.* from active_libraries l order by (l.id=target_library_id) desc,
      (l.is_protected and l.type='screen') desc,l.is_protected desc,l.position,l.created_at,l.id limit 1
  ), library_shelves as materialized (
    select s.*,
      public.shelf_collaboration_is_active(s.id,auth.uid()) as can_collaborate,
      exists(select 1 from public.shelf_collaborations sc where sc.shelf_id=s.id and sc.active
        and public.collaboration_socially_eligible((select owner_id from visible_collection),sc.collaborator_id)) as collaborative,
      case when (select owner_id from visible_collection)=auth.uid() or public.is_admin() then coalesce((
        select jsonb_agg(sc.collaborator_id order by sc.invited_at)
        from public.shelf_collaborations sc where sc.shelf_id=s.id and sc.active
          and public.collaboration_socially_eligible((select owner_id from visible_collection),sc.collaborator_id)
      ),'[]'::jsonb) else '[]'::jsonb end as collaborator_ids
    from public.shelves s join chosen l on l.id=s.library_id
  ), library_media as materialized (
    select m.* from public.media_items m join chosen l on l.collection_id=m.collection_id
    where m.library_id=l.id or (m.deleted_at is null and exists (
      select 1 from public.shelf_media_items sm join library_shelves s on s.id=sm.shelf_id
      where sm.media_item_id=m.id and s.deleted_at is null
    ))
  ), memberships as materialized (
    select sm.* from public.shelf_media_items sm
    join library_media m on m.id=sm.media_item_id
    join public.shelves s on s.id=sm.shelf_id and s.deleted_at is null
    join active_libraries l on l.id=s.library_id
  ), interests as materialized (
    select i.* from public.media_interest i join library_media m on m.id=i.media_item_id
  ), reactions as materialized (
    select r.* from public.media_reactions r where r.state='active' and exists (
      select 1 from library_media m where public.media_reaction_work_key(m.type::text,m.title,m.year::integer)=r.work_key
    )
  )
  select case when not exists(select 1 from visible_collection) then null else jsonb_build_object(
    'collection',(select to_jsonb(c) from visible_collection c),
    'libraries',coalesce((select jsonb_agg(to_jsonb(l) order by l.is_protected desc,l.position,l.created_at,l.id) from active_libraries l),'[]'::jsonb),
    'library',(select to_jsonb(l) from chosen l),
    'shelves',coalesce((select jsonb_agg(to_jsonb(s) order by s.position,s.id) from library_shelves s),'[]'::jsonb),
    'media',coalesce((select jsonb_agg(to_jsonb(m) order by m.created_at,m.id) from library_media m),'[]'::jsonb),
    'memberships',coalesce((select jsonb_agg(to_jsonb(sm) order by sm.position,sm.media_item_id) from memberships sm),'[]'::jsonb),
    'interests',coalesce((select jsonb_agg(to_jsonb(i)) from interests i),'[]'::jsonb),
    'reactions',coalesce((select jsonb_agg(to_jsonb(r)) from reactions r),'[]'::jsonb),
    'profiles',coalesce((select jsonb_agg(to_jsonb(p)) from public.public_profiles p where exists(
      select 1 from interests i where i.user_id=p.id
      union all select 1 from reactions r where r.user_id=p.id
      union all select 1 from library_media m where m.contributor_id=p.id
    )),'[]'::jsonb)
  ) end;
$$;

create or replace function public.sanitized_collection_library_snapshot(target_collection_id uuid)
returns jsonb language sql stable security definer set search_path=public as $$
  select jsonb_build_object(
    'collection',jsonb_build_object(
      'id',c.id,'owner_id',c.owner_id,'title',c.title,'description',c.description,
      'book_description',c.book_description,'game_description',c.game_description,'updated_at',c.updated_at
    ),
    'libraries',coalesce((select jsonb_agg(to_jsonb(l) order by l.is_protected desc,l.position,l.created_at,l.id)
      from public.libraries l where l.collection_id=c.id and l.deleted_at is null),'[]'::jsonb),
    'shelves',coalesce((select jsonb_agg(to_jsonb(s) order by s.library_id,s.position,s.id)
      from public.shelves s join public.libraries l on l.id=s.library_id and l.deleted_at is null
      where s.collection_id=c.id and s.deleted_at is null),'[]'::jsonb),
    'media',coalesce((select jsonb_agg(to_jsonb(m) order by m.library_id,m.created_at,m.id)
      from public.media_items m join public.libraries l on l.id=m.library_id and l.deleted_at is null
      where m.collection_id=c.id and m.deleted_at is null),'[]'::jsonb),
    'memberships',coalesce((select jsonb_agg(to_jsonb(sm) order by sm.shelf_id,sm.position,sm.media_item_id)
      from public.shelf_media_items sm
      join public.shelves s on s.id=sm.shelf_id and s.collection_id=c.id and s.deleted_at is null
      join public.media_items m on m.id=sm.media_item_id and m.collection_id=c.id and m.deleted_at is null
      join public.libraries l on l.id=s.library_id and l.deleted_at is null),'[]'::jsonb)
  ) from public.collections c where c.id=target_collection_id;
$$;

-- Keep the existing whole-shelf move rules for local items and retain the
-- original identity when a shelf already contains cross-library memberships.
create or replace function public.move_shelf_to_library(source_shelf_id uuid, destination_library_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare source public.shelves; source_library public.libraries; destination public.libraries;
  membership record; copied_id uuid; affected integer:=0;
begin
  select * into source from public.shelves where id=source_shelf_id for update;
  if not found or source.deleted_at is not null then raise exception 'Restore the shelf before moving it'; end if;
  if source.is_required then raise exception 'Protected shelves cannot be moved'; end if;
  if not exists(
    select 1 from public.collections c
    where c.id=source.collection_id and c.owner_id=auth.uid()
  ) then raise exception 'Shelf owner access required'; end if;
  select * into source_library from public.libraries where id=source.library_id;
  select * into destination from public.libraries where id=destination_library_id and deleted_at is null for update;
  if not found or destination.collection_id<>source.collection_id then raise exception 'Choose a library in the same collection'; end if;
  if destination.type<>source_library.type then raise exception 'Shelf moves require the same library type'; end if;
  if destination.id=source.library_id then raise exception 'Choose another library'; end if;
  update public.shelves set library_id=destination.id,
    position=(select coalesce(max(position),0)+1000 from public.shelves where library_id=destination.id)
  where id=source.id;
  for membership in
    select sm.media_item_id,m.library_id from public.shelf_media_items sm
    join public.media_items m on m.id=sm.media_item_id
    where sm.shelf_id=source.id order by sm.position,sm.media_item_id
  loop
    affected:=affected+1;
    -- A shelf may already link to an item kept in another library.
    if membership.library_id<>source_library.id then continue; end if;
    if exists(select 1 from public.shelf_media_items other
      join public.shelves os on os.id=other.shelf_id
      where other.media_item_id=membership.media_item_id and other.shelf_id<>source.id
        and os.library_id<>source_library.id) then
      if not exists(select 1 from public.shelf_media_items other
        join public.shelves os on os.id=other.shelf_id
        where other.media_item_id=membership.media_item_id and other.shelf_id<>source.id
          and os.library_id=source_library.id and os.deleted_at is null) then
        update public.media_items set library_id=destination.id where id=membership.media_item_id;
      end if;
    elsif exists(select 1 from public.shelf_media_items other
      join public.shelves os on os.id=other.shelf_id
      where other.media_item_id=membership.media_item_id and other.shelf_id<>source.id
        and os.library_id=source.library_id) then
      copied_id:=public.clone_media_to_library(membership.media_item_id,destination.id,true,true);
      update public.shelf_media_items set media_item_id=copied_id
      where shelf_id=source.id and media_item_id=membership.media_item_id;
    else
      update public.media_items set library_id=destination.id where id=membership.media_item_id;
    end if;
  end loop;
  return jsonb_build_object('shelf_id',source.id,'library_id',destination.id,'item_count',affected);
end;
$$;

notify pgrst, 'reload schema';
