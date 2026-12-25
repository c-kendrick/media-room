-- Preserve consumed request IDs after an owner deletes an activity record.
create table media_activity_private.deleted_requests (
  actor_id uuid not null,
  request_id uuid not null,
  primary key (actor_id, request_id)
);
alter table media_activity_private.deleted_requests enable row level security;
revoke all on media_activity_private.deleted_requests from public, anon, authenticated, service_role;

create function media_activity_private.guard_deleted_request()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.request_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('media_activity:' || new.actor_id::text || ':' || new.request_id::text, 0));
    if exists (select 1 from media_activity_private.deleted_requests d
      where d.actor_id = new.actor_id and d.request_id = new.request_id) then
      raise invalid_parameter_value using message = 'This activity request was already deleted.';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function media_activity_private.guard_deleted_request() from public, anon, authenticated, service_role;
create trigger guard_deleted_activity_request before insert on public.media_activity_events
for each row execute function media_activity_private.guard_deleted_request();

create function public.manage_activity_event(
  target_event_id uuid,
  expected_type text,
  expected_date date,
  next_type text default null,
  next_date date default null,
  delete_event boolean default false
)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  original public.media_activity_events%rowtype;
  allowed text[];
begin
  if not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'An approved active account is required.';
  end if;
  select * into original from public.media_activity_events where id = target_event_id and actor_id = actor;
  if not found then raise insufficient_privilege using message = 'Your activity record is unavailable.'; end if;

  if original.request_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('media_activity:' || actor::text || ':' || original.request_id::text, 0));
  end if;
  select * into original from public.media_activity_events where id = target_event_id and actor_id = actor for update;
  if not found then raise insufficient_privilege using message = 'Your activity record is unavailable.'; end if;
  if (original.activity_type, original.occurred_on) is distinct from (expected_type, expected_date) then
    raise serialization_failure using message = 'This activity changed. Refresh and try again.';
  end if;
  if delete_event then
    if original.request_id is not null then
      insert into media_activity_private.deleted_requests (actor_id, request_id)
      values (actor, original.request_id) on conflict do nothing;
    end if;
    delete from media_catalogue.activity_event_titles where event_id = original.id;
    delete from public.media_activity_events where id = original.id and actor_id = actor;
    return jsonb_build_object('id', original.id, 'deleted', true);
  end if;

  allowed := case
    when original.activity_type = 'media_added' then array['media_added']
    when original.media_type in ('film', 'television') and original.activity_type in ('watched', 'rewatched')
      then array['watched', 'rewatched']
    when original.media_type = 'book' and original.activity_type in ('reading_started', 'reading_finished', 'reread')
      then array['reading_started', 'reading_finished', 'reread']
    when original.media_type = 'game' and original.activity_type in ('playing_started', 'played', 'completed', 'replayed')
      then array['playing_started', 'played', 'completed', 'replayed']
    else array[original.activity_type]
  end;
  if next_type is null or not (next_type = any(allowed)) then
    raise invalid_parameter_value using message = 'Choose an activity compatible with this record.';
  end if;
  if next_date is null and original.request_id is null then
    raise invalid_parameter_value using message = 'This activity requires a date.';
  end if;
  if next_date is not null and (next_date < date '0001-01-01' or next_date > (statement_timestamp() at time zone 'Australia/Sydney')::date) then
    raise invalid_parameter_value using message = 'Choose today or an earlier date.';
  end if;
  update public.media_activity_events set activity_type = next_type, occurred_on = next_date where id = original.id;
  return jsonb_build_object('id', original.id, 'activity_type', next_type, 'occurred_on', next_date);
end;
$$;
revoke all on function public.manage_activity_event(uuid,text,date,text,date,boolean) from public, anon;
grant execute on function public.manage_activity_event(uuid,text,date,text,date,boolean) to authenticated;

create or replace function public.get_club_activity(
  target_club_id uuid,
  device_preview boolean default false,
  before_day date default null,
  before_recorded_at timestamptz default null,
  before_id uuid default null,
  identity_preview boolean default false
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  catalogue_active boolean := public.feature_available('canonical_titles', identity_preview);
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
begin
  if public.club_home_feature_allowed(target_club_id, 'club_activity', device_preview) is not true then
    raise insufficient_privilege using message = 'Club Activity is unavailable.';
  end if;

  return coalesce((
    with latest as materialized (
      select e.id, e.actor_id, p.display_name as member_name, e.activity_type, e.occurred_on, e.recorded_at, (e.request_id is not null) as can_clear_date,
        coalesce(e.occurred_on, (e.recorded_at at time zone 'Australia/Sydney')::date) as sort_day,
        media_catalogue.club_home_card_json(m, catalogue_active, identity_active) as media
      from public.media_activity_events e
      join public.club_memberships actor on actor.club_id = target_club_id and actor.user_id = e.actor_id
      join public.profiles p on p.id = e.actor_id
      join public.media_items m on m.id = e.media_item_id and m.deleted_at is null
      join public.libraries l on l.id = m.library_id and l.collection_id = m.collection_id and l.deleted_at is null
      join public.collections c on c.id = m.collection_id
      join public.club_memberships owner on owner.club_id = target_club_id and owner.user_id = c.owner_id
      where e.activity_type in ('media_added', 'watched', 'rewatched', 'reading_started', 'reading_finished', 'reread', 'playing_started', 'played', 'completed', 'replayed')
        and m.type in ('film', 'television', 'book', 'game')
        and public.profile_is_active(e.actor_id)
        and public.can_view_collection(c.id)
      order by sort_day desc, e.recorded_at desc, e.id desc
      limit 64
    )
    select jsonb_agg(jsonb_build_object(
      'id', l.id, 'actor_id', l.actor_id, 'member_name', l.member_name,
      'activity_type', l.activity_type, 'occurred_on', l.occurred_on,
      'recorded_at', l.recorded_at, 'can_clear_date', l.can_clear_date, 'media', l.media
    ) order by l.sort_day desc, l.recorded_at desc, l.id desc)
    from latest l
    where before_recorded_at is null
      or (l.sort_day, l.recorded_at, l.id) < (
        coalesce(before_day, (before_recorded_at at time zone 'Australia/Sydney')::date),
        before_recorded_at,
        before_id
      )
  ), '[]'::jsonb);
end;
$$;
