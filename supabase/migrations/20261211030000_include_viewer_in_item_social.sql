-- The existing Social visibility helper also allows an active viewer to see their own activity.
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
      where public.can_view_media_reaction(p.id)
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

notify pgrst, 'reload schema';
