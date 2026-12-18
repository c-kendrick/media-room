insert into public.home_feature_flags (id) values ('club_activity'), ('club_favourites'), ('club_navigation');

create table public.club_favourites (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  media_item_id uuid not null references public.media_items(id) on delete cascade
);
alter table public.club_favourites enable row level security;
revoke all on public.club_favourites from public, anon, authenticated;

-- The feed reads prospective events already captured by Media Activity.
create index media_activity_club_feed_idx on public.media_activity_events
  (actor_id, occurred_on desc, recorded_at desc, id desc)
  where activity_type in ('media_added', 'watched', 'rewatched', 'reading_started', 'reading_finished',
    'reread', 'playing_started', 'played', 'completed', 'replayed');

create function public.club_home_card(item public.media_items)
returns jsonb language sql stable set search_path = '' as $$
  select jsonb_build_object('id', item.id, 'collection_id', item.collection_id,
    'library_id', item.library_id, 'title', item.title, 'poster_url', item.poster_url,
    'type', item.type, 'year', item.year, 'owned', item.owned, 'genres', item.genres,
    'format', item.format, 'platforms', item.platforms);
$$;

create function public.club_home_feature_allowed(club_id uuid, feature_id text, device_preview boolean)
returns boolean language sql stable set search_path = '' as $$
  select public.can_open_seasonal_club(club_id) and public.feature_available(feature_id, device_preview);
$$;

create function public.get_club_activity(target_club_id uuid, device_preview boolean default false,
  before_day date default null, before_recorded_at timestamptz default null, before_id uuid default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if public.club_home_feature_allowed(target_club_id, 'club_activity', device_preview) is not true then
    raise insufficient_privilege using message = 'Club Activity is unavailable.';
  end if;
  return (
    select coalesce(jsonb_agg(to_jsonb(page) order by occurred_on desc, recorded_at desc, id desc), '[]'::jsonb)
    from (
      select e.id, e.actor_id, coalesce(nullif(btrim(p.display_name), ''), p.username) as member_name,
        e.activity_type, e.occurred_on, e.recorded_at, public.club_home_card(m) as media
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
        and (before_id is null or (e.occurred_on, e.recorded_at, e.id) < (before_day, before_recorded_at, before_id))
      order by e.occurred_on desc, e.recorded_at desc, e.id desc
      limit 24
    ) page
  );
end;
$$;

create function public.get_club_favourites(target_club_id uuid, device_preview boolean default false)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if public.club_home_feature_allowed(target_club_id, 'club_favourites', device_preview) is not true then
    raise insufficient_privilege using message = 'Club Favourites is unavailable.';
  end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object('user_id', p.id,
      'member_name', coalesce(nullif(btrim(p.display_name), ''), p.username),
      'media', visible.media) order by p.id), '[]'::jsonb)
    from public.club_memberships cm
    join public.profiles p on p.id = cm.user_id and public.profile_is_active(p.id)
    left join public.club_favourites f on f.user_id = p.id
    left join lateral (
      select public.club_home_card(m) as media from public.media_items m
      join public.collections c on c.id = m.collection_id and c.owner_id = p.id
      join public.libraries l on l.id = m.library_id and l.collection_id = c.id and l.deleted_at is null
      where m.id = f.media_item_id and m.deleted_at is null and public.can_view_collection(c.id)
        and m.type in ('film', 'television', 'book', 'game')
    ) visible on true
    where cm.club_id = target_club_id
  );
end;
$$;

create function public.club_favourite_choices(target_club_id uuid, device_preview boolean default false,
  title_query text default '', page_offset integer default 0)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if public.club_home_feature_allowed(target_club_id, 'club_favourites', device_preview) is not true then
    raise insufficient_privilege using message = 'Club Favourites is unavailable.';
  end if;
  return (
    select coalesce(jsonb_agg(p.card order by p.title, p.id), '[]'::jsonb)
    from (
      select public.club_home_card(m) as card, lower(m.title) as title, m.id
      from public.media_items m
      join public.collections c on c.id = m.collection_id and c.owner_id = auth.uid()
      join public.libraries l on l.id = m.library_id and l.collection_id = c.id and l.deleted_at is null
      where m.deleted_at is null and m.type in ('film', 'television', 'book', 'game')
        and strpos(lower(m.title), lower(left(btrim(coalesce(title_query, '')), 120))) > 0
      order by title, m.id
      limit 24 offset greatest(coalesce(page_offset, 0), 0)
    ) p
  );
end;
$$;

create function public.set_club_favourite(target_club_id uuid, target_media_id uuid,
  device_preview boolean default false)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  selected public.media_items;
begin
  if public.club_home_feature_allowed(target_club_id, 'club_favourites', device_preview) is not true then
    raise insufficient_privilege using message = 'Club Favourites is unavailable.';
  end if;
  select m.* into selected
    from public.media_items m
    join public.collections c on c.id = m.collection_id and c.owner_id = auth.uid()
    join public.libraries l on l.id = m.library_id and l.collection_id = c.id and l.deleted_at is null
    where m.id = target_media_id and m.deleted_at is null and m.type in ('film', 'television', 'book', 'game')
    for share of m, l, c;
  if not found then
    raise insufficient_privilege using message = 'Choose an active item in your own collection.';
  end if;
  insert into public.club_favourites (user_id, media_item_id)
  values (auth.uid(), selected.id)
  on conflict (user_id) do update set media_item_id = excluded.media_item_id;
  return public.club_home_card(selected);
end;
$$;

revoke all on function public.club_home_card(public.media_items), public.club_home_feature_allowed(uuid,text,boolean),
  public.get_club_activity(uuid,boolean,date,timestamptz,uuid), public.get_club_favourites(uuid,boolean),
  public.club_favourite_choices(uuid,boolean,text,integer), public.set_club_favourite(uuid,uuid,boolean)
  from public, anon, authenticated;
grant execute on function public.get_club_activity(uuid,boolean,date,timestamptz,uuid),
  public.get_club_favourites(uuid,boolean), public.club_favourite_choices(uuid,boolean,text,integer),
  public.set_club_favourite(uuid,uuid,boolean) to authenticated;
