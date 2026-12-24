-- Run as the database operator on an empty, disposable, migrated database.
\set ON_ERROR_STOP on
begin;
set local timezone = 'UTC';

create function pg_temp.cid(n integer) returns uuid language sql immutable as $$
  select ('ca244000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

insert into auth.users (id, email, raw_user_meta_data)
select pg_temp.cid(n), 'catalogue-' || person || '@example.invalid',
  jsonb_build_object('username', 'catalogue-' || person, 'display_name', initcap(person))
from (values (1, 'owner'), (2, 'peer'), (3, 'outsider')) fixture(n, person);

update public.profiles set approved_at = statement_timestamp() where id in (pg_temp.cid(1), pg_temp.cid(2), pg_temp.cid(3));
insert into public.collections (owner_id, title, slug)
select id, display_name, username from public.profiles where id in (pg_temp.cid(1), pg_temp.cid(2), pg_temp.cid(3));

insert into public.clubs (id, name, owner_id) values (pg_temp.cid(4), 'Canonical fixture club', pg_temp.cid(1));
insert into public.club_memberships (club_id, user_id)
values (pg_temp.cid(4), pg_temp.cid(1)), (pg_temp.cid(4), pg_temp.cid(2));

insert into public.libraries (id, collection_id, name, type, item_term_singular, item_term_plural, creator_term)
select pg_temp.cid(5), id, 'Fixture library', 'screen', 'Title', 'Titles', 'Creator'
from public.collections where owner_id = pg_temp.cid(1);

insert into public.shelves (id, collection_id, library_id, name, section, is_dated, date_order)
select pg_temp.cid(6), collection_id, id, 'Fixture shelf', 'screen', true, 'manual'
from public.libraries where id = pg_temp.cid(5);
insert into public.shelf_collaborations (shelf_id, collaborator_id, invited_by)
values (pg_temp.cid(6), pg_temp.cid(2), pg_temp.cid(1));

insert into public.media_items (
  id, collection_id, library_id, type, title, year, director, description, poster_url, external_ids,
  star_rating, rating, logged_on, deleted_at, notes, owned, contributor_id, contributed_to_shelf_id
)
select pg_temp.cid(f.n), c.id, l.id, f.kind::public.media_type, f.title, f.year, f.director, f.description, f.poster,
  f.ids::jsonb, f.stars, 7.5, f.logged::date, case when f.bin then statement_timestamp() end,
  'private fixture note', f.n = 11, case when f.n = 12 then pg_temp.cid(2) end,
  case when f.n = 12 then pg_temp.cid(6) end
from (values
  (11, 1, false, 'film', 'Localised title A', 2005, 'Director A', 'Description A', 'https://example.invalid/a',
    '{"tmdb":"movie:880010"}', 4.5, '2026-02-01', false),
  (12, 1, true, 'film', 'Localised title B', 2005, 'Director A', 'Description B', 'https://example.invalid/b',
    '{"tmdb":{"movie":880010,"id":880010,"type":"movie"}}', null, '2026-02-02', false),
  (13, 2, false, 'film', 'Peer title', 2005, 'Director A', null, null,
    '{"tmdb":880010}', 2.5, null, false),
  (14, 1, false, 'television', 'Localised title A', 2005, 'Director A', null, null,
    '{"tmdb":"tv:880010"}', null, null, false),
  (15, 1, false, 'film', 'Unknown release', null, null, null, null,
    '{}', null, null, true),
  (16, 1, false, 'film', 'Unknown release', null, null, null, null,
    '{}', null, null, false),
  (17, 1, false, 'film', 'Known remake', 2020, null, null, null,
    '{"tmdb":"880011"}', null, null, false),
  (18, 1, false, 'film', 'Known remake', 2020, null, null, null,
    '{"tmdb":"880010","tmdb_id":"880011"}', null, null, false),
  (19, 1, false, 'film', 'Legacy provider type error', 2005, null, null, null,
    '{"tmdb":"tv:880010"}', null, null, false),
  (20, 1, false, 'film', 'Conflicting secondary key', 2005, null, null, null,
    '{"tmdb":"880010","imdb":"tt99190"}', null, null, false),
  (21, 1, false, 'book', 'First edition', 1975, null, null, null,
    '{"open_library":"/works/OL918W","google_books":"EditionOne"}', null, null, false),
  (22, 1, false, 'book', 'Second edition', 1975, null, null, null,
    '{"open_library_id":"/works/OL918W","openlibrary":"/books/OL818M"}', null, null, false),
  (23, 1, false, 'book', 'Edition only', 1975, null, null, null,
    '{"open_library":"/books/OL818M"}', null, null, false)
) f(n, owner, custom, kind, title, year, director, description, poster, ids, stars, logged, bin)
join public.collections c on c.owner_id = pg_temp.cid(f.owner)
join public.libraries l on l.collection_id = c.id
  and l.type::text = (case when f.kind = 'book' then 'book' else 'screen' end)
  and l.is_protected <> f.custom;

insert into public.shelf_media_items (shelf_id, media_item_id, position, created_at)
values (pg_temp.cid(6), pg_temp.cid(11), 5.25, '2026-06-01T13:00:00Z'),
       (pg_temp.cid(6), pg_temp.cid(12), 6.25, '2026-06-01T14:00:00Z'),
       (pg_temp.cid(6), pg_temp.cid(15), 9.25, '2026-06-01T15:00:00Z');

insert into public.media_activity_events (actor_id, media_item_id, activity_type, occurred_on, recorded_at, work_snapshot)
values (pg_temp.cid(1), pg_temp.cid(11), 'watched', '2026-02-01', '2026-06-01T15:00:00Z', '{"title":"Localised title A"}');
insert into wrapped_history.edition_payloads (year, club_id, audience_id, revision, payload)
values (2026, pg_temp.cid(4), pg_temp.cid(1), 1, '{"year":2026,"historical":true,"entries":["Localised title A"]}');

create function pg_temp.legacy_snapshot()
returns jsonb language sql stable as $$
  select jsonb_build_object(
    'items', (select jsonb_agg(to_jsonb(m) order by id) from public.media_items m),
    'placements', (select jsonb_agg(to_jsonb(p) order by shelf_id, media_item_id) from public.shelf_media_items p),
    'shelves', (select jsonb_agg(to_jsonb(s) order by id) from public.shelves s),
    'libraries', (select jsonb_agg(to_jsonb(l) order by id) from public.libraries l),
    'activity', (select jsonb_agg(to_jsonb(e) order by id) from public.media_activity_events e),
    'wrapped', (select jsonb_agg(to_jsonb(e) order by year, club_id, audience_id, revision) from wrapped_history.edition_payloads e),
    'journal', (select jsonb_agg(to_jsonb(j) order by revision) from wrapped_history.journal j)
  );
$$;
create temporary table catalogue_legacy_before as select pg_temp.legacy_snapshot() as snapshot;

create temporary table catalogue_registrations as
select kind::public.media_type as kind, work_id, media_catalogue.register_verified_title(
  kind::public.media_type, provider, work_id, defaults::jsonb, 'Synthetic verification for #244'
) as title_id
from (values
  ('film', 'tmdb', '880010', '{"title":"Canonical film","year":2005,"director":"Director A"}'),
  ('film', 'tmdb', '880011', '{"title":"Known remake","year":2020}'),
  ('television', 'tmdb', '880010', '{"title":"Canonical television","year":2005}'),
  ('book', 'open_library_work', '918W', '{"title":"Canonical book","year":1975}')
) fixture(kind, provider, work_id, defaults);

insert into media_catalogue.reviewed_links (item_id, title_id, expected_evidence, evidence_ref)
select e.item_id, r.title_id, e.identity_evidence, 'Synthetic provider, title and credit review'
from (values (11, '880010'), (12, '880010'), (13, '880010'), (14, '880010'), (17, '880011'),
  (18, '880010'), (19, '880010'), (20, '880010'), (21, '918W'), (22, '918W')) fixture(n, work_id)
join media_catalogue.legacy_evidence e on e.item_id = pg_temp.cid(fixture.n)
join catalogue_registrations r on r.kind = e.media_type and r.work_id = fixture.work_id;

savepoint before_reconcile;
select media_catalogue.reconcile_legacy();
rollback to before_reconcile;
do $$
begin
  if exists (select from media_catalogue.item_map) or exists (select from media_catalogue.user_media_titles)
    or exists (select from media_catalogue.reconciliation_conflicts)
    or exists (select from media_catalogue.media_titles where provisional_item_id is not null)
  then raise exception 'Rollback left reconciliation data'; end if;
end;
$$;

set local timezone = 'Australia/Sydney';
select media_catalogue.reconcile_legacy();
set local timezone = 'UTC';
do $$
declare
  film uuid := (select title_id from catalogue_registrations where kind = 'film' and work_id = '880010');
  tv uuid := (select title_id from catalogue_registrations where kind = 'television');
  remake uuid := (select title_id from catalogue_registrations where kind = 'film' and work_id = '880011');
  book uuid := (select title_id from catalogue_registrations where kind = 'book');
begin
  if exists (
    select from (values (11, film), (12, film), (13, film), (14, tv), (17, remake), (21, book), (22, book)) expected(n, title_id)
    left join media_catalogue.item_map m on m.item_id = pg_temp.cid(expected.n)
    where m.title_id is distinct from expected.title_id
  ) or exists (
    select from unnest(array[15, 16, 18, 19, 20, 23]) as fixture(n)
    left join media_catalogue.item_map m on m.item_id = pg_temp.cid(fixture.n)
    left join media_catalogue.media_titles t on t.id = m.title_id
    left join media_catalogue.reconciliation_conflicts c on c.item_id = m.item_id and c.kind = 'unresolved_identity'
    where t.provisional_item_id is distinct from pg_temp.cid(fixture.n) or c.item_id is null
  ) then raise exception 'Review, typed identities, editions, or provisional isolation failed'; end if;

  if not exists (
    select from media_catalogue.user_media_titles v
    where v.user_id = pg_temp.cid(1) and v.title_id = film
      and v.star_rating is null and v.rating_status = 'conflict'
      and not (v.metadata_overrides ?| array['title', 'poster_url', 'description', 'notes', 'owned', 'rating'])
      and v.metadata_overrides @> '{"director":"Director A"}'
  ) or not exists (
    select from media_catalogue.user_media_titles v
    where v.user_id = pg_temp.cid(2) and v.title_id = film and v.star_rating = 2.5
      and v.metadata_overrides @> '{"description":null,"poster_url":null,"title":"Peer title","genres":[]}'
  ) or not exists (
    select from media_catalogue.item_map
    where item_id = pg_temp.cid(12) and user_id = pg_temp.cid(1) and legacy_star_rating is null
      and legacy_details @> '{"title":"Localised title B","description":"Description B"}'
  ) then raise exception 'Personal scope, contributor ownership or legacy metadata preservation failed'; end if;

  if not exists (select from media_catalogue.reconciliation_conflicts
      where item_id = pg_temp.cid(11) and kind = 'rating_disagreement' and evidence->>'distinct_ratings' = '2')
    or not exists (select from media_catalogue.reconciliation_conflicts
      where item_id = pg_temp.cid(12) and kind = 'metadata_disagreement'
        and evidence->'fields' @> '["title","description","poster_url"]')
  then raise exception 'Unresolved per-user disagreements were omitted'; end if;

  if pg_temp.legacy_snapshot() is distinct from (select snapshot from catalogue_legacy_before)
    or media_catalogue.reconcile_legacy() is distinct from '{"new_links":0,"new_conflicts":0}'::jsonb
  then raise exception 'Reconciliation changed legacy data or was not idempotent'; end if;
end;
$$;

do $$
declare
  session_role name;
begin
  foreach session_role in array array['anon', 'authenticated', 'service_role']::name[] loop
    if has_schema_privilege(session_role, 'media_catalogue', 'USAGE') or exists (
      select from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'media_catalogue' and
        (has_table_privilege(session_role, c.oid, 'SELECT,INSERT,UPDATE,DELETE')
         or (c.relkind = 'r' and not c.relrowsecurity))
    ) or exists (
      select from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'media_catalogue' and (has_function_privilege(session_role, p.oid, 'EXECUTE') or p.prosecdef)
    ) then raise exception 'Phase 1 exposed private data or operator functions to %', session_role; end if;
  end loop;
end;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.cid(1)::text, true);
do $$ begin
  if not exists (select from public.media_items where id = pg_temp.cid(11)) then
    raise exception 'Owner lost legacy read access';
  end if;
  begin
    perform from media_catalogue.user_media_titles;
    raise exception 'Owner could read private versions directly';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claim.sub', pg_temp.cid(2)::text, true);
