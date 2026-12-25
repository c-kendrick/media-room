-- Scope reaction candidates before checking source visibility and join precomputed work keys.
create or replace function media_catalogue.visible_verified_reactions(target_titles uuid[], target_users uuid[])
returns table (user_id uuid, kind text, title_id uuid, work_key text, source_item_id uuid, state text)
language sql stable set search_path = '' as $$
  with canonical as materialized (
    select tr.*
    from media_catalogue.title_reactions tr
    join media_catalogue.media_titles t on t.id = tr.title_id and t.provisional_item_id is null
    where tr.title_id = any(target_titles)
      and (target_users is null or tr.user_id = any(target_users))
      and public.can_view_media_reaction(tr.user_id)
  ), owners_needing_sources as materialized (
    select distinct user_id from canonical where source_media_item_id is null
  ), owned_items as materialized (
    select c.owner_id, m as item, media_catalogue.resolve_item_title_id(m) as title_id
    from owners_needing_sources o
    join public.collections c on c.owner_id = o.user_id
    join public.media_items m on m.collection_id = c.id and m.deleted_at is null
  ), source_candidates as materialized (
    select m.owner_id, m.item, m.title_id
    from owned_items m
    join (select distinct user_id, title_id from canonical where source_media_item_id is null) tr
      on tr.user_id = m.owner_id and tr.title_id = m.title_id
  ), candidates as materialized (
    select l.*, count(*) over (partition by l.user_id, l.kind, l.title_id) as matches
    from media_catalogue.verified_legacy_reaction_links(target_users) l
    where l.title_id = any(target_titles)
  ), fallback as materialized (
    select l.*
    from candidates l
    where l.matches = 1
      and public.can_view_media_reaction(l.user_id)
      and not exists (
        select 1 from media_catalogue.title_reactions tr
        where (tr.user_id, tr.kind, tr.title_id) = (l.user_id, l.kind, l.title_id)
      )
  )
  select tr.user_id, tr.kind, tr.title_id, tr.legacy_work_key, coalesce(src.id, owned_source.id), tr.state
  from canonical tr
  left join public.media_items src on src.id = tr.source_media_item_id
  left join lateral (
    select (m.item).id
    from source_candidates m
    where tr.source_media_item_id is null and m.owner_id = tr.user_id and m.title_id = tr.title_id
      and public.media_social_item_is_visible(m.item)
    order by (public.media_reaction_work_key((m.item).type::text, (m.item).title, (m.item).year) = tr.legacy_work_key) desc nulls last, (m.item).id
    limit 1
  ) owned_source on true
  where (
      (src.id is not null and public.media_social_item_is_visible(src)
        and media_catalogue.reaction_source_is_available(src, tr.user_id)
        and media_catalogue.resolve_item_title_id(src) = tr.title_id)
      or owned_source.id is not null
    )
  union all
  select l.user_id, l.kind, l.title_id, l.work_key, src.id, l.state
  from fallback l
  join public.media_items src on src.id = l.source_item_id
  where public.media_social_item_is_visible(src);
$$;

