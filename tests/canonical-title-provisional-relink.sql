-- Regression checks for hardened audited relinking, club-scoped corroborated
-- provider relinking, canonical seasonal sync, provisional rating and Social
-- isolation, verified-only ID projection, sanitized shares, and
-- security_invoker public_profiles visibility.
-- Runs strictly inside a rolled-back transaction against synthetic rows.
-- Usage: psql -X -v ON_ERROR_STOP=1 -f tests/canonical-title-provisional-relink.sql
\set ON_ERROR_STOP on
begin;
set local timezone = 'UTC';

do $$
begin
  if not exists (
    select 1 from information_schema.tables
    where table_schema = 'public' and table_name = 'public_profile_directory'
  ) then
    raise exception 'Forward migration 20261224020000 is required before running this suite.';
  end if;
end;
$$;

-- Deterministic synthetic UUIDs scoped to this rolled-back transaction.
create function pg_temp.pid(n integer) returns uuid language sql immutable as $$
  select ('20261224-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

create temp table relink_ids (
  verified_film_id uuid,
  other_verified_film_id uuid,
  prov_film_id uuid,
  prov_tv_same_tmdb_id uuid,
  ambig_film_a_id uuid,
  ambig_film_b_id uuid,
  owner_col_id uuid,
  owner_lib_id uuid,
  owner_log_lib_id uuid,
  owner_deleted_lib_id uuid,
  peer_col_id uuid,
  peer_lib_id uuid,
  outsider_col_id uuid,
  outsider_lib_id uuid,
  open_col_id uuid,
  open_lib_id uuid,
  club_id uuid,
  other_club_id uuid,
  kit_user_id uuid
);
grant select on relink_ids to anon, authenticated, service_role;

-- 1. Security privileges and schema invariants.
do $$
declare
  session_role name;
begin
  foreach session_role in array array['anon', 'authenticated', 'service_role']::name[] loop
    if has_schema_privilege(session_role, 'media_catalogue', 'USAGE')
      or exists (
        select 1 from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'media_catalogue' and (
          has_table_privilege(session_role, c.oid, 'SELECT,INSERT,UPDATE,DELETE')
          or (c.relkind = 'r' and not c.relrowsecurity)
        )
      )
      or exists (
        select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'media_catalogue'
          and (has_function_privilege(session_role, p.oid, 'EXECUTE') or p.prosecdef)
      )
    then
      raise exception 'media_catalogue leaked privilege or definer function to %', session_role;
    end if;
  end loop;

  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'relink_provider_provisional_items'
      and pg_get_function_identity_arguments(p.oid) = 'kind public.media_type, provider_name text, provider_work_id text, target_title_id uuid, target_work_key text, evidence_reference text'
  ) then
    raise exception 'Legacy unscoped 6-arg relink_provider_provisional_items overload must be dropped';
  end if;

  if has_function_privilege('anon', 'public.relink_provider_provisional_items(uuid,uuid,public.media_type,text,text,uuid,text,text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.relink_provider_provisional_items(uuid,uuid,public.media_type,text,text,uuid,text,text)', 'EXECUTE')
    or not has_function_privilege('service_role', 'public.relink_provider_provisional_items(uuid,uuid,public.media_type,text,text,uuid,text,text)', 'EXECUTE')
  then
    raise exception 'relink_provider_provisional_items must be service_role only';
  end if;

  if has_function_privilege('anon', 'public.sync_seasonal_title_metadata(text,text,boolean,jsonb,timestamptz)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.sync_seasonal_title_metadata(text,text,boolean,jsonb,timestamptz)', 'EXECUTE')
    or not has_function_privilege('service_role', 'public.sync_seasonal_title_metadata(text,text,boolean,jsonb,timestamptz)', 'EXECUTE')
  then
    raise exception 'sync_seasonal_title_metadata must be service_role only';
  end if;

  if not exists (
    select 1 from pg_class
    where oid = 'public.public_profiles'::regclass
      and 'security_invoker=true' = any(coalesce(reloptions, array[]::text[]))
  ) then
    raise exception 'public.public_profiles must enable security_invoker = true';
  end if;

  if exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'media_catalogue' and p.proname = 'relink_reviewed_provisional_items'
      and pg_get_function_identity_arguments(p.oid) = 'target_item_ids uuid[]'
  ) then
    raise exception 'Legacy 1-arg media_catalogue.relink_reviewed_provisional_items overload must be dropped';
  end if;

  if not exists (
    select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'media_catalogue' and p.proname = 'relink_reviewed_provisional_items'
      and pg_get_function_identity_arguments(p.oid) = 'target_item_ids uuid[], acting_user_id uuid'
  ) then
    raise exception 'Forward migration 20261224030000 (2-arg relink_reviewed_provisional_items) is required before running this suite.';
  end if;

  if has_table_privilege('anon', 'public.public_profile_directory', 'INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated', 'public.public_profile_directory', 'INSERT,UPDATE,DELETE')
    or has_table_privilege('anon', 'public.public_profiles', 'INSERT,UPDATE,DELETE')
    or has_table_privilege('authenticated', 'public.public_profiles', 'INSERT,UPDATE,DELETE')
  then
    raise exception 'public_profiles / public_profile_directory must be read-only for anon and authenticated';
  end if;
end;
$$;

