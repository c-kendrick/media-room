-- Record which copy was actually reacted to without exposing it in the
-- existing media_reactions API. A null source here means the copy was deleted.
create table if not exists public.media_social_reaction_sources (
  user_id uuid not null,
  kind text not null,
  work_key text not null,
  media_item_id uuid references public.media_items(id) on delete set null,
  primary key (user_id, kind, work_key),
  foreign key (user_id, kind, work_key) references public.media_reactions(user_id, kind, work_key) on delete cascade
);

alter table public.media_social_reaction_sources enable row level security;
revoke all on public.media_social_reaction_sources from public, anon, authenticated;

insert into public.media_social_reaction_sources (user_id, kind, work_key, media_item_id)
select distinct on (r.user_id, r.work_key) r.user_id, r.kind, r.work_key, m.id
from public.media_reactions r
join public.media_interest i on i.user_id = r.user_id
join public.media_items m on m.id = i.media_item_id
where r.kind = 'priority'
  and r.work_key = public.media_reaction_work_key(m.type::text, m.title, m.year::integer)
order by r.user_id, r.work_key, i.created_at desc, m.id
on conflict (user_id, kind, work_key) do nothing;

create or replace function public.media_social_provider_ids(kind text, ids jsonb)
returns jsonb language sql immutable set search_path = public, pg_temp as $$
  with input as (
    select case kind when 'film' then 'movie' when 'television' then 'tv' end as tmdb_type,
      coalesce(ids->'tmdb', ids->'tmdb_id') as tmdb_id,
      upper(coalesce(ids->>'open_library', ids->>'openlibrary', ids->>'open_library_id')) as open_library_id
  ), parsed as (
    select *,
      case jsonb_typeof(tmdb_id)
        when 'object' then coalesce(tmdb_id->>tmdb_type, tmdb_id->>'id')
        else tmdb_id #>> '{}'
      end as tmdb_value
    from input
  )
  select case
    when tmdb_type is not null then jsonb_strip_nulls(jsonb_build_object(
      'tmdb', substring(btrim(tmdb_value) from '^(?:' || tmdb_type || ':)?([1-9][0-9]{0,9})$'),
      'imdb', substring(lower(btrim(coalesce(ids->>'imdb', ids->>'imdb_id'))) from '^tt[0-9]+$')
    ))
    when kind = 'book' then jsonb_strip_nulls(jsonb_build_object(
      'open_library_work', substring(open_library_id from '(?:^|/)OL([0-9]+W)/?$'),
      'open_library_edition', substring(open_library_id from '(?:^|/)OL([0-9]+M)/?$'),
      'google_books', substring(btrim(coalesce(ids->>'google_books', ids->>'google_books_id')) from '^[A-Za-z0-9_-]+$')
    ))
    when kind = 'game' then jsonb_strip_nulls(jsonb_build_object(
      'steam', substring(btrim(coalesce(ids->>'steam', ids->>'steam_app_id', ids->>'steam_id')) from '^[1-9][0-9]*$'),
      'rawg', substring(btrim(coalesce(ids->>'rawg', ids->>'rawg_id')) from '^[1-9][0-9]*$'),
      'steamgriddb', substring(btrim(coalesce(ids->>'steamgriddb', ids->>'steamgriddb_id')) from '^[1-9][0-9]*$')
    ))
    else '{}'::jsonb
  end
  from parsed;
$$;

