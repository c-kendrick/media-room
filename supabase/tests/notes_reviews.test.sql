begin;

select '1..1';

create function pg_temp.notes_id(label text) returns uuid
language sql immutable as $$select md5('media-room-notes-test:' || label)::uuid$$;

create function pg_temp.notes_as(person text) returns void
language sql as $$select set_config('request.jwt.claim.sub', pg_temp.notes_id(person)::text, true)$$;

insert into auth.users (id, raw_user_meta_data)
select pg_temp.notes_id(person), jsonb_build_object('username', 'notes-' || person, 'display_name', initcap(person))
from unnest(array['admin', 'member', 'outsider', 'inactive']) person;

update public.profiles set approved_at = now(),
  role = case when username in ('notes-admin', 'notes-inactive') then 'admin' else 'member' end::public.profile_role,
  deactivated_at = case when username = 'notes-inactive' then now() end,
  public_collection_enabled = username = 'notes-admin'
where username like 'notes-%';

insert into public.collections (id, owner_id, title, slug)
select pg_temp.notes_id(person || '-collection'), pg_temp.notes_id(person), initcap(person) || ' Collection', 'notes-' || person
from unnest(array['admin', 'member', 'outsider']) person;

insert into public.clubs (id, name, owner_id, created_by)
values (pg_temp.notes_id('club'), 'Lantern Club', pg_temp.notes_id('admin'), pg_temp.notes_id('admin'));
insert into public.club_memberships (club_id, user_id)
values (pg_temp.notes_id('club'), pg_temp.notes_id('admin')), (pg_temp.notes_id('club'), pg_temp.notes_id('member'))
on conflict do nothing;

insert into public.media_items (id, collection_id, title, type, year, notes)
select pg_temp.notes_id(item), pg_temp.notes_id(person || '-collection'), title, kind::public.media_type, 2020, notes
from (values
  ('film', 'admin', 'Paper Harbor', 'film', null),
  ('legacy', 'admin', 'Ink Observatory', 'film', 'A pre-release note'),
  ('tv', 'admin', 'Signal Station', 'television', null),
  ('book', 'admin', 'The Cloud Atlas Society', 'book', null),
  ('game', 'admin', 'Starlight Courier', 'game', null),
  ('member-film', 'member', 'Paper Harbor', 'film', null),
  ('outsider-film', 'outsider', 'Paper Harbor', 'film', 'Outsider-only writing')
) fixture(item, person, title, kind, notes);

insert into public.shelves (id, collection_id, library_id, name, section)
select pg_temp.notes_id('source-shelf'), l.collection_id, l.id, 'Fictional collection shelf', 'screen'
from public.libraries l
where l.collection_id = pg_temp.notes_id('admin-collection') and l.type = 'screen' and l.is_protected;

insert into public.shelf_media_items (shelf_id, media_item_id)
values (pg_temp.notes_id('source-shelf'), pg_temp.notes_id('film'));
insert into public.shelf_collaborations (shelf_id, collaborator_id, invited_by)
values (pg_temp.notes_id('source-shelf'), pg_temp.notes_id('member'), pg_temp.notes_id('admin'));

do $$
begin
  assert (select not live and not permanently_live from public.home_feature_flags where id = 'notes_reviews');
  assert not has_table_privilege('authenticated', 'media_catalogue.item_note_metadata', 'select');
  assert not has_table_privilege('authenticated', 'media_catalogue.item_note_metadata', 'update');
  assert not has_function_privilege('anon', 'public.save_media_item_with_note(uuid,jsonb,text[],boolean,boolean,boolean)', 'execute');
end;
$$;

update public.home_feature_flags set live = true where id = 'club_activity';

set local role authenticated;
do $$
declare
  film uuid := pg_temp.notes_id('film');
  club uuid := pg_temp.notes_id('club');
  details jsonb;
  activity jsonb;
  record_id uuid;
  record_date date;
  kind text;