-- 2. Synthetic accounts with unique usernames (avoids handle_new_user collisions).
insert into auth.users (id, email, aud, role, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  (pg_temp.pid(1), 'owner-rel@example.invalid', 'authenticated', 'authenticated', now(), '{}'::jsonb, '{"username":"rel_owner","display_name":"Owner Rel"}'::jsonb, now(), now()),
  (pg_temp.pid(2), 'peer-rel@example.invalid', 'authenticated', 'authenticated', now(), '{}'::jsonb, '{"username":"rel_peer","display_name":"Peer Rel"}'::jsonb, now(), now()),
  (pg_temp.pid(3), 'admin-rel@example.invalid', 'authenticated', 'authenticated', now(), '{}'::jsonb, '{"username":"rel_admin","display_name":"Admin Rel"}'::jsonb, now(), now()),
  (pg_temp.pid(4), 'outsider-rel@example.invalid', 'authenticated', 'authenticated', now(), '{}'::jsonb, '{"username":"rel_outsider","display_name":"Outsider Rel"}'::jsonb, now(), now()),
  (pg_temp.pid(5), 'other-admin-rel@example.invalid', 'authenticated', 'authenticated', now(), '{}'::jsonb, '{"username":"rel_other_admin","display_name":"Other Admin Rel"}'::jsonb, now(), now()),
  (pg_temp.pid(6), 'inactive-admin-rel@example.invalid', 'authenticated', 'authenticated', now(), '{}'::jsonb, '{"username":"rel_inactive_admin","display_name":"Inactive Admin Rel"}'::jsonb, now(), now()),
  (pg_temp.pid(7), 'open-rel@example.invalid', 'authenticated', 'authenticated', now(), '{}'::jsonb, '{"username":"rel_open","display_name":"Open Rel"}'::jsonb, now(), now()),
  (pg_temp.pid(8), 'kit-rel@example.invalid', 'authenticated', 'authenticated', now(), '{}'::jsonb, '{"username":"rel_kit","display_name":"Kit Rel"}'::jsonb, now(), now());

update public.profiles
set approved_at = now(),
    role = case when id in (pg_temp.pid(3), pg_temp.pid(5), pg_temp.pid(6)) then 'admin'::public.profile_role else 'member'::public.profile_role end,
    deactivated_at = case when id = pg_temp.pid(6) then now() else null end,
    public_collection_enabled = (id = pg_temp.pid(7))
where id in (
  pg_temp.pid(1), pg_temp.pid(2), pg_temp.pid(3), pg_temp.pid(4),
  pg_temp.pid(5), pg_temp.pid(6), pg_temp.pid(7), pg_temp.pid(8)
);

-- 3. Collections, auto-created protected libraries, custom libraries, clubs, share links, and synthetic items.
do $$
declare
  v_owner_col uuid;
  v_owner_lib uuid;
  v_owner_log_lib uuid;
  v_owner_deleted_lib uuid;
  v_peer_col uuid;
  v_peer_lib uuid;
  v_outsider_col uuid;
  v_outsider_lib uuid;
  v_open_col uuid;
  v_open_lib uuid;
  v_kit_user uuid;
  v_club uuid;
  v_other_club uuid;
  v_film_id uuid;
  v_other_film_id uuid;
  v_prov_film_id uuid;
  v_prov_tv_same_tmdb_id uuid;
  v_ambig_a uuid;
  v_ambig_b uuid;
  v_owner_watchlist uuid;
  v_owner_custom_shelf uuid;
  v_outsider_shelf uuid;
  v_open_shelf uuid;
  v_txid xid8 := pg_current_xact_id();
begin
  -- Create collections without stale is_public column; protected default libraries are auto-created by trigger.
  insert into public.collections (owner_id, slug, title)
  values (pg_temp.pid(1), 'owner-rel-col', 'Owner Rel Collection')
  returning id into v_owner_col;

  select id into strict v_owner_lib
  from public.libraries where collection_id = v_owner_col and type = 'screen' and is_protected;

  insert into public.libraries (collection_id, name, type, is_protected, position, item_term_singular, item_term_plural, creator_term)
  values (v_owner_col, 'Film Log', 'screen', false, 2000, 'Film', 'Films', 'Director')
  returning id into v_owner_log_lib;

  insert into public.libraries (collection_id, name, type, is_protected, position, item_term_singular, item_term_plural, creator_term)
  values (v_owner_col, 'Discarded Screen', 'screen', false, 3000, 'Film', 'Films', 'Director')
  returning id into v_owner_deleted_lib;

  insert into public.collections (owner_id, slug, title)
  values (pg_temp.pid(2), 'peer-rel-col', 'Peer Rel Collection')
  returning id into v_peer_col;

  select id into strict v_peer_lib
  from public.libraries where collection_id = v_peer_col and type = 'screen' and is_protected;

  insert into public.collections (owner_id, slug, title)
  values (pg_temp.pid(4), 'outsider-rel-col', 'Outsider Rel Collection')
  returning id into v_outsider_col;

  select id into strict v_outsider_lib
  from public.libraries where collection_id = v_outsider_col and type = 'screen' and is_protected;

  insert into public.collections (owner_id, slug, title)
  values (pg_temp.pid(7), 'open-rel-col', 'Open Rel Collection')
  returning id into v_open_col;

  select id into strict v_open_lib
  from public.libraries where collection_id = v_open_col and type = 'screen' and is_protected;

  select owner_id into v_kit_user from public.collections where slug = 'kits-collection' limit 1;
  if v_kit_user is null then
    v_kit_user := pg_temp.pid(8);
    insert into public.collections (owner_id, slug, title)
    values (v_kit_user, 'kits-collection', 'Kit Synthetic Collection');
  end if;

  insert into public.friendships (user_low, user_high)
  values (least(pg_temp.pid(1), pg_temp.pid(2)), greatest(pg_temp.pid(1), pg_temp.pid(2)));

  insert into public.clubs (name, created_by, owner_id)
  values ('Relink Test Club', pg_temp.pid(3), pg_temp.pid(3))
  returning id into v_club;

  insert into public.clubs (name, created_by, owner_id)
  values ('Other Test Club', pg_temp.pid(5), pg_temp.pid(5))
  returning id into v_other_club;

  insert into public.club_memberships (club_id, user_id, created_by)
  values
    (v_club, pg_temp.pid(1), pg_temp.pid(3)),
    (v_club, pg_temp.pid(2), pg_temp.pid(3)),
    (v_club, pg_temp.pid(3), pg_temp.pid(3)),
    (v_club, pg_temp.pid(6), pg_temp.pid(3)),
    (v_other_club, pg_temp.pid(4), pg_temp.pid(5)),
    (v_other_club, pg_temp.pid(5), pg_temp.pid(5));

  select id into strict v_owner_watchlist
  from public.shelves where collection_id = v_owner_col and library_id = v_owner_lib and is_required;

  insert into public.shelves (id, collection_id, library_id, name, section, is_dated, date_order)
  values
    (pg_temp.pid(40), v_owner_col, v_owner_log_lib, 'Owner Log Shelf', 'screen', false, 'manual'),
    (pg_temp.pid(41), v_outsider_col, v_outsider_lib, 'Outsider Share Shelf', 'screen', false, 'manual'),
    (pg_temp.pid(42), v_open_col, v_open_lib, 'Open Share Shelf', 'screen', false, 'manual');
  v_owner_custom_shelf := pg_temp.pid(40);
  v_outsider_shelf := pg_temp.pid(41);
  v_open_shelf := pg_temp.pid(42);

  insert into public.collection_share_links (collection_id, token, enabled)
  values (v_outsider_col, repeat('c', 64), true);

  v_film_id := media_catalogue.register_verified_title(
    'film', 'tmdb', '991224',
    '{"title":"Relinked Harbour","year":2021,"director":"J. Doe","genres":["Drama"],"runtime":108}'::jsonb,
    'tmdb:movie:991224'
  );
  v_other_film_id := media_catalogue.register_verified_title(
    'film', 'tmdb', '991225',
    '{"title":"Relinked Harbour","year":2021,"director":"A. Other","genres":["Drama"],"runtime":99}'::jsonb,
    'tmdb:movie:991225'
  );
  v_prov_film_id := media_catalogue.register_verified_title(
    'film', 'tmdb', '991230',
    '{"title":"Harbour Beacon","year":2022,"director":"M. Chen","poster_url":"https://image.tmdb.org/t/p/w780/beacon2022.jpg","genres":["Drama"],"runtime":112,"alternate_titles":["The Beacon"]}'::jsonb,
    'tmdb:movie:991230'
  );
  v_prov_tv_same_tmdb_id := media_catalogue.register_verified_title(
    'television', 'tmdb', '991230',
    '{"title":"Beacon Series","year":2022,"creator":"T. Writer","genres":["Mystery"]}'::jsonb,
    'tmdb:tv:991230'
  );
  v_ambig_a := media_catalogue.register_verified_title(
    'film', 'tmdb', '991231',
    '{"title":"Twin Tide","year":2020,"director":"S. Park","poster_url":"https://image.tmdb.org/t/p/w780/twintide.jpg","genres":["Drama"]}'::jsonb,
    'tmdb:movie:991231'
  );
  v_ambig_b := media_catalogue.register_verified_title(
    'film', 'tmdb', '991232',
    '{"title":"Twin Tide","year":2020,"director":"S. Park","poster_url":"https://image.tmdb.org/t/p/w780/twintide.jpg","genres":["Drama"]}'::jsonb,
    'tmdb:movie:991232'
  );

  insert into relink_ids values (
    v_film_id, v_other_film_id, v_prov_film_id, v_prov_tv_same_tmdb_id, v_ambig_a, v_ambig_b,
    v_owner_col, v_owner_lib, v_owner_log_lib, v_owner_deleted_lib,
    v_peer_col, v_peer_lib, v_outsider_col, v_outsider_lib, v_open_col, v_open_lib,
    v_club, v_other_club, v_kit_user
  );

  -- Guard fixture setup from legacy rating triggers collapsing intentional disagreements.
  insert into media_catalogue.rating_sync_context (transaction_id, media_item_id)
  select v_txid, pg_temp.pid(n)
  from unnest(array[101,102,103,104,105,106,107,114,116,117,118,119,120,121,201,202,203,204,205,206,207,208,209,210,301,302]) as n;

  insert into public.media_items (
    id, collection_id, library_id, type, title, year, director, description, poster_url, genres, star_rating, notes, external_ids, deleted_at
  ) values
    -- Set A: explicit reviewed relink with conflicting description & rating (101 vs 102) + peer reaction (103)
    (pg_temp.pid(101), v_owner_col, v_owner_lib, 'film', 'Relinked Harbour', 2021, 'J. Doe', 'Owner copy A', null, array['Drama'], 4.0, 'My note A', '{}'::jsonb, null),
    (pg_temp.pid(102), v_owner_col, v_owner_log_lib, 'film', 'Relinked Harbour', 2021, 'J. Doe', 'Owner copy B', null, array['Drama'], 3.0, 'My note B', '{}'::jsonb, null),
    (pg_temp.pid(103), v_peer_col, v_peer_lib, 'film', 'Relinked Harbour', 2021, 'J. Doe', 'Peer copy', null, array['Drama'], 4.5, 'Peer note', '{}'::jsonb, null),
    -- Set C: yearless provisional duplicates (104, 105, 114), verified pair (106, 107), conflicting providers (116, 117),
    --        empty-external_ids verified item (118) vs conflicting provisional peer (121)
    (pg_temp.pid(104), v_owner_col, v_owner_lib, 'film', 'Untitled Mystery', null, null, null, null, array[]::text[], null, 'Owner mystery note', '{}'::jsonb, null),
    (pg_temp.pid(105), v_peer_col, v_peer_lib, 'film', 'Untitled Mystery', null, null, null, null, array[]::text[], 3.0, 'Peer mystery note', '{}'::jsonb, null),
    (pg_temp.pid(114), v_owner_col, v_owner_log_lib, 'film', 'Untitled Mystery', null, null, null, null, array[]::text[], 2.0, 'Owner second mystery', '{}'::jsonb, null),
    (pg_temp.pid(106), v_owner_col, v_owner_lib, 'film', 'Relinked Harbour', 2021, 'J. Doe', 'Verified A', null, array['Drama'], 4.0, null, '{"tmdb":"991224"}'::jsonb, null),
    (pg_temp.pid(107), v_peer_col, v_peer_lib, 'film', 'Relinked Harbour', 2021, 'A. Other', 'Verified B', null, array['Drama'], 2.0, 'Other verified note', '{"tmdb":"991225"}'::jsonb, null),
    (pg_temp.pid(116), v_owner_col, v_owner_lib, 'film', 'Conflict Film', 2021, null, null, null, array[]::text[], 4.0, null, '{"tmdb":"991240"}'::jsonb, null),
    (pg_temp.pid(117), v_owner_col, v_owner_log_lib, 'film', 'Conflict Film', 2021, null, null, null, array[]::text[], 1.5, null, '{"tmdb":"991241"}'::jsonb, null),
    (pg_temp.pid(118), v_owner_col, v_owner_lib, 'film', 'Relinked Harbour', 2021, 'A. Other', 'Relinked no-ext', null, array['Drama'], 3.5, null, '{}'::jsonb, null),
    (pg_temp.pid(121), v_peer_col, v_peer_lib, 'film', 'Relinked Harbour', 2021, 'A. Other', 'Conflicting prov peer', null, array['Drama'], 1.0, 'Conflicting peer note', '{"tmdb":"991224"}'::jsonb, null),
    -- Stale & conflicting claim items for relink_reviewed_provisional_items
    (pg_temp.pid(119), v_owner_col, v_owner_lib, 'film', 'Stale Review Film', 2021, 'J. Doe', null, null, array[]::text[], null, null, '{}'::jsonb, null),
    (pg_temp.pid(120), v_owner_col, v_owner_lib, 'film', 'Claim Conflict Film', 2021, 'J. Doe', null, null, array[]::text[], null, null, '{"tmdb":"991225"}'::jsonb, null),
    -- Set B: provider relink scope, active-only, corroboration & ambiguity
    (pg_temp.pid(201), v_owner_col, v_owner_lib, 'film', 'Harbour Beacon', 2022, null, 'Exact TMDB ID', null, array['Drama'], 4.0, 'Note 201', '{"tmdb":"991230"}'::jsonb, null),
    (pg_temp.pid(202), v_owner_col, v_owner_log_lib, 'film', 'Harbour Beacon', 2022, 'M. Chen', 'Director match', null, array['Drama'], 4.0, 'Note 202', '{}'::jsonb, null),
    (pg_temp.pid(203), v_peer_col, v_peer_lib, 'film', 'The Beacon', 2022, null, 'Alt title + poster', 'https://image.tmdb.org/t/p/w500/beacon2022.jpg', array['Drama'], 3.5, 'Note 203', '{}'::jsonb, null),
    (pg_temp.pid(204), v_owner_col, v_owner_lib, 'film', 'Harbour Beacon', 2022, 'M. Chen', 'Binned item', null, array['Drama'], null, null, '{}'::jsonb, now()),
    (pg_temp.pid(205), v_owner_col, v_owner_deleted_lib, 'film', 'Harbour Beacon', 2022, 'M. Chen', 'Deleted library item', null, array['Drama'], null, null, '{"tmdb":"991230"}'::jsonb, null),
    (pg_temp.pid(206), v_outsider_col, v_outsider_lib, 'film', 'Harbour Beacon', 2022, 'M. Chen', 'Cross-club item', null, array['Drama'], null, 'Outsider private note', '{"tmdb":"991230"}'::jsonb, null),
    (pg_temp.pid(207), v_owner_col, v_owner_lib, 'film', 'Harbour Beacon', 2022, null, 'Title+year only', null, array['Drama'], null, null, '{}'::jsonb, null),
    (pg_temp.pid(208), v_owner_col, v_owner_lib, 'film', 'Harbour Beacon', 2022, 'Wrong Director', 'Director mismatch', null, array['Drama'], null, null, '{}'::jsonb, null),
    (pg_temp.pid(209), v_owner_col, v_owner_lib, 'film', 'Harbour Beacon', 2022, 'M. Chen', 'Conflicting imdb claim', null, array['Drama'], null, null, '{"imdb":"tt9999999"}'::jsonb, null),
    (pg_temp.pid(210), v_owner_col, v_owner_lib, 'film', 'Twin Tide', 2020, 'S. Park', 'Ambiguous twin', 'https://image.tmdb.org/t/p/w500/twintide.jpg', array['Drama'], null, null, '{}'::jsonb, null),
    -- Share fixture items (verified on outsider & open owner)
    (pg_temp.pid(301), v_outsider_col, v_outsider_lib, 'film', 'Harbour Beacon', 2022, 'M. Chen', null, null, array['Drama'], 5.0, 'Outsider share note', '{"tmdb":"991230"}'::jsonb, null),
    (pg_temp.pid(302), v_open_col, v_open_lib, 'film', 'Harbour Beacon', 2022, 'M. Chen', null, null, array['Drama'], 4.0, 'Open share note', '{"tmdb":"991230"}'::jsonb, null);

  delete from media_catalogue.rating_sync_context where transaction_id = v_txid;

  -- Soft-delete the discarded library after item insert so deleted-library check runs realistically.
  update public.libraries set deleted_at = now() where id = v_owner_deleted_lib;

  -- Shelf placements (verify exact IDs and positions preserved across relinks).
  insert into public.shelf_media_items (shelf_id, media_item_id, position, created_at)
  values
    (v_owner_watchlist, pg_temp.pid(101), 1.5, '2026-06-01T10:00:00Z'),
    (v_owner_custom_shelf, pg_temp.pid(102), 2.5, '2026-06-01T11:00:00Z'),
    (v_outsider_shelf, pg_temp.pid(301), 1.0, '2026-06-01T12:00:00Z'),
    (v_open_shelf, pg_temp.pid(302), 1.0, '2026-06-01T12:30:00Z');

  -- Map all items as provisional initially.
  insert into media_catalogue.media_titles (id, media_type, provisional_item_id, defaults)
  select m.id, m.type, m.id, '{}'::jsonb
  from public.media_items m
  where m.id in (
    pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103), pg_temp.pid(104), pg_temp.pid(105),
    pg_temp.pid(106), pg_temp.pid(107), pg_temp.pid(114), pg_temp.pid(116), pg_temp.pid(117),
    pg_temp.pid(118), pg_temp.pid(119), pg_temp.pid(120), pg_temp.pid(121),
    pg_temp.pid(201), pg_temp.pid(202), pg_temp.pid(203), pg_temp.pid(204), pg_temp.pid(205),
    pg_temp.pid(206), pg_temp.pid(207), pg_temp.pid(208), pg_temp.pid(209), pg_temp.pid(210),
    pg_temp.pid(301), pg_temp.pid(302)
  )
  on conflict (id) do nothing;

  insert into media_catalogue.user_media_titles (user_id, title_id, metadata_overrides, star_rating, rating_status, managed_by_app)
  select c.owner_id, m.id, '{}'::jsonb, m.star_rating,
    case when m.star_rating is null then 'unrated' else 'consistent' end, false
  from public.media_items m
  join public.collections c on c.id = m.collection_id
  where m.id in (
    pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103), pg_temp.pid(104), pg_temp.pid(105),
    pg_temp.pid(106), pg_temp.pid(107), pg_temp.pid(114), pg_temp.pid(116), pg_temp.pid(117),
    pg_temp.pid(118), pg_temp.pid(119), pg_temp.pid(120), pg_temp.pid(121),
    pg_temp.pid(201), pg_temp.pid(202), pg_temp.pid(203), pg_temp.pid(204), pg_temp.pid(205),
    pg_temp.pid(206), pg_temp.pid(207), pg_temp.pid(208), pg_temp.pid(209), pg_temp.pid(210),
    pg_temp.pid(301), pg_temp.pid(302)
  )
  on conflict (user_id, title_id) do nothing;

  insert into media_catalogue.item_map (item_id, user_id, title_id, legacy_evidence, legacy_details, legacy_star_rating, entry_overrides)
  select m.id, c.owner_id, m.id, le.identity_evidence, media_catalogue.item_descriptive_json(m), m.star_rating, '{}'::jsonb
  from public.media_items m
  join public.collections c on c.id = m.collection_id
  join media_catalogue.legacy_evidence le on le.item_id = m.id
  where m.id in (
    pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103), pg_temp.pid(104), pg_temp.pid(105),
    pg_temp.pid(106), pg_temp.pid(107), pg_temp.pid(114), pg_temp.pid(116), pg_temp.pid(117),
    pg_temp.pid(118), pg_temp.pid(119), pg_temp.pid(120), pg_temp.pid(121),
    pg_temp.pid(201), pg_temp.pid(202), pg_temp.pid(203), pg_temp.pid(204), pg_temp.pid(205),
    pg_temp.pid(206), pg_temp.pid(207), pg_temp.pid(208), pg_temp.pid(209), pg_temp.pid(210),
    pg_temp.pid(301), pg_temp.pid(302)
  )
  on conflict (item_id) do nothing;

  -- Link verified fixtures (106 -> 991224; 107 & 118 -> 991225; 301 & 302 -> 991230).
  insert into media_catalogue.user_media_titles (user_id, title_id, metadata_overrides, star_rating, rating_status, managed_by_app)
  values
    (pg_temp.pid(1), v_film_id, '{}'::jsonb, 4.0, 'consistent', false),
    (pg_temp.pid(1), v_other_film_id, '{}'::jsonb, 3.5, 'consistent', false),
    (pg_temp.pid(2), v_other_film_id, '{}'::jsonb, 2.0, 'consistent', false),
    (pg_temp.pid(4), v_prov_film_id, '{}'::jsonb, 5.0, 'consistent', false),
    (pg_temp.pid(7), v_prov_film_id, '{}'::jsonb, 4.0, 'consistent', false)
  on conflict (user_id, title_id) do nothing;

  update media_catalogue.item_map set title_id = v_film_id where item_id = pg_temp.pid(106);
  update media_catalogue.item_map set title_id = v_other_film_id where item_id in (pg_temp.pid(107), pg_temp.pid(118));
  update media_catalogue.item_map set title_id = v_prov_film_id where item_id in (pg_temp.pid(301), pg_temp.pid(302));

  -- Seed consumer links for Set A (reaction, favourite, watchlist request, activity event) and a sealed Wrapped payload.
  insert into media_catalogue.title_reactions (user_id, kind, title_id, state, source_media_item_id, legacy_work_key)
  values (pg_temp.pid(2), 'priority', pg_temp.pid(103), 'active', pg_temp.pid(103),
    public.media_reaction_work_key('film', 'Relinked Harbour', 2021));

  insert into media_catalogue.title_favourites (user_id, title_id, preferred_media_item_id)
  values (pg_temp.pid(1), pg_temp.pid(101), pg_temp.pid(101))
  on conflict (user_id) do update set title_id = excluded.title_id, preferred_media_item_id = excluded.preferred_media_item_id;

  insert into public.watchlist_requests (id, requester_id, target_user_id, media_item_id, request_type, club_id, source_shelf_id, status)
  values (pg_temp.pid(501), pg_temp.pid(2), pg_temp.pid(1), pg_temp.pid(101), 'move_watched_item', v_club, v_owner_watchlist, 'pending');
  insert into media_catalogue.watchlist_request_titles (request_id, title_id)
  values (pg_temp.pid(501), pg_temp.pid(101));

  insert into public.media_activity_events (
    id, actor_id, collection_id, library_id, media_item_id, activity_type, occurred_on, recorded_at, work_snapshot
  ) values (
    pg_temp.pid(500), pg_temp.pid(1), v_owner_col, v_owner_lib, pg_temp.pid(101), 'watched',
    current_date, now(), jsonb_build_object('title', 'Relinked Harbour', 'type', 'film', 'year', 2021)
  );
  insert into media_catalogue.activity_event_titles (event_id, title_id)
  values (pg_temp.pid(500), pg_temp.pid(101));

  insert into wrapped_history.edition_payloads (year, club_id, audience_id, revision, payload)
  values (2026, v_club, pg_temp.pid(1), 1, '{"year":2026,"historical":true,"synthetic":true}'::jsonb)
  on conflict do nothing;

  -- Enable canonical flags inside this rolled-back transaction.
  update public.home_feature_flags set live = true where id in ('canonical_titles', 'canonical_identity', 'seasonal_spotlights');
