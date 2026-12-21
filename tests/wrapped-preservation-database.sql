-- Run only in a disposable, migrated database as its local superuser with commit tracking enabled.
-- This test commits synthetic fixtures and advances the private 2026 boundary.
\set ON_ERROR_STOP on

create extension if not exists dblink with schema extensions;

begin;
insert into auth.users(id, email, raw_user_meta_data) values
  ('bb000000-0000-4000-8000-000000000001', 'year-admin@example.invalid', '{"username":"year-admin","display_name":"Year Admin"}'),
  ('bb000000-0000-4000-8000-000000000002', 'year-member@example.invalid', '{"username":"year-member","display_name":"Year Member"}');
update public.profiles set approved_at = clock_timestamp() where username in ('year-admin', 'year-member');
update public.profiles set role = 'admin' where username = 'year-admin';
insert into public.collections(owner_id, title, slug)
select id, display_name, username from public.profiles where username in ('year-admin', 'year-member')
on conflict (owner_id) do nothing;

insert into public.clubs(id, name, owner_id)
values ('bb000000-0000-4000-8000-000000000010', 'Shared history', 'bb000000-0000-4000-8000-000000000001');
insert into public.club_memberships(club_id, user_id)
select 'bb000000-0000-4000-8000-000000000010', id from public.profiles where username in ('year-admin', 'year-member');

insert into public.shelves(id, collection_id, library_id, name, section)
select source.id::uuid, c.id, l.id, source.name, 'screen'
from public.collections c join public.libraries l on l.collection_id = c.id and l.type = 'screen' and l.is_protected
cross join (values
  ('bb000000-0000-4000-8000-000000000011', 'Year-end Film Log'),
  ('bb000000-0000-4000-8000-000000000012', 'Year-end private shelf')
) source(id, name)
where c.owner_id = 'bb000000-0000-4000-8000-000000000001';

insert into public.wrapped_shelf_sources(shelf_id, classification, history_year)
values ('bb000000-0000-4000-8000-000000000011', 'watched', 2026);

set local role authenticated;
select set_config('request.jwt.claim.sub', 'bb000000-0000-4000-8000-000000000001', true);
select public.set_feature_release('wrapped_2026', 'published');
select public.set_feature_release('wrapped_archive', 'published');
do $$
declare
  club constant uuid := 'bb000000-0000-4000-8000-000000000010';
  primary_shelf constant uuid := 'bb000000-0000-4000-8000-000000000011';
  hidden_shelf constant uuid := 'bb000000-0000-4000-8000-000000000012';
  public_item_id uuid;
  hidden_item_id uuid;
  draft jsonb;
begin
  select jsonb_build_object('collection_id', collection_id, 'library_id', library_id, 'type', 'film')
  into draft from public.shelves where id = primary_shelf;

  public_item_id := (public.add_media_on_shelves(draft || '{"title":"Before midnight","year":2001,"runtime":99}',
    array[primary_shelf], false, false)->>'id')::uuid;
  hidden_item_id := (public.add_media_on_shelves(draft || '{"title":"Private at capture","year":2002}',
    array[hidden_shelf], false, false)->>'id')::uuid;
  update public.media_items set star_rating = 4.5 where id = public_item_id;
  if public.load_wrapped_2026(club, false)->>'historical' is not null then raise exception 'Live edition was sealed early'; end if;
  if not exists (
    select 1 from jsonb_array_elements(public.load_wrapped_2026(club, false)->'items') i
    where i->>'id' = hidden_item_id::text and (i->>'personal')::boolean
  ) then raise exception 'Live edition did not see an owner change'; end if;
end;
$$;
commit;

do $$
begin
  if (select boundary_at from wrapped_history.cutover where year = 2026) <> '2026-12-31 13:00:00+00'::timestamptz then
    raise exception 'Wrong Sydney year boundary';
  end if;
  if wrapped_history.advance_2026() <> 'armed' then raise exception 'Capture was not armed'; end if;
end;
$$;

-- Stage a write before the simulated cutoff and commit it after.
select extensions.dblink_connect('year_writer', 'dbname=' || current_database());
select extensions.dblink_exec('year_writer', 'begin');
select extensions.dblink_exec('year_writer',
  $sql$set local "request.jwt.claim.sub" = 'bb000000-0000-4000-8000-000000000001'$sql$);
select extensions.dblink_exec('year_writer',
  $sql$update public.media_items set title = 'After midnight', star_rating = 1 where title = 'Before midnight'$sql$);
