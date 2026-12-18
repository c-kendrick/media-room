-- Run on a disposable Supabase database after applying the migrations.
\set ON_ERROR_STOP on
begin;

insert into auth.users(id, email, raw_user_meta_data) values
  ('ab000000-0000-4000-8000-000000000001', 'log-owner@example.invalid', '{"username":"log-owner","display_name":"Log Owner"}'),
  ('ab000000-0000-4000-8000-000000000002', 'log-peer@example.invalid', '{"username":"log-peer","display_name":"Log Peer"}');
update public.profiles set approved_at = now() where username in ('log-owner', 'log-peer');
update public.profiles set role = 'admin' where username = 'log-owner';
insert into public.collections(owner_id, title, slug)
select id, display_name, username from public.profiles where username in ('log-owner', 'log-peer');
insert into public.libraries(id, collection_id, name, type, item_term_singular, item_term_plural, creator_term)
select 'ab000000-0000-4000-8000-000000000003', id, 'Another Film Library', 'screen', 'Title', 'Titles', 'Director'
from public.collections where slug = 'log-owner';

insert into public.shelves(id, collection_id, library_id, name, section)
select v.id::uuid, l.collection_id, l.id, v.name, l.type::text::public.media_section
from public.libraries l join public.collections c on c.id = l.collection_id
join (values
  ('ab000000-0000-4000-8000-000000000011', 'Origin shelf', 'log-owner', 'Another Film Library'),
  ('ab000000-0000-4000-8000-000000000012', 'Ordinary film shelf', 'log-owner', 'Another Film Library'),
  ('ab000000-0000-4000-8000-000000000013', 'Unrelated shelf', 'log-owner', 'Film & TV'),
  ('ab000000-0000-4000-8000-000000000014', 'Peer film shelf', 'log-peer', 'Film & TV'),
  ('ab000000-0000-4000-8000-000000000015', 'Books read', 'log-owner', 'Books'),
  ('ab000000-0000-4000-8000-000000000016', 'Games played', 'log-owner', 'Video Games'),
  ('ab000000-0000-4000-8000-000000000017', 'Fixture rejected insert', 'log-owner', 'Another Film Library')
) v(id, name, slug, library_name) on v.slug = c.slug and v.library_name = l.name;

insert into public.media_items(id, collection_id, library_id, type, title, notes, logged_on)
select 'ab000000-0000-4000-8000-000000000004', l.collection_id, l.id, 'film', 'Fixture Film', 'Original note', '2020-01-01'
from public.libraries l join public.collections c on c.id = l.collection_id
where c.slug = 'log-owner' and l.is_protected and l.type = 'screen';

-- Force a valid destination to fail at the membership insert after Date Logged
-- has been written. The whole log operation must roll back.
alter table public.shelf_media_items add constraint reject_fixture_destination
  check (shelf_id <> 'ab000000-0000-4000-8000-000000000017'::uuid);

insert into public.clubs(id, name, owner_id)
values ('ab000000-0000-4000-8000-000000000020', 'Archive club', 'ab000000-0000-4000-8000-000000000001');
insert into public.club_memberships(club_id, user_id)
select 'ab000000-0000-4000-8000-000000000020', id from public.profiles where username in ('log-owner', 'log-peer');

create or replace function public.media_activity_starts_at()
returns timestamptz language sql immutable set search_path = '' as $$ select 'infinity'::timestamptz $$;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'ab000000-0000-4000-8000-000000000001', true);
select public.set_feature_release('media_activity', 'published');
select public.set_feature_release('wrapped_archive', 'published');

do $$
declare
  film constant uuid := 'ab000000-0000-4000-8000-000000000004';
  club constant uuid := 'ab000000-0000-4000-8000-000000000020';
begin
  if (public.get_media_activity_availability(true)->>'recording_active')::boolean then
    raise exception 'Admin preview enabled recording before the boundary';
  end if;
  if public.has_accessible_wrapped_archive(club) then
    raise exception 'An empty archive was available';
  end if;
  begin
    perform public.log_media_item(film, 'watched', null, gen_random_uuid(), device_preview => true);
    raise exception 'Preview accepted a log before the boundary';
  exception when check_violation then null; end;