do $$ begin
  if not exists (select from public.media_items where id = pg_temp.cid(12))
    or not public.shelf_collaboration_is_active(pg_temp.cid(6), pg_temp.cid(2)) then
    raise exception 'Active collaborator lost legacy access';
  end if;
  begin
    perform media_catalogue.reconcile_legacy();
    raise exception 'Collaborator could run operator reconciliation';
  exception when insufficient_privilege then null; end;
end $$;
select set_config('request.jwt.claim.sub', pg_temp.cid(3)::text, true);
do $$ begin
  if exists (select from public.media_items where id = pg_temp.cid(11)) then
    raise exception 'Outsider gained legacy access';
  end if;
end $$;
reset role;
select set_config('request.jwt.claim.sub', '', true);

-- Legacy edits and hard deletes still work. Identified drift leaves the audit
-- evidence intact and never causes a silent relink.
update public.media_items set description = 'Updated separately' where id = pg_temp.cid(11);
delete from public.media_items where id = pg_temp.cid(23);
select media_catalogue.reconcile_legacy();
do $$
begin
  if not exists (select from media_catalogue.item_map
      where item_id = pg_temp.cid(11) and legacy_details->>'description' = 'Description A')
    or not exists (select from media_catalogue.reconciliation_conflicts
      where item_id = pg_temp.cid(11) and kind = 'source_drift' and evidence->'observed_details'->>'description' = 'Updated separately')
    or not exists (select from media_catalogue.reconciliation_conflicts
      where item_id = pg_temp.cid(23) and kind = 'source_drift' and evidence @> '{"source_missing":true}')
  then raise exception 'Legacy edits/deletes lost original evidence or failed to record drift'; end if;
end;
$$;

rollback;
