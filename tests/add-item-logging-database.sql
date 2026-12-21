-- Run on a disposable Supabase database after applying the migrations.
\set ON_ERROR_STOP on
begin;

insert into auth.users(id, email, raw_user_meta_data) values
  ('ad000000-0000-4000-8000-000000000001', 'add-owner@example.invalid', '{"username":"add-owner","display_name":"Add Owner"}'),
  ('ad000000-0000-4000-8000-000000000002', 'add-peer@example.invalid', '{"username":"add-peer","display_name":"Add Peer"}');
update public.profiles set approved_at = now() where username in ('add-owner', 'add-peer');
update public.profiles set role = 'admin' where username = 'add-owner';
insert into public.collections(owner_id, title, slug)
select id, display_name, username from public.profiles where username in ('add-owner', 'add-peer');

insert into public.clubs(id, name, owner_id)
values ('ad000000-0000-4000-8000-000000000003', 'Add fixture club', 'ad000000-0000-4000-8000-000000000001');
insert into public.club_memberships(club_id, user_id)
select 'ad000000-0000-4000-8000-000000000003', id from public.profiles where username in ('add-owner', 'add-peer');

insert into public.shelves(id, collection_id, library_id, name, section, is_dated, date_order)
select v.id, l.collection_id, l.id, v.name, l.type::text::public.media_section, v.dated, v.date_order
from public.libraries l join public.collections c on c.id = l.collection_id
join (values
  ('ad000000-0000-4000-8000-000000000011'::uuid, 'screen', 'Film logs', true, 'recent'),
  ('ad000000-0000-4000-8000-000000000012'::uuid, 'book', 'Reading logs', false, 'manual'),
  ('ad000000-0000-4000-8000-000000000013'::uuid, 'game', 'Game logs', false, 'manual'),
  ('ad000000-0000-4000-8000-000000000014'::uuid, 'screen', 'Ordinary films', false, 'manual'),
  ('ad000000-0000-4000-8000-000000000015'::uuid, 'screen', 'Failing placement', false, 'manual')
) v(id, category, name, dated, date_order) on v.category = l.type::text
where c.slug = 'add-owner' and l.is_protected;

insert into public.shelf_collaborations(shelf_id, collaborator_id, invited_by)
values ('ad000000-0000-4000-8000-000000000011', 'ad000000-0000-4000-8000-000000000002', 'ad000000-0000-4000-8000-000000000001');

alter table public.shelf_media_items add constraint reject_add_item_fixture_destination
  check (shelf_id <> 'ad000000-0000-4000-8000-000000000015'::uuid);
alter table public.media_activity_events add constraint reject_add_item_fixture_activity
  check (media_item_id <> 'ad000000-0000-4000-8000-000000000024'::uuid or request_id is null);

create function pg_temp.add_payload(category public.library_type, item_id uuid, kind text, title text, occurrence date)
returns jsonb language sql as $$
  select jsonb_build_object('id', item_id, 'collection_id', l.collection_id, 'library_id', l.id,
    'type', kind, 'title', title, 'logged_on', occurrence)
  from public.libraries l join public.collections c on c.id = l.collection_id
  where c.slug = 'add-owner' and l.type = category and l.is_protected;
$$;

-- Test both sides of the existing recording gate without depending on the test date.
create or replace function public.media_activity_starts_at()
returns timestamptz language sql immutable set search_path = '' as $$ select 'infinity'::timestamptz $$;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'ad000000-0000-4000-8000-000000000001', true);
select public.set_feature_release('media_activity', 'published');
select public.set_feature_release('club_activity', 'published');
select public.save_media_activity_destination('screen', 'ad000000-0000-4000-8000-000000000011');
select public.save_media_activity_destination('book', 'ad000000-0000-4000-8000-000000000012');
select public.save_media_activity_destination('game', 'ad000000-0000-4000-8000-000000000013');

do $$
declare
  item_id constant uuid := 'ad000000-0000-4000-8000-000000000020';
  shelf constant uuid := 'ad000000-0000-4000-8000-000000000011';
  result jsonb;
