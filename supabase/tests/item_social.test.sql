begin;

create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(28);

create function pg_temp.social_id(label text) returns uuid
language sql immutable as $$select md5('media-room-social-test:' || label)::uuid$$;

create function pg_temp.social_as(person text) returns void
language sql as $$select set_config('request.jwt.claim.sub', pg_temp.social_id(person)::text, true)$$;

create function pg_temp.social_snapshot(item text default 'target') returns jsonb
language sql as $$select public.load_media_social(pg_temp.social_id(item))$$;

insert into auth.users (id)
select pg_temp.social_id(person)
from unnest(array['viewer', 'may', 'bob', 'cynthia', 'openuser', 'inactive', 'remakefan', 'privateuser', 'notesfriend']) person;

insert into public.profiles (id, username, display_name, approved_at, deactivated_at, public_collection_enabled)
select pg_temp.social_id(person), person, initcap(person), now(),
  case when person = 'inactive' then now() end, person = 'openuser'
from unnest(array['viewer', 'may', 'bob', 'cynthia', 'openuser', 'inactive', 'remakefan', 'privateuser', 'notesfriend']) person
on conflict (id) do update set username = excluded.username, display_name = excluded.display_name,
  approved_at = excluded.approved_at, deactivated_at = excluded.deactivated_at,
  public_collection_enabled = excluded.public_collection_enabled;

insert into public.collections (id, owner_id, title, slug)
select pg_temp.social_id(person || '-collection'), pg_temp.social_id(person), initcap(person) || ' Collection', 'social-test-' || person
from unnest(array['viewer', 'may', 'bob', 'cynthia', 'openuser', 'inactive', 'remakefan', 'privateuser', 'notesfriend']) person;

insert into public.friendships (user_low, user_high)
select least(pg_temp.social_id(first_person), pg_temp.social_id(second_person)),
  greatest(pg_temp.social_id(first_person), pg_temp.social_id(second_person))
from (values ('viewer', 'may'), ('viewer', 'cynthia'), ('viewer', 'inactive'), ('viewer', 'remakefan'),
  ('viewer', 'notesfriend'), ('cynthia', 'privateuser')) people(first_person, second_person);

insert into public.clubs (id, name, owner_id, created_by)
select pg_temp.social_id(club), 'Social fixture ' || club, pg_temp.social_id('viewer'), pg_temp.social_id('viewer')
from unnest(array['club-a', 'club-b']) club;

insert into public.club_memberships (club_id, user_id)
select pg_temp.social_id(club), pg_temp.social_id(person)
from (values ('club-a', 'viewer'), ('club-a', 'may'), ('club-a', 'bob'),
  ('club-b', 'viewer'), ('club-b', 'may')) memberships(club, person)
on conflict do nothing;

insert into public.friend_requests (requester_id, recipient_id)
values (pg_temp.social_id('openuser'), pg_temp.social_id('viewer'));

insert into public.media_items (id, collection_id, title, type, year, external_ids, star_rating, notes, description, deleted_at, updated_at)
select pg_temp.social_id(item), pg_temp.social_id(person || '-collection'), title,
  'film', release_year, ids::jsonb, stars, notes, 'Description not part of Social',
  case when item = 'deleted' then now() end,
  case when item = 'may-copy' then now() - interval '1 day' else now() end