end;
$$;

-- Snapshot legacy state before any relink runs.
create temp table before_relink_snapshot as
select jsonb_build_object(
  'items', (
    select jsonb_agg(to_jsonb(m) order by m.id)
    from public.media_items m
    where m.id in (pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103))
  ),
  'placements', (
    select jsonb_agg(to_jsonb(s) order by s.shelf_id, s.media_item_id)
    from public.shelf_media_items s
    where s.media_item_id in (pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103))
  ),
  'activity', (
    select jsonb_agg(jsonb_build_object('id', e.id, 'work_snapshot', e.work_snapshot) order by e.id)
    from public.media_activity_events e where e.id = pg_temp.pid(500)
  ),
  'wrapped_payloads', (
    select coalesce(jsonb_agg(to_jsonb(ep) order by ep.year, ep.club_id, ep.audience_id, ep.revision), '[]'::jsonb)
    from wrapped_history.edition_payloads ep
  ),
  'wrapped_journal', (
    select coalesce(jsonb_agg(to_jsonb(j) order by j.revision), '[]'::jsonb)
    from wrapped_history.journal j
  )
) as snap;

-- 4. Provisional Social, yearless isolation, provider-conflict isolation,
--    verified-only IDs, single rating event, and inherit_matching_star_rating.
select set_config('request.jwt.claim.sub', pg_temp.pid(1)::text, true);
select set_config('request.jwt.claim.role', 'authenticated', true);
set local role authenticated;