end $$;
reset role;

create or replace function public.media_activity_starts_at()
returns timestamptz language sql immutable set search_path = '' as $$ select '-infinity'::timestamptz $$;

insert into wrapped_history.cutover(year, boundary_at, baseline_at, baseline_xid)
values (2025, '-infinity', statement_timestamp(), pg_current_snapshot());
insert into wrapped_history.edition_payloads(year, club_id, audience_id, revision, payload)
values
  (2025, 'ab000000-0000-4000-8000-000000000020', '00000000-0000-0000-0000-000000000000', 1,
    '{"clubName":"Available edition","members":[],"libraries":[],"items":[],"shelves":[]}'),
  (2026, 'ab000000-0000-4000-8000-000000000020', '00000000-0000-0000-0000-000000000000', 1,
    '{"clubName":"Restricted edition","members":[{"id":"ab000000-0000-4000-8000-000000000099"}],"libraries":[],"items":[],"shelves":[]}');

set local role authenticated;
do $$
declare
  film constant uuid := 'ab000000-0000-4000-8000-000000000004';
  other_library constant uuid := 'ab000000-0000-4000-8000-000000000003';
  origin constant uuid := 'ab000000-0000-4000-8000-000000000011';
  destination constant uuid := 'ab000000-0000-4000-8000-000000000012';
  unrelated constant uuid := 'ab000000-0000-4000-8000-000000000013';
  peer_shelf constant uuid := 'ab000000-0000-4000-8000-000000000014';
  book_shelf constant uuid := 'ab000000-0000-4000-8000-000000000015';
  game_shelf constant uuid := 'ab000000-0000-4000-8000-000000000016';
  rejected_shelf constant uuid := 'ab000000-0000-4000-8000-000000000017';
  club constant uuid := 'ab000000-0000-4000-8000-000000000020';
  operation uuid := gen_random_uuid();
  home_library uuid;
  payload jsonb;