begin
  result := public.add_media_on_shelves(pg_temp.add_payload('screen', item_id, 'film', 'Before recording', null),
    array[shelf], false, true);
  if result ? 'activity_logged' or jsonb_array_length(result->'memberships') <> 1 then
    raise exception 'Add Item must still place items before activity recording starts';
  end if;
end $$;

reset role;
create or replace function public.media_activity_starts_at()
returns timestamptz language sql immutable set search_path = '' as $$ select '-infinity'::timestamptz $$;

set local role authenticated;
do $$
declare
  book constant uuid := 'ad000000-0000-4000-8000-000000000024';
  shelf constant uuid := 'ad000000-0000-4000-8000-000000000012';
  rejected_constraint text;
begin
  begin
    insert into media_activity_private.add_item_context values (pg_current_xact_id(), book, shelf);
    raise exception 'An Add Item caller could insert suppression context';
  exception when insufficient_privilege then null; end;

  begin
    perform public.add_media_on_shelves(pg_temp.add_payload('book', book, 'book', 'Fixture book', null),
      array[shelf], false, false);
    raise exception 'Expected activity insertion to fail';
  exception when check_violation then
    get stacked diagnostics rejected_constraint = constraint_name;
    if rejected_constraint is distinct from 'reject_add_item_fixture_activity' then raise; end if;
  end;
end $$;

reset role;
do $$ begin
  if exists (select 1 from media_activity_private.add_item_context)
    or exists (select 1 from public.media_items where id = 'ad000000-0000-4000-8000-000000000024')
    or exists (select 1 from public.shelf_media_items where media_item_id = 'ad000000-0000-4000-8000-000000000024')
    or exists (select 1 from public.media_activity_events where media_item_id = 'ad000000-0000-4000-8000-000000000024')
  then raise exception 'A failed activity write left context, media, membership or activity rows'; end if;
end $$;
alter table public.media_activity_events drop constraint reject_add_item_fixture_activity;

set local role authenticated;
do $$
declare
  film constant uuid := 'ad000000-0000-4000-8000-000000000021';
  second constant uuid := 'ad000000-0000-4000-8000-000000000022';
  third constant uuid := 'ad000000-0000-4000-8000-000000000023';
  book constant uuid := 'ad000000-0000-4000-8000-000000000024';
  game constant uuid := 'ad000000-0000-4000-8000-000000000025';
  ordinary constant uuid := 'ad000000-0000-4000-8000-000000000026';
  screen_shelf constant uuid := 'ad000000-0000-4000-8000-000000000011';
  book_shelf constant uuid := 'ad000000-0000-4000-8000-000000000012';
  game_shelf constant uuid := 'ad000000-0000-4000-8000-000000000013';
  ordinary_shelf constant uuid := 'ad000000-0000-4000-8000-000000000014';
  failing_shelf constant uuid := 'ad000000-0000-4000-8000-000000000015';
  club constant uuid := 'ad000000-0000-4000-8000-000000000003';
  backdate constant date := '2025-12-31';
  sydney_today constant date := (statement_timestamp() at time zone 'Australia/Sydney')::date;
  watchlist uuid := (select id from public.shelves where collection_id =
    (pg_temp.add_payload('screen', film, 'film', '', null)->>'collection_id')::uuid and is_required and section = 'screen');
  film_payload jsonb := pg_temp.add_payload('screen', film, 'film', 'Fixture film', backdate)
    || '{"external_ids":{"tmdb":"314"},"owned":true,"format":"Blu-ray","star_rating":4.5}'::jsonb;
  result jsonb;