from (values
  ('target', 'viewer', 'The Long Voyage', 1990, '{"tmdb":"movie:123"}', 5.0, 'Viewer note'),
  ('may-alias', 'may', 'Voyage across the sea', 1991, '{"tmdb":{"movie":123}}', 4.0, 'A friend’s existing note'),
  ('may-copy', 'may', 'Crossing the sea', 1990, '{"tmdb_id":123}', 2.0, 'Older duplicate note'),
  ('bob-copy', 'bob', 'Long Voyage', 1990, '{}', 3.5, null),
  ('notes-copy', 'notesfriend', 'Long Voyage', 1990, '{"imdb":"tt0001234"}', null, 'A note with no rating'),
  ('conflict', 'remakefan', 'The Long Voyage', 1990, '{"tmdb":"movie:456"}', 1.0, 'Wrong title match'),
  ('open-copy', 'openuser', 'The Long Voyage', 1990, '{"tmdb":"movie:123"}', 1.0, 'Unrelated note'),
  ('inactive-copy', 'inactive', 'The Long Voyage', 1990, '{"tmdb":"movie:123"}', 1.0, 'Inactive note'),
  ('deleted', 'bob', 'Deleted voyage', 1990, '{"tmdb":"movie:123"}', 1.0, 'Deleted note'),
  ('private-anchor', 'privateuser', 'Unlisted voyage alias', 1990, '{"tmdb":"movie:123"}', null, 'Private source note'),
  ('viewer-only', 'viewer', 'Only my rating', 2001, '{}', 5.0, null),
  ('blank-year', 'viewer', 'Undated title', null, '{}', null, null),
  ('blank-year-copy', 'may', 'Undated title', null, '{}', null, 'Too little to match'),
  ('different-year', 'viewer', 'The Long Voyage', 2025, '{}', null, null)
) items(item, person, title, release_year, ids, stars, notes);

insert into public.media_reactions (user_id, kind, work_key, media_type, media_title, media_year)
select pg_temp.social_id(person), 'like', public.media_reaction_work_key('film', title, release_year), 'film', title, release_year
from (values ('bob', 'Long Voyage', 1990), ('remakefan', 'The Long Voyage', 1990), ('openuser', 'The Long Voyage', 1990),
  ('inactive', 'The Long Voyage', 1990), ('viewer', 'The Long Voyage', 1990)
) legacy(person, title, release_year);

do $$
begin
  perform pg_temp.social_as('may');
  perform public.set_media_reaction(pg_temp.social_id('may-alias'), 'like', true);
  perform public.set_media_reaction(pg_temp.social_id('may-copy'), 'like', true);
  perform public.set_media_reaction(pg_temp.social_id('may-alias'), 'priority', true);
  perform pg_temp.social_as('cynthia');
  perform public.set_media_reaction(pg_temp.social_id('target'), 'like', true);
  perform public.set_media_reaction(pg_temp.social_id('private-anchor'), 'priority', true);
  perform pg_temp.social_as('viewer');
  perform public.set_media_reaction(pg_temp.social_id('target'), 'priority', true);
end;
$$;

select ok(not has_function_privilege('anon', 'public.load_media_social(uuid,boolean)', 'execute'),
  'anonymous and link-only viewers have no Social endpoint access');
select ok(has_function_privilege('authenticated', 'public.load_media_social(uuid,boolean)', 'execute'),
  'signed-in users can call Social through the guarded RPC');
select ok(not has_table_privilege('authenticated', 'public.media_social_reaction_sources', 'select'),
  'reaction source pointers are inaccessible via the Data API');
do $$begin perform pg_temp.social_as('inactive'); end$$;
select throws_ok($$select pg_temp.social_snapshot()$$, '42501', 'Approved active account required.',
  'inactive viewers cannot load Social');
do $$begin perform pg_temp.social_as('viewer'); end$$;
select throws_ok($$select pg_temp.social_snapshot('private-anchor')$$, '42501', 'Visible media item required.',
  'a private item ID cannot be used as the lookup target');
select throws_ok($$select pg_temp.social_snapshot('deleted')$$, '42501', 'Visible media item required.',
  'a deleted item ID cannot be used as the lookup target');

select is(jsonb_array_length(pg_temp.social_snapshot()->'activity'), 5,
  'the viewer and four eligible people are included once each, excluding pending friends and inactive or mismatched users');
