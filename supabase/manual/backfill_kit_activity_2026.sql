-- Run manually only after reviewing preview_kit_activity_2026.sql.
begin;
set local lock_timeout = '5s';
-- Serialize with live log inserts while checking equivalents and inserting.
lock table public.media_activity_events in share row exclusive mode;

with bounds as (
  -- The preceding 30 Sydney calendar days plus the 18 December review day.
  select date '2026-12-18' - 30 as start_day, date '2026-12-19' as end_day
), kit_collection as (
  -- Use the same Kit collection anchor as the reviewed 2026 shelf mappings.
  select c.id, c.owner_id
  from public.collections c
  join public.shelves anchor on anchor.collection_id = c.id
    and anchor.id = 'c62f4641-774c-43e1-9cf2-4076f750d2a4'
  where c.slug = 'kits-collection' and public.profile_is_active(c.owner_id)
), evidence as (
  select k.owner_id as actor_id, m as item, m.id as media_item_id, m.logged_on as occurred_on,
    public.media_reaction_work_key(m.type::text, m.title, m.year) as work_key,
    public.media_social_provider_ids(m.type::text, m.external_ids) as providers,
    s.id as shelf_id, s.name as shelf_name, shelf_library.name as library_name,
    w.classification, w.history_year,
    case
      when m.type in ('film', 'television') and w.classification in ('watched', 'watched_history', 'previous') then 'watched'
      when m.type = 'book' and w.classification = 'read' then 'reading_finished'
      when m.type = 'game' and w.classification = 'played' then 'played'
    end as activity_type
  from kit_collection k
  join public.media_items m on m.collection_id = k.id and m.deleted_at is null
  join public.libraries home_library on home_library.id = m.library_id
    and home_library.collection_id = k.id and home_library.deleted_at is null
  join public.shelf_media_items sm on sm.media_item_id = m.id
  join public.shelves s on s.id = sm.shelf_id and s.collection_id = k.id
    and s.deleted_at is null and s.is_dated
  join public.libraries shelf_library on shelf_library.id = s.library_id
    and shelf_library.collection_id = k.id and shelf_library.deleted_at is null
    and shelf_library.type = home_library.type and shelf_library.type::text = s.section::text
    and shelf_library.type::text = case when m.type in ('film', 'television') then 'screen' else m.type::text end
  join public.wrapped_shelf_sources w on w.shelf_id = s.id
    and w.history_year in (0, extract(year from m.logged_on)::integer)
  cross join bounds
  where m.logged_on >= bounds.start_day and m.logged_on < bounds.end_day
    and not exists (
      select 1 from public.wrapped_shelf_sources excluded
      where excluded.shelf_id = s.id and excluded.classification = 'private'
    )
), by_item as materialized (
  -- Resolve overlapping eligible memberships before comparing work copies.
  select distinct on (media_item_id) *
  from evidence
  where activity_type is not null
  order by media_item_id, history_year desc, shelf_id, classification
), proposed as (
  select candidate.*,
    md5(concat_ws(':', 'kit-dated-shelf-backfill-2026', candidate.actor_id,
      candidate.media_item_id, candidate.activity_type, candidate.occurred_on))::uuid as request_id
  from by_item candidate
  where not exists (
    select 1 from by_item other
    where other.media_item_id < candidate.media_item_id
      and other.occurred_on = candidate.occurred_on and other.activity_type = candidate.activity_type
      and public.media_social_match_rank(candidate.item, other.item) > 0
  ) and not exists (
    select 1 from public.media_activity_events e
    left join public.media_items existing on existing.id = e.media_item_id
    where e.actor_id = candidate.actor_id and e.collection_id = (candidate.item).collection_id
      and e.occurred_on = candidate.occurred_on
      and e.activity_type = any(case candidate.activity_type
        when 'watched' then array['watched', 'rewatched']
        when 'reading_finished' then array['reading_finished', 'reread']
        when 'played' then array['played', 'completed', 'replayed']
      end)
      and (e.media_item_id = candidate.media_item_id
        or (existing.id is not null and public.media_social_match_rank(candidate.item, existing) > 0)
        or (existing.id is null and e.media_type = (candidate.item).type::text
          and e.work_key = candidate.work_key and not exists (
            select 1 from jsonb_each_text(candidate.providers) provider
            join jsonb_each_text(coalesce(e.work_snapshot->'providers', '{}'::jsonb)) previous using (key)
            where provider.value <> previous.value
          ))
      )
  )
)
insert into public.media_activity_events (
  actor_id, collection_id, media_item_id, shelf_id, library_id, activity_type,
  media_type, work_key, work_snapshot, new_value, occurred_on, recorded_at, request_id
)
select actor_id, (item).collection_id, media_item_id, shelf_id, (item).library_id, activity_type,
  (item).type::text, work_key,
  jsonb_strip_nulls(jsonb_build_object('title', (item).title, 'year', (item).year,
    'runtime', (item).runtime, 'genres', (item).genres, 'creator', (item).creator,
    'director', (item).director, 'providers', providers)),
  jsonb_build_object('source', 'kit_dated_shelf_backfill_2026', 'exclude_from_wrapped', true),
  occurred_on, statement_timestamp(), request_id
from proposed
on conflict (actor_id, request_id) do nothing
returning id, occurred_on, recorded_at, activity_type, work_snapshot->>'title' as title;

commit;
