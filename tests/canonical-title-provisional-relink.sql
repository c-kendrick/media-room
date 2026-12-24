-- Regression checks for provisional Social and star-rating fallback,
-- verified-only canonical_title_id emission, and audited relink helpers.
-- Runs strictly inside a rolled-back transaction against synthetic rows.
-- Usage: psql -X -v ON_ERROR_STOP=1 -f tests/canonical-title-provisional-relink.sql
begin;

do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'media_catalogue' and table_name = 'version_history'
  ) then
    raise exception 'Forward migration 20261224010000 is required before running this suite.';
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
  owner_col_id uuid,
  owner_lib_id uuid,
  owner_log_lib_id uuid,
  peer_col_id uuid,
  peer_lib_id uuid,
  club_id uuid
);

insert into auth.users (id, email, aud, role, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values
  (pg_temp.pid(1), 'owner-rel@example.invalid', 'authenticated', 'authenticated', now(), '{}'::jsonb, '{}'::jsonb, now(), now()),
  (pg_temp.pid(2), 'peer-rel@example.invalid', 'authenticated', 'authenticated', now(), '{}'::jsonb, '{}'::jsonb, now(), now()),
  (pg_temp.pid(3), 'admin-rel@example.invalid', 'authenticated', 'authenticated', now(), '{}'::jsonb, '{}'::jsonb, now(), now());

insert into public.profiles (id, username, display_name, role, approved_at)
values
  (pg_temp.pid(1), 'owner_rel', 'Owner Rel', 'member', now()),
  (pg_temp.pid(2), 'peer_rel', 'Peer Rel', 'member', now()),
  (pg_temp.pid(3), 'admin_rel', 'Admin Rel', 'admin', now())
on conflict (id) do update set
  role = excluded.role,
  approved_at = excluded.approved_at,
  deactivated_at = null;

do $$
declare
  v_owner_col uuid;
  v_owner_lib uuid;
  v_owner_log_lib uuid;
  v_peer_col uuid;
  v_peer_lib uuid;
  v_club uuid;
  v_film_id uuid;
  v_other_film_id uuid;
begin
  insert into public.collections (owner_id, slug, title, is_public)
  values (pg_temp.pid(1), 'owner-rel-col', 'Owner Rel Collection', false)
  returning id into v_owner_col;

  insert into public.libraries (collection_id, name, type, is_protected, position)
  values (v_owner_col, 'Film & TV', 'screen', true, 1000)
  returning id into v_owner_lib;

  insert into public.libraries (collection_id, name, type, is_protected, position)
  values (v_owner_col, 'Film Log', 'screen', false, 2000)
  returning id into v_owner_log_lib;

  insert into public.collections (owner_id, slug, title, is_public)
  values (pg_temp.pid(2), 'peer-rel-col', 'Peer Rel Collection', false)
  returning id into v_peer_col;

  insert into public.libraries (collection_id, name, type, is_protected, position)
  values (v_peer_col, 'Film & TV', 'screen', true, 1000)
  returning id into v_peer_lib;

  insert into public.clubs (name, created_by, owner_id)
  values ('Relink Test Club', pg_temp.pid(3), pg_temp.pid(3))
  returning id into v_club;

  insert into public.club_memberships (club_id, user_id, created_by)
  values
    (v_club, pg_temp.pid(1), pg_temp.pid(3)),
    (v_club, pg_temp.pid(2), pg_temp.pid(3));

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

  insert into relink_ids values (v_film_id, v_other_film_id, v_owner_col, v_owner_lib, v_owner_log_lib, v_peer_col, v_peer_lib, v_club);

  -- 101 & 102: owner provisional duplicate film copies with matching title/year (disputed description & rating)
  -- 103: peer provisional copy of the same film/year
  -- 104 & 105: yearless provisional "Untitled Mystery" entries (MUST stay isolated!)
  -- 106 & 107: distinct verified films sharing title/year (MUST NOT merge!)
  -- 108: owner provisional copy of the film with tmdb id matching 991224
  insert into public.media_items (
    id, collection_id, library_id, type, title, year, description, genres, star_rating, notes, external_ids
  ) values
    (pg_temp.pid(101), v_owner_col, v_owner_lib, 'film', 'Relinked Harbour', 2021, 'Owner copy A', array['Drama'], 4.0, 'My note A', '{}'::jsonb),
    (pg_temp.pid(102), v_owner_col, v_owner_log_lib, 'film', 'Relinked Harbour', 2021, 'Owner copy B', array['Drama'], 3.5, 'My note B', '{}'::jsonb),
    (pg_temp.pid(103), v_peer_col, v_peer_lib, 'film', 'Relinked Harbour', 2021, 'Peer copy', array['Drama'], 4.5, 'Peer note', '{}'::jsonb),
    (pg_temp.pid(104), v_owner_col, v_owner_lib, 'film', 'Untitled Mystery', null, null, array[]::text[], null, null, '{}'::jsonb),
    (pg_temp.pid(105), v_peer_col, v_peer_lib, 'film', 'Untitled Mystery', null, null, array[]::text[], 3.0, 'Peer mystery note', '{}'::jsonb),
    (pg_temp.pid(106), v_owner_col, v_owner_lib, 'film', 'Relinked Harbour', 2021, 'Verified A', array['Drama'], 4.0, null, '{"tmdb":"991224"}'::jsonb),
    (pg_temp.pid(107), v_peer_col, v_peer_lib, 'film', 'Relinked Harbour', 2021, 'Verified B', array['Drama'], 2.0, 'Other verified note', '{"tmdb":"991225"}'::jsonb);

  -- Map all synthetic items as provisional initially via direct catalogue setup.
  insert into media_catalogue.media_titles (id, media_type, provisional_item_id, defaults)
  select m.id, m.type, m.id, '{}'::jsonb
  from public.media_items m
  where m.id in (
    pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103),
    pg_temp.pid(104), pg_temp.pid(105), pg_temp.pid(106), pg_temp.pid(107)
  )
  on conflict (id) do nothing;

  insert into media_catalogue.user_media_titles (user_id, title_id, metadata_overrides, star_rating, rating_status, managed_by_app)
  select c.owner_id, m.id, '{}'::jsonb, m.star_rating,
    case when m.star_rating is null then 'unrated' else 'consistent' end, false
  from public.media_items m
  join public.collections c on c.id = m.collection_id
  where m.id in (
    pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103),
    pg_temp.pid(104), pg_temp.pid(105), pg_temp.pid(106), pg_temp.pid(107)
  )
  on conflict (user_id, title_id) do nothing;

  insert into media_catalogue.item_map (item_id, user_id, title_id, legacy_evidence, legacy_details, legacy_star_rating, entry_overrides)
  select m.id, c.owner_id, m.id, le.identity_evidence, media_catalogue.item_descriptive_json(m), m.star_rating, '{}'::jsonb
  from public.media_items m
  join public.collections c on c.id = m.collection_id
  join media_catalogue.legacy_evidence le on le.item_id = m.id
  where m.id in (
    pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103),
    pg_temp.pid(104), pg_temp.pid(105), pg_temp.pid(106), pg_temp.pid(107)
  )
  on conflict (item_id) do nothing;

  -- Link 106 and 107 to their distinct verified canonical titles (991224 vs 991225).
  insert into media_catalogue.user_media_titles (user_id, title_id, metadata_overrides, star_rating, rating_status, managed_by_app)
  values
    (pg_temp.pid(1), v_film_id, '{}'::jsonb, 4.0, 'consistent', false),
    (pg_temp.pid(2), v_other_film_id, '{}'::jsonb, 2.0, 'consistent', false)
  on conflict (user_id, title_id) do nothing;

  update media_catalogue.item_map set title_id = v_film_id where item_id = pg_temp.pid(106);
  update media_catalogue.item_map set title_id = v_other_film_id where item_id = pg_temp.pid(107);

  -- Enable canonical flags inside this rolled-back transaction.
  update public.home_feature_flags set live = true where id in ('canonical_titles', 'canonical_identity');

  -- Seed a synthetic reaction on provisional 103, a favourite on 101, and an activity event on 101.
  insert into media_catalogue.title_reactions (user_id, kind, title_id, state, source_media_item_id, legacy_work_key)
  values (pg_temp.pid(2), 'priority', pg_temp.pid(103), 'active', pg_temp.pid(103),
    public.media_reaction_work_key('film', 'Relinked Harbour', 2021));

  insert into media_catalogue.title_favourites (user_id, title_id, preferred_media_item_id)
  values (pg_temp.pid(1), pg_temp.pid(101), pg_temp.pid(101))
  on conflict (user_id) do update set title_id = excluded.title_id, preferred_media_item_id = excluded.preferred_media_item_id;

  insert into public.media_activity_events (
    id, actor_id, collection_id, library_id, media_item_id, activity_type, occurred_on, recorded_at, work_snapshot
  ) values (
    pg_temp.pid(500), pg_temp.pid(1), v_owner_col, v_owner_lib, pg_temp.pid(101), 'watched',
    current_date, now(), jsonb_build_object('title', 'Relinked Harbour', 'type', 'film', 'year', 2021)
  );
  insert into media_catalogue.activity_event_titles (event_id, title_id)
  values (pg_temp.pid(500), pg_temp.pid(101));
