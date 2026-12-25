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

rollback;
