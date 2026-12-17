create table public.wrapped_shelf_sources (
  shelf_id uuid not null references public.shelves(id) on delete cascade,
  classification text not null check (classification in ('watched', 'previous', 'read', 'played', 'favourites', 'ownership', 'queue', 'current', 'private')),
  history_year integer not null default 0,
  constraint wrapped_source_year check (
    (classification in ('watched', 'read', 'played') and history_year between 1900 and 9999) or
    (classification not in ('watched', 'read', 'played') and history_year = 0)
  ),
  primary key (shelf_id, classification, history_year)
);
alter table public.wrapped_shelf_sources enable row level security;
revoke all on public.wrapped_shelf_sources from public, anon, authenticated;

-- Confirmed sources. Names validate their provenance on first installation;
-- subsequent reads identify shelves by UUID and tolerate renaming.
insert into public.wrapped_shelf_sources(shelf_id, classification, history_year)
select s.id, seed.classification, seed.history_year
from (values
  ('f7b22b2f-bfd7-407a-8d31-2b5b518fd8aa', 'Film Log', 'watched', 2023, 'c62f4641-774c-43e1-9cf2-4076f750d2a4'),
  ('ecd8b5ea-4049-4f41-b6a8-a5792b14f970', 'Film Log', 'watched', 2024, 'c62f4641-774c-43e1-9cf2-4076f750d2a4'),
  ('dd0a4d4a-6939-4d0d-b475-bfb236b903c6', 'Film Log', 'watched', 2025, 'c62f4641-774c-43e1-9cf2-4076f750d2a4'),
  ('d04899e8-0136-41f0-bfab-0f5e35e55c3f', 'Film Log', 'watched', 2026, 'c62f4641-774c-43e1-9cf2-4076f750d2a4'),
  ('a59185cc-3edc-466b-9dc0-e473010f1fb0', 'Books', 'read', 2026, 'c62f4641-774c-43e1-9cf2-4076f750d2a4'),
  ('673a16c6-0ed9-4097-8219-c2c3aa3bf081', 'Books', 'queue', 0, 'c62f4641-774c-43e1-9cf2-4076f750d2a4'),
  ('9d7c75a7-4b48-4fb7-9fb3-fecd6c750ce9', 'Books', 'current', 0, 'c62f4641-774c-43e1-9cf2-4076f750d2a4'),
  ('88b25c87-2570-4802-bd7c-318b4f3b78e3', 'Film & TV', 'watched', 2022, '682c24ee-c13c-4a68-8084-b5a3187bb66c'),
  ('f5b7ebf5-10e3-40db-99f6-08417923191a', 'Film & TV', 'watched', 2023, '682c24ee-c13c-4a68-8084-b5a3187bb66c'),
  ('129ab121-b60a-459d-a2fb-a711ab5995f1', 'Film & TV', 'watched', 2024, '682c24ee-c13c-4a68-8084-b5a3187bb66c'),
  ('015b8e53-59bf-4807-9fd8-ced650cd8688', 'Film & TV', 'watched', 2025, '682c24ee-c13c-4a68-8084-b5a3187bb66c'),
  ('1ca0ec75-8529-427d-884a-50106fa7df91', 'Film & TV', 'watched', 2026, '682c24ee-c13c-4a68-8084-b5a3187bb66c'),
  ('1f4a035b-7f8e-4c7e-9a6d-ef805f6762e2', 'Film & TV', 'favourites', 0, '682c24ee-c13c-4a68-8084-b5a3187bb66c'),
  ('b8ee1543-1111-4f4a-a9c3-ab944db881f0', 'Video Games', 'played', 2026, '682c24ee-c13c-4a68-8084-b5a3187bb66c'),
  ('25990cf6-0203-4cbc-a988-8ef6a5683b29', 'Video Games', 'ownership', 0, '682c24ee-c13c-4a68-8084-b5a3187bb66c'),
  ('f569e087-8871-44b9-8613-2b702fa75738', 'Video Games', 'ownership', 0, '682c24ee-c13c-4a68-8084-b5a3187bb66c'),
  ('8baac4a1-6540-4dcf-b337-4adb6295d0d5', 'Video Games', 'ownership', 0, '682c24ee-c13c-4a68-8084-b5a3187bb66c'),
  ('bd089b90-639c-4952-9087-6d6e0f5656c0', 'Video Games', 'favourites', 0, '682c24ee-c13c-4a68-8084-b5a3187bb66c'),
  ('ad8496be-1cf7-445c-934d-74232bb9daed', 'Video Games', 'current', 0, '682c24ee-c13c-4a68-8084-b5a3187bb66c'),
  ('5c219668-0881-4c57-9603-f982c270f08a', 'Video Games', 'queue', 0, '682c24ee-c13c-4a68-8084-b5a3187bb66c'),
  ('f55f2b0d-38d1-4c18-915e-514acae860d4', 'Film & TV', 'watched', 2024, '4c1b1029-54b3-4fc1-8ee5-134834748d01'),
  ('4aebe6e7-56e2-4d79-a56b-3c4a02e99b12', 'Film & TV', 'watched', 2025, '4c1b1029-54b3-4fc1-8ee5-134834748d01'),
  ('64524e63-d35a-4134-95f8-8e632fd8f4cc', 'Film & TV', 'watched', 2026, '4c1b1029-54b3-4fc1-8ee5-134834748d01'),
  ('8fe667f7-60f3-4ee5-ba2d-7533e0548e25', 'Film & TV', 'previous', 0, '4c1b1029-54b3-4fc1-8ee5-134834748d01'),
  ('be41f94d-58c4-4821-b688-53103620c42a', 'Books', 'ownership', 0, 'cfc630f4-6068-4388-8237-daf3cc1db94d'),
  ('e7861692-26e8-40a3-8780-f2a75e6ff516', 'Video Games', 'ownership', 0, 'cfc630f4-6068-4388-8237-daf3cc1db94d')
) seed(shelf_id, library_name, classification, history_year, owner_anchor_id)
join public.shelves s on s.id = seed.shelf_id::uuid and s.deleted_at is null
join public.libraries l on l.id = s.library_id and l.name = seed.library_name and l.deleted_at is null
  and l.collection_id = s.collection_id
