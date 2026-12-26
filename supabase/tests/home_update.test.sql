begin;

select '1..1';

create function pg_temp.home_id(label text) returns uuid
language sql immutable as $$select md5('kit-home-update-test:' || label)::uuid$$;

insert into auth.users (id, raw_user_meta_data)
select pg_temp.home_id(person), jsonb_build_object('username', 'holiday-' || person, 'display_name', initcap(person))
from unnest(array['admin', 'eddie', 'ben', 'outsider', 'inactive']) person;

update public.profiles p set approved_at = now(),
  role = case when p.username in ('holiday-admin', 'holiday-inactive') then 'admin' else 'member' end::public.profile_role,
  deactivated_at = case when p.username = 'holiday-inactive' then now() end
where p.username like 'holiday-%';

insert into public.collections (id, owner_id, title, slug)
select pg_temp.home_id(person || '-collection'), pg_temp.home_id(person), initcap(person) || ' Collection', 'holiday-' || person
from unnest(array['admin', 'eddie', 'ben', 'outsider', 'inactive']) person;

insert into public.libraries (id, collection_id, name, type, item_term_singular, item_term_plural, creator_term)
select pg_temp.home_id(library), pg_temp.home_id(person || '-collection'), library, 'screen', 'Title', 'Titles', 'Director'
from (values ('admin', 'admin-screen'), ('eddie', 'eddie-screen'), ('ben', 'ben-custom'),
  ('outsider', 'outsider-screen'), ('inactive', 'inactive-screen'), ('ben', 'discarded')) rows(person, library);

insert into public.clubs (id, name, owner_id, created_by)
values (pg_temp.home_id('club'), 'Holiday Test Club', pg_temp.home_id('admin'), pg_temp.home_id('admin')),
       (pg_temp.home_id('private-club'), 'Private Club', pg_temp.home_id('outsider'), pg_temp.home_id('outsider'));

insert into public.club_memberships (club_id, user_id)
select pg_temp.home_id(club), pg_temp.home_id(person)
from (values ('club', 'admin'), ('club', 'eddie'), ('club', 'ben'), ('club', 'inactive'), ('private-club', 'outsider')) rows(club, person)
on conflict do nothing;

insert into public.shelves (id, collection_id, library_id, section, name, show_in_main_watchlist)
values (pg_temp.home_id('mirrored'), pg_temp.home_id('eddie-collection'), pg_temp.home_id('eddie-screen'), 'screen', 'Weekend Picks', true),
       (pg_temp.home_id('ordinary'), pg_temp.home_id('ben-collection'), pg_temp.home_id('ben-custom'), 'screen', 'December Films', false);

insert into public.media_items (id, collection_id, library_id, title, type, year, owned, external_ids, notes, deleted_at)
select pg_temp.home_id(item), pg_temp.home_id(person || '-collection'), pg_temp.home_id(library),
  title, kind::public.media_type, 1990, owned, jsonb_build_object('tmdb', provider), 'Private fixture note',
  case when item = 'deleted' then now() end
from (values
  ('watched-copy', 'eddie', 'eddie-screen', 'A Holiday Visitor', 'film', false, 'movie:619'),
  ('owned-copy', 'ben', 'ben-custom', 'The Holiday Visitor', 'film', true, 'movie:619'),
  ('same-id-series', 'admin', 'admin-screen', 'An Unexpected Visit', 'television', false, 'tv:619'),
  ('other-eligible', 'ben', 'ben-custom', 'A Christmas Carol', 'film', false, 'movie:214'),
  ('shelf-less', 'admin', 'admin-screen', 'Christmas in Town', 'film', false, 'movie:223'),
  ('winter', 'ben', 'ben-custom', 'Snowy Winter', 'film', false, 'movie:620'),
  ('override-excluded', 'ben', 'ben-custom', 'Christmas Is Mentioned Once', 'film', false, 'movie:900'),
  ('private', 'outsider', 'outsider-screen', 'Private Christmas', 'film', true, 'movie:456'),
  ('deactivated', 'inactive', 'inactive-screen', 'Inactive Christmas', 'film', false, 'movie:457'),
  ('deleted', 'eddie', 'eddie-screen', 'Deleted Christmas', 'film', false, 'movie:458'),
  ('deleted-library', 'ben', 'discarded', 'Discarded Christmas', 'film', false, 'movie:459')
) rows(item, person, library, title, kind, owned, provider);

update public.libraries set deleted_at = now() where id = pg_temp.home_id('discarded');

insert into public.shelf_media_items (shelf_id, media_item_id)
values (pg_temp.home_id('mirrored'), pg_temp.home_id('watched-copy')),
       (pg_temp.home_id('ordinary'), pg_temp.home_id('owned-copy')),
       (pg_temp.home_id('ordinary'), pg_temp.home_id('other-eligible'));