create or replace function public.media_social_match_rank(target public.media_items, candidate public.media_items)
returns integer language sql immutable set search_path = public, pg_temp as $$
  with comparable_ids as (
    select a.key, a.value = b.value as matches
    from jsonb_each_text(public.media_social_provider_ids(target.type::text, target.external_ids)) a
    join jsonb_each_text(public.media_social_provider_ids(candidate.type::text, candidate.external_ids)) b using (key)
  ), creators as (
    select nullif(lower(btrim(coalesce(nullif(btrim(target.director), ''), target.creator))), '') as first_creator,
      nullif(lower(btrim(coalesce(nullif(btrim(candidate.director), ''), candidate.creator))), '') as second_creator
  )
  select case
    when target.type <> candidate.type then 0
    when target.id = candidate.id then 2
    -- A work ID identifies book editions even when their edition IDs differ.
    when exists (select 1 from comparable_ids where key = 'open_library_work' and matches) then 2
    when exists (select 1 from comparable_ids where not matches) then 0
    when exists (select 1 from comparable_ids where matches) then 2
    when target.type in ('book', 'other')
      and first_creator = second_creator
      and (target.year = candidate.year or target.year is null or candidate.year is null)
      and public.media_reaction_work_key(target.type::text, target.title, null)
        = public.media_reaction_work_key(candidate.type::text, candidate.title, null) then 1
    when target.type in ('film', 'television', 'game')
      and target.year = candidate.year
      and (first_creator = second_creator or first_creator is null or second_creator is null)
      and public.media_reaction_work_key(target.type::text, target.title, target.year::integer)
        = public.media_reaction_work_key(candidate.type::text, candidate.title, candidate.year::integer) then 1
    else 0
  end
  from creators;
$$;

create or replace function public.media_social_item_is_visible(item public.media_items)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select item.deleted_at is null
    and public.can_view_collection(item.collection_id)
    and exists (select 1 from public.libraries l where l.id = item.library_id and l.deleted_at is null);
$$;

