alter table public.wrapped_shelf_sources
  drop constraint wrapped_shelf_sources_classification_check,
  add constraint wrapped_shelf_sources_classification_check check (classification in (
    'watched', 'previous', 'read', 'played', 'favourites', 'ownership', 'queue', 'current', 'private',
    'recommendations', 'ownership_switch', 'ownership_switch_2', 'ownership_ps5', 'ownership_pc',
    'watchlist', 'watched_history'
  ));

create or replace function public.save_wrapped_shelf_sources(target_club_id uuid, target_shelf_id uuid, classifications jsonb)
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
    where (classification in ('watched', 'previous', 'watchlist', 'watched_history') and shelf_kind <> 'screen')
       or (classification = 'read' and shelf_kind <> 'book')
       or (classification in ('played', 'ownership_switch', 'ownership_switch_2', 'ownership_ps5', 'ownership_pc') and shelf_kind <> 'game')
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

-- Resolve the audited shelf names once, under the same collection anchors as
-- the founding migration. Reject ambiguous matches and retain the resulting UUIDs.
with seed(anchor_id, library_name, library_type, shelf_name, expected_id, classifications) as (
  values
    ('c62f4641-774c-43e1-9cf2-4076f750d2a4', 'Film & TV', 'screen', 'Top 7 of All Time', 'aada75e4-38e0-4f9f-b960-758a4fc056e1', array['favourites']),
    ('c62f4641-774c-43e1-9cf2-4076f750d2a4', 'Film & TV', 'screen', 'Top Shelf', '4f4b68a6-14bd-423e-95c4-461d360572da', array['favourites']),
    ('c62f4641-774c-43e1-9cf2-4076f750d2a4', 'Video Games', 'game', 'Playing Now', null, array['current']),
    ('c62f4641-774c-43e1-9cf2-4076f750d2a4', 'Nintendo DSi', 'game', 'Playing Now', null, array['current']),
    ('c62f4641-774c-43e1-9cf2-4076f750d2a4', 'Video Games', 'game', 'Backlog', null, array['queue']),
    ('c62f4641-774c-43e1-9cf2-4076f750d2a4', null, 'game', 'R4: Top Shelf', null, array['favourites']),
    ('c62f4641-774c-43e1-9cf2-4076f750d2a4', null, null, 'Ben''s Recommendations', null, array['recommendations']),
    ('c62f4641-774c-43e1-9cf2-4076f750d2a4', null, null, 'Eddie''s Recommendations', null, array['recommendations']),
    ('682c24ee-c13c-4a68-8084-b5a3187bb66c', 'PC Multiplayer Madness', 'game', 'Owned games', null, array['ownership', 'ownership_pc']),
    ('682c24ee-c13c-4a68-8084-b5a3187bb66c', null, 'game', 'The Bestest Gamesest I Ownest', null, array['favourites', 'ownership']),
    ('682c24ee-c13c-4a68-8084-b5a3187bb66c', 'Film & TV', 'screen', 'Owned', null, array['ownership']),
    ('682c24ee-c13c-4a68-8084-b5a3187bb66c', 'Books', 'book', 'Reading List', null, array['queue'])
), candidates as (
  select s.id, seed.classifications,
    count(*) over (partition by seed.anchor_id, seed.library_name, seed.shelf_name) as matches
  from seed
  join public.shelves anchor on anchor.id = seed.anchor_id::uuid
  join public.shelves s on s.collection_id = anchor.collection_id
    and s.name = seed.shelf_name and s.deleted_at is null
    and (seed.expected_id is null or s.id = seed.expected_id::uuid)
  join public.libraries l on l.id = s.library_id and l.collection_id = s.collection_id
    and (seed.library_name is null or l.name = seed.library_name)
    and (seed.library_type is null or l.type::text = seed.library_type)
    and l.deleted_at is null
)
insert into public.wrapped_shelf_sources(shelf_id, classification)
select candidate.id, meaning.classification
from candidates candidate
cross join lateral unnest(candidate.classifications) as meaning(classification)
where candidate.matches = 1 and not exists (
  select 1 from public.wrapped_shelf_sources existing where existing.shelf_id = candidate.id
)
on conflict do nothing;

-- Upgrade the original, unchanged ownership mappings with their declared
-- platform. An administrator's replacement or additional classifications win.
insert into public.wrapped_shelf_sources(shelf_id, classification)
select shelf.id, seed.classification
from (values
  ('Every game I own on the Nintendo Switch', 'ownership_switch'),
  ('Every Switch 2 game I own', 'ownership_switch_2'),
  ('PS5 Games I own', 'ownership_ps5')
) seed(shelf_name, classification)
join public.shelves shelf on shelf.name = seed.shelf_name and shelf.deleted_at is null
  and shelf.id in ('25990cf6-0203-4cbc-a988-8ef6a5683b29', 'f569e087-8871-44b9-8613-2b702fa75738', '8baac4a1-6540-4dcf-b337-4adb6295d0d5')
join public.shelves anchor on anchor.id = '682c24ee-c13c-4a68-8084-b5a3187bb66c' and anchor.collection_id = shelf.collection_id
join public.libraries library on library.id = shelf.library_id and library.collection_id = shelf.collection_id
  and library.type::text = 'game' and library.deleted_at is null
where exists (
  select 1 from public.wrapped_shelf_sources source where source.shelf_id = shelf.id and source.classification = 'ownership'
) and not exists (
  select 1 from public.wrapped_shelf_sources source where source.shelf_id = shelf.id and source.classification <> 'ownership'
)
on conflict do nothing;