insert into public.seasonal_media_metadata (work_key, tmdb_id, christmas_match, include_override)
values ('film:tmdb:619', '619', true, null), ('television:tmdb:619', '619', true, null),
       ('film:tmdb:620', '620', false, null), ('film:tmdb:900', '900', true, false);

do $$
begin
  assert not has_table_privilege('authenticated', 'public.home_feature_flags', 'UPDATE');
  assert not has_table_privilege('authenticated', 'public.home_feature_audit', 'SELECT');
  assert not has_table_privilege('authenticated', 'public.seasonal_media_metadata', 'SELECT');
  assert not has_function_privilege('authenticated', 'public.seasonal_catalogue_candidates(uuid)', 'EXECUTE');
  assert not has_function_privilege('anon', 'public.get_christmas_shelf(uuid,boolean,date,boolean)', 'EXECUTE');
  assert public.get_home_features()->'live' @> '{"home_redesign":true,"christmas_shelf":true,"christmas_theme":true}'::jsonb;
  assert public.get_home_features()->'permanent' @> '{"home_redesign":true,"christmas_shelf":true,"christmas_theme":true}'::jsonb;
end;
$$;

set local role authenticated;
do $$
declare
  club uuid := pg_temp.home_id('club');
  shelf jsonb;
begin
  perform set_config('request.jwt.claim.sub', pg_temp.home_id('eddie')::text, true);
  assert public.get_home_features()->>'admin' = 'false';
  assert public.get_christmas_shelf(club, false, '2026-11-30') = public.get_christmas_shelf(club, false, null);
  assert public.get_christmas_shelf(club, false, '2026-12-25') = public.get_christmas_shelf(club, false, null);
  begin
    perform public.set_home_feature('home_redesign', true);
    raise exception 'A member could publish Home.';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.get_christmas_shelf(club, true, '2026-12-25');
    raise exception 'A member could request a preview.';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.christmas_metadata_batch(club);
    raise exception 'A member could refresh TMDB metadata.';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub', pg_temp.home_id('inactive')::text, true);
  assert public.get_home_features()->>'admin' = 'false';
  begin
    perform public.set_home_feature('home_redesign', true);
    raise exception 'A deactivated administrator could publish Home.';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub', pg_temp.home_id('admin')::text, true);
  assert public.get_home_features()->>'admin' = 'true';
  begin
    perform public.get_christmas_shelf(pg_temp.home_id('private-club'), true, '2026-12-25');
    raise exception 'An administrator preview could open a different club.';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.set_home_feature('christmas_shelf', true);
    raise exception 'A permanently integrated Christmas shelf could be modified.';
  exception when check_violation then null;
  end;
  begin
    perform public.set_home_feature('home_redesign', false);
    raise exception 'A permanently integrated Home redesign could be disabled.';
  exception when check_violation then null;
  end;
  begin
    perform public.set_home_feature('christmas_theme', false);
    raise exception 'A permanently integrated Christmas theme could be disabled.';
  exception when check_violation then null;
  end;

  assert public.get_christmas_shelf(club, true, '2026-11-30') = '[]'::jsonb;
  assert public.get_christmas_shelf(club, true, '2026-12-28') = '[]'::jsonb;
  shelf := public.get_christmas_shelf(club, true, '2026-12-25');
  assert shelf = public.get_christmas_shelf(club, true, '2026-12-01');
  assert shelf = public.get_christmas_shelf(club, true, '2026-12-27');
  assert shelf = public.get_christmas_shelf(club, true, '2027-12-01');
  assert jsonb_array_length(shelf) = 4, 'Expected one deduplicated film, one series, one ordinary shelf title and one unshelved title';
  assert shelf->0->>'watchlisted' = 'true';
  assert shelf->0->'card'->>'owned' = 'true';
  assert shelf->0->>'id' = pg_temp.home_id('owned-copy')::text;
  assert shelf->1->>'watchlisted' = 'false';
  assert shelf @> '[{"card":{"type":"television"}}]'::jsonb;
  assert shelf::text not like '%Private fixture note%';
  assert not exists (select 1 from public.christmas_metadata_batch(club) where work_key in ('film:tmdb:619', 'television:tmdb:619', 'film:tmdb:456'));
  assert exists (select 1 from public.christmas_metadata_batch(club) where work_key = 'film:tmdb:214');

  perform set_config('request.jwt.claim.sub', pg_temp.home_id('outsider')::text, true);
  begin
    perform public.get_christmas_shelf(club, false, null);
    raise exception 'A nonmember could read the shelf.';
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claim.sub', pg_temp.home_id('eddie')::text, true);
  if to_char(now() at time zone 'Australia/Sydney', 'MM-DD') between '12-01' and '12-27' then
    assert public.get_christmas_shelf(club, false, null) = shelf;
  else
    assert public.get_christmas_shelf(club, false, null) = '[]'::jsonb;
  end if;
