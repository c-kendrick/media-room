begin;

-- The RPC creates this row just for the duration of item and shelf insertion.
-- Transaction IDs isolate concurrent saves, and rollback also removes the row.
create schema media_activity_private;
revoke all on schema media_activity_private from public, anon, authenticated, service_role;

create table media_activity_private.add_item_context (
  transaction_id xid8 not null,
  media_item_id uuid not null,
  shelf_id uuid not null,
  primary key (transaction_id, media_item_id)
);
alter table media_activity_private.add_item_context enable row level security;
revoke all on table media_activity_private.add_item_context from public, anon, authenticated, service_role;

-- Scope suppression to the media insert and the designated membership insert
-- inside Add Item. Other memberships and rating/ownership changes still fire.
create or replace function public.capture_media_item_activity()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := statement_timestamp();
  prior_rating numeric;
  rating_changed boolean := false;
  rating_kind text;
begin
  if stamp < public.media_activity_starts_at() or auth.uid() is null then return null; end if;
  if tg_op = 'DELETE' then
    if old.deleted_at is null then
      perform public.append_media_activity('media_removed', stamp, old, null, null, null);
    end if;
    return null;
  end if;

  if tg_op = 'INSERT' then
    if new.deleted_at is null and not exists (
      select 1 from media_activity_private.add_item_context ctx
      where ctx.transaction_id = pg_current_xact_id_if_assigned() and ctx.media_item_id = new.id
    ) then
      perform public.append_media_activity('media_added', stamp, new, null, new.contributed_to_shelf_id, null);
    end if;
    if new.star_rating is not null then
      -- This trigger runs before the existing sync trigger. An inherited rating
      -- has the same canonical prior value and should produce no rating event.
      select m.star_rating into prior_rating from public.media_items m
      where m.collection_id = new.collection_id and m.id <> new.id and m.type = new.type
        and m.year is not distinct from new.year
        and public.media_reaction_work_key(m.type::text,m.title,m.year)
          = public.media_reaction_work_key(new.type::text,new.title,new.year)
      order by m.updated_at desc nulls last, m.id limit 1;
      rating_changed := prior_rating is distinct from new.star_rating;
    end if;
  else
    if (old.deleted_at is null) <> (new.deleted_at is null) then
      perform public.append_media_activity(case when new.deleted_at is null then 'media_restored' else 'media_removed' end,
        stamp, new, null, null, null);
    end if;
    if old.library_id is distinct from new.library_id then
      perform public.append_media_activity('media_library_moved', stamp, new, null, null, null,
        to_jsonb(old.library_id), to_jsonb(new.library_id));
    end if;
    prior_rating := old.star_rating;
    rating_changed := pg_trigger_depth() = 1
      and old.star_rating is distinct from new.star_rating
      and old.collection_id = new.collection_id
      and public.media_reaction_work_key(old.type::text,old.title,old.year)
        = public.media_reaction_work_key(new.type::text,new.title,new.year);
  end if;

  if (tg_op = 'INSERT' and new.owned and new.deleted_at is null)
    or (tg_op = 'UPDATE' and ((old.owned is distinct from new.owned)
      or (new.owned and (old.format is distinct from new.format
        or not (old.platforms @> new.platforms and old.platforms <@ new.platforms))))) then
    perform public.append_media_activity(
      case when not new.owned then 'ownership_removed'
           when tg_op = 'INSERT' or not old.owned then 'ownership_added' else 'ownership_changed' end,
      stamp, new, null, null, null,
      case when tg_op = 'UPDATE' then jsonb_build_object('owned', old.owned, 'format', old.format, 'platforms', old.platforms) end,
      jsonb_build_object('owned', new.owned, 'format', new.format, 'platforms', new.platforms)
    );
  end if;
  if rating_changed then
    rating_kind := case when new.star_rating is null then 'rating_removed'
      when prior_rating is null then 'rating_added' else 'rating_changed' end;
    perform public.append_media_activity(rating_kind, stamp, new, null, null, null,
      to_jsonb(prior_rating), to_jsonb(new.star_rating));
  end if;
  return null;
end;
$$;

create or replace function public.capture_media_membership_activity()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := statement_timestamp();
  membership public.shelf_media_items;
  change record;
  shelf public.shelves;
  item public.media_items;