begin
  if not public.has_accessible_wrapped_archive(club)
    or public.list_wrapped_archive(club) is distinct from '[{"year":2025,"clubName":"Available edition"}]'::jsonb then
    raise exception 'The archive did not filter restricted editions';
  end if;
  if not (public.get_media_activity_availability()->>'recording_active')::boolean then
    raise exception 'Recording failed to activate after the cutoff';
  end if;
  select library_id into home_library from public.media_items where id = film;
  perform public.append_media_shelf_memberships(film, array[origin, unrelated]);

  begin
    perform public.save_media_activity_destination('screen', peer_shelf);
    raise exception 'Saved another owner''s shelf';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.save_media_activity_destination('screen', book_shelf);
    raise exception 'Saved an incompatible shelf';
  exception when invalid_parameter_value then null; end;
  perform public.save_media_activity_destination('screen', destination);
  perform public.save_media_activity_destination('book', book_shelf);
  payload := public.save_media_activity_destination('game', game_shelf);
  if payload->'defaults' is distinct from jsonb_build_object('screen', destination, 'book', book_shelf, 'game', game_shelf)
    or public.get_media_activity(film)->'destination'->>'id' is distinct from destination::text
    or exists (select 1 from public.shelf_media_items where media_item_id = film and shelf_id = destination) then
    raise exception 'Preference selection failed or applied retroactively: %', payload;
  end if;

  begin
    perform public.log_media_item(film, 'watched', '2022-08-09', operation, origin, rejected_shelf);
    raise exception 'Destination insert should have failed';
  exception when check_violation then null; end;
  if not exists (select 1 from public.shelf_media_items where media_item_id = film and shelf_id = origin)
    or (select logged_on from public.media_items where id = film) is distinct from '2020-01-01'::date
    or public.get_media_activity(film)->'events' is distinct from '[]'::jsonb then
    raise exception 'Destination failure changed the source membership, date, or history';
  end if;

  payload := public.log_media_item(film, 'watched', '2022-08-09', operation, origin, destination);
  if payload->>'logged_on' is distinct from '2022-08-09'
    or payload->>'destination_library_id' is distinct from other_library::text
    or not (payload->'affected_library_ids' @> jsonb_build_array(home_library, other_library))
    or (select array_agg(shelf_id order by shelf_id) from public.shelf_media_items where media_item_id = film)
      is distinct from array[destination, unrelated] then
    raise exception 'Cross-library placement did not preserve the item and unrelated membership: %', payload;
  end if;
  if not exists (select 1 from public.media_items where id = film and library_id = home_library and notes = 'Original note') then
    raise exception 'Cross-library logging changed the original identity or notes';
  end if;
  perform public.log_media_item(film, 'watched', '2022-08-09', operation, origin, destination);
  begin
    perform public.log_media_item(film, 'watched', null, operation, origin, destination);
    raise exception 'Accepted a nullable date as a retry of a dated event';
  exception when invalid_parameter_value then null; end;

  operation := gen_random_uuid();
  perform public.log_media_item(film, 'rewatched', null, operation, destination, destination);
  payload := public.log_media_item(film, 'rewatched', null, operation, destination, destination);
  if jsonb_array_length(payload->'events') <> 2
    or payload->>'logged_on' is distinct from '2022-08-09'
    or not exists (select 1 from public.shelf_media_items where media_item_id = film and shelf_id = destination) then
    raise exception 'Undated retry changed the existing date, destination membership, or event count';
  end if;

  begin
    perform public.log_media_item(film, 'rewatched', null, gen_random_uuid(), peer_shelf, destination);
    raise exception 'Accepted an origin from another collection';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.log_media_item(film, 'rewatched', (statement_timestamp() at time zone 'Australia/Sydney')::date + 1,
      gen_random_uuid());
    raise exception 'Accepted an occurrence after today in Sydney';
  exception when invalid_parameter_value then null; end;
  update public.shelves set deleted_at = now() where id = destination;
  if public.get_media_activity(film)->'destination' is distinct from 'null'::jsonb
    or public.get_media_activity_destinations()->'defaults'->'screen' is distinct from 'null'::jsonb then
    raise exception 'Returned a deleted shelf as an available preference';
  end if;
  begin
    perform public.log_media_item(film, 'rewatched', '2024-04-03', gen_random_uuid(), unrelated, destination);
    raise exception 'Accepted a deleted destination';
  exception when invalid_parameter_value then null; end;
  if not exists (select 1 from public.shelf_media_items where media_item_id = film and shelf_id = unrelated) then
    raise exception 'An unavailable destination removed the origin';
  end if;
  perform public.save_media_activity_destination('screen', null);
end $$;

select set_config('request.jwt.claim.sub', 'ab000000-0000-4000-8000-000000000002', true);
do $$
begin
  if public.get_media_activity_destinations()->'defaults' is distinct from '{"screen":null,"book":null,"game":null}'::jsonb then
    raise exception 'Preference leaked to another account';
  end if;
  begin
    perform public.log_media_item('ab000000-0000-4000-8000-000000000004', 'watched', null, gen_random_uuid());
    raise exception 'Another account could log against this item';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

delete from wrapped_history.edition_payloads
where year = 2025 and club_id = 'ab000000-0000-4000-8000-000000000020';
set local role authenticated;
do $$
declare club constant uuid := 'ab000000-0000-4000-8000-000000000020';
begin
  if public.has_accessible_wrapped_archive(club) or public.list_wrapped_archive(club) <> '[]'::jsonb then
    raise exception 'A club with only restricted editions advertised an archive';
  end if;
end $$;
reset role;