end;
$$;
reset role;

do $$
begin
  assert (select count(*) from public.home_feature_audit where actor_id = pg_temp.home_id('admin')) = 0;
  assert (select count(*) from public.home_feature_audit where actor_id = '00000000-0000-0000-0000-000000000000'::uuid
    and feature_id in ('home_redesign', 'christmas_shelf', 'christmas_theme') and live and permanently_live) = 3;
  assert (select count(*) from public.media_items where notes = 'Private fixture note') = 11;
end;
$$;

set local role anon;
do $$
begin
  assert public.get_home_features()->'live'->'new_year_theme' = 'false'::jsonb;
  assert not (public.get_home_features()->'permanent' ? 'new_year_theme');
  assert public.get_home_features()->'live'->'valentine_theme' = 'false'::jsonb;
  assert not (public.get_home_features()->'permanent' ? 'valentine_theme');
  assert public.get_home_features()->'live'->'easter_theme' = 'false'::jsonb;
  assert not (public.get_home_features()->'permanent' ? 'easter_theme');
  assert public.get_home_features()->'live'->'april_fools_theme' = 'false'::jsonb;
  assert not (public.get_home_features()->'permanent' ? 'april_fools_theme');
  assert public.get_home_features()->'live'->'christmas_in_july' = 'false'::jsonb;
  assert not (public.get_home_features()->'permanent' ? 'christmas_in_july');
  assert public.get_home_features()->'live'->'halloween_theme' = 'false'::jsonb;
  assert not (public.get_home_features()->'permanent' ? 'halloween_theme');
end;
$$;
reset role;

set local role authenticated;
do $$
declare theme_id text;
begin
  foreach theme_id in array array['new_year_theme', 'valentine_theme', 'easter_theme', 'april_fools_theme', 'halloween_theme'] loop
    perform set_config('request.jwt.claim.sub', pg_temp.home_id('eddie')::text, true);
    assert public.get_home_features()->'admin' = 'false'::jsonb;
    begin
      perform public.set_feature_release(theme_id, 'published');
      raise exception 'A member could publish theme %.', theme_id;
    exception when insufficient_privilege then null;
    end;

    perform set_config('request.jwt.claim.sub', pg_temp.home_id('admin')::text, true);
    assert public.get_home_features()->'admin' = 'true'::jsonb;
    begin
      perform public.set_feature_release(theme_id, 'permanent');
      raise exception 'An unpublished theme could be made permanent.';
    exception when check_violation then null;
    end;
    assert public.set_feature_release(theme_id, 'published')->'live'->theme_id = 'true'::jsonb;
    assert public.set_feature_release(theme_id, 'disabled')->'live'->theme_id = 'false'::jsonb;
    perform public.set_feature_release(theme_id, 'published');
    assert public.set_feature_release(theme_id, 'permanent')->'permanent'->theme_id = 'true'::jsonb;
    begin
      perform public.set_feature_release(theme_id, 'disabled');
      raise exception 'A permanently published theme could be disabled.';
    exception when check_violation then null;
    end;
  end loop;

  perform set_config('request.jwt.claim.sub', pg_temp.home_id('eddie')::text, true);
  begin
    perform public.set_feature_release('christmas_in_july', 'published');
    raise exception 'A member could publish Christmas in July.';
  exception when insufficient_privilege then null;
  end;

  perform set_config('request.jwt.claim.sub', pg_temp.home_id('admin')::text, true);
  begin
    perform public.set_feature_release('christmas_in_july', 'published');
    raise exception 'Christmas in July could be published without its catalogue.';
  exception when check_violation then null;
  end;
  perform public.set_feature_release('seasonal_spotlights', 'published');
  assert public.set_feature_release('christmas_in_july', 'published')->'live'->'christmas_in_july' = 'true'::jsonb;
  begin
    perform public.set_feature_release('christmas_in_july', 'permanent');
    raise exception 'Christmas in July could be made permanent without a permanent catalogue.';
  exception when check_violation then null;
  end;
  assert public.set_feature_release('christmas_in_july', 'disabled')->'live'->'christmas_in_july' = 'false'::jsonb;
  perform public.set_feature_release('seasonal_spotlights', 'permanent');
  perform public.set_feature_release('christmas_in_july', 'published');
  assert public.set_feature_release('christmas_in_july', 'permanent')->'permanent'->'christmas_in_july' = 'true'::jsonb;
end;
$$;
reset role;

select 'ok 1 - Home permanent release protections, permissions, audit, Sydney dates and seasonal catalogue isolation';
rollback;