join public.collections c on c.id = s.collection_id
join public.shelves owner_anchor on owner_anchor.id = seed.owner_anchor_id::uuid and owner_anchor.collection_id = c.id
on conflict do nothing;

-- Existing shelves have no private attribute. Preserve the known convention
-- even after these shelves are renamed. Explicit exclusions can be edited.
insert into public.wrapped_shelf_sources(shelf_id, classification)
select id, 'private' from public.shelves where name ~* '(^|[^[:alpha:]])private([^[:alpha:]]|$)'
on conflict do nothing;

create function public.wrapped_shelf_candidates(target_club_id uuid)
returns table (id uuid, owner_id uuid, owner_name text, library_name text, library_type text, shelf_name text)
language sql stable set search_path = '' as $$
  select s.id, c.owner_id, coalesce(p.display_name, p.username), l.name, l.type::text, s.name
  from public.club_memberships cm
  join public.profiles p on p.id = cm.user_id and public.profile_is_active(p.id)
  join public.collections c on c.owner_id = cm.user_id and public.can_view_collection(c.id)
  join public.libraries l on l.collection_id = c.id and l.deleted_at is null
  join public.shelves s on s.library_id = l.id and s.collection_id = c.id and s.deleted_at is null
  where cm.club_id = target_club_id;
$$;