do $$
declare
  social_shared jsonb;
  social_mystery jsonb;
  social_verified jsonb;
  social_empty_ext_verified jsonb;
  lib_json jsonb;
  prov_item jsonb;
  ver_item jsonb;
  rate_res jsonb;
  yearless_res jsonb;
  conflict_res jsonb;
  rating_114 numeric;
  rating_117 numeric;
  event_count int;
  v_owner_col uuid := (select owner_col_id from relink_ids);
  v_owner_lib uuid := (select owner_lib_id from relink_ids);
  v_verified uuid := (select verified_film_id from relink_ids);
begin
  -- 4a. Provisional shared item matches peer copy & priority reaction.
  social_shared := public.load_media_social(pg_temp.pid(101), false);
  if (social_shared->>'rating_count')::int < 2 or (social_shared->>'priority_count')::int <> 1 then
    raise exception 'Provisional load_media_social failed to include peer rating/priority: %', social_shared;
  end if;

  -- 4b. Yearless provisional entries remain isolated in Social (only target item's own note appears).
  social_mystery := public.load_media_social(pg_temp.pid(104), false);
  if (social_mystery->>'rating_count')::int <> 0
    or exists (
      select 1 from jsonb_array_elements(social_mystery->'activity') a
      where a->>'id' = pg_temp.pid(2)::text
         or a->>'notes' in ('Peer mystery note', 'Owner second mystery')
    )
  then
    raise exception 'Yearless provisional entries leaked into load_media_social: %', social_mystery;
  end if;

  -- 4c. Distinct verified titles (106=991224 vs 107=991225) stay strictly isolated in Social.
  social_verified := public.load_media_social(pg_temp.pid(106), false);
  if exists (
    select 1 from jsonb_array_elements(social_verified->'activity') a
    where a->>'notes' = 'Other verified note'
  ) then
    raise exception 'Distinct verified titles wrongly merged in load_media_social: %', social_verified;
  end if;

  -- 4d. Relinked verified item with empty external_ids stays isolated from conflicting provisional peer.
  social_empty_ext_verified := public.load_media_social(pg_temp.pid(118), false);
  if exists (
    select 1 from jsonb_array_elements(social_empty_ext_verified->'activity') a
    where a->>'notes' = 'Conflicting peer note'
  ) then
    raise exception 'Verified item with empty external_ids leaked conflicting provisional peer: %', social_empty_ext_verified;
  end if;

  -- 4e. load_collection_library omits canonical_title_id for provisional items, emits it for verified items.
  lib_json := public.load_collection_library(v_owner_col, v_owner_lib, false, false);
  select e into prov_item from jsonb_array_elements(lib_json->'media') e where e->>'id' = pg_temp.pid(101)::text;
  select e into ver_item from jsonb_array_elements(lib_json->'media') e where e->>'id' = pg_temp.pid(106)::text;
  if prov_item ? 'canonical_title_id' then
    raise exception 'Provisional item exposed canonical_title_id: %', prov_item;
  end if;
  if ver_item->>'canonical_title_id' is distinct from v_verified::text then
    raise exception 'Verified item missing canonical_title_id: %', ver_item;
  end if;

  -- 4f. Provisional rating syncs matching non-yearless duplicate, returns canonical_title_id = null.
  rate_res := public.set_media_star_rating(pg_temp.pid(101), 4.5, false);
  if rate_res->'canonical_title_id' <> 'null'::jsonb then
    raise exception 'Expected null canonical_title_id for provisional rating write, got %', rate_res;
  end if;
  if not (rate_res->'affected_item_ids' @> jsonb_build_array(pg_temp.pid(101)::text, pg_temp.pid(102)::text)) then
    raise exception 'Provisional rating sync missed duplicate copy 102: %', rate_res;
  end if;

  -- 4g. Yearless provisional rating MUST NOT sync across same-collection yearless duplicate 114.
  yearless_res := public.set_media_star_rating(pg_temp.pid(104), 5.0, false);
  select star_rating into rating_114 from public.media_items where id = pg_temp.pid(114);
  if rating_114 <> 2.0 or yearless_res->'affected_item_ids' <> jsonb_build_array(pg_temp.pid(104)::text) then
    raise exception 'Yearless rating leaked across duplicates: res=%, copy_114=%', yearless_res, rating_114;
  end if;

  -- 4h. Conflicting provider IDs MUST NOT sync across provisional copies (116 vs 117).
  conflict_res := public.set_media_star_rating(pg_temp.pid(116), 5.0, false);
  select star_rating into rating_117 from public.media_items where id = pg_temp.pid(117);
  if rating_117 <> 1.5 or conflict_res->'affected_item_ids' <> jsonb_build_array(pg_temp.pid(116)::text) then
    raise exception 'Conflicting provider IDs synced ratings: res=%, copy_117=%', conflict_res, rating_117;
  end if;
end;
$$;

reset role;

-- 4i. Confirm exactly 1 rating activity event was emitted and inserting a new yearless provisional item MUST NOT inherit sibling 104's rating.
do $$
declare
  event_count int;
  v_inherited numeric;
begin
  select count(*) into event_count
  from public.media_activity_events
  where actor_id = pg_temp.pid(1) and media_item_id = pg_temp.pid(101)
    and activity_type in ('rating_added', 'rating_changed', 'rating_removed');
  if event_count <> 1 then
    raise exception 'Expected exactly 1 rating activity event for provisional sync, got %', event_count;
  end if;

  insert into public.media_items (id, collection_id, library_id, type, title, year, star_rating, external_ids)
  select pg_temp.pid(115), owner_col_id, owner_lib_id, 'film', 'Untitled Mystery', null, null, '{}'::jsonb
  from relink_ids;
  select star_rating into v_inherited from public.media_items where id = pg_temp.pid(115);
  if v_inherited is not null then
    raise exception 'New yearless item inherited sibling rating: %', v_inherited;
  end if;
end;
$$;

-- 5. Sanitized shares omit canonical_title_id and contributor_id while keeping notes.
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claim.role', 'anon', true);

do $$
declare
  shared_snap jsonb;
  open_snap jsonb;
  shared_item jsonb;
  open_item jsonb;
begin
  shared_snap := public.get_shared_collection(repeat('c', 64));
  select e into shared_item from jsonb_array_elements(shared_snap->'media') e where e->>'id' = pg_temp.pid(301)::text;
  if shared_item is null or shared_item ? 'canonical_title_id' or shared_item ? 'contributor_id' or shared_item->>'notes' <> 'Outsider share note' then
    raise exception 'Secure share projection violated invariants: %', shared_item;
  end if;

  open_snap := public.get_public_collection_by_username('rel_open');
  select e into open_item from jsonb_array_elements(open_snap->'media') e where e->>'id' = pg_temp.pid(302)::text;
  if open_item is null or open_item ? 'canonical_title_id' or open_item ? 'contributor_id' or open_item->>'notes' <> 'Open share note' then
    raise exception 'Open account share projection violated invariants: %', open_item;
  end if;
end;
$$;

reset role;

-- 6. Explicit audited relink (Set A): conflicting description AND rating MUST
--    write array[]::text[] into resolved_fields, preserve per-entry values,
--    reject stale/conflicting evidence, migrate consumers, preserve legacy rows,
--    and recover cleanly when owner resolves.
do $$
declare
  v_film_id uuid := (select verified_film_id from relink_ids);
  v_txid xid8 := pg_current_xact_id();
  relink_res jsonb;
  meta_conflicts int;
  rating_conflicts int;
  hist_count int;
  migrated_fav uuid;
  migrated_act uuid;
  migrated_req uuid;
  migrated_rx int;
  orphan_count int;
  stale_title uuid;
  claim_conflict_title uuid;
  after_snap jsonb;
begin
  -- Restore intentional rating disagreement (4.0 vs 3.0) without trigger syncing.
  perform set_config('request.jwt.claim.role', 'service_role', true);
  insert into media_catalogue.rating_sync_context (transaction_id, media_item_id)
  values (v_txid, pg_temp.pid(101)), (v_txid, pg_temp.pid(102));
  update public.media_items set star_rating = 4.0 where id = pg_temp.pid(101);
  update public.media_items set star_rating = 3.0 where id = pg_temp.pid(102);
  delete from media_catalogue.rating_sync_context where transaction_id = v_txid;
  perform set_config('request.jwt.claim.role', '', true);

  -- Update before_relink_snapshot to match the exact pre-relink legacy state.
  update before_relink_snapshot set snap = (
    select jsonb_build_object(
      'items', (select jsonb_agg(to_jsonb(m) order by m.id) from public.media_items m where m.id in (pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103))),
      'placements', (select jsonb_agg(to_jsonb(s) order by s.shelf_id, s.media_item_id) from public.shelf_media_items s where s.media_item_id in (pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103))),
      'activity', (select jsonb_agg(jsonb_build_object('id', e.id, 'work_snapshot', e.work_snapshot) order by e.id) from public.media_activity_events e where e.id = pg_temp.pid(500)),
      'wrapped_payloads', (select coalesce(jsonb_agg(to_jsonb(ep) order by ep.year, ep.club_id, ep.audience_id, ep.revision), '[]'::jsonb) from wrapped_history.edition_payloads ep),
      'wrapped_journal', (select coalesce(jsonb_agg(to_jsonb(j) order by j.revision), '[]'::jsonb) from wrapped_history.journal j)
    )
  );

  -- Stage valid reviews for 101, 102, 103; stale evidence for 119; conflicting work_claims for 120.
  insert into media_catalogue.reviewed_links (item_id, title_id, expected_evidence, evidence_ref)
  select le.item_id, v_film_id, le.identity_evidence, 'tmdb:movie:991224'
  from media_catalogue.legacy_evidence le
  where le.item_id in (pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103), pg_temp.pid(120));

  insert into media_catalogue.reviewed_links (item_id, title_id, expected_evidence, evidence_ref)
  values (pg_temp.pid(119), v_film_id, '{"stale":true}'::jsonb, 'tmdb:movie:991224');

  relink_res := media_catalogue.relink_reviewed_provisional_items(
    array[pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103), pg_temp.pid(119), pg_temp.pid(120)]
  );
  if (relink_res->>'relinked_items')::int <> 3 then
    raise exception 'Expected exactly 3 relinked items (excluding stale 119 and conflicting 120), got %', relink_res;
  end if;

  select title_id into stale_title from media_catalogue.item_map where item_id = pg_temp.pid(119);
  select title_id into claim_conflict_title from media_catalogue.item_map where item_id = pg_temp.pid(120);
  if stale_title = v_film_id or claim_conflict_title = v_film_id then
    raise exception 'Stale or conflicting reviewed links were wrongly relinked: stale=%, conflict=%', stale_title, claim_conflict_title;
  end if;

  select count(*) into meta_conflicts
  from media_catalogue.reconciliation_conflicts
  where item_id in (pg_temp.pid(101), pg_temp.pid(102))
    and kind = 'metadata_disagreement'
    and resolved_fields = array[]::text[]
    and resolved_at is null
    and evidence->'fields' ? 'description';
  select count(*) into rating_conflicts
  from media_catalogue.reconciliation_conflicts
  where item_id in (pg_temp.pid(101), pg_temp.pid(102))
    and kind = 'rating_disagreement'
    and resolved_fields = array[]::text[]
    and resolved_at is null;
  if meta_conflicts <> 2 or rating_conflicts <> 2 then
    raise exception 'Expected 2 metadata and 2 rating conflicts with empty resolved_fields array, got meta=%, rating=%', meta_conflicts, rating_conflicts;
  end if;

  select count(*) into hist_count
  from media_catalogue.version_history
  where title_id = v_film_id and action = 'relink' and actor_id is null;
  if hist_count <> 2 then
    raise exception 'Expected 2 system relink version_history rows with actor_id IS NULL (owner + peer), got %', hist_count;
  end if;

  select title_id into migrated_fav from media_catalogue.title_favourites where user_id = pg_temp.pid(1);
  select title_id into migrated_act from media_catalogue.activity_event_titles where event_id = pg_temp.pid(500);
  select title_id into migrated_req from media_catalogue.watchlist_request_titles where request_id = pg_temp.pid(501);
  select count(*) into migrated_rx from media_catalogue.title_reactions where user_id = pg_temp.pid(2) and kind = 'priority' and title_id = v_film_id;
  if migrated_fav <> v_film_id or migrated_act <> v_film_id or migrated_req <> v_film_id or migrated_rx <> 1 then
    raise exception 'Consumer migration incomplete: fav=%, act=%, req=%, rx=%', migrated_fav, migrated_act, migrated_req, migrated_rx;
  end if;

  select count(*) into orphan_count
  from media_catalogue.media_titles
  where id in (pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103));
  if orphan_count <> 0 then
    raise exception 'Orphaned provisional titles were not removed: %', orphan_count;
  end if;

  select jsonb_build_object(
    'items', (select jsonb_agg(to_jsonb(m) order by m.id) from public.media_items m where m.id in (pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103))),
    'placements', (select jsonb_agg(to_jsonb(s) order by s.shelf_id, s.media_item_id) from public.shelf_media_items s where s.media_item_id in (pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103))),
    'activity', (select jsonb_agg(jsonb_build_object('id', e.id, 'work_snapshot', e.work_snapshot) order by e.id) from public.media_activity_events e where e.id = pg_temp.pid(500)),
    'wrapped_payloads', (select coalesce(jsonb_agg(to_jsonb(ep) order by ep.year, ep.club_id, ep.audience_id, ep.revision), '[]'::jsonb) from wrapped_history.edition_payloads ep),
    'wrapped_journal', (select coalesce(jsonb_agg(to_jsonb(j) order by j.revision), '[]'::jsonb) from wrapped_history.journal j)
  ) into after_snap;
  if after_snap is distinct from (select snap from before_relink_snapshot) then
    raise exception 'Relink altered legacy items, placements, notes, activity snapshots, or Wrapped history!';
  end if;

  -- Retry must be a strict no-op with zero duplicate audit rows.
  relink_res := media_catalogue.relink_reviewed_provisional_items(array[pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103)]);
  if (relink_res->>'relinked_items')::int <> 0
    or (select count(*) from media_catalogue.version_history where title_id = v_film_id and action = 'relink') <> 2
  then
    raise exception 'Relink retry was not idempotent: %', relink_res;
  end if;