do $$
declare log_total integer; dated_total integer;
begin
  select count(*), count(occurred_on) into log_total, dated_total from public.media_activity_events
  where actor_id = 'ab000000-0000-4000-8000-000000000001' and request_id is not null
    and extract(year from recorded_at at time zone 'Australia/Sydney') =
      extract(year from statement_timestamp() at time zone 'Australia/Sydney');
  if log_total <> 2 or dated_total <> 1 then
    raise exception 'Recording-year counts or occurrence counts were wrong: %, %', log_total, dated_total;
  end if;
end $$;

-- Verify the persisted positions through the same saved-order and logging RPCs
-- used by the web client. Dated and manual shelves can contain the same item.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'ab000000-0000-4000-8000-000000000001', true);
do $$
declare
  film constant uuid := 'ab000000-0000-4000-8000-000000000004';
  older constant uuid := 'ab000000-0000-4000-8000-000000000005';
  newer constant uuid := 'ab000000-0000-4000-8000-000000000006';
  first_log constant uuid := 'ab000000-0000-4000-8000-000000000007';
  same_day_log constant uuid := 'ab000000-0000-4000-8000-000000000008';
  earliest_shelf constant uuid := 'ab000000-0000-4000-8000-000000000011';
  recent_shelf constant uuid := 'ab000000-0000-4000-8000-000000000012';
  manual_shelf constant uuid := 'ab000000-0000-4000-8000-000000000013';
  today constant date := (statement_timestamp() at time zone 'Australia/Sydney')::date;
  watchlist uuid;
  preferred_shelf uuid;
  shelf_id_to_check uuid;
  snapshot jsonb;
