-- Phase 3 (#247) isolated SQL regression & OLD-vs-NEW dual-read suite.
-- Run as the database operator on a disposable, migrated database (71 migrations).
-- Uses synthetic fixtures only and rolls back everything.
\set ON_ERROR_STOP on
begin;
set local timezone = 'Australia/Sydney';

create function pg_temp.cid(n integer) returns uuid language sql immutable as $$
  select ('cc247000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

-- 0. Baseline flag and strict schema/privilege checks.
do $$
begin
  if not exists (
    select 1 from public.home_feature_flags
    where id = 'canonical_identity' and not live and not permanently_live and requires = 'canonical_titles'
  ) then
    raise exception 'canonical_identity flag missing or misconfigured';
  end if;

  if has_function_privilege('anon', 'public.sync_seasonal_title_metadata(text,text,boolean,jsonb,timestamptz)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.sync_seasonal_title_metadata(text,text,boolean,jsonb,timestamptz)', 'EXECUTE')
    or not has_function_privilege('service_role', 'public.sync_seasonal_title_metadata(text,text,boolean,jsonb,timestamptz)', 'EXECUTE')
  then
    raise exception 'sync_seasonal_title_metadata privileges must be service_role only';
  end if;

  if has_function_privilege('anon', 'public.load_club_main_watchlist_context(uuid[],boolean,boolean)', 'EXECUTE')
    or has_function_privilege('anon', 'public.set_home_shelf_title_override(uuid,text,boolean,text,boolean)', 'EXECUTE')
    or has_function_privilege('anon', 'public.set_media_star_rating(uuid,numeric,boolean)', 'EXECUTE')
  then
    raise exception 'Private Phase 3 RPCs must not be executable by anon';
  end if;
end;
$$;

-- Synthetic users: 1=owner, 2=peer (club+friend), 3=outsider (open account), 4=admin (also in club), 5=deactivated.
insert into auth.users (id, email, raw_user_meta_data)
select pg_temp.cid(n), 'p3-' || person || '@example.invalid',
  jsonb_build_object('username', 'p3-' || person, 'display_name', initcap(person))
from (values (1, 'owner'), (2, 'peer'), (3, 'outsider'), (4, 'admin'), (5, 'inactive')) f(n, person);

update public.profiles set approved_at = statement_timestamp() where id in (pg_temp.cid(1), pg_temp.cid(2), pg_temp.cid(3), pg_temp.cid(4), pg_temp.cid(5));
update public.profiles set role = 'admin' where id = pg_temp.cid(4);
update public.profiles set deactivated_at = statement_timestamp() where id = pg_temp.cid(5);
update public.profiles set public_collection_enabled = true where id = pg_temp.cid(3);

insert into public.collections (owner_id, title, slug)
select id, display_name || '''s Collection', username
from public.profiles where id in (pg_temp.cid(1), pg_temp.cid(2), pg_temp.cid(3), pg_temp.cid(4), pg_temp.cid(5));

insert into public.clubs (id, name, owner_id) values (pg_temp.cid(10), 'Phase 3 Club', pg_temp.cid(1));
insert into public.club_memberships (club_id, user_id)
values (pg_temp.cid(10), pg_temp.cid(1)), (pg_temp.cid(10), pg_temp.cid(2)), (pg_temp.cid(10), pg_temp.cid(4));
insert into public.friendships (user_low, user_high)
values (least(pg_temp.cid(1), pg_temp.cid(2)), greatest(pg_temp.cid(1), pg_temp.cid(2)));

-- Custom screen library for owner (to test cross-library canonical propagation).
insert into public.libraries (id, collection_id, name, type, item_term_singular, item_term_plural, creator_term)
select pg_temp.cid(20), id, 'Owner Custom Screen', 'screen', 'Film', 'Films', 'Director'
from public.collections where owner_id = pg_temp.cid(1);

-- Shelves: 21=owner protected watchlist (included), 22=owner custom shelf, 23=peer watchlist (included), 24=owner watched history.
update public.shelves set show_in_main_watchlist = true
where collection_id = (select id from public.collections where owner_id = pg_temp.cid(1))
  and section = 'screen' and is_required;

insert into public.shelves (id, collection_id, library_id, name, section, is_dated, date_order, show_in_main_watchlist)
values
  (pg_temp.cid(22), (select id from public.collections where owner_id = pg_temp.cid(1)), pg_temp.cid(20), 'Archive', 'screen', false, 'manual', false),
  (pg_temp.cid(23), (select id from public.collections where owner_id = pg_temp.cid(2)),
    (select id from public.libraries where collection_id = (select id from public.collections where owner_id = pg_temp.cid(2)) and type = 'screen' and is_protected),
    'Peer Watchlist', 'screen', false, 'manual', true),
  (pg_temp.cid(24), (select id from public.collections where owner_id = pg_temp.cid(1)),
    (select id from public.libraries where collection_id = (select id from public.collections where owner_id = pg_temp.cid(1)) and type = 'screen' and is_protected),
    'Watched 2026', 'screen', true, 'recent', false);

insert into public.wrapped_shelf_sources (shelf_id, classification, history_year)
values (pg_temp.cid(24), 'watched', 2026);

-- Share link for outsider Open account.
insert into public.collection_share_links (collection_id, token, enabled)
select id, repeat('b', 64), true from public.collections where owner_id = pg_temp.cid(3);

-- Verified canonical title (TMDB 660010, no TMDB external_id on owner's localised copy 102 after review!).
create temporary table p3_titles as
select
  media_catalogue.register_verified_title(
    'film', 'tmdb', '660010',
    '{"title":"Northern Lantern","year":2019,"director":"Alex Rivera","description":"Verified synopsis.","genres":["Drama"],"runtime":110,"poster_url":"https://example.invalid/lantern.jpg","alternate_titles":["Lantern North"]}'::jsonb,
    'Synthetic #247 fixture'
  ) as film_id;
grant select on p3_titles to anon, authenticated, service_role;

-- Seed legacy items BEFORE enabling canonical_titles / canonical_identity:
-- 101: owner protected library, English title, star_rating 4.0, TMDB 660010
-- 102: owner custom library, localised title "Lantern North", year 2019, star_rating 2.5 (rating disagreement!), NO TMDB id on row
-- 103: peer watchlist, localised title "Lantern North", year 2019, TMDB 660010, star_rating 5.0
-- 104: outsider open account, TMDB 660010, private notes, star_rating 1.0
-- 105: owner unresolved provisional A ("Untitled Mystery")
-- 106: peer unresolved provisional B ("Untitled Mystery")
insert into public.media_items (
  id, collection_id, library_id, type, title, year, director, description, poster_url, external_ids, star_rating, notes, owned
) values
  (pg_temp.cid(101), (select id from public.collections where owner_id = pg_temp.cid(1)),
    (select id from public.libraries where collection_id = (select id from public.collections where owner_id = pg_temp.cid(1)) and type = 'screen' and is_protected),
    'film', 'Northern Lantern', 2019, 'Alex Rivera', 'Verified synopsis.', 'https://example.invalid/lantern.jpg',
    '{"tmdb":"660010"}'::jsonb, 4.0, 'Owner secret note', false),
  (pg_temp.cid(102), (select id from public.collections where owner_id = pg_temp.cid(1)), pg_temp.cid(20),
    'film', 'Die Nordlaterne', 2019, 'Alex Rivera', 'Custom synopsis.', 'https://example.invalid/lantern-alt.jpg',
    '{}'::jsonb, 2.5, 'Owner custom note', true),
  (pg_temp.cid(103), (select id from public.collections where owner_id = pg_temp.cid(2)),
    (select id from public.libraries where collection_id = (select id from public.collections where owner_id = pg_temp.cid(2)) and type = 'screen' and is_protected),
    'film', 'Lantern North', 2019, 'Alex Rivera', 'Peer synopsis.', null,
    '{"tmdb":"660010"}'::jsonb, 5.0, 'Peer note', false),
  (pg_temp.cid(104), (select id from public.collections where owner_id = pg_temp.cid(3)),
    (select id from public.libraries where collection_id = (select id from public.collections where owner_id = pg_temp.cid(3)) and type = 'screen' and is_protected),
    'film', 'Northern Lantern', 2019, 'Alex Rivera', null, null,
    '{"tmdb":"660010"}'::jsonb, 1.0, 'Outsider private note', false),
  (pg_temp.cid(105), (select id from public.collections where owner_id = pg_temp.cid(1)),
    (select id from public.libraries where collection_id = (select id from public.collections where owner_id = pg_temp.cid(1)) and type = 'screen' and is_protected),
    'film', 'Untitled Mystery', null, null, null, null, '{}'::jsonb, null, null, false),
  (pg_temp.cid(106), (select id from public.collections where owner_id = pg_temp.cid(2)),
    (select id from public.libraries where collection_id = (select id from public.collections where owner_id = pg_temp.cid(2)) and type = 'screen' and is_protected),
    'film', 'Untitled Mystery', null, null, null, null, '{}'::jsonb, 3.0, 'Peer mystery note', false);

insert into public.shelf_media_items (shelf_id, media_item_id, position)
values
  ((select id from public.shelves where collection_id = (select id from public.collections where owner_id = pg_temp.cid(1)) and is_required), pg_temp.cid(101), 1000),
  (pg_temp.cid(22), pg_temp.cid(102), 1000),
  (pg_temp.cid(23), pg_temp.cid(103), 1000);

-- Stage reviewed links for 101, 102, 103, 104 to the verified canonical film (105 & 106 stay separate provisional titles).
insert into media_catalogue.reviewed_links (item_id, title_id, expected_evidence, evidence_ref)
select e.item_id, (select film_id from p3_titles), e.identity_evidence, 'Synthetic #247 review'
from media_catalogue.legacy_evidence e
where e.item_id in (pg_temp.cid(101), pg_temp.cid(102), pg_temp.cid(103), pg_temp.cid(104));

-- Run Phase 1 reconciliation BEFORE enabling app writes.
select media_catalogue.reconcile_legacy();

-- Seed legacy seasonal metadata & override under TMDB key, legacy favourite, legacy reaction & legacy activity event.
insert into public.seasonal_media_metadata (work_key, tmdb_id, christmas_match, checked_at, shelf_metadata, shelf_checked_at)
values ('film:tmdb:660010', '660010', true, now(), '{"keywords":[{"id":207317,"name":"christmas"}],"countries":["US"],"adult":false}'::jsonb, now());
insert into public.home_shelf_overrides (work_key, shelf_id, included, reason)
values ('film:tmdb:660010', 'seasonal-christmas', true, 'Synthetic seasonal test');

-- Enable prerequisite existing feature flags as admin so legacy writes before Phase 3 can run.
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(4)::text, true);
select public.set_feature_release('club_favourites', 'published');
select public.set_feature_release('club_activity', 'published');
select public.set_feature_release('media_activity', 'published');
select public.set_feature_release('seasonal_spotlights', 'published');
reset role;

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(2)::text, true);
select public.set_media_reaction(pg_temp.cid(103), 'like', true, false);
select public.set_media_reaction(pg_temp.cid(103), 'priority', true, false);
select public.set_club_favourite(pg_temp.cid(10), pg_temp.cid(103), true, false);
reset role;

-- Snapshot an immutable historical activity event on owner's 101.
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
select public.log_media_item(pg_temp.cid(101), 'watched', '2026-11-15'::date, pg_temp.cid(501), null, pg_temp.cid(24), true, false, false);
reset role;

-- Record immutable activity snapshot before Phase 3 enablement.
create temporary table p3_activity_before as
select id, work_key, work_snapshot, occurred_on, recorded_at from public.media_activity_events;

-- 1. OLD vs NEW dual-read comparison BEFORE reconciling consumer identities & enabling canonical_identity.
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
do $$
declare
  old_social jsonb;
  old_activity jsonb;
begin
  -- Under legacy matching, owner's 101 ("Northern Lantern") does NOT match peer's 103 ("Lantern North", even with TMDB 660010? Wait: provider ID matches 101 <-> 103, whereas 102 lacks TMDB ID!).
  old_social := public.load_media_social(pg_temp.cid(102), false);
  if (old_social->>'love_count')::int <> 0 or (old_social->>'priority_count')::int <> 0 then
    raise exception 'Expected OLD load_media_social on localised un-IDd 102 to miss peer reactions, got: %', old_social;
  end if;
  old_activity := public.get_media_activity(pg_temp.cid(102), true, false);
  if jsonb_array_length(old_activity->'events') <> 0 then
    raise exception 'Expected OLD get_media_activity on localised 102 to miss 101 watch log, got: %', old_activity;
  end if;
end;
$$;
reset role;

-- 2. Simulate pre-Phase-3 activity events missing link rows, run operator reconcile_consumer_identities(), and verify idempotency.
delete from media_catalogue.activity_event_titles;
do $$
declare
  first_run jsonb;
  second_run jsonb;
begin
  first_run := media_catalogue.reconcile_consumer_identities();
  second_run := media_catalogue.reconcile_consumer_identities();
  if (first_run->>'seeded_reactions')::int < 2
    or (first_run->>'seeded_favourites')::int <> 1
    or (first_run->>'seeded_seasonal_metadata')::int <> 1
    or (first_run->>'seeded_seasonal_overrides')::int <> 1
    or (first_run->>'seeded_activity_links')::int < 1
  then
    raise exception 'Unexpected first reconcile_consumer_identities counts: %', first_run;
  end if;
  if (second_run->>'seeded_reactions')::int <> 0
    or (second_run->>'seeded_favourites')::int <> 0
    or (second_run->>'seeded_seasonal_metadata')::int <> 0
    or (second_run->>'seeded_seasonal_overrides')::int <> 0
    or (second_run->>'seeded_activity_links')::int <> 0
  then
    raise exception 'reconcile_consumer_identities was not idempotent: %', second_run;
  end if;
end;
$$;

-- 3. Enable canonical_titles + canonical_identity as admin.
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(4)::text, true);
select public.set_feature_release('canonical_titles', 'published');
select public.set_feature_release('canonical_identity', 'published');
reset role;

-- 4. Verify NEW reads fix localised canonical matching & preserve audience + provisional isolation!
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
do $$
declare
  new_social jsonb;
  prov_social jsonb;
  new_activity jsonb;
  ctx jsonb;
  main_wl jsonb;
begin
  -- Localised 102 NOW sees peer's love & priority & notes & rating, excludes outsider (104) & inactive!
  new_social := public.load_media_social(pg_temp.cid(102), false);
  if (new_social->>'love_count')::int <> 1
    or (new_social->>'priority_count')::int <> 1
    or (new_social->>'rating_count')::int <> 2
  then
    raise exception 'NEW load_media_social failed canonical matching on 102: %', new_social;
  end if;
  if exists (select 1 from jsonb_array_elements(new_social->'activity') a where a->>'id' = pg_temp.cid(3)::text) then
    raise exception 'NEW load_media_social leaked open-account outsider!';
  end if;

  -- Provisional 105 ("Untitled Mystery") MUST NOT merge with peer's 106 ("Untitled Mystery")!
  prov_social := public.load_media_social(pg_temp.cid(105), false);
  if (prov_social->>'rating_count')::int <> 0 or jsonb_array_length(prov_social->'activity') <> 0 then
    raise exception 'NEW load_media_social wrongly merged distinct provisional items: %', prov_social;
  end if;

  -- Localised 102 NOW sees watch log recorded on 101!
  new_activity := public.get_media_activity(pg_temp.cid(102), true, false);
  if jsonb_array_length(new_activity->'events') <> 1 then
    raise exception 'NEW get_media_activity failed cross-copy lookup on 102: %', new_activity;
  end if;

  -- Owner version context exposes unresolved rating disagreement (4.0 vs 2.5)!
  ctx := public.get_media_item_version_context(pg_temp.cid(101), false);
  if (ctx->>'has_rating_conflict')::boolean is not true
    or jsonb_array_length(ctx->'conflicting_ratings') <> 2
  then
    raise exception 'Expected unresolved rating conflict in version context: %', ctx;
  end if;

  -- Main Watchlist context returns canonical_title_id and peer's reactions!
  main_wl := public.load_club_main_watchlist_context(array[pg_temp.cid(1), pg_temp.cid(2)], false, false);
  if not exists (
    select 1 from jsonb_array_elements(main_wl->'media') m
    where m->>'id' = pg_temp.cid(101)::text and m->>'canonical_title_id' = (select film_id::text from p3_titles)
  ) or jsonb_array_length(main_wl->'reactions') < 2 then
    raise exception 'load_club_main_watchlist_context missing canonical data: %', main_wl;
  end if;
end;
$$;

-- 5. Verify canonical star rating propagation resolves conflict with EXACTLY 1 activity event!
do $$
declare
  res jsonb;
begin
  res := public.set_media_star_rating(pg_temp.cid(101), 4.5, false);
  if (res->>'star_rating')::numeric <> 4.5
    or (res->>'rating_conflict_resolved')::boolean is not true
  then
    raise exception 'set_media_star_rating did not resolve canonical conflict: %', res;
  end if;
  if (select star_rating from public.media_items where id = pg_temp.cid(102)) <> 4.5 then
    raise exception 'set_media_star_rating did not propagate across localised sibling 102';
  end if;
end;
$$;
reset role;
do $$
declare
  rating_events integer;
begin
  select count(*)::int into rating_events
  from public.media_activity_events
  where actor_id = pg_temp.cid(1) and activity_type in ('rating_added', 'rating_changed', 'rating_removed');
  if rating_events <> 1 then
    raise exception 'Expected exactly 1 canonical rating activity event, got %', rating_events;
  end if;
end;
$$;

-- Direct legacy REST UPDATE while canonical_identity is live must sync canonically with 1 additional event.
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
update public.media_items set star_rating = 3.5 where id = pg_temp.cid(101);
do $$
begin
  if (select star_rating from public.media_items where id = pg_temp.cid(102)) <> 3.5 then
    raise exception 'Legacy direct UPDATE star_rating did not propagate across localised sibling 102';
  end if;
end;
$$;
reset role;
do $$
declare
  rating_events integer;
begin
  select count(*)::int into rating_events
  from public.media_activity_events
  where actor_id = pg_temp.cid(1) and activity_type in ('rating_added', 'rating_changed', 'rating_removed');
  if rating_events <> 2 then
    raise exception 'Expected exactly 2 canonical rating activity events after legacy UPDATE, got %', rating_events;
  end if;
  if (select star_rating from media_catalogue.user_media_titles where user_id = pg_temp.cid(1) and title_id = (select film_id from p3_titles)) <> 3.5 then
    raise exception 'media_catalogue.user_media_titles did not sync legacy direct UPDATE to 3.5';
  end if;
end;
$$;

-- 6. Verify anonymous load_collection_library leaks ZERO reactions on open account, and share snapshot leaks ZERO canonical_title_id!
reset role;
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$
declare
  anon_lib jsonb;
  share_snap jsonb;
begin
  anon_lib := public.load_collection_library(
    (select id from public.collections where owner_id = pg_temp.cid(3)), null, false, false
  );
  if jsonb_array_length(anon_lib->'reactions') <> 0 then
    raise exception 'anon load_collection_library leaked private reactions: %', anon_lib->'reactions';
  end if;
  share_snap := public.get_public_collection_by_username('p3-outsider');
  if exists (
    select 1 from jsonb_array_elements(share_snap->'media') m
    where m ? 'canonical_title_id' or m ? 'contributor_id'
  ) then
    raise exception 'Public share snapshot leaked canonical_title_id or contributor_id!';
  end if;
end;
$$;
reset role;

-- 7. Watchlist requests across localised copies (owner requests removal of peer's stamp from 102!).
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
do $$
declare
  actions jsonb;
  req_res jsonb;
begin
  actions := public.watchlist_request_actions(pg_temp.cid(102), null, false);
  if (actions->>'can_request_stamp_removal')::boolean is not true or (actions->>'active_stamps')::int <> 1 then
    raise exception 'Expected watchlist_request_actions to detect peer stamp on localised 102: %', actions;
  end if;
  req_res := public.request_priority_stamp_removal(pg_temp.cid(102), null, false);
  if (req_res->>'created')::int <> 1 then
    raise exception 'request_priority_stamp_removal failed: %', req_res;
  end if;
end;
$$;
-- Peer clears the stamp via respond_watchlist_request; canonical + legacy reactions both removed!
select set_config('request.jwt.claim.sub', pg_temp.cid(2)::text, true);
do $$
declare
  pending jsonb;
  resp jsonb;
begin
  pending := public.list_watchlist_requests(false);
  if jsonb_array_length(pending) <> 1 then
    raise exception 'Expected 1 pending request for peer: %', pending;
  end if;
  resp := public.respond_watchlist_request((pending->0->>'id')::uuid, 'clear_stamp', null, false);
  if resp->>'status' <> 'accepted' then
    raise exception 'respond_watchlist_request failed: %', resp;
  end if;
end;
$$;
reset role;
do $$
begin
  if exists (select 1 from media_catalogue.title_reactions where user_id = pg_temp.cid(2) and kind = 'priority')
    or exists (select 1 from public.media_reactions where user_id = pg_temp.cid(2) and kind = 'priority')
  then
    raise exception 'clear_stamp did not remove both canonical and legacy priority stamps';
  end if;
end;
$$;

-- 8. Club Favourites failover & Club Activity effective card metadata.
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
select public.set_club_favourite(pg_temp.cid(10), pg_temp.cid(101), true, false);
-- Bin 101; get_club_favourites must fail over to owner's surviving active copy 102!
update public.media_items set deleted_at = statement_timestamp() where id = pg_temp.cid(101);
do $$
declare
  favs jsonb;
  owner_fav jsonb;
  choices jsonb;
  club_act jsonb;
begin
  favs := public.get_club_favourites(pg_temp.cid(10), true, false);
  select f into owner_fav from jsonb_array_elements(favs) f where f->>'user_id' = pg_temp.cid(1)::text;
  if owner_fav->'media'->>'id' <> pg_temp.cid(102)::text then
    raise exception 'Expected get_club_favourites failover to 102, got: %', owner_fav;
  end if;
  choices := public.browse_club_favourite_choices(pg_temp.cid(10), true, null, null, 'Nordlaterne', 'title', 0, false);
  if (choices->>'total')::int <> 1 then
    raise exception 'browse_club_favourite_choices failed unresolved localised search on 102: %', choices;
  end if;
  club_act := public.get_club_activity(pg_temp.cid(10), true, null, null, null, false);
  if club_act is null or jsonb_typeof(club_act) <> 'array' then
    raise exception 'get_club_activity failed: %', club_act;
  end if;
end;
$$;
update public.media_items set deleted_at = null where id = pg_temp.cid(101);
do $$
declare
  deduped jsonb;
begin
  deduped := public.browse_club_favourite_choices(pg_temp.cid(10), true, null, null, '', 'title', 0, false);
  if (deduped->>'total')::int <> 2 then
    raise exception 'Expected canonical dedupe to collapse 101 and 102 (plus provisional 105 = 2), got: %', deduped;
  end if;
end;
$$;
reset role;

-- 9. Seasonal catalogue & admin-only canonical override.
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
do $$
declare
  home_cat jsonb;
begin
  home_cat := public.get_home_shelf_catalogue(pg_temp.cid(10), true, false);
  if not exists (
    select 1 from jsonb_array_elements(home_cat) r
    where r->>'id' = pg_temp.cid(102)::text
      and r->>'canonicalTitleId' = (select film_id::text from p3_titles)
      and (r->>'christmasMatch')::boolean = true
  ) then
    raise exception 'get_home_shelf_catalogue failed canonical match on ID-less 102: %', home_cat;
  end if;
  -- Non-admin MUST be rejected by set_home_shelf_title_override.
  begin
    perform public.set_home_shelf_title_override((select film_id from p3_titles), 'seasonal-christmas', false, 'no', false);
    raise exception 'Non-admin was allowed to edit global shelf override';
  exception when insufficient_privilege then null; end;
end;
$$;
select set_config('request.jwt.claim.sub', pg_temp.cid(4)::text, true);
do $$
declare
  xmas jsonb;
begin
  xmas := public.get_christmas_shelf(pg_temp.cid(10), true, date '2026-12-25', false);
  if jsonb_array_length(xmas) < 1 then
    raise exception 'Expected Christmas matches on December 25 in Sydney, got: %', xmas;
  end if;
  if public.get_christmas_shelf(pg_temp.cid(10), true, date '2026-12-28', false) <> '[]'::jsonb
    or public.get_christmas_shelf(pg_temp.cid(10), true, date '2026-11-30', false) <> '[]'::jsonb then
    raise exception 'Christmas returned matches outside the December 1–27 Sydney season';
  end if;
end;
$$;
select public.set_home_shelf_title_override((select film_id from p3_titles), 'spotlight-oscars', true, 'Synthetic admin override', false);
reset role;

-- 10. Backup import (no 42P10, custom library, logged_on, external_ids, ignores invalid canonical_title_id).
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
do $$
declare
  owner_col uuid := (select id from public.collections where owner_id = pg_temp.cid(1));
  res jsonb;
begin
  res := public.import_collection_backup(
    owner_col,
    jsonb_build_object(
      'format', 'media-room/v1',
      'collection', jsonb_build_object('id', owner_col, 'title', 'Owner''s Collection'),
      'libraries', jsonb_build_array(
        jsonb_build_object('id', 'bk-lib-1', 'name', 'Restored Classics', 'type', 'screen', 'position', 2000)
      ),
      'shelves', jsonb_build_array(
        jsonb_build_object('shelf_id', 'bk-s1', 'library_id', 'bk-lib-1', 'section', 'screen', 'name', 'Watchlist', 'position', 1000, 'required', false)
      ),
      'media', jsonb_build_array(
        jsonb_build_object(
          'item_id', 'bk-m1', 'library_id', 'bk-lib-1', 'type', 'film', 'title', 'Backup Verified',
          'year', 2021, 'logged_on', '2026-10-05', 'external_ids', jsonb_build_object('tmdb', '660010'),
          'canonical_title_id', pg_temp.cid(999), 'star_rating', 3.5, 'lists', jsonb_build_array('bk-s1')
        ),
        jsonb_build_object(
          'item_id', 'bk-m2', 'library_id', 'bk-lib-1', 'type', 'film', 'title', 'Backup Unmapped',
          'year', 2022, 'external_ids', '{}'::jsonb,
          'canonical_title_id', pg_temp.cid(999), 'lists', jsonb_build_array('bk-s1')
        )
      )
    ),
    false
  );
  if (res->>'ok')::boolean is not true or (res->>'libraries')::int <> 1 or (res->>'media')::int <> 2 then
    raise exception 'import_collection_backup failed: %', res;
  end if;
  if not exists (
    select 1 from public.media_items m
    where m.collection_id = owner_col and m.legacy_id = 'bk-m1' and m.logged_on = '2026-10-05'::date
      and m.external_ids->>'tmdb' = '660010'
  ) then
    raise exception 'Backup restore dropped logged_on or external_ids';
  end if;
end;
$$;
reset role;
do $$
declare
  owner_col uuid := (select id from public.collections where owner_id = pg_temp.cid(1));
  bk1_id uuid := (select id from public.media_items where collection_id = owner_col and legacy_id = 'bk-m1');
  bk2_id uuid := (select id from public.media_items where collection_id = owner_col and legacy_id = 'bk-m2');
  bk1_title uuid := (select title_id from media_catalogue.item_map where item_id = bk1_id);
  bk2_title uuid := (select title_id from media_catalogue.item_map where item_id = bk2_id);
begin
  if bk1_title is distinct from (select film_id from p3_titles) then
    raise exception 'bk-m1 with TMDB 660010 did not resolve to verified film_id, got %', bk1_title;
  end if;
  if bk2_title = pg_temp.cid(999) or bk2_title = (select film_id from p3_titles) then
    raise exception 'bk-m2 with invalid canonical_title_id and no external_ids must stay provisional, got %', bk2_title;
  end if;
  if bk2_title is not null and media_catalogue.is_verified_title(bk2_title) then
    raise exception 'bk-m2 must not be verified, got %', bk2_title;
  end if;
end;
$$;

-- 11. Historical activity snapshots & timestamps stayed 100% immutable!
do $$
begin
  if exists (
    select 1 from p3_activity_before b
    join public.media_activity_events e on e.id = b.id
    where (e.work_key, e.work_snapshot, e.occurred_on, e.recorded_at)
       is distinct from (b.work_key, b.work_snapshot, b.occurred_on, b.recorded_at)
  ) then
    raise exception 'Phase 3 mutated immutable historical media_activity_events snapshot or timestamps';
  end if;
  if exists (
    select 1 from public.media_activity_events
    where work_snapshot::text like '%secret note%' or work_snapshot::text like '%custom note%'
  ) then
    raise exception 'Private notes leaked into media_activity_events';
  end if;
end;
$$;

-- 12. Rollback & forward recovery check.
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(4)::text, true);
select public.set_feature_release('canonical_identity', 'disabled');
reset role;

-- Owner writes using the old RPC signature and REST must recover even with
-- both flags disabled. A rollback clear only changes the selected legacy group.
savepoint legacy_ratings_and_favourites;
create temp table rollback_rating_events as
select count(*) as total from public.media_activity_events
where actor_id = pg_temp.cid(1) and activity_type in ('rating_added', 'rating_changed', 'rating_removed');
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(4)::text, true);
select public.set_feature_release('canonical_titles', 'disabled');
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
select public.set_media_star_rating(pg_temp.cid(101), 2.5);
update public.media_items set star_rating = 1.5 where id = pg_temp.cid(102);
reset role;
do $$
begin
  if (select star_rating from media_catalogue.user_media_titles
      where user_id = pg_temp.cid(1) and title_id = (select film_id from p3_titles)) is distinct from 1.5
    or (select star_rating from public.media_items where id = pg_temp.cid(101)) is distinct from 2.5
  then
    raise exception 'Rollback REST write failed to update the resolved rating without changing legacy matching';
  end if;
end;
$$;
set local role authenticated;
select public.set_media_star_rating(pg_temp.cid(101), null);
select public.set_media_star_rating(pg_temp.cid(102), 1.5); -- Same legacy value, new shared value.
select public.set_media_star_rating(pg_temp.cid(101), null); -- Same legacy value, explicit shared clear.
select public.set_media_star_rating(pg_temp.cid(101), null); -- Retry is idempotent.
select public.set_club_favourite(pg_temp.cid(10), pg_temp.cid(102), true);
reset role;
do $$
begin
  if not exists (select from media_catalogue.title_favourites
      where user_id = pg_temp.cid(1) and title_id = (select film_id from p3_titles)
        and preferred_media_item_id = pg_temp.cid(102))
  then
    raise exception 'Rollback did not update the preferred copy for the same favourite work';
  end if;
end;
$$;

set local role authenticated;
select public.set_club_favourite(pg_temp.cid(10), pg_temp.cid(105), true);
select public.set_club_favourite(pg_temp.cid(10), pg_temp.cid(105), true);
reset role;
select media_catalogue.reconcile_consumer_identities();
select media_catalogue.reconcile_consumer_identities();
do $$
begin
  if not exists (select from media_catalogue.title_favourites tf
      join public.club_favourites cf using (user_id)
      join media_catalogue.item_map im on im.item_id = cf.media_item_id
      where tf.user_id = pg_temp.cid(1) and tf.title_id = im.title_id
        and tf.preferred_media_item_id = pg_temp.cid(105) and cf.media_item_id = pg_temp.cid(105))
    or not exists (select from media_catalogue.title_favourites
      where user_id = pg_temp.cid(2) and preferred_media_item_id = pg_temp.cid(103))
  then
    raise exception 'Recovery lost the changed Favourite or altered another member''s choice';
  end if;
  if not exists (select from media_catalogue.user_media_titles
      where user_id = pg_temp.cid(1) and title_id = (select film_id from p3_titles)
        and rating_status = 'unrated' and star_rating is null)
    or (select star_rating from media_catalogue.user_media_titles
      where user_id = pg_temp.cid(2) and title_id = (select film_id from p3_titles)) is distinct from 5.0
    or (select count(*) from public.media_activity_events
      where actor_id = pg_temp.cid(1) and activity_type in ('rating_added', 'rating_changed', 'rating_removed'))
      <> (select total + 3 from rollback_rating_events)
  then
    raise exception 'Recovery lost the shared clear, changed another owner, or duplicated activity';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(4)::text, true);
select public.set_feature_release('canonical_titles', 'published');
select public.set_feature_release('canonical_identity', 'published');
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
do $$
declare
  favourite_id text;
begin
  select f->'media'->>'id' into favourite_id
  from jsonb_array_elements(public.get_club_favourites(pg_temp.cid(10), true)) f
  where f->>'user_id' = pg_temp.cid(1)::text;
  if favourite_id is distinct from pg_temp.cid(105)::text then
    raise exception 'Reactivation reverted to the old favourite: %', favourite_id;
  end if;

  -- Binning the new preferred copy must not revive the old work.
  update public.media_items set deleted_at = statement_timestamp() where id = pg_temp.cid(105);
  select f->'media'->>'id' into favourite_id
  from jsonb_array_elements(public.get_club_favourites(pg_temp.cid(10), true)) f
  where f->>'user_id' = pg_temp.cid(1)::text;
  if favourite_id is not null then
    raise exception 'Binning the new favourite revived an unrelated work: %', favourite_id;
  end if;
end;
$$;
reset role;
do $$
begin
  if exists (select from public.media_items item where item.id in (pg_temp.cid(101), pg_temp.cid(102))
      and media_catalogue.resolve_effective_star_rating(item, true) is not null)
  then
    raise exception 'Reactivation restored an obsolete rating on a canonical copy';
  end if;
end;
$$;
rollback to legacy_ratings_and_favourites;

-- Recovery is mandatory. A legacy work key alone cannot authorize cleanup.
savepoint missing_source;
update public.media_social_reaction_sources set media_item_id = null
where user_id = pg_temp.cid(2) and kind = 'like';
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(2)::text, true);
select public.set_media_reaction(pg_temp.cid(103), 'like', false, false);
reset role;
do $$
begin
  if not exists (select from media_catalogue.title_reactions
      where user_id = pg_temp.cid(2) and kind = 'like' and state = 'active') then
    raise exception 'Removed a canonical Like without evidence';
  end if;
end;
$$;
rollback to missing_source;

-- Legacy stamp requests must carry state through both response paths.
savepoint legacy_requests;
update public.profiles set public_collection_enabled = true where id = pg_temp.cid(1);
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(2)::text, true);
select public.set_media_reaction(pg_temp.cid(102), 'priority', true, false);
reset role;
select media_catalogue.reconcile_consumer_identities();
do $$
declare
  answer text;
  request_id uuid;
  actual_state text;
begin
  foreach answer in array array['keep_stamp', 'clear_stamp'] loop
    perform set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
    perform public.request_priority_stamp_removal(pg_temp.cid(102), null, false);
    select id into strict request_id from public.watchlist_requests
      where target_user_id = pg_temp.cid(2) and media_item_id = pg_temp.cid(102)
        and request_type = 'priority_stamp_removal' and status = 'pending';
    select state into actual_state from media_catalogue.title_reactions
      where user_id = pg_temp.cid(2) and kind = 'priority';
    if actual_state is distinct from 'removal_requested' then
      raise exception 'Legacy request lost its canonical state';
    end if;
    perform set_config('request.jwt.claim.sub', pg_temp.cid(2)::text, true);
    perform public.respond_watchlist_request(request_id, answer, null, false);
    perform media_catalogue.reconcile_consumer_identities();
    select state into actual_state from media_catalogue.title_reactions
      where user_id = pg_temp.cid(2) and kind = 'priority';
    if actual_state is distinct from (case when answer = 'keep_stamp' then 'active' end) then
      raise exception 'Legacy response diverged from canonical stamp state';
    end if;
  end loop;
end;
$$;
rollback to legacy_requests;

-- Establish a separate Priority Stamp for the same user and title.
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(2)::text, true);
select public.set_media_reaction(pg_temp.cid(103), 'priority', true, false);
reset role;
select media_catalogue.reconcile_consumer_identities();
create temp table other_reactions as
select * from media_catalogue.title_reactions where user_id <> pg_temp.cid(2) or kind <> 'like';

do $$
begin
  if not exists (select from media_catalogue.title_reactions
    where user_id = pg_temp.cid(2) and kind = 'like' and state = 'active')
    or not exists (select from public.media_reactions
    where user_id = pg_temp.cid(2) and kind = 'like' and state = 'active') then
    raise exception 'Expected a mirrored peer Like before rollback write';
  end if;
end;
$$;
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(2)::text, true);
select public.set_media_reaction(pg_temp.cid(103), 'like', false, false);
reset role;
do $$
begin
  if exists (select from public.media_reactions where user_id = pg_temp.cid(2) and kind = 'like') then
    raise exception 'Legacy removal failed';
  end if;
  perform media_catalogue.reconcile_consumer_identities();
  if exists (select from media_catalogue.title_reactions
    where user_id = pg_temp.cid(2) and kind = 'like' and state = 'active') then
    raise exception 'Recovery blocked: legacy unlike left an active canonical Like';
  end if;
end;
$$;
-- Retry via the batch endpoint, then check every unrelated reaction.
set local role authenticated;
select public.set_media_love_batch(jsonb_build_array(jsonb_build_object(
  'media_item_id', pg_temp.cid(103), 'enabled', false)), false);
reset role;
do $$
begin
  perform media_catalogue.reconcile_consumer_identities();
  if not exists (select from other_reactions where user_id = pg_temp.cid(2) and kind = 'priority')
    or exists ((table other_reactions except all table media_catalogue.title_reactions)
      union all (table media_catalogue.title_reactions except all table other_reactions)) then
    raise exception 'Recovery changed unrelated reactions or restored the removed Like';
  end if;
end;
$$;

-- A later deliberate re-add must still be recoverable.
set local role authenticated;
select public.set_media_reaction(pg_temp.cid(103), 'like', true, false);
select public.set_media_reaction(pg_temp.cid(103), 'priority', false, false);
reset role;
do $$
declare
  rec jsonb;
begin
  rec := media_catalogue.reconcile_consumer_identities();
  if not exists (select from media_catalogue.title_reactions
      where user_id = pg_temp.cid(2) and kind = 'like' and state = 'active'
      and source_media_item_id = pg_temp.cid(103))
    or exists (select from media_catalogue.title_reactions
      where user_id = pg_temp.cid(2) and kind = 'priority') then
    raise exception 'Recovery lost a re-add or resurrected a Priority Stamp';
  end if;
  if rec is null then
    raise exception 'Forward recovery reconcile_consumer_identities failed';
  end if;
end;
$$;

-- Primary access and reaction regression. Exercise the compatibility read before any repair.
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(4)::text, true);
select public.set_feature_release('canonical_titles', 'published');
select public.set_feature_release('canonical_identity', 'published');
reset role;

create temporary table p3_homonym as
select media_catalogue.register_verified_title(
  'film', 'tmdb', '660011', '{"title":"Die Nordlaterne","year":2019}'::jsonb,
  'Synthetic homonym'
) as title_id;
grant select on p3_homonym to authenticated;

insert into public.media_items (id, collection_id, library_id, type, title, year, external_ids)
select pg_temp.cid(107), collection_id, library_id, type, title, year, '{"tmdb":"660011"}'
from public.media_items where id = pg_temp.cid(102);
insert into public.shelf_media_items (shelf_id, media_item_id, position)
values (pg_temp.cid(22), pg_temp.cid(107), 2000);

insert into public.media_reactions (user_id, kind, work_key, media_type, media_title, media_year, state)
values
  (pg_temp.cid(2), 'priority', 'film|die nordlaterne|2019', 'film', 'Die Nordlaterne', 2019, 'active'),
  (pg_temp.cid(1), 'like', 'film|northern lantern|2019', 'film', 'Northern Lantern', 2019, 'active'),
  (pg_temp.cid(1), 'priority', 'film|die nordlaterne|2019', 'film', 'Die Nordlaterne', 2019, 'active'),
  (pg_temp.cid(4), 'priority', 'film|northern lantern|2019', 'film', 'Northern Lantern', 2019, 'removal_requested');
insert into public.media_social_reaction_sources (user_id, kind, work_key, media_item_id)
values
  (pg_temp.cid(2), 'priority', 'film|die nordlaterne|2019', pg_temp.cid(102)),
  (pg_temp.cid(4), 'priority', 'film|northern lantern|2019', pg_temp.cid(101));

insert into public.clubs (id, name, owner_id) values (pg_temp.cid(11), 'Separate Club', pg_temp.cid(3));
insert into public.club_memberships (club_id, user_id) values (pg_temp.cid(11), pg_temp.cid(3));
insert into public.watchlist_requests (id, request_type, requester_id, target_user_id, media_item_id, club_id, stamp_user_id, stamp_work_key)
values (pg_temp.cid(301), 'priority_stamp_removal', pg_temp.cid(3), pg_temp.cid(4), pg_temp.cid(104),
  pg_temp.cid(11), pg_temp.cid(4), 'film|northern lantern|2019');
insert into media_catalogue.watchlist_request_titles (request_id, title_id)
select pg_temp.cid(301), film_id from p3_titles;

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
do $$
declare
  social jsonb := public.load_media_social(pg_temp.cid(102));
  homonym jsonb := public.load_media_social(pg_temp.cid(107));
  library_data jsonb := public.load_collection_library(
    (select id from public.collections where owner_id = pg_temp.cid(1)), pg_temp.cid(20)
  );
  watch_data jsonb := public.load_club_main_watchlist_context(
    array[pg_temp.cid(1), pg_temp.cid(2), pg_temp.cid(3), pg_temp.cid(4)], false, false, pg_temp.cid(10)
  );
  actions jsonb := public.watchlist_request_actions(pg_temp.cid(102));
begin
  if (social->>'priority_count')::int <> 1
    or not exists (select 1 from jsonb_array_elements(social->'activity') a
      where a @> jsonb_build_object('id', pg_temp.cid(1), 'loved', true))
    or (homonym->>'priority_count')::int <> 0 or (homonym->>'love_count')::int <> 0 then
    raise exception 'Social did not resolve verified source-backed and source-less reactions independently of a homonym';
  end if;
  if not (library_data->'reactions') @> jsonb_build_array(
      jsonb_build_object('user_id', pg_temp.cid(2), 'kind', 'priority', 'title_id', (select film_id from p3_titles)))
    or not (watch_data->'reactions') @> jsonb_build_array(
      jsonb_build_object('user_id', pg_temp.cid(2), 'kind', 'priority', 'title_id', (select film_id from p3_titles)))
    or exists (select 1 from jsonb_array_elements(watch_data->'collections') c where c->>'owner_id' = pg_temp.cid(3)::text)
    or exists (select 1 from jsonb_array_elements(watch_data->'reactions') r
      where r->>'kind' = 'priority' and r->>'user_id' <> pg_temp.cid(2)::text) then
    raise exception 'Collection and Main Watchlist did not project the same scoped, active stamp';
  end if;
  if (actions->>'active_stamps')::int <> 1 or (actions->>'awaiting')::int <> 0 then
    raise exception 'Personal request did not count only its eligible participants';
  end if;
  if (public.watchlist_request_actions(pg_temp.cid(101), pg_temp.cid(11))->>'active_stamps')::int <> 0
    or (public.watchlist_request_actions(pg_temp.cid(101), pg_temp.cid(11))->>'awaiting')::int <> 0 then
    raise exception 'Unavailable club returned request counts';
  end if;
  begin
    perform public.load_club_main_watchlist_context(array[pg_temp.cid(1)], false, false, pg_temp.cid(11));
    raise exception 'Nonmember gained access to a separate club context';
  exception when insufficient_privilege then null; end;
end;
$$;
reset role;

create temporary table p3_legacy_before as table public.media_reactions;
do $$
declare
  first_pass jsonb := media_catalogue.reconcile_verified_reactions();
  second_pass jsonb := media_catalogue.reconcile_verified_reactions();
begin
  if (first_pass->>'seeded_reactions')::int <> 3 or (second_pass->>'seeded_reactions')::int <> 0
    or exists ((table p3_legacy_before except all table public.media_reactions)
      union all (table public.media_reactions except all table p3_legacy_before))
    or not exists (select 1 from media_catalogue.title_reactions
      where user_id = pg_temp.cid(4) and kind = 'priority' and state = 'removal_requested')
    or exists (select 1 from media_catalogue.title_reactions where user_id = pg_temp.cid(1) and kind = 'priority') then
    raise exception 'Verified reaction repair did not preserve state, mirrors, or ambiguous claims: % / %', first_pass, second_pass;
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
do $$
declare
  result jsonb := public.request_priority_stamp_removal(pg_temp.cid(102));
begin
  if (result->>'created')::int <> 1 or (result->>'awaiting')::int <> 1
    or (public.watchlist_request_actions(pg_temp.cid(102))->>'awaiting')::int <> 1 then
    raise exception 'Own pending request did not appear in the permitted scope: %', result;
  end if;
end;
$$;
reset role;

-- An explicit source is never reassigned when binned, even with active verified siblings.
delete from media_catalogue.title_reactions where user_id = pg_temp.cid(2) and kind = 'priority';
update public.media_reactions set state = 'active' where user_id = pg_temp.cid(2) and kind = 'priority';
update public.media_items set deleted_at = statement_timestamp() where id = pg_temp.cid(102);
update public.collections set slug = 'kits-collection' where owner_id = pg_temp.cid(1);
update public.profiles set role = 'admin' where id = pg_temp.cid(5);
do $$
begin
  if exists (select 1 from media_catalogue.verified_legacy_reaction_links(array[pg_temp.cid(2)]) where kind = 'priority') then
    raise exception 'Binned reaction source was reassigned';
  end if;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(2)::text, true);
do $$
declare
  library_data jsonb := public.load_collection_library(
    (select id from public.collections where owner_id = pg_temp.cid(1)), pg_temp.cid(20)
  );
begin
  if jsonb_array_length(library_data->'media') <> 1
    or not library_data->'media' @> jsonb_build_array(jsonb_build_object('id', pg_temp.cid(107)))
    or (public.load_media_social(pg_temp.cid(101))->>'priority_count')::int <> 0 then
    raise exception 'Authorized visitor lost active access or received Bin data or reactions';
  end if;
end;
$$;

select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
do $$
begin
  if not (public.load_collection_library((select id from public.collections where owner_id = pg_temp.cid(1)),
    pg_temp.cid(20))->'media') @> jsonb_build_array(jsonb_build_object('id', pg_temp.cid(102))) then
    raise exception 'Owner lost Bin access';
  end if;
end;
$$;

select set_config('request.jwt.claim.sub', pg_temp.cid(3)::text, true);
do $$
begin
  if (public.watchlist_request_actions(pg_temp.cid(101), pg_temp.cid(10))->>'awaiting')::int <> 0
    or (public.load_media_social(pg_temp.cid(101))->>'love_count')::int <> 0 then
    raise exception 'Outsider received social data on the public catalogue';
  end if;
end;
$$;

select set_config('request.jwt.claim.sub', pg_temp.cid(5)::text, true);
do $$
begin
  if public.load_collection_library((select id from public.collections where owner_id = pg_temp.cid(1)), pg_temp.cid(20)) is not null
    or public.watchlist_request_actions(pg_temp.cid(101), pg_temp.cid(10)) <> '{}'::jsonb then
    raise exception 'Inactive administrator obtained privileged collection or request data';
  end if;
end;
$$;

set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$
declare
  library_data jsonb := public.load_collection_library(
    (select id from public.collections where slug = 'kits-collection'), pg_temp.cid(20)
  );
begin
  if jsonb_array_length(library_data->'media') is distinct from 1
    or (library_data->'reactions') <> '[]'::jsonb then
    raise exception 'Anonymous public catalogue access did not minimize Bin and reaction data';
  end if;
  begin
    perform public.load_club_main_watchlist_context(array[pg_temp.cid(1)], false, false, pg_temp.cid(10));
    raise exception 'Anonymous account opened a club watchlist';
  exception when insufficient_privilege then null; end;
end;
$$;
reset role;

-- Secondary checks use the same canonical-live fixtures.
do $$
declare
  test_item public.media_items%rowtype;
begin
  if media_catalogue.valid_title_details('{"runtime":2147483648}')
    or media_catalogue.valid_title_details('{"genres":["Drama",null]}')
    or not media_catalogue.valid_title_details('{"runtime":2147483647,"genres":["Drama"]}') then
    raise exception 'Canonical validation did not enforce runtime storage and genre types';
  end if;
  select * into test_item from public.media_items where id = pg_temp.cid(101);
  test_item.director := 'Alex Rivera, Robin Chen';
  if not media_catalogue.item_matches_canonical_corroboration(
      test_item, '{"title":"Northern Lantern","year":2019,"director":"Robin Chen, Alex Rivera"}')
    or media_catalogue.item_matches_canonical_corroboration(
      test_item, '{"title":"Northern Lantern","year":2019,"director":"Jamie Yang, Alex Rivera"}') then
    raise exception 'Director list corroboration accepted a different person or rejected a reordered list';
  end if;
end;
$$;
select media_catalogue.register_verified_title(
  'film', 'tmdb', '660012', '{"title":"100% Cabin","year":2024}', 'Synthetic wildcard search fixture'
);

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
do $$
declare
  first_save jsonb;
  repeat_save jsonb;
  results jsonb;
  backup jsonb;
  dest uuid := (select id from public.collections where owner_id = pg_temp.cid(1));
begin
  results := public.search_canonical_titles('%', array['film'::public.media_type]);
  if jsonb_array_length(results) <> 1 or results->0->'defaults'->>'title' <> '100% Cabin'
    or public.search_canonical_titles('_') <> '[]'::jsonb
    or public.search_canonical_titles(chr(92)) <> '[]'::jsonb then
    raise exception 'Canonical search did not treat wildcard characters literally';
  end if;
  first_save := public.save_enrichment_if_blank(pg_temp.cid(105), '{"poster_url":"https://example.invalid/first.jpg"}');
  repeat_save := public.save_enrichment_if_blank(pg_temp.cid(105), '{"poster_url":"https://example.invalid/second.jpg"}');
  if first_save->'applied' <> '{"poster_url":"https://example.invalid/first.jpg"}'::jsonb
    or repeat_save->'applied' <> '{}'::jsonb
    or (public.load_effective_media_details(pg_temp.cid(105))->>'poster_url') <> 'https://example.invalid/first.jpg' then
    raise exception 'Blank-only enrichment overwrote existing artwork or lost the accepted change';
  end if;

  backup := public.import_collection_backup(dest, jsonb_build_object(
    'format', 'media-room/v1', 'collection', jsonb_build_object('id', dest),
    'libraries', '[{"id":"bk-unrated","name":"Backup Unrated","type":"screen","position":2000}]'::jsonb,
    'shelves', '[]'::jsonb,
    'media', '[
      {"item_id":"bk-null-a","library_id":"bk-unrated","type":"film","title":"100% Cabin","year":2024,"external_ids":{"tmdb":"660012"},"star_rating":null},
      {"item_id":"bk-null-b","library_id":"bk-unrated","type":"film","title":"100% Cabin","year":2024,"external_ids":{"tmdb":"660012"},"star_rating":null}
    ]'::jsonb
  ), false);
  if (backup->>'ok')::boolean is not true then
    raise exception 'Unrated backup fixture failed: %', backup;
  end if;
end;
$$;
reset role;
do $$
begin
  if exists (
    select 1 from media_catalogue.reconciliation_conflicts rc
    join public.media_items m on m.id = rc.item_id
    where m.legacy_id in ('bk-null-a', 'bk-null-b') and rc.kind = 'rating_disagreement'
  ) then
    raise exception 'Two unrated backup entries produced a false disagreement';
  end if;
  if not exists (
    select 1 from public.media_activity_events e
    join media_catalogue.activity_event_titles t on t.event_id = e.id
    where e.actor_id = pg_temp.cid(2) and e.activity_type = 'priority_removed'
      and t.title_id = (select film_id from p3_titles)
  ) then
    raise exception 'Clearing a Priority Stamp did not record linked activity';
  end if;
end;
$$;

rollback;