end;
$$;

-- 6b. Verify conflicting descriptions and ratings stay visible per entry, then recover cleanly.
select set_config('request.jwt.claim.sub', pg_temp.pid(1)::text, true);
select set_config('request.jwt.claim.role', 'authenticated', true);
set local role authenticated;

do $$
declare
  det_101 jsonb;
  det_102 jsonb;
  ctx jsonb;
  ctx_after jsonb;
  det_101_after jsonb;
  det_102_after jsonb;
begin
  det_101 := public.load_effective_media_details(pg_temp.pid(101), false, false);
  det_102 := public.load_effective_media_details(pg_temp.pid(102), false, false);
  if det_101->>'description' <> 'Owner copy A' or (det_101->>'star_rating')::numeric <> 4.0
    or det_102->>'description' <> 'Owner copy B' or (det_102->>'star_rating')::numeric <> 3.0
  then
    raise exception 'Per-entry conflicting description/rating not preserved: 101=%, 102=%', det_101, det_102;
  end if;

  ctx := public.get_media_item_version_context(pg_temp.pid(101), false);
  if not (ctx->'unresolved_fields' ? 'description')
    or (ctx->>'has_rating_conflict')::boolean is not true
    or jsonb_array_length(ctx->'conflicting_ratings') < 2
  then
    raise exception 'Version context failed to surface conflicts: %', ctx;
  end if;

  perform public.save_media_item_details(pg_temp.pid(101), '{"description":"Resolved synopsis"}'::jsonb, array[]::text[], false, false);
  perform public.set_media_star_rating(pg_temp.pid(101), 4.5, false);

  ctx_after := public.get_media_item_version_context(pg_temp.pid(101), false);
  det_101_after := public.load_effective_media_details(pg_temp.pid(101), false, false);
  det_102_after := public.load_effective_media_details(pg_temp.pid(102), false, false);
  if jsonb_array_length(ctx_after->'unresolved_fields') <> 0
    or (ctx_after->>'has_rating_conflict')::boolean is true
    or det_101_after->>'description' <> 'Resolved synopsis'
    or det_102_after->>'description' <> 'Resolved synopsis'
    or (det_101_after->>'star_rating')::numeric <> 4.5
    or (det_102_after->>'star_rating')::numeric <> 4.5
  then
    raise exception 'Conflict recovery failed: ctx=%, 101=%, 102=%', ctx_after, det_101_after, det_102_after;
  end if;