select is(pg_temp.social_snapshot()->>'rating_count', '3', 'one rating per person enters the average and unrated activity is ignored');
select is(pg_temp.social_snapshot()->>'average_rating', '4.17', 'the viewer and other eligible people contribute their best matching ratings');
select is(pg_temp.social_snapshot()->>'love_count', '4', 'Loves include the viewer and count aliases or duplicate copies once');
select is(pg_temp.social_snapshot()->>'priority_count', '2', 'Priority Watch includes the viewer and omits inaccessible sources');
select ok(pg_temp.social_snapshot()->'activity' @> '[{"username":"viewer","rating":5,"notes":"Viewer note","loved":true,"priority":true}]',
  'the viewer appears with their rating, notes, Love and active Priority Stamp');
select is(pg_temp.social_snapshot('viewer-only')->>'average_rating', '5.00', 'a single rating from the viewer is still the average');
select ok(pg_temp.social_snapshot('viewer-only')->'activity' @> '[{"username":"viewer","rating":5,"notes":null,"loved":false,"priority":false}]',
  'the viewer appears when their rating is the only activity');
select is(pg_temp.social_snapshot('may-alias')->>'average_rating', '4.50', 'a viewer’s 5 and a friend’s 4 average to 4.5 on the friend’s equivalent item');
select ok(pg_temp.social_snapshot()->'activity' @> '[{"username":"may","friend":true,"shared_club":true,"rating":4,"notes":"A friend’s existing note","loved":true,"priority":true}]',
  'canonical TMDB ID joins a renamed film and labels a friend shared across two clubs');
select ok(pg_temp.social_snapshot()->'activity' @> '[{"username":"bob","friend":false,"shared_club":true,"rating":3.5,"notes":null,"loved":true}]',
  'dated legacy copies and Loves still match and members without notes appear');
select ok(pg_temp.social_snapshot()->'activity' @> '[{"username":"cynthia","friend":true,"shared_club":false,"rating":null,"notes":null,"loved":true,"priority":false}]',
  'someone who reacted without collecting or rating the item appears');
select ok(pg_temp.social_snapshot()->'activity' @> '[{"username":"notesfriend","rating":null,"notes":"A note with no rating","loved":false,"priority":false}]',
  'existing notes alone qualify as activity');
select ok(pg_temp.social_snapshot()::text not like '%Description not part of Social%', 'Social projects notes without returning other item fields');
select ok(pg_temp.social_snapshot()::text not like '%Wrong title match%', 'conflicting provider IDs override the same title and year');
select ok(pg_temp.social_snapshot()::text not like '%Deleted note%', 'deleted copies never supply notes');
select is(pg_temp.social_snapshot('blank-year')->'activity', '[]'::jsonb, 'title alone cannot match undated films');
select is(pg_temp.social_snapshot('different-year')->'activity', '[]'::jsonb, 'title alone cannot combine releases from different years');
select is(public.media_social_provider_ids('television', '{"tmdb":"movie:123"}'), '{}'::jsonb, 'a movie ID is never treated as a TV ID');

update public.media_reactions set state = 'removal_requested'
where user_id = pg_temp.social_id('may') and kind = 'priority';
update media_catalogue.title_reactions set state = 'removal_requested'
where user_id = pg_temp.social_id('may') and kind = 'priority';
select is(pg_temp.social_snapshot()->>'priority_count', '1', 'pending removal stamps are ignored while the viewer’s active stamp remains');

delete from public.friendships
where (user_low, user_high) = (least(pg_temp.social_id('viewer'), pg_temp.social_id('notesfriend')),
  greatest(pg_temp.social_id('viewer'), pg_temp.social_id('notesfriend')));
select ok(pg_temp.social_snapshot()::text not like '%A note with no rating%', 'revoking the last relationship removes notes on the next request');

update public.profiles set role = 'admin' where id = pg_temp.social_id('viewer');
select ok(pg_temp.social_snapshot()::text not like '%Unrelated note%', 'administrator collection access cannot expose unrelated activity');

select * from finish();
rollback;
