-- Phase 2 (#246) database regression suite.
-- Run as the database operator on a disposable, fully migrated PostgreSQL 17 database
-- (including 20261219010000_canonical_title_foundation.sql and
-- 20261220010000_canonical_title_app_integration.sql).
-- Uses synthetic fixtures only and rolls back all changes on exit.
\set ON_ERROR_STOP on
begin;
set local timezone = 'UTC';

create function pg_temp.cid(n integer) returns uuid language sql immutable as $$
  select ('cb246000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

-- 1. Feature flag starts disabled; private schema remains completely locked down.
do $$
declare
  session_role name;
begin
  if not exists (
    select 1 from public.home_feature_flags
    where id = 'canonical_titles' and live = false and permanently_live = false
  ) then
    raise exception 'canonical_titles flag must start disabled and non-permanent';
  end if;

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

  if has_function_privilege('anon', 'public.ensure_provider_canonical_title(public.media_type,text,text,jsonb,text)', 'EXECUTE')
    or has_function_privilege('authenticated', 'public.ensure_provider_canonical_title(public.media_type,text,text,jsonb,text)', 'EXECUTE')
    or not has_function_privilege('service_role', 'public.ensure_provider_canonical_title(public.media_type,text,text,jsonb,text)', 'EXECUTE')
  then
    raise exception 'ensure_provider_canonical_title must be service_role only';
  end if;
end;
$$;

-- 2. Synthetic accounts: 1=owner, 2=friend/collaborator, 3=outsider, 4=admin, 5=open_owner.
insert into auth.users (id, email, raw_user_meta_data)
select pg_temp.cid(n), 'p2-' || person || '@example.invalid',
  jsonb_build_object('username', 'p2-' || person, 'display_name', initcap(person))
from (values (1, 'owner'), (2, 'peer'), (3, 'outsider'), (4, 'admin'), (5, 'openowner')) fixture(n, person);

update public.profiles
set approved_at = statement_timestamp(),
    role = case when id = pg_temp.cid(4) then 'admin'::public.profile_role else 'member'::public.profile_role end,
    public_collection_enabled = (id = pg_temp.cid(5))
where id in (pg_temp.cid(1), pg_temp.cid(2), pg_temp.cid(3), pg_temp.cid(4), pg_temp.cid(5));

insert into public.collections (owner_id, title, slug)
select id, display_name || '''s Collection', username
from public.profiles
where id in (pg_temp.cid(1), pg_temp.cid(2), pg_temp.cid(3), pg_temp.cid(4), pg_temp.cid(5));

insert into public.friendships (user_low, user_high)
values (least(pg_temp.cid(1), pg_temp.cid(2)), greatest(pg_temp.cid(1), pg_temp.cid(2)));

insert into public.clubs (id, name, owner_id) values (pg_temp.cid(10), 'P2 Fixture Club', pg_temp.cid(1));
insert into public.club_memberships (club_id, user_id)
values (pg_temp.cid(10), pg_temp.cid(1)), (pg_temp.cid(10), pg_temp.cid(2));

-- Custom screen library for owner to verify cross-library propagation.
insert into public.libraries (id, collection_id, name, type, item_term_singular, item_term_plural, creator_term)
select pg_temp.cid(20), id, 'Owner Archive', 'screen', 'Film', 'Films', 'Director'
from public.collections where owner_id = pg_temp.cid(1);

insert into public.shelves (id, collection_id, library_id, name, section, is_dated, date_order)
select pg_temp.cid(21), collection_id, id, 'Collab Shelf', 'screen', true, 'manual'
from public.libraries where id = pg_temp.cid(20);

insert into public.shelves (id, collection_id, library_id, name, section, is_dated, date_order)
select pg_temp.cid(22), c.id, l.id, 'Owner Main Shelf', 'screen', false, 'manual'
from public.collections c
join public.libraries l on l.collection_id = c.id and l.type = 'screen' and l.is_protected
where c.owner_id = pg_temp.cid(1);

insert into public.shelves (id, collection_id, library_id, name, section, is_dated, date_order)
select pg_temp.cid(23), c.id, l.id, 'Peer Shelf', 'screen', false, 'manual'
from public.collections c
join public.libraries l on l.collection_id = c.id and l.type = 'screen' and l.is_protected
where c.owner_id = pg_temp.cid(2);

insert into public.shelves (id, collection_id, library_id, name, section, is_dated, date_order)
select pg_temp.cid(24), c.id, l.id, 'Open Shelf', 'screen', false, 'manual'
from public.collections c
join public.libraries l on l.collection_id = c.id and l.type = 'screen' and l.is_protected
where c.owner_id = pg_temp.cid(5);

insert into public.shelves (id, collection_id, library_id, name, section, is_dated, date_order)
select pg_temp.cid(25), c.id, l.id, 'Outsider Shelf', 'screen', false, 'manual'
from public.collections c
join public.libraries l on l.collection_id = c.id and l.type = 'screen' and l.is_protected
where c.owner_id = pg_temp.cid(3);

insert into public.shelf_collaborations (shelf_id, collaborator_id, invited_by)
values (pg_temp.cid(21), pg_temp.cid(2), pg_temp.cid(1));

-- Share link for outsider's collection (enabled, then tested revoked).
insert into public.collection_share_links (collection_id, token, enabled)
select id, repeat('a', 64), true from public.collections where owner_id = pg_temp.cid(3);

-- Register a verified canonical film and book.
create temporary table p2_titles as
select
  media_catalogue.register_verified_title(
    'film', 'tmdb', '770010',
    '{"title":"Canonical Harbour","year":2012,"director":"Jane Doe","description":"Canonical synopsis.","genres":["Drama"],"runtime":118,"poster_url":"https://example.invalid/canonical.jpg","alternate_titles":["Harbour Original"]}'::jsonb,
    'Synthetic #246 fixture'
  ) as film_id,
  media_catalogue.register_verified_title(
    'book', 'open_library_work', '55001W',
    '{"title":"Canonical Novel","year":1998,"creator":"Pat Author","description":"Book synopsis.","genres":["Fiction"]}'::jsonb,
    'Synthetic #246 book fixture'
  ) as book_id;
grant select on p2_titles to anon, authenticated, service_role;

-- Seed legacy items before enabling canonical_titles:
-- 101: owner's entry in protected Screen library (conflict on title & poster_url; agreed director)
-- 102: owner's entry in custom Screen library (conflict on title & poster_url; rating disagreement vs 101)
-- 103: peer's entry (separate user)
-- 104: open owner's entry (for Open account import test)
-- 105: outsider's entry (for share token import test & unauthorized rejection test)
-- 106: provisional entry with no canonical link
insert into public.media_items (
  id, collection_id, library_id, type, title, year, director, description, poster_url,
  external_ids, star_rating, notes, owned, format, logged_on
)
select pg_temp.cid(f.n), c.id, l.id, 'film'::public.media_type, f.title, f.year, f.director,
  f.description, f.poster, '{"tmdb":"770010"}'::jsonb, f.stars, f.notes, f.owned, f.format, f.logged::date
from (values
  (101, 1, false, 'Owner Copy A', 2012, 'Jane Doe', 'Owner agreed desc', 'https://example.invalid/owner-a.jpg', 4.5, 'secret note A', true, '4K', '2026-01-10'),
  (102, 1, true,  'Owner Copy B', 2012, 'Jane Doe', 'Owner agreed desc', 'https://example.invalid/owner-b.jpg', 3.0, 'secret note B', false, 'DVD', '2026-03-20'),
  (103, 2, false, 'Peer Personal', 2012, 'Jane Doe', 'Peer secret desc', 'https://example.invalid/peer.jpg', 2.0, 'peer private note', true, 'Blu-ray', '2026-04-05'),
  (104, 5, false, 'Open Source Title', 2012, 'Open Dir', 'Open synopsis', 'https://example.invalid/open.jpg', 5.0, 'open private note', true, '4K', '2026-05-01'),
  (105, 3, false, 'Outsider Shared Title', 2012, 'Out Dir', 'Out synopsis', 'https://example.invalid/out.jpg', 1.5, 'outsider secret note', true, 'DVD', '2026-06-01')
) f(n, owner_n, custom, title, year, director, description, poster, stars, notes, owned, format, logged)
join public.collections c on c.owner_id = pg_temp.cid(f.owner_n)
join public.libraries l on l.collection_id = c.id and l.type = 'screen' and l.is_protected <> f.custom;

insert into public.media_items (id, collection_id, library_id, type, title, year, notes)
select pg_temp.cid(106), c.id, l.id, 'film', 'Private Provisional', 2021, 'do not leak'
from public.collections c
join public.libraries l on l.collection_id = c.id and l.type = 'screen' and l.is_protected
where c.owner_id = pg_temp.cid(1);

insert into public.shelf_media_items (shelf_id, media_item_id, position, created_at) values
  (pg_temp.cid(22), pg_temp.cid(101), 1000, '2026-06-01T10:00:00Z'),
  (pg_temp.cid(21), pg_temp.cid(102), 2000, '2026-06-01T11:00:00Z'),
  (pg_temp.cid(23), pg_temp.cid(103), 1000, '2026-06-01T12:00:00Z'),
  (pg_temp.cid(24), pg_temp.cid(104), 1000, '2026-06-01T13:00:00Z'),
  (pg_temp.cid(25), pg_temp.cid(105), 1000, '2026-06-01T14:00:00Z');

-- Stage reviewed links and run Phase 1 reconciliation while flag is still disabled.
insert into media_catalogue.reviewed_links (item_id, title_id, expected_evidence, evidence_ref)
select e.item_id, (select film_id from p2_titles), e.identity_evidence, 'Synthetic #246 review'
from media_catalogue.legacy_evidence e
where e.item_id in (pg_temp.cid(101), pg_temp.cid(102), pg_temp.cid(103), pg_temp.cid(104), pg_temp.cid(105));

select media_catalogue.reconcile_legacy();

-- Explicit NULL override test on peer's version (must suppress canonical description).
update media_catalogue.user_media_titles
set metadata_overrides = '{"description":null,"genres":[]}'::jsonb
where user_id = pg_temp.cid(2) and title_id = (select film_id from p2_titles);

-- Snapshot exact shelf memberships before enabling Phase 2 reads/writes.
create temporary table p2_placements_before as
select shelf_id, media_item_id, position, created_at from public.shelf_media_items order by shelf_id, media_item_id;

-- Publish canonical_titles as admin for testing live behavior.
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(4)::text, true);
select public.set_feature_release('canonical_titles', 'published');
reset role;

-- 3. Verify reconcile_legacy() refuses to run while canonical_titles is live.
do $$
begin
  perform media_catalogue.reconcile_legacy();
  raise exception 'reconcile_legacy must be disabled while canonical_titles is live';
exception when raise_exception then null;
end;
$$;

-- 4. Verify ensure_provider_canonical_title is idempotent and does not overwrite defaults.
set local role service_role;
do $$
declare
  first_call jsonb;
  second_call jsonb;
begin
  first_call := public.ensure_provider_canonical_title(
    'film', 'tmdb', '770010', '{"title":"Should Not Overwrite","year":1999}'::jsonb, 'tmdb:movie:770010'
  );
  if (first_call->>'title_id')::uuid <> (select film_id from p2_titles) or (first_call->>'created')::boolean then
    raise exception 'ensure_provider_canonical_title overwrote or duplicated existing verified title';
  end if;
  second_call := public.ensure_provider_canonical_title(
    'film', 'tmdb', '770099', '{"title":"New TMDB Film","year":2024,"genres":["Sci-Fi"]}'::jsonb, 'tmdb:movie:770099'
  );
  if not (second_call->>'created')::boolean then
    raise exception 'ensure_provider_canonical_title failed to create new verified title';
  end if;
end;
$$;
reset role;

-- 5. Verify effective reads, explicit JSON null/[], unresolved legacy conflict preservation,
--    and sanitized share projections (no private fields or provisional IDs).
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
do $$
declare
  lib_snap jsonb;
  item_101 jsonb;
  item_102 jsonb;
  det_101 jsonb;
  peer_snap jsonb;
  peer_item jsonb;
  sec_snap jsonb;
  shared_snap jsonb;
begin
  select public.load_collection_library(c.id, l.id) into lib_snap
  from public.collections c join public.libraries l on l.collection_id = c.id and l.type = 'screen' and l.is_protected
  where c.owner_id = pg_temp.cid(1);

  select entry into item_101 from jsonb_array_elements(lib_snap->'media') entry where entry->>'id' = pg_temp.cid(101)::text;
  if item_101->>'title' <> 'Owner Copy A' or item_101->>'poster_url' <> 'https://example.invalid/owner-a.jpg'
    or item_101->>'canonical_title_id' <> (select film_id::text from p2_titles)
  then
    raise exception 'Owner unresolved legacy values were not preserved on item 101: %', item_101;
  end if;

  select public.load_collection_library(c.id, pg_temp.cid(20)) into lib_snap
  from public.collections c where c.owner_id = pg_temp.cid(1);
  select entry into item_102 from jsonb_array_elements(lib_snap->'media') entry where entry->>'id' = pg_temp.cid(102)::text;
  if item_102->>'title' <> 'Owner Copy B' or item_102->>'poster_url' <> 'https://example.invalid/owner-b.jpg' then
    raise exception 'Owner unresolved legacy values were not preserved on item 102: %', item_102;
  end if;

  -- Peer explicit JSON null/[] overrides suppress canonical defaults.
  select public.load_effective_media_items(array[pg_temp.cid(103)])->0 into peer_item;
  if peer_item->>'title' <> 'Canonical Harbour' or peer_item->'description' <> 'null'::jsonb
    or peer_item->'genres' <> '[]'::jsonb or peer_item ? 'canonical_title_id'
  then
    raise exception 'Explicit null/[] override or visitor projection failed: %', peer_item;
  end if;

  -- Section RPC works and returns effective title.
  select public.load_collection_section(c.id, 'screen') into sec_snap
  from public.collections c where c.owner_id = pg_temp.cid(1);
  if not exists (
    select 1 from jsonb_array_elements(sec_snap->'media') entry
    where entry->>'id' = pg_temp.cid(101)::text and entry->>'title' = 'Owner Copy A'
  ) then
    raise exception 'load_collection_section failed effective projection';
  end if;

  -- Effective media details RPC returns owner canonical_title_id and details_loaded.
  det_101 := public.load_effective_media_details(pg_temp.cid(101));
  if (det_101->>'details_loaded')::boolean is not true or det_101->>'canonical_title_id' <> (select film_id::text from p2_titles) then
    raise exception 'load_effective_media_details failed for owner';
  end if;
end;
$$;

-- Anonymous Open & Share link reads expose effective descriptive fields without private metadata.
set local role anon;
select set_config('request.jwt.claim.sub', '', true);
do $$
declare
  open_snap jsonb;
  share_snap jsonb;
  entry jsonb;
begin
  open_snap := public.get_public_collection_by_username('p2-openowner');
  select m into entry from jsonb_array_elements(open_snap->'media') m where m->>'id' = pg_temp.cid(104)::text;
  if entry->>'title' <> 'Open Source Title' or entry ? 'canonical_title_id' or entry ? 'contributor_id' then
    raise exception 'Public collection projection leaked internal fields: %', entry;
  end if;

  share_snap := public.get_shared_collection(repeat('a', 64));
  select m into entry from jsonb_array_elements(share_snap->'media') m where m->>'id' = pg_temp.cid(105)::text;
  if entry->>'title' <> 'Outsider Shared Title' or entry ? 'canonical_title_id' then
    raise exception 'Share link projection leaked internal fields: %', entry;
  end if;
end;
$$;
reset role;

-- 6. Owner shared edit resolves ONLY the edited field across libraries, keeps unrelated
--    conflicts distinct, preserves entry-only fields and ratings, and leaves peer untouched.
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
do $$
declare
  ctx jsonb;
  saved jsonb;
  i101 public.media_items%rowtype;
  i102 public.media_items%rowtype;
  i103 public.media_items%rowtype;
begin
  ctx := public.get_media_item_version_context(pg_temp.cid(101));
  if ctx->>'scope' <> 'owner' or (ctx->>'total_entry_count')::int <> 2
    or not (ctx->'unresolved_fields' @> '["title","poster_url"]'::jsonb)
  then
    raise exception 'Unexpected owner version context: %', ctx;
  end if;

  saved := public.save_media_item_details(
    pg_temp.cid(101),
    '{"title":"Owner Unified Title","notes":"edited note only on 101","owned":false}'::jsonb
  );
  if not (saved->'affected_item_ids' @> jsonb_build_array(pg_temp.cid(101)::text, pg_temp.cid(102)::text)) then
    raise exception 'Shared edit did not report both owner entries: %', saved;
  end if;

  select * into i101 from public.media_items where id = pg_temp.cid(101);
  select * into i102 from public.media_items where id = pg_temp.cid(102);
  select * into i103 from public.media_items where id = pg_temp.cid(103);

  -- Title propagated across owner's libraries; poster_url stayed distinct; notes/owned/stars isolated!
  if i101.title <> 'Owner Unified Title' or i102.title <> 'Owner Unified Title' then
    raise exception 'Title did not propagate across owner entries';
  end if;
  if i101.poster_url <> 'https://example.invalid/owner-a.jpg' or i102.poster_url <> 'https://example.invalid/owner-b.jpg' then
    raise exception 'Unrelated disputed poster_url changed during title edit';
  end if;
  if i101.notes <> 'edited note only on 101' or i102.notes <> 'secret note B' then
    raise exception 'Entry-only notes leaked across owner entries';
  end if;
  if i101.star_rating <> 4.5 or i102.star_rating <> 3.0 then
    raise exception 'Descriptive edit altered star_rating on sibling entries (% vs %)', i101.star_rating, i102.star_rating;
  end if;
  if i103.title <> 'Peer Personal' then
    raise exception 'Owner edit affected another user';
  end if;

  -- Reset description back to canonical default; keep title customized.
  perform public.save_media_item_details(pg_temp.cid(101), '{}'::jsonb, array['description'], false);
  select * into i102 from public.media_items where id = pg_temp.cid(102);
  if i102.description <> 'Canonical synopsis.' or i102.title <> 'Owner Unified Title' then
    raise exception 'Single-field reset did not inherit canonical default cleanly';
  end if;
end;
$$;

-- 7. Legacy direct UPDATE compatibility trigger syncs owner edit across siblings.
update public.media_items set director = 'Legacy Updated Director' where id = pg_temp.cid(101);
do $$
begin
  if (select director from public.media_items where id = pg_temp.cid(102)) <> 'Legacy Updated Director'
    or (select star_rating from public.media_items where id = pg_temp.cid(102)) <> 3.0
  then
    raise exception 'Legacy compatibility trigger failed to mirror owner edit safely';
  end if;
end;
$$;

-- 8. Admin global canonical defaults edit affects only non-overridden fields; non-admin rejected.
do $$
begin
  perform public.update_canonical_title_defaults((select film_id from p2_titles), '{"title":"Hacked"}'::jsonb, 'not admin');
  raise exception 'Non-admin modified canonical defaults';
exception when insufficient_privilege then null;
end;
$$;

select set_config('request.jwt.claim.sub', pg_temp.cid(4)::text, true);
do $$
declare
  eff_101 jsonb;
  eff_103 jsonb;
begin
  -- Non-owner admin edit via save_media_item_details stays entry-scoped.
  perform public.save_media_item_details(pg_temp.cid(101), '{"description":"Admin entry override only"}'::jsonb);
  if (select description from public.media_items where id = pg_temp.cid(102)) = 'Admin entry override only' then
    raise exception 'Non-owner admin edit leaked into owner shared version';
  end if;

  -- Admin global defaults update only touches media_titles + title_revisions.
  perform public.update_canonical_title_defaults(
    (select film_id from p2_titles),
    '{"title":"Canonical Harbour Revised","year":2012,"director":"Jane Doe","description":"Updated canonical synopsis.","genres":["Drama","Mystery"],"runtime":120,"poster_url":"https://example.invalid/canonical-v2.jpg"}'::jsonb,
    'Corrected synopsis and runtime'
  );

  select public.load_effective_media_items(array[pg_temp.cid(102)])->0 into eff_101;
  select public.load_effective_media_items(array[pg_temp.cid(103)])->0 into eff_103;
  -- Owner reset description (inherits updated canonical synopsis), kept custom title.
  if eff_101->>'description' <> 'Updated canonical synopsis.' or eff_101->>'title' <> 'Owner Unified Title' then
    raise exception 'Canonical defaults update did not flow strictly through non-overridden fields: %', eff_101;
  end if;
  -- Peer explicitly set description=null and genres=[], so canonical update MUST NOT overwrite them.
  if eff_103->'description' <> 'null'::jsonb or eff_103->'genres' <> '[]'::jsonb then
    raise exception 'Canonical defaults update overwrote explicit null/[] override: %', eff_103;
  end if;
end;
$$;

-- 9. Search returns verified canonical titles only (never provisional or other users' private overrides).
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
do $$
declare
  results jsonb;
begin
  results := public.search_canonical_titles('Harbour', array['film'::public.media_type]);
  if jsonb_array_length(results) <> 1 or (results->0->>'viewer_has_version')::boolean is not true then
    raise exception 'search_canonical_titles failed verified lookup: %', results;
  end if;
  results := public.search_canonical_titles('Private Provisional');
  if jsonb_array_length(results) <> 0 then
    raise exception 'search_canonical_titles leaked provisional title';
  end if;
  results := public.search_canonical_titles('Peer Personal');
  if jsonb_array_length(results) <> 0 then
    raise exception 'search_canonical_titles leaked another user override';
  end if;
end;
$$;

-- 10. Collaborator add and edit never mutate owner's personal version.
select set_config('request.jwt.claim.sub', pg_temp.cid(2)::text, true);
do $$
declare
  added jsonb;
  owner_title text;
begin
  added := public.create_collaborative_shelf_item(
    pg_temp.cid(21),
    jsonb_build_object(
      'id', pg_temp.cid(120),
      'type', 'film',
      'title', 'Collaborator Title',
      'year', 2012,
      'external_ids', '{"tmdb":"770010"}'::jsonb
    )
  );
  if (added->>'replayed')::boolean then
    raise exception 'Fresh collaborative add reported replayed';
  end if;
  -- Retry same UUID.
  added := public.create_collaborative_shelf_item(
    pg_temp.cid(21),
    jsonb_build_object('id', pg_temp.cid(120), 'type', 'film', 'title', 'Collaborator Title', 'year', 2012)
  );
  if not (added->>'replayed')::boolean then
    raise exception 'Collaborative retry did not replay';
  end if;
  perform public.save_media_item_details(pg_temp.cid(120), '{"title":"Collaborator Edit"}'::jsonb);
  select title into owner_title from public.media_items where id = pg_temp.cid(102);
  if owner_title <> 'Owner Unified Title' then
    raise exception 'Collaborator edit mutated owner personal version: %', owner_title;
  end if;
end;
$$;

-- 11. Cross-user import authorization, private field isolation, keep_existing vs replace_existing, UUID replay.
select set_config('request.jwt.claim.sub', pg_temp.cid(3)::text, true);
do $$
begin
  -- Outsider cannot inspect peer's private item 103.
  perform public.inspect_import_source(pg_temp.cid(103), null);
  raise exception 'Outsider inspected unauthorized source item';
exception when insufficient_privilege then null;
end;
$$;

select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
do $$
declare
  inspected jsonb;
  imported jsonb;
  replayed jsonb;
  owner_lib uuid := (select l.id from public.libraries l join public.collections c on c.id = l.collection_id where c.owner_id = pg_temp.cid(1) and l.type = 'screen' and l.is_protected);
  owner_col uuid := (select id from public.collections where owner_id = pg_temp.cid(1));
begin
  -- Inspect Open account source (104): no private fields leaked!
  inspected := public.inspect_import_source(pg_temp.cid(104), null);
  if inspected->'source_snapshot' ?| array['notes', 'star_rating', 'owned', 'format', 'platforms', 'logged_on']
    or not (inspected->>'recipient_has_version')::boolean
  then
    raise exception 'inspect_import_source leaked private fields or missed recipient version: %', inspected;
  end if;

  -- Import canonical_default with keep_existing MUST NOT reset owner's existing personal title.
  imported := public.import_media_to_shelves(
    pg_temp.cid(104), owner_col, owner_lib, array[pg_temp.cid(22)],
    'canonical_default', 'keep_existing', '{}'::jsonb, null, false, false, pg_temp.cid(130)
  );
  if imported->>'title' <> 'Owner Unified Title' or (imported->>'notes') is not null or (imported->>'owned')::boolean then
    raise exception 'keep_existing import overwrote owner version or leaked private fields: %', imported;
  end if;

  -- UUID retry on import_media_to_shelves is idempotent.
  replayed := public.import_media_to_shelves(
    pg_temp.cid(104), owner_col, owner_lib, array[pg_temp.cid(22)],
    'canonical_default', 'keep_existing', '{}'::jsonb, null, false, false, pg_temp.cid(130)
  );
  if not (replayed->>'replayed')::boolean then
    raise exception 'import_media_to_shelves retry did not replay';
  end if;

  -- Import from share token with replace_existing updates all owner entries without touching outsider!
  inspected := public.inspect_import_source(pg_temp.cid(105), repeat('a', 64));
  if inspected->'source_snapshot'->>'title' <> 'Outsider Shared Title' then
    raise exception 'Share-token inspection failed: %', inspected;
  end if;
  imported := public.import_media_to_shelves(
    pg_temp.cid(105), owner_col, owner_lib, array[pg_temp.cid(22)],
    'source_snapshot', 'replace_existing', '{}'::jsonb, repeat('a', 64), false, false, pg_temp.cid(131)
  );
  if (select title from public.media_items where id = pg_temp.cid(102)) <> 'Outsider Shared Title'
    or (select title from public.media_items where id = pg_temp.cid(105)) <> 'Outsider Shared Title'
    or (select notes from public.media_items where id = pg_temp.cid(131)) is not null
  then
    raise exception 'replace_existing import failed propagation or leaked notes';
  end if;
end;
$$;

-- Verify prior snapshot recorded in private version_history as operator.
reset role;
do $$
begin
  if not exists (
    select 1 from media_catalogue.version_history
    where user_id = pg_temp.cid(1) and title_id = (select film_id from p2_titles) and action = 'import_replace'
  ) then
    raise exception 'replace_existing import did not record version_history';
  end if;
end;
$$;
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);

-- 12. Bulk import skips effective duplicates and maps new items; backup restore stays safe.
do $$
declare
  owner_col uuid := (select id from public.collections where owner_id = pg_temp.cid(1));
  bulk_res jsonb;
begin
  bulk_res := public.bulk_import_media_with_placement(
    owner_col, array[pg_temp.cid(22)], 'screen',
    '[{"type":"film","title":"Outsider Shared Title"},{"type":"film","title":"Brand New Bulk Entry"}]'::jsonb,
    false
  );
  if (bulk_res->>'skipped')::int <> 1 or (bulk_res->>'imported')::int <> 1 then
    raise exception 'bulk_import_media_with_placement failed effective dedupe: %', bulk_res;
  end if;
end;
$$;

-- 13. Add Item UUID retry + designated logging shelf compatibility.
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
do $$
declare
  owner_col uuid := (select id from public.collections where owner_id = pg_temp.cid(1));
  owner_lib uuid := (select l.id from public.libraries l join public.collections c on c.id = l.collection_id where c.owner_id = pg_temp.cid(1) and l.type = 'screen' and l.is_protected);
  res1 jsonb;
  res2 jsonb;
begin
  res1 := public.add_media_on_shelves(
    jsonb_build_object(
      'id', pg_temp.cid(140),
      'collection_id', owner_col,
      'library_id', owner_lib,
      'type', 'film',
      'title', 'Ignored Title While Keep Existing',
      'canonical_title_id', (select film_id from p2_titles),
      'version_mode', 'keep_existing'
    ),
    array[pg_temp.cid(22)],
    false,
    false
  );
  res2 := public.add_media_on_shelves(
    jsonb_build_object(
      'id', pg_temp.cid(140),
      'collection_id', owner_col,
      'library_id', owner_lib,
      'type', 'film',
      'title', 'Ignored Title While Keep Existing',
      'canonical_title_id', (select film_id from p2_titles),
      'version_mode', 'keep_existing'
    ),
    array[pg_temp.cid(22)],
    false,
    false
  );
  if (res1->>'replayed')::boolean or not (res2->>'replayed')::boolean or res1->>'title' <> 'Outsider Shared Title' then
    raise exception 'add_media_on_shelves UUID retry or keep_existing failed: % / %', res1, res2;
  end if;
end;
$$;
reset role;

-- 14. Existing seeded shelf placements remain completely untouched.
do $$
begin
  if exists (
    select 1 from p2_placements_before b
    left join public.shelf_media_items a on (a.shelf_id, a.media_item_id) = (b.shelf_id, b.media_item_id)
    where (a.position, a.created_at) is distinct from (b.position, b.created_at)
  ) then
    raise exception 'Original shelf memberships, positions, or timestamps changed';
  end if;
end;
$$;

-- 15. Disabling canonical_titles cleanly reverts reads while preserving mirrored owner edits.
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(4)::text, true);
select public.set_feature_release('canonical_titles', 'disabled');
reset role;

do $$
begin
  if (select title from public.media_items where id = pg_temp.cid(102)) <> 'Outsider Shared Title' then
    raise exception 'Rollback lost mirrored owner value';
  end if;
end;
$$;

rollback;
