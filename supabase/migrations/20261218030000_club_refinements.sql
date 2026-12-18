-- The existing triggers supply the recorded timestamp. Removing their fixed
-- start boundary enables future writes immediately, without inserting events.
create or replace function public.media_activity_starts_at()
returns timestamptz language sql immutable set search_path = '' as $$
  select '-infinity'::timestamptz;
$$;

create function public.browse_club_favourite_choices(
  target_club_id uuid, device_preview boolean default false, target_library_id uuid default null,
  target_shelf_id uuid default null, title_query text default '', sort_by text default 'title',
  page_offset integer default 0
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if public.club_home_feature_allowed(target_club_id, 'club_favourites', device_preview) is not true then
    raise insufficient_privilege using message = 'Club Favourites is unavailable.';
  end if;

  return (
    with own_libraries as materialized (
      select l.id, l.collection_id, l.name, l.type
      from public.libraries l join public.collections c on c.id = l.collection_id
      where c.owner_id = auth.uid() and l.deleted_at is null and l.type in ('screen', 'book', 'game')
    ), own_shelves as materialized (
      select s.id, s.library_id, s.name, l.collection_id, l.type
      from public.shelves s join own_libraries l on l.id = s.library_id and l.collection_id = s.collection_id
      where s.deleted_at is null and s.section::text = l.type::text
    ), catalogue as materialized (
      select m as item, m.id, lower(m.title) as title, m.star_rating, m.created_at, m.year,
        public.media_reaction_work_key(m.type::text, m.title, m.year) as reaction_key,
        public.media_social_provider_ids(m.type::text, m.external_ids) as providers,
        lower(btrim(coalesce(nullif(btrim(m.director), ''), m.creator, ''))) as credit
      from public.media_items m
      join own_libraries l on l.id = m.library_id and l.collection_id = m.collection_id
      where m.deleted_at is null and m.type in ('film', 'television', 'book', 'game')
        and (
          (target_shelf_id is null and (target_library_id is null or l.id = target_library_id))
          or exists (
            select 1 from own_shelves s join public.shelf_media_items sm on sm.shelf_id = s.id
            where s.collection_id = l.collection_id and s.type = l.type and sm.media_item_id = m.id
              and (target_library_id is null or s.library_id = target_library_id)
              and (target_shelf_id is null or s.id = target_shelf_id)
          )
        )
        and strpos(lower(m.title), lower(left(btrim(coalesce(title_query, '')), 120))) > 0
    ), identities as (
      select *,
        coalesce(
          'tmdb:' || (providers->>'tmdb'), 'imdb:' || (providers->>'imdb'),
          'open_library_work:' || (providers->>'open_library_work'),
          'open_library_edition:' || (providers->>'open_library_edition'), 'google_books:' || (providers->>'google_books'),
          'steam:' || (providers->>'steam'), 'rawg:' || (providers->>'rawg'),
          'steamgriddb:' || (providers->>'steamgriddb')
        ) as provider_key,
        case when year is not null or ((item).type::text = 'book' and credit <> '')
          then jsonb_build_array(reaction_key, credit)::text end as title_key
      from catalogue
    ), provider_aliases as (
      -- A copy with both IDs can resolve another copy that has only the
      -- secondary ID. Ambiguous aliases do not stand in for a provider ID.
      select (i.item).type as type, alias.key || ':' || alias.value as secondary,
        min(i.provider_key) as primary_key
      from identities i
      cross join lateral jsonb_each_text(i.providers) alias
      where alias.key || ':' || alias.value <> i.provider_key
      group by (i.item).type, alias.key, alias.value
      having count(distinct i.provider_key) = 1
    ), resolved as (
      select i.*, coalesce(a.primary_key, i.provider_key) as canonical_provider
      from identities i left join provider_aliases a on a.type = (i.item).type and a.secondary = i.provider_key
    ), unambiguous as (
      select title_key, min(canonical_provider) as provider_key from resolved
      where title_key is not null group by title_key
      having count(distinct canonical_provider) = 1
    ), keyed as (
      select i.*, coalesce(i.canonical_provider, u.provider_key, 'title:' || i.title_key, 'item:' || i.id) as work_identity
      from resolved i left join unambiguous u using (title_key)
    ), ranked as (
      select k.*, row_number() over (
        partition by (k.item).type, k.work_identity
        order by (k.id = favourite.media_item_id) desc nulls last, k.star_rating desc nulls last,
          ((k.item).poster_url is not null) desc, k.created_at desc nulls last, k.id
      ) as choice,
      max(k.star_rating) over work_copies as best_rating,
      max(k.created_at) over work_copies as last_added
      from keyed k left join public.club_favourites favourite on favourite.user_id = auth.uid()
      window work_copies as (partition by (k.item).type, k.work_identity)
    ), page as (
      select public.club_home_card(r.item) || jsonb_build_object(
        'star_rating', r.best_rating, 'loved', exists (
          select 1 from public.media_reactions loved
          where loved.user_id = auth.uid() and loved.kind = 'like'
            and loved.state = 'active' and loved.work_key = r.reaction_key
        )
      ) as card, row_number() over (order by
        case when sort_by = 'rating' then best_rating end desc nulls last,
        case when sort_by = 'recent' then last_added end desc nulls last,
        case when sort_by = 'year' then year end desc nulls last,
        title, id
      ) as position
      from ranked r where choice = 1
      order by position
      limit 36 offset greatest(coalesce(page_offset, 0), 0)
    )
    select jsonb_build_object(
      'libraries', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name) order by lower(name), id), '[]'::jsonb) from own_libraries),
      'shelves', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'library_id', library_id, 'name', name) order by lower(name), id), '[]'::jsonb) from own_shelves s),
      'total', (select count(*) from ranked where choice = 1),
      'items', (select coalesce(jsonb_agg(card order by position), '[]'::jsonb) from page)
    )
  );
end;
$$;

revoke all on function public.browse_club_favourite_choices(uuid,boolean,uuid,uuid,text,text,integer) from public, anon, authenticated;
grant execute on function public.browse_club_favourite_choices(uuid,boolean,uuid,uuid,text,text,integer) to authenticated;