begin
  update public.shelves set is_dated = true, deleted_at = null
  where id in (earliest_shelf, recent_shelf, manual_shelf);
  perform public.save_dated_shelf_order(earliest_shelf, array[]::uuid[], 'earliest');
  delete from public.shelf_media_items where shelf_id = recent_shelf and media_item_id = film;
  insert into public.media_items(id, collection_id, library_id, type, title, logged_on)
  select v.id, m.collection_id, m.library_id, m.type, v.title, v.logged_on
  from public.media_items m
  cross join (values (older, 'Earlier fixture', today - 20), (newer, 'Later fixture', today - 5),
    (first_log, 'Title from Watchlist', null::date), (same_day_log, 'Third log on the same date', null::date))
    v(id, title, logged_on)
  where m.id = film;

  perform public.append_media_shelf_memberships(older, array[earliest_shelf, recent_shelf, manual_shelf]);
  perform public.append_media_shelf_memberships(newer, array[earliest_shelf, recent_shelf, manual_shelf]);
  perform public.save_dated_shelf_order(manual_shelf, array[newer, film, older], 'manual');

  select s.id into strict watchlist from public.shelves s
  join public.media_items m on m.library_id = s.library_id and m.id = film
  where s.is_required and s.name = 'Watchlist';
  perform public.append_media_shelf_memberships(first_log, array[watchlist]);
  perform public.append_media_shelf_memberships(film, array[watchlist]);
  -- Reproduce the reported state: newest-first positions left over from an
  -- arrangement, but no saved chronological direction on the dated shelf.
  perform public.save_dated_shelf_order(recent_shelf, array[newer, older], 'manual');
  perform public.save_media_activity_destination('screen', recent_shelf);
  preferred_shelf := (public.get_media_activity(first_log)->'destination'->>'id')::uuid;
  if preferred_shelf is distinct from recent_shelf then
    raise exception 'The Watchlist title did not use the designated shelf';
  end if;
  perform public.log_media_item(first_log, 'watched', today, gen_random_uuid(), watchlist, preferred_shelf);
  if (select array_agg(media_item_id order by position) from public.shelf_media_items where shelf_id = recent_shelf)
    is distinct from array[newer, older, first_log]
    or exists (select 1 from public.shelf_media_items where shelf_id = watchlist and media_item_id = first_log) then
    raise exception 'Log Item did not move the Watchlist title using the manual shelf order';
  end if;

  -- Arrange Shelf saves both the repaired positions and the selected mode.
  perform public.save_dated_shelf_order(recent_shelf, array[first_log, newer, older], 'recent');
  preferred_shelf := (public.get_media_activity(film)->'destination'->>'id')::uuid;
  perform public.log_media_item(film, 'watched', today, gen_random_uuid(), watchlist, preferred_shelf);
  if (select array_agg(media_item_id order by position) from public.shelf_media_items where shelf_id = recent_shelf)
    is distinct from array[first_log, film, newer, older]
    or exists (select 1 from public.shelf_media_items where shelf_id = watchlist and media_item_id = film) then
    raise exception 'Today''s second log did not follow the saved date order and stable tie positions';
  end if;

  -- Arrange the two titles within today's group, retaining Most recent first.
  perform public.save_dated_shelf_order(recent_shelf, array[film, first_log, newer, older], 'recent');
  perform public.append_media_shelf_memberships(same_day_log, array[watchlist]);
  preferred_shelf := (public.get_media_activity(same_day_log)->'destination'->>'id')::uuid;
  perform public.log_media_item(same_day_log, 'watched', today, gen_random_uuid(), watchlist, preferred_shelf);
  select public.load_collection_library(s.collection_id, s.library_id) into snapshot
  from public.shelves s where s.id = recent_shelf;
  if (select shelf->>'date_order' from jsonb_array_elements(snapshot->'shelves') shelf
    where shelf->>'id' = recent_shelf::text) is distinct from 'recent'
    or (select array_agg((membership->>'media_item_id')::uuid order by (membership->>'position')::numeric)
      from jsonb_array_elements(snapshot->'memberships') membership
      where membership->>'shelf_id' = recent_shelf::text) is distinct from array[film, first_log, same_day_log, newer, older]
    or exists (select 1 from public.shelf_media_items where shelf_id = watchlist and media_item_id = same_day_log) then
    raise exception 'A third same-day log failed to preserve the saved tie order on a fresh library read';
  end if;

  perform public.log_media_item(film, 'rewatched', today - 10, gen_random_uuid(), null, earliest_shelf);
  if (select array_agg(media_item_id order by position) from public.shelf_media_items where shelf_id = earliest_shelf)
    is distinct from array[older, film, newer]
    or (select array_agg(media_item_id order by position) from public.shelf_media_items where shelf_id = recent_shelf)
    is distinct from array[first_log, same_day_log, newer, film, older] then
    raise exception 'Backdating did not insert and reposition the item on both chronological shelves';
  end if;

  perform public.log_media_item(film, 'rewatched', today - 1, gen_random_uuid(), earliest_shelf, earliest_shelf);
  if (select array_agg(media_item_id order by position) from public.shelf_media_items where shelf_id = earliest_shelf)
    is distinct from array[older, newer, film]
    or (select array_agg(media_item_id order by position) from public.shelf_media_items where shelf_id = recent_shelf)
    is distinct from array[first_log, same_day_log, film, newer, older] then
    raise exception 'Re-logging an existing destination membership did not update both chronological positions';
  end if;

  if (select array_agg(media_item_id order by position) from public.shelf_media_items where shelf_id = manual_shelf)
    is distinct from array[newer, film, older] then
    raise exception 'Changing Date Logged reordered a manual shelf';
  end if;
  foreach shelf_id_to_check in array array[earliest_shelf, recent_shelf] loop
    select public.load_collection_library(s.collection_id, s.library_id) into snapshot
    from public.shelves s where s.id = shelf_id_to_check;
    if (select shelf->>'date_order' from jsonb_array_elements(snapshot->'shelves') shelf
      where shelf->>'id' = shelf_id_to_check::text)
      is distinct from (case when shelf_id_to_check = earliest_shelf then 'earliest' else 'recent' end)
      or (select item->>'logged_on' from jsonb_array_elements(snapshot->'media') item where item->>'id' = film::text)
      is distinct from (today - 1)::text then
      raise exception 'Fresh library snapshot lost the saved direction or updated Date Logged';
    end if;
  end loop;
end $$;
reset role;

rollback;
