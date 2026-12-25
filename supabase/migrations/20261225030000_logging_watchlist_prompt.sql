-- Only return one unambiguous membership in the caller's own collection.
create function public.logging_watchlist_candidate(
  target_item_id uuid, destination_shelf_id uuid, removed_shelf_id uuid default null
)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  target public.media_items%rowtype;
  match_count integer;
  result jsonb;
begin
  if not public.profile_is_active(actor) then
    raise insufficient_privilege using message = 'An active account is required.';
  end if;
  select m.* into target from public.media_items m
  join public.collections c on c.id = m.collection_id and c.owner_id = actor
  join public.libraries l on l.id = m.library_id and l.deleted_at is null
  where m.id = target_item_id and m.deleted_at is null and m.contributor_id is null;
  if not found then raise insufficient_privilege using message = 'Your active item is required.'; end if;
  if destination_shelf_id is null or (public.preferred_media_activity_destination(target)->>'id')::uuid is distinct from destination_shelf_id then
    return null;
  end if;
  if exists (
    select 1 from public.shelves s where s.id = removed_shelf_id and s.collection_id = target.collection_id
      and ((target.type in ('film', 'television') and s.is_required and s.section = 'screen')
        or (target.type::text = s.section::text and target.type in ('book', 'game') and lower(btrim(s.name)) = 'wishlist'))
  ) then return null; end if;

  select count(*), (jsonb_agg(jsonb_build_object(
    'item_id', m.id, 'shelf_id', s.id, 'library_id', s.library_id, 'shelf_name', s.name
  ))->0) into match_count, result
  from public.shelf_media_items sm
  join public.shelves s on s.id = sm.shelf_id and s.collection_id = target.collection_id and s.deleted_at is null
  join public.libraries l on l.id = s.library_id and l.deleted_at is null
  join public.media_items m on m.id = sm.media_item_id and m.collection_id = target.collection_id
    and m.type = target.type and m.deleted_at is null and m.contributor_id is null
  left join media_catalogue.item_map a on a.item_id = target.id
  left join media_catalogue.item_map b on b.item_id = m.id
  where s.id <> destination_shelf_id
    and ((target.type in ('film', 'television') and s.is_required and s.section = 'screen')
      or (target.type::text = s.section::text and target.type in ('book', 'game') and lower(btrim(s.name)) = 'wishlist'))
    and (
      m.id = target.id
      or (a.title_id = b.title_id and media_catalogue.is_verified_title(a.title_id))
      or (
        not coalesce(media_catalogue.is_verified_title(a.title_id), false)
        and not coalesce(media_catalogue.is_verified_title(b.title_id), false)
        and media_catalogue.provisional_items_can_share_rating(target, m)
        and exists (
          select 1
          from jsonb_each_text(public.media_social_provider_ids(target.type::text, target.external_ids)) left_id
          join jsonb_each_text(public.media_social_provider_ids(m.type::text, m.external_ids)) right_id using (key)
          where left_id.key in ('tmdb', 'imdb', 'open_library_work')
            and left_id.value = right_id.value
        )
        and not exists (
          select 1
          from jsonb_each_text(public.media_social_provider_ids(target.type::text, target.external_ids)) left_id
          join jsonb_each_text(public.media_social_provider_ids(m.type::text, m.external_ids)) right_id using (key)
          where left_id.value <> right_id.value
        )
      )
    );
  if match_count = 1 then return result; end if;
  return null;
end;
$$;

create function public.remove_logged_watchlist_membership(
  target_item_id uuid, destination_shelf_id uuid, watchlist_item_id uuid, watchlist_shelf_id uuid
)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
declare
  candidate jsonb;
begin
  -- Lock the membership, then recheck identity, uniqueness and owner in this transaction.
  perform 1 from public.shelf_media_items sm
  where sm.media_item_id = watchlist_item_id and sm.shelf_id = watchlist_shelf_id for update;
  if not found then return false; end if;
  candidate := public.logging_watchlist_candidate(target_item_id, destination_shelf_id, null);
  if candidate->>'item_id' is distinct from watchlist_item_id::text
    or candidate->>'shelf_id' is distinct from watchlist_shelf_id::text then
    return false;
  end if;
  perform public.change_media_shelf_memberships(watchlist_item_id, array[]::uuid[], array[watchlist_shelf_id], null, false, false);
  return true;
end;
$$;

revoke all on function public.logging_watchlist_candidate(uuid, uuid, uuid) from public, anon;
revoke all on function public.remove_logged_watchlist_membership(uuid, uuid, uuid, uuid) from public, anon;
grant execute on function public.logging_watchlist_candidate(uuid, uuid, uuid) to authenticated;
grant execute on function public.remove_logged_watchlist_membership(uuid, uuid, uuid, uuid) to authenticated;