end;
$$;

reset role;

-- 7. Club-scoped, active-only, corroborated provider relink (Set B), authorization checks,
--    and verified initiating-admin attribution in version_history.actor_id.
set local role service_role;

do $$
declare
  v_club uuid := (select club_id from relink_ids);
  v_prov uuid := (select prov_film_id from relink_ids);
  v_ambig_a uuid := (select ambig_film_a_id from relink_ids);
  v_key text := 'title:' || md5(concat_ws('|', 'film', 'harbour beacon', 2022));
  v_alt_key text := 'title:' || md5(concat_ws('|', 'film', 'the beacon', 2022));
  v_ambig_key text := 'title:' || md5(concat_ws('|', 'film', 'twin tide', 2020));
  res1 jsonb;
  res2 jsonb;
  res_retry jsonb;
  res_ambig jsonb;
  caught boolean;
begin
  -- Reject non-admin, deactivated admin, and admin from another club.
  caught := false;
  begin
    perform public.relink_provider_provisional_items(v_club, pg_temp.pid(1), 'film', 'tmdb', '991230', v_prov, v_key, 'tmdb:movie:991230');
  exception when insufficient_privilege then caught := true; end;
  if not caught then raise exception 'Non-admin was allowed in relink_provider_provisional_items'; end if;

  caught := false;
  begin
    perform public.relink_provider_provisional_items(v_club, pg_temp.pid(6), 'film', 'tmdb', '991230', v_prov, v_key, 'tmdb:movie:991230');
  exception when insufficient_privilege then caught := true; end;
  if not caught then raise exception 'Deactivated admin was allowed in relink_provider_provisional_items'; end if;

  caught := false;
  begin
    perform public.relink_provider_provisional_items(v_club, pg_temp.pid(5), 'film', 'tmdb', '991230', v_prov, v_key, 'tmdb:movie:991230');
  exception when insufficient_privilege then caught := true; end;
  if not caught then raise exception 'Admin from another club was allowed in relink_provider_provisional_items'; end if;

  -- Relink by primary key (matches 201 via TMDB ID, 202 via director corroboration; excludes 204-209).
  res1 := public.relink_provider_provisional_items(v_club, pg_temp.pid(3), 'film', 'tmdb', '991230', v_prov, v_key, 'tmdb:movie:991230');
  if (res1->>'relinked_items')::int <> 2 then
    raise exception 'Expected exactly 2 relinked items (201, 202), got %', res1;
  end if;

  -- Relink by alternate title + TMDB poster corroboration (matches 203).
  res2 := public.relink_provider_provisional_items(v_club, pg_temp.pid(3), 'film', 'tmdb', '991230', v_prov, v_alt_key, 'tmdb:movie:991230');
  if (res2->>'relinked_items')::int <> 1 then
    raise exception 'Expected exactly 1 relinked item (203 via alt title + poster), got %', res2;
  end if;

  -- Retry is strictly idempotent (zero duplicate relinks or audit rows).
  res_retry := public.relink_provider_provisional_items(v_club, pg_temp.pid(3), 'film', 'tmdb', '991230', v_prov, v_key, 'tmdb:movie:991230');
  if (res_retry->>'relinked_items')::int <> 0 then
    raise exception 'Expected 0 on provider relink retry, got %', res_retry;
  end if;

  -- Ambiguous match across two verified titles MUST NOT relink 210.
  res_ambig := public.relink_provider_provisional_items(v_club, pg_temp.pid(3), 'film', 'tmdb', '991231', v_ambig_a, v_ambig_key, 'tmdb:movie:991231');
  if (res_ambig->>'relinked_items')::int <> 0 then
    raise exception 'Ambiguous item 210 was wrongly relinked: %', res_ambig;
  end if;
