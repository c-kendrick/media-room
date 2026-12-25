\set ON_ERROR_STOP on
begin;

create function pg_temp.book_id(n integer) returns uuid language sql immutable as $$
  select ('cb266000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;

create temporary table book_titles as
select
  (public.ensure_provider_canonical_title('book', 'open_library_work', '81001W',
    '{"title":"The Paper Observatory","year":2001,"creator":"A. Reader","description":"Default synopsis"}', 'fixture:first')->>'title_id')::uuid as first_work,
  (public.ensure_provider_canonical_title('book', 'open_library_work', '81002W',
    '{"title":"The Paper Observatory","year":2001,"creator":"B. Reader"}', 'fixture:second')->>'title_id')::uuid as second_work;
grant select on book_titles to authenticated;

do $$
declare
  clean_ids jsonb := media_catalogue.clean_external_ids('book', '{"open_library":"https://openlibrary.org/works/OL81001W"}');
  rejected_ids jsonb;
begin
  if clean_ids <> '{"open_library_work":"81001W","open_library":"OL81001W"}'
    or media_catalogue.clean_external_ids('book', clean_ids) <> clean_ids
    or media_catalogue.resolve_verified_title_from_external_ids('book', clean_ids)
      is distinct from (select first_work from book_titles)
  then
    raise exception 'Book work IDs must survive repeated normalization and resolve exactly.';
  end if;
  if (select first_work = second_work from book_titles) or
    (public.ensure_provider_canonical_title('book','open_library_work','81001W',
      '{"title":"New provider spelling"}','fixture:retry')->>'created')::boolean
  then
    raise exception 'Registration must distinguish homonyms and replay the same work.';
  end if;
  for rejected_ids in select value from jsonb_array_elements('[
    {}, {"open_library":"OL81001M"}, {"google_books":"same-title"},
    {"open_library_work":"81001W","open_library":"OL81002W"},
    {"open_library_work":"81001W","openlibrary":"OL81001M"},
    {"open_library_work":"81001W","google_books_id":"unverified-volume"}
  ]') loop
    if media_catalogue.resolve_verified_title_from_external_ids('book', rejected_ids) is not null then
      raise exception 'Unsafe book ID resolved: %', rejected_ids;
    end if;
  end loop;
  if media_catalogue.resolve_verified_title_from_external_ids('game', '{"rawg":"81001","steam":"81002"}') is not null
    or media_catalogue.valid_provider_key('game', 'rawg', '81001')
    or media_catalogue.clean_external_ids('television', '{"tmdb":"81001"}') <> '{"tmdb":"81001"}'
  then
    raise exception 'Game hints must remain provisional and screen IDs must stay compatible.';
  end if;
end;
$$;

insert into auth.users (id, email, raw_user_meta_data) values
  (pg_temp.book_id(1), 'bookowner@example.invalid', '{"username":"bookowner","display_name":"Book Owner"}'),
  (pg_temp.book_id(2), 'bookpeer@example.invalid', '{"username":"bookpeer","display_name":"Book Peer"}');
update public.profiles set approved_at = statement_timestamp(), public_collection_enabled = true
where id in (pg_temp.book_id(1), pg_temp.book_id(2));
insert into public.collections (owner_id, title, slug)
select id, display_name, username from public.profiles where id in (pg_temp.book_id(1), pg_temp.book_id(2));

insert into public.shelves (id, collection_id, library_id, name, section, is_dated)
select pg_temp.book_id(case when c.owner_id = pg_temp.book_id(1) then 10 else 20 end),
  c.id, l.id, 'Book fixture shelf', 'book', false
from public.collections c join public.libraries l on l.collection_id = c.id and l.type = 'book' and l.is_protected
where c.owner_id in (pg_temp.book_id(1), pg_temp.book_id(2));

update public.home_feature_flags set live = true where id in ('canonical_titles', 'canonical_identity');

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.book_id(1)::text, true);
do $$
declare
  owner_shelf public.shelves := (select s from public.shelves s where s.id = pg_temp.book_id(10));
  draft jsonb;
  added jsonb;
  title_id uuid := (select first_work from book_titles);