create function public.get_wrapped_configuration(target_club_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.can_manage_home_features() or not public.can_open_seasonal_club(target_club_id) then
    raise insufficient_privilege using message = 'An active administrator in this club is required.';
  end if;
  return (
    select coalesce(jsonb_agg(to_jsonb(s) || jsonb_build_object('sources', (
      select coalesce(jsonb_agg(jsonb_build_object('classification', w.classification, 'year', w.history_year)
        order by w.classification, w.history_year), '[]'::jsonb)
      from public.wrapped_shelf_sources w where w.shelf_id = s.id
    )) order by s.owner_name, s.library_name, s.shelf_name), '[]'::jsonb)
    from public.wrapped_shelf_candidates(target_club_id) s
  );
end;
$$;

create function public.save_wrapped_shelf_sources(target_club_id uuid, target_shelf_id uuid, classifications jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  shelf_kind text;
begin
  if not public.can_manage_home_features() or not public.can_open_seasonal_club(target_club_id) then
    raise insufficient_privilege using message = 'An active administrator in this club is required.';
  end if;
  select library_type into shelf_kind from public.wrapped_shelf_candidates(target_club_id) where id = target_shelf_id;
  if not found or classifications is null or jsonb_typeof(classifications) <> 'array' or jsonb_array_length(classifications) > 24 then
    raise invalid_parameter_value using message = 'Choose an active club shelf and valid classifications.';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(classifications) as source(classification text, year integer)
    where (classification in ('watched', 'previous') and shelf_kind <> 'screen')
       or (classification = 'read' and shelf_kind <> 'book') or (classification = 'played' and shelf_kind <> 'game')
  ) then
    raise invalid_parameter_value using message = 'That classification does not match the library type.';
  end if;
  perform id from public.shelves where id = target_shelf_id for update;
  delete from public.wrapped_shelf_sources where shelf_id = target_shelf_id;
  insert into public.wrapped_shelf_sources(shelf_id, classification, history_year)
  select distinct target_shelf_id, classification, coalesce(year, 0)
  from jsonb_to_recordset(classifications) as source(classification text, year integer);
  return public.get_wrapped_configuration(target_club_id);
end;
$$;

create function public.load_wrapped_2026(target_club_id uuid, device_preview boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.can_open_seasonal_club(target_club_id)
    or not public.feature_available('wrapped_2026', device_preview) then
    raise insufficient_privilege using message = 'Wrapped is unavailable for this account or club.';
  end if;

  return (
    with people as materialized (
      select p.id, coalesce(nullif(p.display_name, ''), p.username) as name
      from public.club_memberships cm join public.profiles p on p.id = cm.user_id
      where cm.club_id = target_club_id and public.profile_is_active(p.id)
    ), collections as materialized (
      select c.id, c.owner_id from public.collections c join people p on p.id = c.owner_id
      where public.can_view_collection(c.id)
    ), libraries as materialized (
      select l.id, l.name, c.owner_id from public.libraries l join collections c on c.id = l.collection_id
      where l.deleted_at is null
    ), private_shelves as materialized (
      select s.id from public.shelves s join libraries l on l.id = s.library_id
      where s.deleted_at is null and (s.name ~* '(^|[^[:alpha:]])private([^[:alpha:]]|$)' or exists (
        select 1 from public.wrapped_shelf_sources x where x.shelf_id = s.id and x.classification = 'private'
      ))
    ), shelves as materialized (
      select s.id, s.name, s.library_id, l.owner_id, private.id is not null as personal,
        s.show_in_main_watchlist and s.section = 'screen' and private.id is null as included
      from public.shelves s join libraries l on l.id = s.library_id
      left join private_shelves private on private.id = s.id
      where s.deleted_at is null and (l.owner_id = auth.uid() or private.id is null)
    ), items as materialized (
      select m as item, m.id, m.type, l.owner_id, privacy.personal,
        public.media_reaction_work_key(m.type::text, m.title, null) as title_key,
        public.media_reaction_work_key(m.type::text, m.title, m.year::integer) as reaction_key,
        public.media_social_provider_ids(m.type::text, m.external_ids) as providers
      from public.media_items m join libraries l on l.id = m.library_id
      cross join lateral (select exists (
        select 1 from public.shelf_media_items sm join private_shelves s on s.id = sm.shelf_id
        where sm.media_item_id = m.id
      ) as personal) privacy
      where m.deleted_at is null and public.media_social_item_is_visible(m)
        and (l.owner_id = auth.uid() or not privacy.personal)
    ), providers as materialized (
      select i.id, i.type, p.key, p.value
      from items i cross join lateral jsonb_each_text(i.providers) p
    ), pairs as (
      select a.id as a, b.id as b from items a join items b on a.id < b.id and a.title_key = b.title_key
      union
      select a.id, b.id from providers a join providers b on a.id < b.id and a.type = b.type and a.key = b.key and a.value = b.value
    ), matches as (
      select p.a, p.b, public.media_social_match_rank(a.item, b.item) as rank
      from pairs p join items a on a.id = p.a join items b on b.id = p.b
    ), memberships as (
      select m.shelf_id, m.media_item_id from public.shelf_media_items m
      join shelves s on s.id = m.shelf_id join items i on i.id = m.media_item_id and i.owner_id = s.owner_id
    ), reactions as (
      select r.user_id, r.kind, r.work_key, coalesce(source.media_item_id, fallback.id) as item_id
      from public.media_reactions r join people p on p.id = r.user_id
      left join public.media_social_reaction_sources source using (user_id, kind, work_key)
      left join lateral (
        select i.id from items i where i.reaction_key = r.work_key and i.owner_id = r.user_id
        order by i.id limit 1
      ) fallback on source.media_item_id is null
      where r.state = 'active'
        and exists (select 1 from items i where i.id = coalesce(source.media_item_id, fallback.id))
    )
    select jsonb_build_object(
      'schemaVersion', 1, 'year', 2026, 'generatedAt', statement_timestamp(),
      'members', coalesce((select jsonb_agg(to_jsonb(p) order by p.name, p.id) from people p), '[]'::jsonb),
      'libraries', coalesce((select jsonb_agg(to_jsonb(l) order by l.name, l.id) from libraries l), '[]'::jsonb),
      'shelves', coalesce((select jsonb_agg(to_jsonb(s) order by s.name, s.id) from shelves s), '[]'::jsonb),
      'sources', coalesce((select jsonb_agg(to_jsonb(w) order by w.shelf_id, w.classification, w.history_year)
        from public.wrapped_shelf_sources w join shelves s on s.id = w.shelf_id where w.classification <> 'private'), '[]'::jsonb),
      'memberships', coalesce((select jsonb_agg(to_jsonb(m) order by m.shelf_id, m.media_item_id) from memberships m), '[]'::jsonb),
      'matches', coalesce((select jsonb_agg(jsonb_build_array(m.a, m.b, m.rank) order by m.rank desc, m.a, m.b)
        from matches m where m.rank > 0), '[]'::jsonb),
      'reactions', coalesce((select jsonb_agg(to_jsonb(r) order by r.user_id, r.kind, r.item_id) from reactions r), '[]'::jsonb),
      'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', i.id, 'owner_id', i.owner_id, 'collection_id', (i.item).collection_id, 'personal', i.personal,
        'watchlist_candidate', exists (
          select 1 from public.media_interest mi join people voter on voter.id = mi.user_id where mi.media_item_id = i.id
        ), 'library_id', (i.item).library_id, 'title', (i.item).title,
        'type', i.type, 'year', (i.item).year, 'poster_url', (i.item).poster_url, 'format', (i.item).format,
        'platforms', (i.item).platforms, 'genres', (i.item).genres, 'creator', (i.item).creator,
        'director', (i.item).director, 'owned', (i.item).owned, 'logged_on', (i.item).logged_on,
        'runtime', (i.item).runtime, 'star_rating', (i.item).star_rating, 'providers', i.providers,
        'updated_at', (i.item).updated_at, 'created_at', (i.item).created_at
      ) order by i.id) from items i), '[]'::jsonb)
    )
  );
end;
$$;

revoke all on function public.wrapped_shelf_candidates(uuid), public.get_wrapped_configuration(uuid),
  public.save_wrapped_shelf_sources(uuid,uuid,jsonb), public.load_wrapped_2026(uuid,boolean)
  from public, anon, authenticated;
grant execute on function public.get_wrapped_configuration(uuid),
  public.save_wrapped_shelf_sources(uuid,uuid,jsonb), public.load_wrapped_2026(uuid,boolean) to authenticated;
