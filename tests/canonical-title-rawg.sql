\set ON_ERROR_STOP on
begin;

create function pg_temp.game_id(n integer) returns uuid language sql immutable as $$
  select ('cb267000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

create temporary table game_titles as
select
  (public.ensure_provider_canonical_title('game', 'rawg', '72001',
    '{"title":"Fixture Game","year":2002}', 'fixture:original')->>'title_id')::uuid as original,
  (public.ensure_provider_canonical_title('game', 'rawg', '72002',
    '{"title":"Fixture Game Remastered","year":2022,"description":"Shared description"}', 'fixture:remaster')->>'title_id')::uuid as remaster;
grant select on game_titles to authenticated;

do $$
declare
  exact jsonb := media_catalogue.clean_external_ids('game', '{"rawg_game":"72002"}');
begin
  if (select original = remaster from game_titles)
    or (public.ensure_provider_canonical_title('game', 'rawg', '72002',
      '{"title":"New provider spelling"}', 'fixture:retry')->>'created')::boolean
    or exact <> '{"rawg_game":"72002","rawg":"72002"}'
    or media_catalogue.clean_external_ids('game', exact) <> exact
    or media_catalogue.resolve_verified_title_from_external_ids('game', exact)
       is distinct from (select remaster from game_titles)
    or media_catalogue.resolve_verified_title_from_external_ids('game', '{"rawg":"72002"}') is not null
    or media_catalogue.resolve_verified_title_from_external_ids('game', '{"rawg_game":"72002","rawg_id":"72001"}') is not null
    or media_catalogue.resolve_verified_title_from_external_ids('game', '{"steamgriddb":"72002"}') is not null
    or media_catalogue.valid_provider_key('book', 'rawg', '72002')
    or media_catalogue.valid_provider_key('game', 'rawg', '072002')
  then
    raise exception 'RAWG records, conflicting IDs or legacy hints crossed the identity boundary.';
  end if;
end;
$$;

insert into auth.users (id, email, raw_user_meta_data) values
  (pg_temp.game_id(1), 'gameowner@example.invalid', '{"username":"gameowner","display_name":"Game Owner"}'),
  (pg_temp.game_id(2), 'gamepeer@example.invalid', '{"username":"gamepeer","display_name":"Game Peer"}');
update public.profiles set approved_at = statement_timestamp(), public_collection_enabled = true
where id in (pg_temp.game_id(1), pg_temp.game_id(2));
insert into public.collections (owner_id, title, slug)
select id, display_name, username from public.profiles where id in (pg_temp.game_id(1), pg_temp.game_id(2));
insert into public.shelves (id, collection_id, library_id, name, section, is_dated)
select pg_temp.game_id(case when c.owner_id = pg_temp.game_id(1) then 10 else 20 end),
  c.id, l.id, 'Game fixture shelf', 'game', false
from public.collections c join public.libraries l on l.collection_id = c.id and l.type = 'game' and l.is_protected
where c.owner_id in (pg_temp.game_id(1), pg_temp.game_id(2));
update public.home_feature_flags set live = true where id in ('canonical_titles', 'canonical_identity');

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.game_id(1)::text, true);
do $$
declare
  shelf public.shelves := (select s from public.shelves s where s.id = pg_temp.game_id(10));
  draft jsonb := jsonb_build_object('collection_id', shelf.collection_id, 'library_id', shelf.library_id,
    'title', 'Fixture Game Remastered', 'type', 'game', 'version_mode', 'use_defaults',
    'external_ids', '{"rawg_game":"72002"}'::jsonb);
  saved jsonb;
begin
  saved := public.create_media_on_shelves(draft || jsonb_build_object('id', pg_temp.game_id(11),
    'platforms', array['PC'], 'owned', true), array[shelf.id], false);
  if saved->>'canonical_title_id' is distinct from (select remaster::text from game_titles)
    or saved->'external_ids'->>'rawg_game' is distinct from '72002'
  then
    raise exception 'Selected version lost the exact RAWG record.';
  end if;
  perform public.create_media_on_shelves(draft || jsonb_build_object('id', pg_temp.game_id(12),
    'platforms', array['Switch'], 'owned', false), array[shelf.id], false);
  perform public.create_media_on_shelves(draft || jsonb_build_object('id', pg_temp.game_id(13),
    'external_ids', '{"rawg_game":"72001"}'::jsonb), array[shelf.id], false);
  perform public.save_media_item_details(pg_temp.game_id(11), '{"title":"My remaster","description":null}');
  perform public.set_media_star_rating(pg_temp.game_id(11), 4.5, false);
  if not exists (select 1 from public.media_items where id = pg_temp.game_id(11) and owned and platforms = array['PC'])
    or not exists (select 1 from public.media_items where id = pg_temp.game_id(12) and not owned and platforms = array['Switch']
      and title = 'My remaster' and star_rating = 4.5)
    or not exists (select 1 from public.media_items where id = pg_temp.game_id(13) and star_rating is null)
    or public.save_enrichment_if_blank(pg_temp.game_id(11), '{"description":"Provider description"}')->'applied' <> '{}'
  then
    raise exception 'Game version, platform, ownership, ratings or intentional blank did not remain correctly scoped.';
  end if;
end;
$$;

select set_config('request.jwt.claim.sub', pg_temp.game_id(2)::text, true);
do $$
declare
  shelf public.shelves := (select s from public.shelves s where s.id = pg_temp.game_id(20));
  imported jsonb;