create or replace function public.load_media_social(target_media_item_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  actor uuid := auth.uid();
  target public.media_items;
  target_key text;
begin
  if not public.profile_is_active(actor) then raise exception 'Approved active account required'; end if;
  select m.* into target from public.media_items m
    where m.id = target_media_item_id and public.media_social_item_is_visible(m);
  if not found then raise exception 'Visible media item required'; end if;
  target_key := public.media_reaction_work_key(target.type::text, target.title, target.year::integer);

  return (
    with people as materialized (
      select p.id, p.display_name, p.username, public.are_friends(p.id) as friend,
        public.shares_club_with(p.id) as shared_club
      from public.profiles p
      where p.id <> actor and public.can_view_media_reaction(p.id)
    ), copies as materialized (
      select m.id, c.owner_id, m.star_rating, nullif(btrim(m.notes, E' \t\r\n'), '') as notes, m.updated_at,
        public.media_reaction_work_key(m.type::text, m.title, m.year::integer) as work_key,
        public.media_social_match_rank(target, m) as match_rank
      from public.collections c
      join public.media_items m on m.collection_id = c.id and m.type = target.type
      where c.owner_id in (select id from people)
        and public.media_social_item_is_visible(m)
    ), ratings as (
      select distinct on (owner_id) owner_id, star_rating
      from copies where match_rank > 0 and star_rating is not null
      order by owner_id, match_rank desc, updated_at desc, id
    ), item_notes as (
      select distinct on (owner_id) owner_id, notes
      from copies where match_rank > 0 and notes is not null
      order by owner_id, match_rank desc, updated_at desc, id
    ), reactions as (
      select r.user_id, bool_or(r.kind = 'like') as loved, bool_or(r.kind = 'priority') as priority
      from people p
      join public.media_reactions r on r.user_id = p.id and r.media_type = target.type::text and r.state = 'active'
      left join public.media_social_reaction_sources s using (user_id, kind, work_key)
      left join public.media_items source on source.id = s.media_item_id
      where case
        when s.user_id is not null then source.id is not null
          and public.media_social_item_is_visible(source)
          and public.media_social_match_rank(target, source) > 0
        -- Older Loves have no source. Use a matching copy for aliases, or the
        -- dated work key if the person's copies do not contradict that match.
        else (exists (select 1 from copies c where c.owner_id = r.user_id and c.work_key = r.work_key and c.match_rank > 0)
          or (target.year is not null and r.work_key = target_key))
          and not exists (select 1 from copies c where c.owner_id = r.user_id and c.work_key = r.work_key and c.match_rank = 0)
      end
      group by r.user_id
    ), activity as (
      select p.*, a.star_rating as rating, n.notes,
        coalesce(r.loved, false) as loved, coalesce(r.priority, false) as priority
      from people p
      left join ratings a on a.owner_id = p.id
      left join item_notes n on n.owner_id = p.id
      left join reactions r on r.user_id = p.id
      where a.star_rating is not null or n.notes is not null or r.user_id is not null
    )
    select jsonb_build_object(
      'average_rating', round(avg(a.rating), 2),
      'rating_count', count(a.rating),
      'love_count', count(*) filter (where a.loved),
      'priority_count', count(*) filter (where a.priority),
      'activity', coalesce(jsonb_agg(to_jsonb(a) order by a.notes is null, lower(a.display_name), a.id), '[]'::jsonb)
    )
    from activity a
  );
end;
$$;

revoke all on function public.media_social_provider_ids(text, jsonb),
  public.media_social_match_rank(public.media_items, public.media_items),
  public.media_social_item_is_visible(public.media_items),
  public.load_media_social(uuid) from public, anon, authenticated;
grant execute on function public.load_media_social(uuid) to authenticated;

-- Preserve the existing reaction, stamp-request and legacy interest writes.
create or replace function public.set_media_reaction(target_media_item_id uuid, reaction_kind text, reaction_enabled boolean)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  target public.media_items;
  target_key text;
begin
  if not public.profile_is_active(auth.uid()) then raise exception 'Approved active account required'; end if;
  if reaction_kind not in ('like', 'priority') then raise exception 'Unsupported reaction'; end if;
  select * into target from public.media_items where id = target_media_item_id and deleted_at is null;
  if not found or not public.can_view_media_item(target_media_item_id) then raise exception 'Visible media item required'; end if;
  if reaction_kind = 'priority' and target.type not in ('film', 'television') then
    raise exception 'Priority Watch is only available for films and television';
  end if;
  target_key := public.media_reaction_work_key(target.type::text, target.title, target.year::integer);
  if reaction_enabled then
    insert into public.media_reactions(user_id, kind, work_key, media_type, media_title, media_year, state)
    values(auth.uid(), reaction_kind, target_key, target.type::text, target.title, target.year, 'active')
    on conflict (user_id, kind, work_key) do update set
      media_type = excluded.media_type, media_title = excluded.media_title,
      media_year = excluded.media_year, state = 'active', updated_at = now();
    insert into public.media_social_reaction_sources (user_id, kind, work_key, media_item_id)
    values (auth.uid(), reaction_kind, target_key, target_media_item_id)
    on conflict (user_id, kind, work_key) do update set media_item_id = excluded.media_item_id;
    if reaction_kind = 'priority' then
      update public.watchlist_requests set status = 'declined', final_response = 'keep_stamp',
        resolved_at = now(), updated_at = now()
      where request_type = 'priority_stamp_removal' and target_user_id = auth.uid()
        and stamp_work_key = target_key and status = 'pending';
    end if;
  else
    delete from public.media_reactions where user_id = auth.uid() and kind = reaction_kind and work_key = target_key;
    if reaction_kind = 'priority' then
      update public.watchlist_requests set status = 'accepted', final_response = 'clear_stamp',
        resolved_at = now(), updated_at = now()
      where request_type = 'priority_stamp_removal' and target_user_id = auth.uid()
        and stamp_work_key = target_key and status = 'pending';
    end if;
  end if;
  if reaction_kind = 'priority' then
    delete from public.media_interest i using public.media_items m
    where i.media_item_id = m.id and i.user_id = auth.uid()
      and public.media_reaction_work_key(m.type::text, m.title, m.year::integer) = target_key;
    if reaction_enabled then
      insert into public.media_interest(media_item_id, user_id)
      values(target_media_item_id, auth.uid()) on conflict do nothing;
    end if;
  end if;
end;
$$;

notify pgrst, 'reload schema';