begin
  begin
    perform public.add_media_on_shelves(film_payload, array[screen_shelf, failing_shelf], false, false);
    raise exception 'Expected the placement to fail';
  exception when check_violation then null; end;
  if exists (select 1 from public.media_items where id = film) then
    raise exception 'Failed placement left a media item';
  end if;

  result := public.add_media_on_shelves(film_payload, array[ordinary_shelf, screen_shelf, watchlist], false, false);
  if result->>'activity_logged' is distinct from 'true' or jsonb_array_length(result->'memberships') <> 3 then
    raise exception 'The successful retry did not save the consumption or all destinations: %', result;
  end if;
  result := public.add_media_on_shelves(film_payload, array[ordinary_shelf, screen_shelf, watchlist], false, false);
  if result->>'replayed' is distinct from 'true' or jsonb_array_length(result->'memberships') <> 3 then
    raise exception 'Replay must return the committed item and all of its memberships';
  end if;
  if not (public.get_media_activity(film)->'events' @>
    jsonb_build_array(jsonb_build_object('activity_type', 'watched', 'occurred_on', backdate))) then
    raise exception 'Media Activity did not recognise the backdated Add Item event';
  end if;

  perform public.add_media_on_shelves(pg_temp.add_payload('screen', second, 'television', 'Same day', backdate),
    array[screen_shelf], false, false);
  -- Simulate a manual rearrangement within the same chronological date group.
  update public.shelf_media_items set position = 0 where shelf_id = screen_shelf and media_item_id = second;
  perform public.add_media_on_shelves(pg_temp.add_payload('screen', third, 'film', 'Most recent', sydney_today),
    array[screen_shelf], false, false);
  if (select array_agg(media_item_id order by position) from public.shelf_media_items where shelf_id = screen_shelf)
      is distinct from array[third, second, film, 'ad000000-0000-4000-8000-000000000020'::uuid] then
    raise exception 'Chronological placement lost manual same-day order or moved an undated row';
  end if;

  perform public.add_media_on_shelves(pg_temp.add_payload('book', book, 'book', 'Fixture book', sydney_today),
    array[book_shelf], false, false);
  perform public.add_media_on_shelves(pg_temp.add_payload('game', game, 'game', 'Fixture game', null),
    array[game_shelf], false, false);
  perform public.add_media_on_shelves(pg_temp.add_payload('screen', ordinary, 'film', 'Ordinary addition', null),
    array[ordinary_shelf], false, false);

  if not (public.get_club_activity(club) @> jsonb_build_array(
    jsonb_build_object('activity_type', 'watched', 'occurred_on', backdate, 'media', jsonb_build_object('id', film)),
    jsonb_build_object('activity_type', 'reading_finished', 'occurred_on', sydney_today, 'media', jsonb_build_object('id', book)),
    jsonb_build_object('activity_type', 'played', 'occurred_on', null, 'media', jsonb_build_object('id', game))
  )) then raise exception 'Club Activity did not recognise the consumption events'; end if;
  if public.get_club_activity(club) @> jsonb_build_array(
    jsonb_build_object('activity_type', 'media_added', 'media', jsonb_build_object('id', film))
  ) then raise exception 'Club Activity repeated the film log as an addition'; end if;

  result := public.log_media_item(film, 'rewatched', null, gen_random_uuid());
  if not (result->'events' @> '[{"activity_type":"rewatched","occurred_on":null}]') then
    raise exception 'The existing Log Item workflow did not record a separate rewatch: %', result;
  end if;
end $$;

reset role;
-- A direct legacy call in the same transaction must still capture both addition events.
select public.create_media_on_shelves(
  pg_temp.add_payload('screen', 'ad000000-0000-4000-8000-000000000027', 'film', 'Ordinary import', null),
  array['ad000000-0000-4000-8000-000000000011'::uuid], false);
-- Pass a payload from the owner to verify the owner RPC rejects a collaborator.
select set_config('test.add_item_collaborative_payload', pg_temp.add_payload('screen',
  'ad000000-0000-4000-8000-000000000028', 'film', 'Collaborator addition', null)::text, true);
set local role authenticated;
select set_config('request.jwt.claim.sub', 'ad000000-0000-4000-8000-000000000002', true);