begin
  imported := public.import_media_to_shelves(pg_temp.game_id(11), shelf.collection_id, shelf.library_id,
    array[shelf.id], 'canonical_default', 'keep_existing', '{}', null, false, false, pg_temp.game_id(21));
  if imported->>'title' is distinct from 'Fixture Game Remastered'
    or imported->>'star_rating' is not null or imported->'platforms' <> '[]'
    or (imported->>'owned')::boolean
    or imported->>'canonical_title_id' is distinct from (select remaster::text from game_titles)
    or imported->'external_ids'->>'rawg_game' is distinct from '72002'
  then
    raise exception 'Game import lost RAWG identity or copied source-only details: %', imported;
  end if;
end;
$$;

reset role;
insert into public.shelves (id, collection_id, library_id, name, section, is_dated)
select pg_temp.game_id(40), collection_id, library_id, 'Wishlist', 'game', false
from public.shelves where id = pg_temp.game_id(10);
insert into public.media_activity_destinations(user_id, category, shelf_id)
values (pg_temp.game_id(1), 'game', pg_temp.game_id(10));
insert into public.shelf_media_items (shelf_id, media_item_id, position)
values (pg_temp.game_id(40), pg_temp.game_id(12), 1000);

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.game_id(1)::text, true);
do $$
declare candidate jsonb;
begin
  candidate := public.logging_watchlist_candidate(pg_temp.game_id(11), pg_temp.game_id(10), null);
  if candidate->>'item_id' is distinct from pg_temp.game_id(12)::text then
    raise exception 'Verified sibling membership should be offered: %', candidate;
  end if;
  if public.logging_watchlist_candidate(pg_temp.game_id(11), pg_temp.game_id(40), null) is not null
    or public.logging_watchlist_candidate(pg_temp.game_id(11), pg_temp.game_id(10), pg_temp.game_id(40)) is not null then
    raise exception 'Non-designated destination or already removed origin prompted';
  end if;
  perform public.change_media_shelf_memberships(pg_temp.game_id(11), array[pg_temp.game_id(40)], array[]::uuid[], null, false, false);
  if public.logging_watchlist_candidate(pg_temp.game_id(11), pg_temp.game_id(10), null) is not null
    or public.remove_logged_watchlist_membership(pg_temp.game_id(11), pg_temp.game_id(10), pg_temp.game_id(12), pg_temp.game_id(40)) then
    raise exception 'Multiple memberships must not be removed ambiguously';
  end if;
  perform public.change_media_shelf_memberships(pg_temp.game_id(11), array[]::uuid[], array[pg_temp.game_id(40)], null, false, false);
  if public.remove_logged_watchlist_membership(pg_temp.game_id(11), pg_temp.game_id(10), pg_temp.game_id(12), pg_temp.game_id(40)) is not true
    or public.remove_logged_watchlist_membership(pg_temp.game_id(11), pg_temp.game_id(10), pg_temp.game_id(12), pg_temp.game_id(40)) is not false then
    raise exception 'Removal did not succeed once and safely handle replay';
  end if;
  if not exists (select 1 from public.media_items where id = pg_temp.game_id(12) and deleted_at is null and platforms = array['Switch']) then
    raise exception 'Removal changed the item';
  end if;
end;
$$;
select set_config('request.jwt.claim.sub', pg_temp.game_id(2)::text, true);
do $$
begin
  begin
    perform public.logging_watchlist_candidate(pg_temp.game_id(11), pg_temp.game_id(10), null);
    raise exception 'Cross-user lookup was allowed';
  exception when insufficient_privilege then null;
  end;
end;
$$;

-- Owner-only activity edits keep the snapshot and retire deleted request IDs.
reset role;
insert into public.media_activity_events(id,actor_id,collection_id,media_item_id,activity_type,media_type,
  work_snapshot,occurred_on,recorded_at,request_id)
select pg_temp.game_id(50), pg_temp.game_id(1), collection_id, id, 'played', 'game',
  '{"title":"Snapshot"}', null, '2027-01-02 00:00+00', pg_temp.game_id(51)
from public.media_items where id = pg_temp.game_id(11);
insert into media_catalogue.activity_event_titles(event_id,title_id)
select pg_temp.game_id(50), remaster from game_titles;

set local role authenticated;
reset role;
update public.profiles set role = 'admin' where id = pg_temp.game_id(2);
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.game_id(2)::text, true);
do $$
begin
  begin
    perform public.manage_activity_event(pg_temp.game_id(50), 'played', null, 'completed', null, false);
    raise exception 'Peer edited activity';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.media_activity_events set activity_type = 'completed' where id = pg_temp.game_id(50);
    raise exception 'Direct update was permitted';
  exception when insufficient_privilege then null;
  end;
end;
$$;
select set_config('request.jwt.claim.sub', pg_temp.game_id(1)::text, true);
do $$
begin
  begin
    perform public.manage_activity_event(pg_temp.game_id(50), 'played', null, 'watched', null, false);
    raise exception 'Wrong category was accepted';
  exception when invalid_parameter_value then null;
  end;
  perform public.manage_activity_event(pg_temp.game_id(50), 'played', null, 'completed', null, false);
  begin
    perform public.manage_activity_event(pg_temp.game_id(50), 'played', null, null, null, true);
    raise exception 'Stale delete was accepted';
  exception when serialization_failure then null;
  end;
  perform public.manage_activity_event(pg_temp.game_id(50), 'completed', null, null, null, true);
end;
$$;
reset role;
do $$
begin
  if exists (select 1 from media_catalogue.activity_event_titles where event_id = pg_temp.game_id(50))
    or not exists (select 1 from public.media_items where id = pg_temp.game_id(11) and deleted_at is null) then
    raise exception 'Deletion left an orphan link or changed the media item';
  end if;
  begin
    insert into public.media_activity_events(actor_id,activity_type,recorded_at,request_id)
    values (pg_temp.game_id(1), 'played', now(), pg_temp.game_id(51));
    raise exception 'Deleted request was reused';
  exception when invalid_parameter_value then null;
  end;
end;
$$;

rollback;