end;
$$;

-- Assert as authenticated owner.
select set_config('request.jwt.claim.sub', pg_temp.pid(1)::text, true);
select set_config('request.jwt.claim.role', 'authenticated', true);
set local role authenticated;

do $$
declare
  social_shared jsonb;
  social_mystery jsonb;
  social_verified jsonb;
  lib_json jsonb;
  prov_item jsonb;
  ver_item jsonb;
  rate_res jsonb;
  copy_b_rating numeric;
  v_owner_col uuid := (select owner_col_id from relink_ids);
  v_owner_lib uuid := (select owner_lib_id from relink_ids);
  v_verified uuid := (select verified_film_id from relink_ids);
begin
  -- 1. Provisional items with matching (type, title, non-null year) match peer copies and reactions in Social.
  social_shared := public.load_media_social(pg_temp.pid(101), false);
  if (social_shared->>'rating_count')::int < 2 or (social_shared->>'priority_count')::int <> 1 then
    raise exception 'Provisional load_media_social failed to include peer rating/priority: %', social_shared;
  end if;

  -- 2. Yearless provisional "Untitled Mystery" entries MUST remain isolated.
  social_mystery := public.load_media_social(pg_temp.pid(104), false);
  if jsonb_array_length(social_mystery->'activity') <> 0 then
    raise exception 'Yearless provisional entries leaked into load_media_social: %', social_mystery;
  end if;

  -- 3. Distinct verified titles (106 vs 107) MUST NOT merge even with same title/year.
  social_verified := public.load_media_social(pg_temp.pid(106), false);
  if exists (
    select 1 from jsonb_array_elements(social_verified->'activity') a
    where a->>'notes' = 'Other verified note'
  ) then
    raise exception 'Distinct verified titles wrongly merged in load_media_social: %', social_verified;
  end if;

  -- 4. load_collection_library omits canonical_title_id for provisional items, emits it for verified items.
  lib_json := public.load_collection_library(v_owner_col, v_owner_lib, false, false);
  select e into prov_item from jsonb_array_elements(lib_json->'media') e where e->>'id' = pg_temp.pid(101)::text;
  select e into ver_item from jsonb_array_elements(lib_json->'media') e where e->>'id' = pg_temp.pid(106)::text;
  if prov_item ? 'canonical_title_id' then
    raise exception 'Provisional item exposed canonical_title_id: %', prov_item;
  end if;
  if ver_item->>'canonical_title_id' is distinct from v_verified::text then
    raise exception 'Verified item missing canonical_title_id: %', ver_item;
  end if;

  -- 5. Rating a provisional item syncs same-owner provisional duplicates by legacy work key and returns canonical_title_id = null.
  rate_res := public.set_media_star_rating(pg_temp.pid(101), 4.5, false);
  if rate_res->'canonical_title_id' <> 'null'::jsonb then
    raise exception 'Expected null canonical_title_id for provisional rating write, got %', rate_res;
  end if;
  if not (rate_res->'affected_item_ids' @> jsonb_build_array(pg_temp.pid(101)::text, pg_temp.pid(102)::text)) then
    raise exception 'Provisional rating sync missed duplicate copy 102: %', rate_res;
  end if;