begin
  if stamp < public.media_activity_starts_at() or auth.uid() is null then return null; end if;
  if tg_op = 'UPDATE' and (old.shelf_id, old.media_item_id) = (new.shelf_id, new.media_item_id) then return null; end if;
  for change in
    select old as membership, 'removed'::text as kind where tg_op <> 'INSERT'
    union all select new, 'added'::text where tg_op <> 'DELETE'
  loop
    membership := change.membership;
    if tg_op = 'INSERT' and exists (
      select 1 from media_activity_private.add_item_context ctx
      where ctx.transaction_id = pg_current_xact_id_if_assigned()
        and ctx.media_item_id = membership.media_item_id and ctx.shelf_id = membership.shelf_id
    ) then continue; end if;
    select s.* into shelf from public.shelves s where s.id = membership.shelf_id and s.deleted_at is null;
    select m.* into item from public.media_items m where m.id = membership.media_item_id and m.deleted_at is null;
    if shelf.id is not null and item.id is not null then
      perform public.append_media_activity(
        case when public.activity_is_watchlist(shelf) then 'watchlist_' else 'shelf_item_' end || change.kind,
        stamp, item, null, shelf.id, shelf.library_id);
    end if;
  end loop;
  return null;
end;
$$;

-- The existing create RPC supplies transactional placement and UUID replay.
-- Enter it with the same collection permission as its media_items insert policy.
create or replace function public.add_media_on_shelves(
  item_payload jsonb, shelf_ids uuid[], placement_preview boolean, activity_preview boolean
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  stamp timestamptz := statement_timestamp();
  draft public.media_items := jsonb_populate_record(null::public.media_items, item_payload);
  destination uuid;
  destination_library uuid;
  created jsonb;
  item public.media_items;
  activity_kind text;
  activity_request_id uuid;
  context_transaction xid8;
begin
  if not public.can_manage_collection(draft.collection_id) then
    raise insufficient_privilege using message = 'Collection access required.';
  end if;

  if stamp >= public.media_activity_starts_at()
    and public.owns_active_collection(draft.collection_id)
    and public.feature_available('media_activity', activity_preview)
  then
    destination := (public.preferred_media_activity_destination(draft)->>'id')::uuid;
    if destination = any(shelf_ids) then
      draft.id := coalesce(draft.id, gen_random_uuid());
      item_payload := item_payload || jsonb_build_object('id', draft.id);
      context_transaction := pg_current_xact_id();
      insert into media_activity_private.add_item_context (transaction_id, media_item_id, shelf_id)
      values (context_transaction, draft.id, destination);
    else
      destination := null;
    end if;
  end if;

  created := public.create_media_on_shelves(item_payload, shelf_ids, placement_preview);
  if destination is null then
    return created;
  end if;
  delete from media_activity_private.add_item_context ctx
  where ctx.transaction_id = context_transaction and ctx.media_item_id = draft.id;
  if (created->>'replayed')::boolean then
    return created;
  end if;

  item := jsonb_populate_record(null::public.media_items, created);
  select s.library_id into strict destination_library
  from public.shelves s
  join public.shelf_media_items sm on sm.shelf_id = s.id
  where s.id = destination and sm.media_item_id = item.id;

  activity_kind := case item.type
    when 'film' then 'watched'
    when 'television' then 'watched'
    when 'book' then 'reading_finished'
    when 'game' then 'played'
  end;
  -- A non-null request ID marks explicit consumption and preserves a null date.
  -- Only the insertion branch can emit it, even if the same item UUID is retried.
  activity_request_id := gen_random_uuid();
  perform public.append_media_activity(activity_kind, stamp, item, null, destination, destination_library,
    null, jsonb_build_object('added_to_shelf_id', destination), item.logged_on, activity_request_id);
  if not exists (
    select 1 from public.media_activity_events
    where actor_id = auth.uid() and request_id = activity_request_id and media_item_id = item.id
  ) then
    raise check_violation using message = 'The consumption activity could not be recorded.';
  end if;
  return created || jsonb_build_object('activity_logged', true);
end;
$$;

revoke all on function public.add_media_on_shelves(jsonb, uuid[], boolean, boolean) from public, anon, authenticated;
grant execute on function public.add_media_on_shelves(jsonb, uuid[], boolean, boolean) to authenticated;

commit;
