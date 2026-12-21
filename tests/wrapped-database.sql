-- Run after the migrations on a disposable Supabase database.
begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('aa000000-0000-4000-8000-000000000001', 'wrapped-admin@example.invalid', '{"username":"wrapped-admin","display_name":"Wrapped Admin"}'),
  ('aa000000-0000-4000-8000-000000000002', 'wrapped-member@example.invalid', '{"username":"wrapped-member","display_name":"Wrapped Member"}');
update public.profiles set approved_at = now() where username in ('wrapped-admin', 'wrapped-member');
update public.profiles set role = 'admin' where username = 'wrapped-admin';
insert into public.collections (owner_id, title, slug)
select p.id, p.display_name, p.username from public.profiles p
where username in ('wrapped-admin', 'wrapped-member') on conflict (owner_id) do nothing;

insert into public.clubs (id, name, owner_id) values ('aa000000-0000-4000-8000-000000000010', 'Wrapped Test Matinee', 'aa000000-0000-4000-8000-000000000001');
insert into public.club_memberships (club_id, user_id)
select 'aa000000-0000-4000-8000-000000000010', p.id from public.profiles p
where username in ('wrapped-admin', 'wrapped-member');

insert into public.shelves(id, collection_id, library_id, name, section, is_dated, date_order)
select v.id::uuid, c.id, l.id, v.name, 'screen', v.dated, v.date_order
from public.collections c join public.libraries l on l.collection_id = c.id and l.type = 'screen' and l.is_protected
cross join (values
  ('aa000000-0000-4000-8000-000000000011', 'Test ordinary', false, 'manual'),
  ('aa000000-0000-4000-8000-000000000012', 'Test history', true, 'earliest'),
  ('aa000000-0000-4000-8000-000000000013', 'Test private watchlist', false, 'manual')
) v(id, name, dated, date_order)
where c.owner_id = 'aa000000-0000-4000-8000-000000000001';

set local role authenticated;
select set_config('request.jwt.claim.sub', 'aa000000-0000-4000-8000-000000000001', true);

do $$
declare
  club_id constant uuid := 'aa000000-0000-4000-8000-000000000010';
  ordinary constant uuid := 'aa000000-0000-4000-8000-000000000011';
  dated constant uuid := 'aa000000-0000-4000-8000-000000000012';
  private_shelf constant uuid := 'aa000000-0000-4000-8000-000000000013';
  target_collection uuid;
  target_library uuid;
  draft jsonb;
  baseline uuid;
  ordinary_append uuid;
  preview_first uuid;
  private_item uuid;
  date_item uuid;
  ordered_titles text[];