begin
  perform pg_temp.notes_as('admin');
  assert public.load_effective_media_details(pg_temp.notes_id('legacy')) @> '{"notes":"A pre-release note","notes_spoiler":false}';
  begin
    perform public.save_media_item_with_note(film, '{"notes":"Premature"}');
    raise exception 'Admin required an explicit device preview';
  exception when insufficient_privilege then null;
  end;

  perform pg_temp.notes_as('member');
  begin
    perform public.save_media_item_with_note(pg_temp.notes_id('member-film'), '{"notes":"Premature"}', notes_preview => true);
    raise exception 'Member bypassed the unpublished gate';
  exception when insufficient_privilege then null;
  end;

  perform pg_temp.notes_as('inactive');
  begin
    perform public.save_media_item_with_note(film, '{"notes":"Premature"}', notes_preview => true);
    raise exception 'Inactive admin used preview';
  exception when insufficient_privilege then null;
  end;

  perform pg_temp.notes_as('admin');
  begin
    perform public.save_media_item_with_note(pg_temp.notes_id('member-film'), '{"notes":"Wrong owner"}', notes_preview => true);
    raise exception 'Admin preview changed an entry belonging to someone else';
  exception when insufficient_privilege then null;
  end;

  details := public.save_media_item_with_note(film, '{"notes":"The lighthouse keeper is the mapmaker.","notes_spoiler":true}', notes_preview => true)->'item';
  assert details @> '{"notes":"The lighthouse keeper is the mapmaker.","notes_spoiler":true}';
  assert public.load_effective_media_details(film) @> '{"notes":"The lighthouse keeper is the mapmaker.","notes_spoiler":true}';
  assert exists (select 1 from jsonb_array_elements(public.load_effective_section_details(pg_temp.notes_id('admin-collection'), 'screen')) d
    where d->>'id' = film::text and d->>'notes_spoiler' = 'true');
  assert exists (select 1 from jsonb_array_elements(public.load_collection_library(pg_temp.notes_id('admin-collection'))->'media') d
    where d->>'id' = film::text and d->>'notes_spoiler' = 'true');
  assert exists (select 1 from jsonb_array_elements(public.get_public_collection_by_username('notes-admin')->'media') d
    where d->>'id' = film::text and d->>'notes_spoiler' = 'true');
  assert public.load_effective_media_details(pg_temp.notes_id('legacy')) @> '{"notes":"A pre-release note","notes_spoiler":false}';

  assert jsonb_array_length(public.get_club_activity(club)) = 0;
  activity := public.get_club_activity(club, notes_preview => true);
  assert jsonb_array_length(activity) = 1;
  assert activity->0 @> jsonb_build_object('activity_type', 'note_added', 'actor_id', pg_temp.notes_id('admin'), 'media', jsonb_build_object('id', film));
  assert activity::text not like '%mapmaker%';
  record_id := (activity->0->>'id')::uuid;
  record_date := (activity->0->>'occurred_on')::date;

  perform public.save_media_item_with_note(film, '{"notes":"The lighthouse keeper was the mapmaker."}', notes_preview => true);
  assert public.load_effective_media_details(film) @> '{"notes":"The lighthouse keeper was the mapmaker.","notes_spoiler":true}';
  perform public.save_media_item_with_note(film, '{"notes_spoiler":false}', notes_preview => true);
  assert public.load_effective_media_details(film)->>'notes_spoiler' = 'false';
  perform public.save_media_item_with_note(film, '{"notes_spoiler":true}', notes_preview => true);
  perform public.save_media_item_with_note(pg_temp.notes_id('legacy'), '{"notes":"Edit to a pre-release note"}', notes_preview => true);
  assert jsonb_array_length(public.get_club_activity(club, notes_preview => true)) = 1;

  perform pg_temp.notes_as('member');
  assert jsonb_array_length(public.get_club_activity(club, notes_preview => true)) = 0;
  assert exists (select 1 from jsonb_array_elements(public.load_media_social(pg_temp.notes_id('member-film'))->'activity') a
    where a->>'id' = pg_temp.notes_id('admin')::text and a->>'notes' = 'The lighthouse keeper was the mapmaker.'
      and a->>'notes_spoiler' = 'true');
  assert public.load_media_social(pg_temp.notes_id('member-film'))::text not like '%Outsider-only%';
  begin
    perform public.manage_activity_event(record_id, 'note_added', record_date, delete_event => true);
    raise exception 'Another member removed the note announcement';
  exception when insufficient_privilege then null;
  end;

  perform pg_temp.notes_as('admin');
  update public.media_items set notes = '   ' where id = film;
  assert public.load_effective_media_details(film)->>'notes_spoiler' = 'false';
  perform public.manage_activity_event(record_id, 'note_added', record_date, delete_event => true);
  perform public.save_media_item_with_note(film, '{"notes":"I rewrote the cleared note."}', notes_preview => true);
  assert jsonb_array_length(public.get_club_activity(club, notes_preview => true)) = 0;

  foreach kind in array array['tv', 'book', 'game'] loop
    perform public.save_media_item_with_note(pg_temp.notes_id(kind), '{"notes":"A fictional review."}', notes_preview => true);
  end loop;
  assert jsonb_array_length(public.get_club_activity(club, notes_preview => true)) = 3;