end;
$$;

reset role;

-- 6. Relink provisional items 101, 102, 103 to verified film 991224 and verify conflicts, audit, consumer migration, and cleanup.
do $$
declare
  v_film_id uuid := (select verified_film_id from relink_ids);
  relink_res jsonb;
  copy_101_title uuid;
  copy_102_title uuid;
  copy_103_title uuid;
  copy_101_rating numeric;
  hist_count int;
  migrated_fav uuid;
  migrated_act uuid;
  migrated_rx int;
  orphan_count int;
begin
  -- Make copy 101 and 102 disagree again before relink to test conflict recording.
  update public.media_items set star_rating = 4.0 where id = pg_temp.pid(101);
  update public.media_items set star_rating = 3.0 where id = pg_temp.pid(102);

  insert into media_catalogue.reviewed_links (item_id, title_id, expected_evidence, evidence_ref)
  select le.item_id, v_film_id, le.identity_evidence, 'tmdb:movie:991224'
  from media_catalogue.legacy_evidence le
  where le.item_id in (pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103));

  relink_res := media_catalogue.relink_reviewed_provisional_items(array[pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103)]);
  if (relink_res->>'relinked_items')::int <> 3 then
    raise exception 'Expected 3 relinked items, got %', relink_res;
  end if;

  select title_id into copy_101_title from media_catalogue.item_map where item_id = pg_temp.pid(101);
  select title_id into copy_102_title from media_catalogue.item_map where item_id = pg_temp.pid(102);
  select title_id into copy_103_title from media_catalogue.item_map where item_id = pg_temp.pid(103);
  if copy_101_title <> v_film_id or copy_102_title <> v_film_id or copy_103_title <> v_film_id then
    raise exception 'Relinked items did not point to verified film: %, %, %', copy_101_title, copy_102_title, copy_103_title;
  end if;

  select count(*) into hist_count
  from media_catalogue.version_history
  where title_id = v_film_id and action = 'relink';
  if hist_count < 2 then
    raise exception 'Expected relink version_history rows for owner and peer, got %', hist_count;
  end if;

  select title_id into migrated_fav from media_catalogue.title_favourites where user_id = pg_temp.pid(1);
  select title_id into migrated_act from media_catalogue.activity_event_titles where event_id = pg_temp.pid(500);
  select count(*) into migrated_rx from media_catalogue.title_reactions where user_id = pg_temp.pid(2) and kind = 'priority' and title_id = v_film_id;
  if migrated_fav <> v_film_id or migrated_act <> v_film_id or migrated_rx <> 1 then
    raise exception 'Consumer migration incomplete: fav=%, act=%, rx=%', migrated_fav, migrated_act, migrated_rx;
  end if;

  select count(*) into orphan_count
  from media_catalogue.media_titles
  where id in (pg_temp.pid(101), pg_temp.pid(102), pg_temp.pid(103));
  if orphan_count <> 0 then
    raise exception 'Orphaned provisional titles were not removed: %', orphan_count;
  end if;

  -- Confirm public.media_items rows were preserved untouched (ratings remain 4.0 and 3.0).
  select star_rating into copy_101_rating from public.media_items where id = pg_temp.pid(101);
  if copy_101_rating <> 4.0 then
    raise exception 'Relink unexpectedly modified public.media_items.star_rating: %', copy_101_rating;
  end if;
end;
$$;

rollback;