end;
$$;

reset role;

-- Assert exact Set B outcomes in item_map, provider actor_id attribution,
-- preservation of prior system relink rows (actor_id IS NULL), and explicit-actor reviewed relink.
do $$
declare
  v_film_id uuid := (select verified_film_id from relink_ids);
  v_prov uuid := (select prov_film_id from relink_ids);
  bad_relinked int;
  good_relinked int;
  provider_attributed int;
  provider_total int;
  prior_system_null int;
  manual_res jsonb;
  manual_attributed int;
begin
  select count(*) into good_relinked
  from media_catalogue.item_map
  where item_id in (pg_temp.pid(201), pg_temp.pid(202), pg_temp.pid(203))
    and title_id = v_prov;
  select count(*) into bad_relinked
  from media_catalogue.item_map
  where item_id in (pg_temp.pid(204), pg_temp.pid(205), pg_temp.pid(206), pg_temp.pid(207), pg_temp.pid(208), pg_temp.pid(209), pg_temp.pid(210))
    and title_id = v_prov;
  if good_relinked <> 3 or bad_relinked <> 0 then
    raise exception 'Provider relink scope/evidence assertion failed: good=%, bad=%', good_relinked, bad_relinked;
  end if;

  select count(*), count(*) filter (where actor_id = pg_temp.pid(3))
  into provider_total, provider_attributed
  from media_catalogue.version_history
  where title_id = v_prov and action = 'relink';
  if provider_total <> 2 or provider_attributed <> 2 then
    raise exception 'Expected 2 provider relink audit rows attributed to admin pid(3), got total=%, attributed=%', provider_total, provider_attributed;
  end if;

  select count(*) into prior_system_null
  from media_catalogue.version_history
  where title_id = v_film_id and action = 'relink' and actor_id is null;
  if prior_system_null <> 2 then
    raise exception 'Prior system relink audit rows were altered or lost NULL actor_id: %', prior_system_null;
  end if;

  -- Explicit operator reviewed relink records the supplied actor_id without altering prior rows.
  insert into media_catalogue.reviewed_links (item_id, title_id, expected_evidence, evidence_ref)
  select le.item_id, v_prov, le.identity_evidence, 'manual-review:207'
  from media_catalogue.legacy_evidence le
  where le.item_id = pg_temp.pid(207)
  on conflict (item_id) do nothing;

  manual_res := media_catalogue.relink_reviewed_provisional_items(array[pg_temp.pid(207)], pg_temp.pid(3));
  select count(*) into manual_attributed
  from media_catalogue.version_history
  where title_id = v_prov and action = 'relink' and source_item_id = pg_temp.pid(207) and actor_id = pg_temp.pid(3);
  if (manual_res->>'relinked_items')::int <> 1 or manual_attributed <> 1 then
    raise exception 'Explicit operator relink attribution failed: res=%, attributed=%', manual_res, manual_attributed;
  end if;
end;
$$;

-- 8. Seasonal sync via canonical:<uuid>, untyped title: guard, and interrupted refresh/resume.
set local role service_role;

do $$
declare
  v_prov uuid := (select prov_film_id from relink_ids);
  v_tv uuid := (select prov_tv_same_tmdb_id from relink_ids);
  caught boolean := false;
