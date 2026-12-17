-- Run on a disposable Supabase database after applying the migrations.
begin;

insert into auth.users(id, email, raw_user_meta_data) values
  ('ac000000-0000-4000-8000-000000000001', 'activity-admin@example.invalid', '{"username":"activity-admin","display_name":"Activity Admin"}'),
  ('ac000000-0000-4000-8000-000000000002', 'activity-peer@example.invalid', '{"username":"activity-peer","display_name":"Activity Peer"}');
update public.profiles set approved_at = now() where username in ('activity-admin','activity-peer');
update public.profiles set role = 'admin' where username = 'activity-admin';
insert into public.collections(owner_id, title, slug)
select id, display_name, username from public.profiles where username in ('activity-admin','activity-peer');

do $$ begin
  if public.media_activity_starts_at() <> ('2027-01-01 00:00'::timestamp at time zone 'Australia/Sydney') then
    raise exception 'Unexpected activity start';
  end if;
end $$;

-- Move the cutoff inside the test transaction only, including when the test runs after 2027.
create or replace function public.media_activity_starts_at()
returns timestamptz language sql immutable set search_path = '' as $$ select 'infinity'::timestamptz $$;

select set_config('request.jwt.claim.sub', 'ac000000-0000-4000-8000-000000000001', true);
insert into public.media_items(id, collection_id, library_id, type, title, year, logged_on, notes)
select 'ac000000-0000-4000-8000-000000000003', c.id, l.id, 'film', 'Fixture Film', 2002, '2026-03-02', 'Private fixture note'
from public.collections c join public.libraries l on l.collection_id = c.id and l.is_protected and l.type = 'screen'
where c.owner_id = auth.uid();
do $$ begin
  if exists (select 1 from public.media_activity_events where actor_id = auth.uid()) then
    raise exception 'Auto-capture ran before the Sydney boundary';
  end if;
end $$;

set local role authenticated;
do $$ begin
  if (public.get_media_activity('ac000000-0000-4000-8000-000000000003',true)->>'recording_active')::boolean then
    raise exception 'Preview suggested recording before the boundary';
  end if;
  begin
    perform public.record_media_activity('ac000000-0000-4000-8000-000000000003','watched','2026-07-01',gen_random_uuid(),null,null,true);
    raise exception 'Preview accepted activity before the boundary';
  exception when check_violation then null; end;
end $$;
reset role;

create or replace function public.media_activity_starts_at()
returns timestamptz language sql immutable set search_path = '' as $$ select '-infinity'::timestamptz $$;

insert into public.shelves(id, collection_id, library_id, name, section, is_dated)
select v.id, m.collection_id, m.library_id, v.name, 'screen', v.dated
from public.media_items m cross join (values
  ('ac000000-0000-4000-8000-000000000010'::uuid,'Fixture Annual Log',true),
  ('ac000000-0000-4000-8000-000000000011'::uuid,'Fixture Unrelated',false)
) v(id,name,dated) where m.id = 'ac000000-0000-4000-8000-000000000003';
insert into public.wrapped_shelf_sources (shelf_id, classification, history_year)
values ('ac000000-0000-4000-8000-000000000010','watched',2026);

set local role authenticated;
do $$
declare
  film constant uuid := 'ac000000-0000-4000-8000-000000000003';
  annual_log constant uuid := 'ac000000-0000-4000-8000-000000000010';
  unrelated constant uuid := 'ac000000-0000-4000-8000-000000000011';
  watchlist uuid;
  duplicate uuid;
  book uuid;
  game uuid;
  operation uuid := gen_random_uuid();
  payload jsonb;
  target public.media_items;
