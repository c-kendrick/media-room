-- Historical cross-type links can predate membership validation. Exclude
-- these links from library reads and ordering without deleting any rows.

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
    select m.* from public.media_items m
    join chosen l on l.collection_id=m.collection_id
    join active_libraries home on home.id=m.library_id and home.type=l.type
    where m.library_id=l.id or (m.deleted_at is null and exists (
      select 1 from public.shelf_media_items sm join library_shelves s on s.id=sm.shelf_id
      where sm.media_item_id=m.id and s.deleted_at is null
    ))
  ), memberships as materialized (
    select sm.* from public.shelf_media_items sm
    join library_media m on m.id=sm.media_item_id
    join public.shelves s on s.id=sm.shelf_id and s.deleted_at is null
    join active_libraries l on l.id=s.library_id
    join chosen library on library.type=l.type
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

create or replace function public.reorder_shelf_media(target_shelf_id uuid, ordered_media_ids uuid[])
returns void language plpgsql security definer set search_path=public as $$
declare
  target_collection_id uuid;
  target_library_type public.library_type;
begin
  select shelf.collection_id, library.type into target_collection_id,target_library_type
  from public.shelves shelf join public.libraries library on library.id=shelf.library_id
  where shelf.id=target_shelf_id and public.can_manage_collection(shelf.collection_id);
  if not found then raise exception 'Collection access required'; end if;

  if exists (
    select 1 from unnest(ordered_media_ids) submitted(media_item_id)
    group by submitted.media_item_id having count(*) > 1
  ) then
    raise exception 'Duplicate membership identity';
  end if;

  if exists (
    select 1 from unnest(ordered_media_ids) submitted(media_item_id)
    where not exists (
      select 1 from public.shelf_media_items smi
      join public.media_items m on m.id=smi.media_item_id and m.deleted_at is null
      where smi.shelf_id=target_shelf_id and smi.media_item_id=submitted.media_item_id
    )
  ) then raise exception 'Media item is not active on this shelf'; end if;

  -- Older clients may submit an existing, incompatible membership. Leave
  -- these rows and their positions alone, including when appending hidden rows.
  with compatible as materialized (
    select smi.media_item_id,smi.position,smi.created_at,m.deleted_at
    from public.shelf_media_items smi
    join public.media_items m on m.id=smi.media_item_id and m.collection_id=target_collection_id
    join public.libraries home on home.id=m.library_id and home.type=target_library_type
    where smi.shelf_id=target_shelf_id
  ), requested as (
    select id as media_item_id,row_number() over (order by ordinality) as next_rank
    from unnest(ordered_media_ids) with ordinality u(id,ordinality)
    where exists (select 1 from compatible c where c.media_item_id=u.id)
  ), preserved as (
    select c.media_item_id,(select count(*) from requested) + row_number() over (
      order by (c.deleted_at is not null),c.position,c.created_at,c.media_item_id
    ) as next_rank
    from compatible c
    where not exists (select 1 from requested r where r.media_item_id=c.media_item_id)
  ), next_positions as (
    select * from requested
    union all
    select * from preserved
  )
  update public.shelf_media_items smi
  set position=next_positions.next_rank*1000
  from next_positions
  where smi.shelf_id=target_shelf_id and smi.media_item_id=next_positions.media_item_id;
end $$;

notify pgrst, 'reload schema';