end;
$$;

reset role;
update public.home_feature_flags set live = true where id = 'notes_reviews';
set local role authenticated;
do $$
declare
  club uuid := pg_temp.notes_id('club');
begin
  perform pg_temp.notes_as('member');
  perform public.save_media_item_with_note(pg_temp.notes_id('member-film'), '{"notes":"A member note after release."}');
  assert jsonb_array_length(public.get_club_activity(club)) = 4;
  begin
    perform public.save_media_item_with_note(pg_temp.notes_id('film'), '{"notes":"Wrong owner"}');
    raise exception 'A club member overwrote someone else’s note';
  exception when insufficient_privilege then null;
  end;

  perform pg_temp.notes_as('outsider');
  begin
    perform public.get_club_activity(club);
    raise exception 'A non-member read Club Activity';
  exception when insufficient_privilege then null;
  end;
end;
$$;

do $$
declare
  film uuid := pg_temp.notes_id('film');
  admin_collection uuid := pg_temp.notes_id('admin-collection');
  admin_library uuid;
  member_library uuid;
  copied_shelf uuid;
  copied_item uuid;
  contributed_item uuid;
  restored_item uuid;
begin
  perform pg_temp.notes_as('admin');
  select library_id into admin_library from public.media_items where id = film;
  perform public.save_media_item_with_note(film, '{"notes":"Fictional spoiler for copying.","notes_spoiler":true}');
  copied_shelf := (public.copy_shelf_to_library(pg_temp.notes_id('source-shelf'), admin_library, 'Private copy')->>'shelf_id')::uuid;
  select media_item_id into copied_item from public.shelf_media_items where shelf_id = copied_shelf;
  assert public.load_effective_media_details(copied_item) @> '{"notes":"Fictional spoiler for copying.","notes_spoiler":true}';

  perform public.import_collection_backup(admin_collection, '{
    "format":"media-room/v1","shelves":[],
    "media":[{"item_id":"restore-fixture","type":"film","title":"Restored fictional film",
    "notes":"Fictional spoiler from a backup.","notes_spoiler":true}]
  }');
  select id into restored_item from public.media_items where collection_id = admin_collection and legacy_id = 'restore-fixture';
  assert public.load_effective_media_details(restored_item) @> '{"notes":"Fictional spoiler from a backup.","notes_spoiler":true}';

  perform pg_temp.notes_as('member');
  select library_id into member_library from public.media_items where id = pg_temp.notes_id('member-film');
  copied_shelf := (public.copy_shelf_to_library(pg_temp.notes_id('source-shelf'), member_library, 'Visitor copy')->>'shelf_id')::uuid;
  select media_item_id into copied_item from public.shelf_media_items where shelf_id = copied_shelf;
  assert public.load_effective_media_details(copied_item) @> '{"notes":null,"notes_spoiler":false}';

  contributed_item := (public.create_collaborative_shelf_item(pg_temp.notes_id('source-shelf'),
    '{"title":"A contributed title","type":"film"}')->>'id')::uuid;
  perform public.save_media_item_with_note(contributed_item, '{"notes":"The contributor’s note.","notes_spoiler":true}');
  assert public.load_effective_media_details(contributed_item) @> '{"notes":"The contributor’s note.","notes_spoiler":true}';
end;
$$;

select 'ok 1 - note ownership, legacy data, spoiler projections, release and retry-safe activity';
rollback;