begin
  if public.get_home_features()->'live'->>'wrapped_2026' <> 'false' then raise exception 'Wrapped leaked before release'; end if;
  if public.get_home_features()->'permanent'->>'home_redesign' <> 'true' then raise exception 'Home is not permanent'; end if;
  begin
    perform public.set_home_feature('christmas_shelf', false);
    raise exception 'Legacy release API disabled a permanent feature';
  exception when check_violation then null; end;
  begin
    perform public.set_feature_release('new_item_placement', 'published');
    raise exception 'Dependency was ignored';
  exception when check_violation then null; end;
  begin
    perform public.load_wrapped_2026(club_id, false);
    raise exception 'Disabled Wrapped returned data';
  exception when insufficient_privilege then null; end;

  select collection_id, library_id into target_collection, target_library from public.shelves where id = ordinary;
  draft := jsonb_build_object('collection_id', target_collection, 'library_id', target_library, 'type', 'film');
  baseline := (public.add_media_on_shelves(draft || '{"title":"Baseline","year":2001}', array[ordinary], false, false)->>'id')::uuid;
  ordinary_append := (public.add_media_on_shelves(draft || '{"title":"Disabled adds last"}', array[ordinary], false, false)->>'id')::uuid;
  preview_first := (public.add_media_on_shelves(draft || '{"title":"Preview adds first"}', array[ordinary], true, false)->>'id')::uuid;
  private_item := (public.add_media_on_shelves(draft || '{"title":"Private fixture title"}', array[private_shelf], false, false)->>'id')::uuid;
  perform public.save_wrapped_shelf_sources(club_id, private_shelf, '[{"classification":"private","year":0}]');
  perform public.save_wrapped_shelf_sources(club_id, dated, '[{"classification":"watched","year":2026}]');
  perform public.change_media_shelf_memberships(baseline, array[dated], array[]::uuid[], '2026-06-01', true, false);
  date_item := (public.add_media_on_shelves(draft || '{"title":"Earlier","logged_on":"2026-02-01"}', array[dated], false, false)->>'id')::uuid;
  perform public.change_media_shelf_memberships(date_item, array[ordinary], array[]::uuid[], null, true, false);
  if (select logged_on from public.media_items where id = date_item) <> date '2026-02-01'
    then raise exception 'Skipping changed an existing date'; end if;
  if (select array_agg(media_item_id order by position) from public.shelf_media_items where shelf_id = dated) <> array[date_item, baseline]
    then raise exception 'Dated additions did not preserve chronological order'; end if;
  if (select array_agg(media_item_id order by position) from public.shelf_media_items where shelf_id = ordinary)
    <> array[preview_first, baseline, ordinary_append, date_item] then raise exception 'Feature rollout changed past ordering'; end if;
  begin
    perform public.change_media_shelf_memberships(baseline, array[dated, club_id], array[]::uuid[], '2026-01-01', true, false);
    raise exception 'Invalid destination was accepted';
  exception when raise_exception then
    if sqlerrm not like 'Every selected shelf%' then raise; end if;
  end;
  if (select logged_on from public.media_items where id = baseline) <> date '2026-06-01'
    then raise exception 'Invalid operation left behind a changed date'; end if;

  perform public.set_feature_release('account_settings', 'published');
  perform public.set_feature_release('new_item_placement', 'published');
  perform public.set_feature_release('date_logged_prompt', 'published');
  perform public.set_feature_release('wrapped_2026', 'published');
  begin
    perform public.set_feature_release('new_item_placement', 'permanent');
    raise exception 'Dependency was not permanently published';
  exception when check_violation then null; end;
  perform public.set_feature_release('account_settings', 'permanent');
  perform public.set_feature_release('new_item_placement', 'permanent');
  perform public.bulk_import_media_with_placement(target_collection, array[ordinary], 'screen',
    '[{"title":"Batch one","type":"film"},{"title":"Batch two","type":"film"}]', false);
  select array_agg(m.title order by sm.position) into ordered_titles
  from public.shelf_media_items sm join public.media_items m on m.id = sm.media_item_id where sm.shelf_id = ordinary;
  if ordered_titles[1:2] <> array['Batch one','Batch two'] then raise exception 'Batch order changed'; end if;
  perform public.save_media_room_preferences('end', false, false);
  if public.get_media_room_preferences(false)->>'new_item_placement' <> 'end'
    or public.get_media_room_preferences(false)->>'prompt_for_logged_date' <> 'false' then raise exception 'Preferences failed to persist'; end if;
  perform public.add_media_on_shelves(draft || '{"title":"Prefers end"}', array[ordinary], false, false);
  if (select m.title from public.shelf_media_items sm join public.media_items m on m.id = sm.media_item_id
      where sm.shelf_id = ordinary order by sm.position desc limit 1) <> 'Prefers end' then
     raise exception 'Public placement preference was ignored';
  end if;

  if not exists (select 1 from jsonb_array_elements(public.load_wrapped_2026(club_id, false)->'items') as item
    where item->>'id' = private_item::text and (item->>'personal')::boolean) then raise exception 'Owner private work not identified'; end if;
  if not exists (select 1 from jsonb_array_elements(public.load_wrapped_2026(club_id, false)->'sources') as source
    where source->>'classification' = 'watched' and source->>'history_year' = '2026') then raise exception 'Viewing source missing'; end if;
end;
$$;

select set_config('request.jwt.claim.sub', 'aa000000-0000-4000-8000-000000000002', true);
do $$
declare
  club_id constant uuid := 'aa000000-0000-4000-8000-000000000010';
begin
  if public.get_media_room_preferences(false)->>'new_item_placement' <> 'beginning'
    or public.get_media_room_preferences(false)->>'prompt_for_logged_date' <> 'true' then
    raise exception 'Another member inherited administrator preferences';
  end if;
  if exists (select 1 from jsonb_array_elements(public.load_wrapped_2026(club_id, true)->'items') as item
    where item->>'title' = 'Private fixture title') then raise exception 'Private work leaked to a viewer'; end if;
  begin
    perform public.get_wrapped_configuration(club_id);
    raise exception 'Member could read administrative configuration';
  exception when insufficient_privilege then null; end;
  begin
    perform public.set_feature_release('wrapped_2026', 'disabled');
    raise exception 'Member could change release state';
  exception when insufficient_privilege then null; end;
  begin
    perform public.load_wrapped_2026('aa000000-0000-4000-8000-000000000099', true);
    raise exception 'Unrelated club opened Wrapped';
  exception when insufficient_privilege then null; end;
end;
$$;

reset role;
do $$
begin
  if not exists (select 1 from public.home_feature_audit where feature_id = 'new_item_placement' and permanently_live
    and actor_id = 'aa000000-0000-4000-8000-000000000001') then raise exception 'Permanent release is missing an audit record'; end if;
end;
$$;

rollback;
