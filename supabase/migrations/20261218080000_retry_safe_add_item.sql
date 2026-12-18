-- An Add Item draft uses the same media UUID when retried. A replay returns
-- the committed item and memberships without repeating the insert or activity trigger.
-- Callers that omit the UUID continue to get a new item.

create or replace function public.create_media_on_shelves(item_payload jsonb, shelf_ids uuid[], placement_preview boolean)
returns jsonb language plpgsql set search_path = '' as $$
declare
  draft public.media_items;
  created public.media_items;
  replayed boolean;
begin
  draft := jsonb_populate_record(null::public.media_items, item_payload);
  insert into public.media_items(id, collection_id, library_id, title, type, year, creator, director,
    description, notes, poster_url, format, platforms, genres, runtime, owned, logged_on, star_rating, external_ids)
  values (coalesce(draft.id, gen_random_uuid()), draft.collection_id, draft.library_id, draft.title, draft.type, draft.year, draft.creator, draft.director,
    draft.description, draft.notes, draft.poster_url, draft.format, coalesce(draft.platforms, '{}'),
    coalesce(draft.genres, '{}'), draft.runtime, coalesce(draft.owned, false), draft.logged_on, draft.star_rating,
    case when draft.type in ('film','television') then jsonb_strip_nulls(jsonb_build_object(
      'tmdb', public.media_social_provider_ids(draft.type::text, draft.external_ids)->>'tmdb'
    )) else '{}'::jsonb end)
  on conflict (id) do nothing
  returning * into created;
  replayed := not found;
  if replayed then
    select * into created from public.media_items
    where id = draft.id and collection_id = draft.collection_id and library_id = draft.library_id
      and contributor_id is null and public.can_manage_collection(collection_id);
    if not found then raise insufficient_privilege using message = 'Item could not be added to this collection.'; end if;
  else
    perform public.change_media_shelf_memberships(created.id, shelf_ids, array[]::uuid[], null, false, placement_preview);
  end if;
  return to_jsonb(created) || jsonb_build_object(
    'replayed', replayed,
    'memberships', coalesce((select jsonb_agg(to_jsonb(sm) order by sm.shelf_id)
      from public.shelf_media_items sm where sm.media_item_id = created.id), '[]'::jsonb)
  );
end;
$$;

create or replace function public.create_collaborative_shelf_item(target_shelf_id uuid, item_payload jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  target_shelf public.shelves;
  target_library public.libraries;
  item_type public.media_type;
  item_id uuid := (item_payload->>'id')::uuid;
  created public.media_items;
  replayed boolean;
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
    id,collection_id,library_id,type,title,year,notes,poster_url,creator,director,description,
    format,platforms,genres,runtime,owned,logged_on,external_ids,contributor_id,contributed_to_shelf_id
  ) values (
    coalesce(item_id, gen_random_uuid()),target_shelf.collection_id,target_shelf.library_id,item_type,trim(item_payload->>'title'),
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
    case when item_type in ('film','television') then jsonb_strip_nulls(jsonb_build_object(
      'tmdb', public.media_social_provider_ids(item_type::text, item_payload->'external_ids')->>'tmdb'
    )) else '{}'::jsonb end,
    auth.uid(),target_shelf_id
  ) on conflict (id) do nothing returning * into created;
  replayed := not found;
  if replayed then
    select * into created from public.media_items
    where id = item_id and collection_id = target_shelf.collection_id
      and contributor_id = auth.uid() and contributed_to_shelf_id = target_shelf_id;
    if not found then raise insufficient_privilege using message = 'Item could not be added to this shelf.'; end if;
  else
    insert into public.shelf_media_items(shelf_id,media_item_id,position)
    values(target_shelf_id,created.id, public.next_media_shelf_position(target_shelf_id, false));
    perform public.reconcile_dated_shelf_positions(target_shelf_id);
  end if;
  return to_jsonb(created) || jsonb_build_object(
    'replayed', replayed,
    'memberships', coalesce((select jsonb_agg(to_jsonb(sm))
      from public.shelf_media_items sm where sm.media_item_id = created.id and sm.shelf_id = target_shelf_id), '[]'::jsonb)
  );
end $$;