do $$
declare
  shelf constant uuid := 'ad000000-0000-4000-8000-000000000011';
  payload jsonb := current_setting('test.add_item_collaborative_payload')::jsonb;
  result jsonb;
begin
  begin
    perform public.add_media_on_shelves(payload, array[shelf], false, true);
    raise exception 'Collaborator accessed the owner Add Item RPC';
  exception when insufficient_privilege then null; end;
  result := public.create_collaborative_shelf_item(shelf, payload);
  if result->>'contributor_id' is distinct from auth.uid()::text
    or jsonb_array_length(result->'memberships') <> 1 then
    raise exception 'The collaborator could not add to the designated shelf as an ordinary contribution';
  end if;
end $$;

reset role;
do $$
declare
  owner_id constant uuid := 'ad000000-0000-4000-8000-000000000001';
  peer_id constant uuid := 'ad000000-0000-4000-8000-000000000002';
  film constant uuid := 'ad000000-0000-4000-8000-000000000021';
  ordinary constant uuid := 'ad000000-0000-4000-8000-000000000026';
  imported constant uuid := 'ad000000-0000-4000-8000-000000000027';
  contribution constant uuid := 'ad000000-0000-4000-8000-000000000028';
  screen_shelf constant uuid := 'ad000000-0000-4000-8000-000000000011';
  ordinary_shelf constant uuid := 'ad000000-0000-4000-8000-000000000014';
begin
  if exists (select 1 from media_activity_private.add_item_context) then
    raise exception 'Add Item left suppression context after returning or replaying';
  end if;
  if exists (
    select 1 from unnest(array['anon', 'authenticated', 'service_role']) actor(role_name)
    where has_schema_privilege(actor.role_name, 'media_activity_private', 'USAGE,CREATE')
      or has_table_privilege(actor.role_name, 'media_activity_private.add_item_context', 'SELECT,INSERT,UPDATE,DELETE')
  ) then raise exception 'An API role has access to suppression context'; end if;

  if (select count(*) from public.media_activity_events where media_item_id = film and activity_type = 'watched') <> 1
    or not exists (select 1 from public.media_activity_events where media_item_id = film and activity_type = 'watched'
      and actor_id = owner_id and shelf_id = screen_shelf and request_id is not null
      and work_snapshot->'providers' = '{"tmdb":"314"}'
      and occurred_on = '2025-12-31')
    or exists (select 1 from public.media_activity_events where media_item_id = film
      and (activity_type = 'media_added' or (activity_type = 'shelf_item_added' and shelf_id = screen_shelf)))
    or not exists (select 1 from public.media_activity_events where media_item_id = film
      and activity_type = 'shelf_item_added' and shelf_id = ordinary_shelf)
    or not exists (select 1 from public.media_activity_events where media_item_id = film and activity_type = 'watchlist_added')
    or not exists (select 1 from public.media_activity_events where media_item_id = film and activity_type = 'rating_added')
    or not exists (select 1 from public.media_activity_events where media_item_id = film and activity_type = 'ownership_added')
  then raise exception 'Wrong attribution, identity or event suppression for the film'; end if;

  if exists (select 1 from public.media_activity_events where actor_id = owner_id
    and media_item_id in ('ad000000-0000-4000-8000-000000000022', 'ad000000-0000-4000-8000-000000000023',
      'ad000000-0000-4000-8000-000000000024', 'ad000000-0000-4000-8000-000000000025')
    and activity_type in ('media_added', 'shelf_item_added'))
  then raise exception 'A designated shelf generated redundant activity'; end if;

  if exists (select 1 from public.media_activity_events where media_item_id in (ordinary, imported, contribution)
      and request_id is not null)
    or (select count(*) from public.media_activity_events where media_item_id in (ordinary, imported, contribution)
      and activity_type in ('media_added', 'shelf_item_added')) <> 6
    or not exists (select 1 from public.media_activity_events where media_item_id = contribution
      and actor_id = peer_id and activity_type = 'media_added')
  then raise exception 'Ordinary Add Item, import or collaboration activity changed'; end if;
end $$;

rollback;