begin
  select * into target from public.media_items where id = film;
  select id into watchlist from public.shelves where collection_id = target.collection_id and is_required;
  begin
    perform public.get_media_activity(film);
    raise exception 'Disabled activity returned data';
  exception when insufficient_privilege then null; end;
  begin
    perform id from public.media_activity_events;
    raise exception 'Raw ledger is readable to clients';
  exception when insufficient_privilege then null; end;
  perform public.set_feature_release('media_activity','published');
  perform public.append_media_shelf_memberships(film, array[watchlist,unrelated]);
  perform public.append_media_shelf_memberships(film, array[watchlist,unrelated]);
  duplicate := (public.create_media_on_shelves(jsonb_build_object(
    'collection_id',target.collection_id,'library_id',target.library_id,'type','film','title',target.title,'year',target.year
  ), array[unrelated], false)->>'id')::uuid;
  perform public.set_media_star_rating(film, 5);
  perform public.set_media_star_rating(duplicate, 5);
  perform public.set_media_star_rating(duplicate, 4.5);
  perform public.set_media_star_rating(film, null);
  perform public.set_media_reaction(film, 'like', true);
  perform public.set_media_reaction(duplicate, 'like', true);
  perform public.set_media_reaction(duplicate, 'like', false);
  perform public.set_media_reaction(film, 'priority', true);
  perform public.set_media_reaction(film, 'priority', false);
  update public.media_items set owned = true where id = film;
  update public.media_items set format = 'Blu-ray' where id = film;
  update public.media_items set owned = false where id = film;
  update public.media_items set deleted_at = now() where id = duplicate;
  update public.media_items set deleted_at = null where id = duplicate;
  perform public.copy_shelf_to_library(unrelated, target.library_id, 'Activity Copy Test');
  begin
    perform public.record_media_activity(film,'watched','2025-05-02',operation,watchlist,annual_log);
    raise exception 'An annual log took a viewing from a different year';
  exception when invalid_parameter_value then null; end;
  payload := public.record_media_activity(film,'watched','2026-05-02',operation,watchlist,annual_log);
  if jsonb_array_length(payload->'events') <> 1 or jsonb_array_length(payload->'watchlists') <> 0 then
    raise exception 'Watched result did not include history and remove the chosen watchlist membership: %', payload;
  end if;
  perform public.record_media_activity(film,'watched','2026-05-02',operation,watchlist,annual_log);
  begin
    perform public.record_media_activity(film,'rewatched','2026-05-02',operation);
    raise exception 'Conflicting request reuse was accepted';
  exception when invalid_parameter_value then null; end;
  perform public.record_media_activity(film,'rewatched','2026-05-02',gen_random_uuid());
  if jsonb_array_length(public.get_media_activity(duplicate)->'events') <> 2 then
    raise exception 'Canonical film history did not include repeat viewings';
  end if;
  if (select array_agg(shelf_id order by shelf_id) from public.shelf_media_items where media_item_id = film)
    is distinct from array[annual_log,unrelated] then raise exception 'Unrelated memberships were changed'; end if;
  if (select logged_on from public.media_items where id = film) is distinct from '2026-03-02'::date then
    raise exception 'Activity recording changed Date Logged';
  end if;
  perform public.move_media_to_shelf(film, annual_log, unrelated);

  insert into public.media_items(collection_id, library_id, type, title)
  select target.collection_id, id, 'book', 'Fixture Book' from public.libraries
  where collection_id = target.collection_id and type = 'book' and is_protected returning id into book;
  perform public.record_media_activity(book,'reading_started','2026-05-01',gen_random_uuid());
  perform public.record_media_activity(book,'reading_finished','2026-05-02',gen_random_uuid());
  perform public.record_media_activity(book,'reread','2026-05-03',gen_random_uuid());
  insert into public.media_items(collection_id, library_id, type, title)
  select target.collection_id, id, 'game', 'Fixture Game' from public.libraries
  where collection_id = target.collection_id and type = 'game' and is_protected returning id into game;
  perform public.record_media_activity(game,'playing_started','2026-05-01',gen_random_uuid());
  perform public.record_media_activity(game,'played','2026-05-02',gen_random_uuid());
  perform public.record_media_activity(game,'completed','2026-05-03',gen_random_uuid());
  perform public.record_media_activity(game,'replayed','2026-05-04',gen_random_uuid());
  begin
    perform public.record_media_activity(game,'watched','2026-05-01',gen_random_uuid());
    raise exception 'A viewing event was accepted for a game';
  exception when invalid_parameter_value then null; end;
end $$;

select set_config('request.jwt.claim.sub', 'ac000000-0000-4000-8000-000000000002', true);
do $$ begin
  begin
    perform public.get_media_activity('ac000000-0000-4000-8000-000000000003', true);
    raise exception 'Another account read private history';
  exception when insufficient_privilege then null; end;
  begin
    perform public.record_media_activity('ac000000-0000-4000-8000-000000000003','watched','2026-07-01',gen_random_uuid());
    raise exception 'Another account changed private history';
  exception when insufficient_privilege then null; end;
end $$;
reset role;

do $$
declare
  actor constant uuid := 'ac000000-0000-4000-8000-000000000001';
  events jsonb;
  expected jsonb := '{
    "rating_added":1,"rating_changed":1,"rating_removed":1,
    "watchlist_added":1,"watchlist_removed":1,"media_shelf_moved":1,
    "love_added":1,"love_removed":1,"priority_added":1,"priority_removed":1,
    "media_copied":2,"media_removed":1,"media_restored":1,
    "ownership_added":1,"ownership_changed":1,"ownership_removed":1,
    "watched":1,"rewatched":1,"reading_started":1,"reading_finished":1,"reread":1,
    "playing_started":1,"played":1,"completed":1,"replayed":1
  }';
begin
  select jsonb_object_agg(activity_type, count) into events
  from (
    select activity_type, count(*) from public.media_activity_events where actor_id = actor group by activity_type
  ) e;
  if not events @> expected then raise exception 'Unexpected activity counts: %', events; end if;
  if not exists (select 1 from public.media_activity_events e
    where e.actor_id = actor and activity_type = 'rating_changed' and previous_value = '5'::jsonb and new_value = '4.5'::jsonb
  ) then raise exception 'Rating history lost previous or new value'; end if;
  if not exists (select 1 from public.media_activity_events e
    where e.actor_id = actor and activity_type = 'watched' and occurred_on = '2026-05-02'::date
      and recorded_at > '2026-05-02 23:59:59 Australia/Sydney'::timestamptz
  ) then raise exception 'Backdating overwrote the server timestamp'; end if;
  if exists (select 1 from public.media_activity_events e where e.actor_id = actor
    and to_jsonb(e)::text like '%Private fixture note%') then raise exception 'Ledger retained private notes'; end if;
end $$;

rollback;
