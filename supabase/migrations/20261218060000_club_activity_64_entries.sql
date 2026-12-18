-- Increase the accessible Club Activity history to 64 entries before applying any cursor. Existing clients
-- can still pass a cursor, but it cannot reach beyond the same 64 entries.
create or replace function public.get_club_activity(target_club_id uuid, device_preview boolean default false,
  before_day date default null, before_recorded_at timestamptz default null, before_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if public.club_home_feature_allowed(target_club_id, 'club_activity', device_preview) is not true then
    raise insufficient_privilege using message = 'Club Activity is unavailable.';
  end if;
  return (
    with recent as materialized (
      select e.id, e.actor_id, coalesce(nullif(btrim(p.display_name), ''), p.username) as member_name,
        e.activity_type, e.occurred_on, e.recorded_at, public.club_home_card(m) as media,
        -- Undated explicit logs retain their null occurrence date. Use the
        -- Sydney recording day only to position them in the feed.
        coalesce(e.occurred_on, (e.recorded_at at time zone 'Australia/Sydney')::date) as sort_day
      from public.media_activity_events e
      join public.club_memberships actor on actor.user_id = e.actor_id and actor.club_id = target_club_id
      join public.profiles p on p.id = actor.user_id
      join public.media_items m on m.id = e.media_item_id and m.collection_id = e.collection_id and m.deleted_at is null
      join public.libraries l on l.id = m.library_id and l.collection_id = m.collection_id and l.deleted_at is null
      join public.collections c on c.id = m.collection_id
      join public.club_memberships owner on owner.user_id = c.owner_id and owner.club_id = target_club_id
      where public.profile_is_active(e.actor_id) and public.can_view_collection(c.id)
        and m.type in ('film', 'television', 'book', 'game')
        and e.activity_type in ('media_added', 'watched', 'rewatched', 'reading_started', 'reading_finished',
          'reread', 'playing_started', 'played', 'completed', 'replayed')
      order by sort_day desc, e.recorded_at desc, e.id desc
      limit 64
    )
    select coalesce(jsonb_agg(to_jsonb(r) - 'sort_day' order by sort_day desc, recorded_at desc, id desc), '[]'::jsonb)
    from recent r
    where before_id is null or (sort_day, recorded_at, id) < (
      coalesce(before_day, (before_recorded_at at time zone 'Australia/Sydney')::date), before_recorded_at, before_id
    )
  );
end;
$$;