update wrapped_history.cutover set boundary_at = clock_timestamp() where year = 2026;
create function wrapped_history.test_abort_capture() returns trigger language plpgsql as $$
begin raise exception 'Simulated capture failure'; end;
$$;
create trigger test_abort_capture before insert on wrapped_history.edition_payloads
for each statement execute function wrapped_history.test_abort_capture();
select extensions.dblink_connect('year_job', 'dbname=' || current_database() || ' application_name=wrapped-cutover-test');
select extensions.dblink_send_query('year_job', 'select wrapped_history.advance_2026()');

do $$
begin
  for attempt in 1..100 loop
    if exists (select 1 from pg_locks
      where relation = 'wrapped_history.journal'::regclass and not granted and mode = 'ShareLock') then return; end if;
    perform pg_sleep(0.02);
  end loop;
  raise exception 'Finalisation did not wait for the in-flight writer';
end;
$$;

-- Make the first job fail once inside its transaction. Recovery still uses the retained journal.
select extensions.dblink_exec('year_writer', 'commit');
select * from extensions.dblink_get_result('year_job', false) as status(value text);
select extensions.dblink_disconnect('year_job');
select extensions.dblink_disconnect('year_writer');
drop trigger test_abort_capture on wrapped_history.edition_payloads;
drop function wrapped_history.test_abort_capture();

do $$
declare
  cutover wrapped_history.cutover;
begin
  if exists (select 1 from wrapped_history.edition_payloads) then raise exception 'Failed capture left a partial archive'; end if;
  if wrapped_history.advance_2026() <> 'finalized' then raise exception 'Finalisation failed to recover'; end if;
  select * into cutover from wrapped_history.cutover where year = 2026;
  if cutover.state_digest is null or cutover.boundary_recorded_at < cutover.boundary_at
    or cutover.last_commit_at >= cutover.boundary_at or cutover.applied_entries < 1
    or cutover.journal_entries <= cutover.applied_entries then
    raise exception 'Capture audit evidence is incomplete';
  end if;
  if wrapped_history.advance_2026() <> 'finalized' then raise exception 'Finalisation is not idempotent'; end if;
end;
$$;

-- Live changes after finalisation do not appear in historical payloads.
select set_config('request.jwt.claim.sub', 'bb000000-0000-4000-8000-000000000001', false);
update public.media_items set title = 'New catalogue title', star_rating = 1, deleted_at = clock_timestamp()
where title in ('Before midnight','After midnight');
select wrapped_history.correct_2026_rating('bb000000-0000-4000-8000-000000000010',
  (select id from public.media_items where title = 'New catalogue title'), 5,
  'Fixture verified against a historical rating export');

set role authenticated;
select set_config('request.jwt.claim.sub', 'bb000000-0000-4000-8000-000000000001', false);
do $$
declare
  club constant uuid := 'bb000000-0000-4000-8000-000000000010';
  edition jsonb := public.load_wrapped_archive(club, 2026, false);
begin
  if not exists (select 1 from jsonb_array_elements(edition->'items') i
    where i->>'title' = 'Before midnight' and (i->>'star_rating')::numeric = 5 and i->>'runtime' = '99')
    or edition->>'revision' <> '2' then raise exception 'Archived item or auditable correction missing'; end if;
  if not exists (select 1 from jsonb_array_elements(edition->'items') i where i->>'title' = 'Private at capture')
    then raise exception 'Owner archive lost its personal input'; end if;
  if public.load_wrapped_2026(club, false) <> edition then raise exception 'Founding-year shortcut fell back to live data'; end if;
end;
$$;

select set_config('request.jwt.claim.sub', 'bb000000-0000-4000-8000-000000000002', false);
do $$
declare
  club constant uuid := 'bb000000-0000-4000-8000-000000000010';
  edition jsonb := public.load_wrapped_archive(club, 2026, false);
begin
  if exists (select 1 from jsonb_array_elements(edition->'items') i where i->>'title' = 'Private at capture') then
    raise exception 'Another person received a private historical title';
  end if;
  if not exists (select 1 from jsonb_array_elements(public.list_wrapped_archive(club, false)) e where e->>'year' = '2026') then
    raise exception 'Archived year was not listed';
  end if;
end;
$$;
reset role;

update public.shelves set name = 'New private Film Log' where id = 'bb000000-0000-4000-8000-000000000011';
set role authenticated;
do $$
begin
  perform public.load_wrapped_archive('bb000000-0000-4000-8000-000000000010', 2026, false);
  raise exception 'Current privacy did not restrict historical aggregates';
exception when insufficient_privilege then null;
end;
$$;
reset role;

delete from public.club_memberships where user_id = 'bb000000-0000-4000-8000-000000000002';
set role authenticated;
do $$
begin
  perform public.list_wrapped_archive('bb000000-0000-4000-8000-000000000010', false);
  raise exception 'Former member listed club editions';
exception when insufficient_privilege then null;
end;
$$;
reset role;