begin
  if jsonb_array_length(public.search_canonical_titles('The Paper Observatory', array['book']::public.media_type[])) <> 2 then
    raise exception 'Book search must show both works separately.';
  end if;
  draft := jsonb_build_object('id', pg_temp.book_id(11), 'collection_id', owner_shelf.collection_id,
    'library_id', owner_shelf.library_id, 'title', 'The Paper Observatory', 'type', 'book',
    'external_ids', '{"open_library_work":"81001W","open_library":"OL81001W"}'::jsonb,
    'version_mode', 'use_defaults', 'canonical_title_id', title_id, 'notes', 'Private note');
  added := public.create_media_on_shelves(draft, array[owner_shelf.id], false);
  if added->>'canonical_title_id' is distinct from title_id::text
    or (added->'external_ids'->>'open_library_work') is distinct from '81001W'
    or not coalesce((public.create_media_on_shelves(draft, array[owner_shelf.id], false)->>'replayed')::boolean, false)
  then
    raise exception 'Selected book identity, exact provider ID or retry was lost.';
  end if;
  perform public.create_media_on_shelves(
    (draft - 'canonical_title_id') || jsonb_build_object('id', pg_temp.book_id(12)), array[owner_shelf.id], false);
  added := public.create_media_on_shelves(
    (draft - 'canonical_title_id') || jsonb_build_object('id', pg_temp.book_id(13),
      'external_ids', '{"open_library_work":"81001W","open_library":"OL81002W"}'::jsonb),
    array[owner_shelf.id], false);
  if added ? 'canonical_title_id' then
    raise exception 'A conflicting book was attached to a verified work.';
  end if;
  perform public.set_media_star_rating(pg_temp.book_id(11), 4.5, false);
  if not exists (select 1 from public.media_items where id = pg_temp.book_id(12) and star_rating = 4.5)
    or not exists (select 1 from public.media_items where id = pg_temp.book_id(13) and star_rating is null)
  then
    raise exception 'Book rating propagation crossed the canonical identity boundary.';
  end if;
  perform public.save_media_item_details(pg_temp.book_id(11), '{"title":"My Observatory","description":null}');
  if not exists (select 1 from public.media_items where id = pg_temp.book_id(12) and title = 'My Observatory' and description is null) then
    raise exception 'Personal descriptive overrides did not propagate to the owner’s other copy.';
  end if;
  if public.save_enrichment_if_blank(pg_temp.book_id(11), '{"description":"Enriched synopsis"}')->'applied' <> '{}' then
    raise exception 'Enrichment overwrote an intentional blank.';
  end if;
end;
$$;

reset role;
insert into public.media_activity_events (id, actor_id, media_item_id, activity_type, media_type,
  work_key, work_snapshot, occurred_on, recorded_at)
values (pg_temp.book_id(30), pg_temp.book_id(1), pg_temp.book_id(11), 'reading_finished', 'book',
  'book:paper-observatory', '{"title":"The Paper Observatory","year":2001}', '2026-12-20', '2027-01-03T05:30:00Z');
create temporary table book_history as select * from public.media_activity_events where id = pg_temp.book_id(30);

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.book_id(1)::text, true);
select public.save_media_item_details(pg_temp.book_id(11), '{"title":"My Annotated Observatory"}');
select set_config('request.jwt.claim.sub', pg_temp.book_id(2)::text, true);
do $$
declare
  peer_shelf public.shelves := (select s from public.shelves s where s.id = pg_temp.book_id(20));
  imported jsonb;
begin
  imported := public.import_media_to_shelves(pg_temp.book_id(11), peer_shelf.collection_id, peer_shelf.library_id,
    array[peer_shelf.id], 'canonical_default', 'keep_existing', '{}', null, false, false, pg_temp.book_id(21));
  if imported->>'title' is distinct from 'The Paper Observatory'
    or imported->>'notes' is not null or imported->>'star_rating' is not null or imported->>'description' is distinct from 'Default synopsis'
    or imported->>'canonical_title_id' is distinct from (select first_work::text from book_titles)
    or imported->'external_ids'->>'open_library_work' is distinct from '81001W'
  then
    raise exception 'Import lost canonical identity/defaults or copied private state: %', imported;
  end if;
  begin
    perform public.save_media_item_details(pg_temp.book_id(11), '{"title":"Unauthorized edit"}');
    raise exception 'Peer could modify the source book.';
  exception when insufficient_privilege then null;
  end;
end;
$$;

reset role;
do $$
begin
  if (select to_jsonb(e) from public.media_activity_events e where e.id = pg_temp.book_id(30))
    is distinct from (select to_jsonb(b) from book_history b)
  then
    raise exception 'Editing and importing a book changed its historical activity snapshot.';
  end if;
end;
$$;

rollback;