create or replace function public.load_club_main_watchlist_context(
  target_owner_ids uuid[],
  catalogue_preview boolean,
  identity_preview boolean,
  target_club_id uuid
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  catalogue_active boolean := public.feature_available('canonical_titles', catalogue_preview or identity_preview);
  identity_active boolean := public.feature_available('canonical_identity', identity_preview);
begin
  if actor is null or not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'Approved active account required.';
  end if;
  if not identity_active then
    raise insufficient_privilege using message = 'Canonical identity is not enabled.';
  end if;

  if target_club_id is not null and not exists (
    select 1 from public.club_memberships cm where cm.club_id = target_club_id and cm.user_id = actor
  ) then
    raise insufficient_privilege using message = 'Club membership is required.';
  end if;

  return (
    with scoped_owners as materialized (
      select distinct u.id as owner_id
      from unnest(coalesce(target_owner_ids, array[]::uuid[])) as u(id)
      where public.profile_is_active(u.id)
        and ((target_club_id is null and u.id = actor) or exists (
          select 1 from public.club_memberships cm where cm.club_id = target_club_id and cm.user_id = u.id
        ))
    ), visible_collections as materialized (
      select c.id, c.owner_id, c.title, c.description, c.book_description, c.game_description, c.updated_at
      from public.collections c
      join scoped_owners o on o.owner_id = c.owner_id
      where public.can_view_collection(c.id)
    ), mirrored_shelves as materialized (
      select s.id, s.collection_id, s.library_id, s.section, s.name, s.subtitle, s.is_queue_list,
        s.is_numbered, s.is_dated, s.date_order, s.position, s.deleted_at, s.is_required,
        s.show_in_main_watchlist, s.main_watchlist_position
      from public.shelves s
      join visible_collections c on c.id = s.collection_id
      join public.libraries l on l.id = s.library_id and l.deleted_at is null
      where s.section = 'screen' and s.deleted_at is null and s.show_in_main_watchlist
    ), visible_screen_media as materialized (
      select m.*
      from public.media_items m
      join visible_collections c on c.id = m.collection_id
      join public.libraries l on l.id = m.library_id and l.deleted_at is null
      where m.deleted_at is null and m.type in ('film', 'television')
    ), mirrored_memberships as materialized (
      select sm.shelf_id, sm.media_item_id, sm.position
      from public.shelf_media_items sm
      join mirrored_shelves s on s.id = sm.shelf_id
      join visible_screen_media m on m.id = sm.media_item_id and m.collection_id = s.collection_id
    ), available_reactions as materialized (
      select * from media_catalogue.project_work_reactions(
        (select array_agg(m.id) from visible_screen_media m), catalogue_active, true,
        array(select owner_id from scoped_owners)
      )
    ), media_keys as materialized (
      select m.id, media_catalogue.resolve_item_title_id(m) as title_id,
        public.media_reaction_work_key(m.type::text, m.title, m.year) as raw_key
      from visible_screen_media m
    ), provisional_keys as materialized (
      select distinct mk.id, k.work_key
      from media_keys mk
      join visible_screen_media m on m.id = mk.id
      cross join lateral (values (mk.raw_key), (media_catalogue.effective_work_key(m, catalogue_active))) k(work_key)
      where not coalesce(media_catalogue.is_verified_title(mk.title_id), false)
    ), reaction_matches as materialized (
      select mk.id, r.user_id, r.kind, r.work_key, r.title_id, r.source_item_id
      from media_keys mk
      join available_reactions r on r.title_id = mk.title_id
      union all
      select mk.id, r.user_id, r.kind, r.work_key, r.title_id, r.source_item_id
      from provisional_keys mk
      join available_reactions r on r.title_id is null and r.work_key = mk.work_key
    ), chosen_media as materialized (
      select m.* from visible_screen_media m
      where exists (select 1 from mirrored_memberships mm where mm.media_item_id = m.id)
        or exists (
          select 1 from reaction_matches r
          where r.id = m.id and r.kind = 'priority' and (
            r.source_item_id = m.id or exists (
              select 1 from public.media_interest i where i.media_item_id = m.id and i.user_id = r.user_id
                and public.can_view_interest(i.media_item_id, i.user_id)
            )
          )
        )
    ), reactions as materialized (
      select distinct jsonb_strip_nulls(to_jsonb(r) - 'id' - 'source_item_id' || '{"state":"active"}'::jsonb) as row_data, r.user_id
      from reaction_matches r join chosen_media m on m.id = r.id
    ), interests as materialized (
      select i.media_item_id, i.user_id
      from public.media_interest i
      join scoped_owners o on o.owner_id = i.user_id
      join chosen_media m on m.id = i.media_item_id
      where public.can_view_media_reaction(i.user_id) and public.can_view_interest(i.media_item_id, i.user_id)
    )
    select jsonb_build_object(
      'collections', coalesce((select jsonb_agg(to_jsonb(c) order by c.owner_id) from visible_collections c), '[]'::jsonb),
      'shelves', coalesce((select jsonb_agg(to_jsonb(s) order by s.main_watchlist_position nulls last, s.position, s.id) from mirrored_shelves s), '[]'::jsonb),
      'memberships', coalesce((select jsonb_agg(to_jsonb(mm) order by mm.shelf_id, mm.position, mm.media_item_id) from mirrored_memberships mm), '[]'::jsonb),
      'media', coalesce((select jsonb_agg(
        media_catalogue.effective_media_json(m, catalogue_active, false, false, true)
        order by m.created_at, m.id
      ) from chosen_media m), '[]'::jsonb),
      'reactions', coalesce((select jsonb_agg(r.row_data) from reactions r), '[]'::jsonb),
      'interests', coalesce((select jsonb_agg(to_jsonb(i)) from interests i), '[]'::jsonb),
      'profiles', coalesce((select jsonb_agg(to_jsonb(p)) from public.public_profiles p where exists (
        select 1 from visible_collections c where c.owner_id = p.id
        union all select 1 from reactions r where r.user_id = p.id
        union all select 1 from interests i where i.user_id = p.id
      )), '[]'::jsonb)
    )
  );
end;
$$;