begin
  perform public.sync_seasonal_title_metadata(
    'canonical:' || v_prov::text, '991230', true,
    '{"genres":["Drama"],"moods":["Cozy"]}'::jsonb, statement_timestamp()
  );

  -- Untyped title: key MUST be ignored (never touches TV title sharing TMDB ID 991230).
  perform public.sync_seasonal_title_metadata(
    'title:' || md5('film|harbour beacon|2022'), '991230', true,
    '{"genres":["Wrong"]}'::jsonb, statement_timestamp()
  );

  -- Mismatched canonical UUID and TMDB ID MUST raise invalid_parameter_value.
  begin
    perform public.sync_seasonal_title_metadata('canonical:' || v_tv::text, '991224', true, null, statement_timestamp());
  exception when invalid_parameter_value then caught := true; end;
  if not caught then raise exception 'Mismatched canonical:<uuid> and TMDB ID was not rejected'; end if;
end;
$$;

reset role;

do $$
declare
  v_prov uuid := (select prov_film_id from relink_ids);
  v_tv uuid := (select prov_tv_same_tmdb_id from relink_ids);
  v_club uuid := (select club_id from relink_ids);
  v_started timestamptz := statement_timestamp() - interval '1 minute';
  v_done_key text := 'film:tmdb:991230';
  v_retry_key text := 'title:' || md5(concat_ws('|', 'film', 'harbour beacon', 2022));
  v_batch_keys text[];
begin
  if not exists (
    select 1 from media_catalogue.seasonal_title_metadata
    where title_id = v_prov and christmas_match = true and shelf_metadata->>'moods' = '["Cozy"]'
  ) then
    raise exception 'sync_seasonal_title_metadata failed for canonical:<uuid>';
  end if;
  if exists (select 1 from media_catalogue.seasonal_title_metadata where title_id = v_tv) then
    raise exception 'Untyped title: key wrongly synced unrelated TV title';
  end if;

  -- Simulate interrupted batch: only completed work key gets shelf_checked_at >= v_started.
  insert into public.seasonal_media_metadata (work_key, tmdb_id, christmas_match, checked_at, shelf_checked_at)
  values (v_done_key, '991230', true, statement_timestamp(), statement_timestamp())
  on conflict (work_key) do update set shelf_checked_at = statement_timestamp();

  -- Verify home_shelf_metadata_batch authorization & retry behavior.
  perform set_config('request.jwt.claim.sub', pg_temp.pid(3)::text, true);
  perform set_config('request.jwt.claim.role', 'authenticated', true);
  execute 'set local role authenticated';
  select coalesce(array_agg(b.work_key), array[]::text[]) into v_batch_keys
  from public.home_shelf_metadata_batch(v_club, null, v_started) b;
  execute 'reset role';

  if v_done_key = any(v_batch_keys) or not (v_retry_key = any(v_batch_keys)) then
    raise exception 'Interrupted refresh resume mismatch: batch_keys=%', v_batch_keys;
  end if;
end;
$$;

-- Verify non-admin, deactivated admin, and other-club admin are rejected by home_shelf_metadata_batch.
set local role authenticated;
do $$
declare
  v_club uuid := (select club_id from relink_ids);
  caught boolean;
begin
  perform set_config('request.jwt.claim.sub', pg_temp.pid(1)::text, true);
  caught := false;
  begin perform 1 from public.home_shelf_metadata_batch(v_club, null, now()); exception when insufficient_privilege then caught := true; end;
  if not caught then raise exception 'Member allowed to call home_shelf_metadata_batch'; end if;

  perform set_config('request.jwt.claim.sub', pg_temp.pid(6)::text, true);
  caught := false;
  begin perform 1 from public.home_shelf_metadata_batch(v_club, null, now()); exception when insufficient_privilege then caught := true; end;
  if not caught then raise exception 'Deactivated admin allowed to call home_shelf_metadata_batch'; end if;

  perform set_config('request.jwt.claim.sub', pg_temp.pid(5)::text, true);
  caught := false;
  begin perform 1 from public.home_shelf_metadata_batch(v_club, null, now()); exception when insufficient_privilege then caught := true; end;
  if not caught then raise exception 'Other-club admin allowed to call home_shelf_metadata_batch'; end if;
end;
$$;
reset role;

-- Confirm get_home_shelf_catalogue surfaces synced seasonal metadata for canonical title.
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.pid(1)::text, true);
do $$
declare
  v_club uuid := (select club_id from relink_ids);
  v_prov uuid := (select prov_film_id from relink_ids);
  cat jsonb;
begin
  cat := public.get_home_shelf_catalogue(v_club, false, false);
  if not exists (
    select 1 from jsonb_array_elements(cat) row
    where row->>'canonicalTitleId' = v_prov::text
      and (row->>'christmasMatch')::boolean = true
      and row->'metadata'->'moods' @> '["Cozy"]'::jsonb
  ) then
    raise exception 'get_home_shelf_catalogue missing synced canonical metadata: %', cat;
  end if;
end;
$$;
reset role;

-- 9. public.public_profiles security_invoker visibility & trigger sync checks.
update public.profiles set display_name = 'Peer Renamed' where id = pg_temp.pid(2);

-- Anonymous visibility: ONLY Kit profile visible in public_profiles; 0 rows in profiles.
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claim.role', 'anon', true);
set local role anon;
do $$
declare
  v_kit uuid := (select kit_user_id from relink_ids);
  anon_ids uuid[];
  prof_cnt int;
begin
  select coalesce(array_agg(id), array[]::uuid[]) into anon_ids from public.public_profiles;
  select count(*) into prof_cnt from public.profiles;
  if prof_cnt <> 0 then
    raise exception 'anon read % rows from public.profiles', prof_cnt;
  end if;
  if exists (select 1 from unnest(anon_ids) id where id <> v_kit) or not (v_kit = any(anon_ids)) then
    raise exception 'anon public_profiles visibility mismatch: got %, expected only %', anon_ids, v_kit;
  end if;
end;
$$;
reset role;

-- Authenticated owner visibility: sees self, friend/club peer (with renamed display_name), club admin, and Kit; NOT outsider/inactive/open.
select set_config('request.jwt.claim.sub', pg_temp.pid(1)::text, true);
select set_config('request.jwt.claim.role', 'authenticated', true);
set local role authenticated;
do $$
declare
  v_kit uuid := (select kit_user_id from relink_ids);
  seen_ids uuid[];
  peer_name text;
  prof_ids uuid[];
begin
  select coalesce(array_agg(id), array[]::uuid[]) into seen_ids from public.public_profiles;
  select display_name into peer_name from public.public_profiles where id = pg_temp.pid(2);
  select coalesce(array_agg(id), array[]::uuid[]) into prof_ids from public.profiles;
  if prof_ids <> array[pg_temp.pid(1)] then
    raise exception 'owner public.profiles leaked other rows: %', prof_ids;
  end if;
  if not (seen_ids @> array[pg_temp.pid(1), pg_temp.pid(2), pg_temp.pid(3), v_kit])
    or seen_ids && array[pg_temp.pid(4), pg_temp.pid(5), pg_temp.pid(6), pg_temp.pid(7)]
    or peer_name <> 'Peer Renamed'
  then
    raise exception 'owner public_profiles visibility or trigger sync mismatch: seen=%, peer_name=%', seen_ids, peer_name;
  end if;
end;
$$;
reset role;

-- Authenticated active admin sees all active fixture profiles, excludes deactivated admin.
select set_config('request.jwt.claim.sub', pg_temp.pid(3)::text, true);
select set_config('request.jwt.claim.role', 'authenticated', true);
set local role authenticated;
do $$
declare
  seen_ids uuid[];
begin
  select coalesce(array_agg(id), array[]::uuid[]) into seen_ids from public.public_profiles;
  if not (seen_ids @> array[pg_temp.pid(1), pg_temp.pid(2), pg_temp.pid(3), pg_temp.pid(4), pg_temp.pid(5), pg_temp.pid(7)])
    or pg_temp.pid(6) = any(seen_ids)
  then
    raise exception 'admin public_profiles visibility mismatch: seen=%', seen_ids;
  end if;
end;
$$;
reset role;

rollback;
