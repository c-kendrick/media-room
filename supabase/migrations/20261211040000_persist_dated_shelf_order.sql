alter table public.shelves add column if not exists date_order text
  check (date_order in ('manual', 'earliest', 'recent'));

-- A previous date sort only saved positions. Carry it forward when the
-- active, compatible memberships match exactly one chronological direction.
with existing as (
  select s.id as shelf_id, sm.media_item_id, sm.position, sm.created_at, m.logged_on
  from public.shelves s
  join public.libraries destination on destination.id = s.library_id
  join public.shelf_media_items sm on sm.shelf_id = s.id
  join public.media_items m on m.id = sm.media_item_id and m.collection_id = s.collection_id
  join public.libraries home on home.id = m.library_id and home.type = destination.type
  where s.is_dated and s.deleted_at is null and s.date_order is null and m.deleted_at is null
), orders as (
  select shelf_id,
    array_agg(media_item_id order by position, created_at, media_item_id) as saved_order,
    array_agg(media_item_id order by logged_on asc nulls last, position, created_at, media_item_id) as earliest,
    array_agg(media_item_id order by logged_on desc nulls last, position, created_at, media_item_id) as recent
  from existing
  group by shelf_id
  having count(distinct logged_on) > 1
)
update public.shelves s
set date_order = case when o.saved_order = o.earliest then 'earliest' else 'recent' end
from orders o
where s.id = o.shelf_id and (o.saved_order = o.earliest or o.saved_order = o.recent);

update public.shelves set date_order = 'manual' where date_order is null;
alter table public.shelves alter column date_order set default 'manual', alter column date_order set not null;

create or replace function public.save_dated_shelf_order(
  target_shelf_id uuid, ordered_media_ids uuid[], requested_date_order text
) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  shelf_is_dated boolean;
begin
  if requested_date_order is null or requested_date_order not in ('manual', 'earliest', 'recent') then
    raise exception 'Invalid shelf date order';
  end if;

  select s.is_dated into shelf_is_dated
  from public.shelves s
  where s.id = target_shelf_id and s.deleted_at is null and public.can_manage_collection(s.collection_id)
  for update;

  if not found then raise exception 'Collection access required'; end if;
  if not shelf_is_dated and requested_date_order <> 'manual' then
    raise exception 'Date order requires a dated shelf';
  end if;

  perform public.reorder_shelf_media(target_shelf_id, ordered_media_ids);
  update public.shelves set date_order = requested_date_order where id = target_shelf_id;
end;
$$;

revoke all on function public.save_dated_shelf_order(uuid, uuid[], text) from public;
grant execute on function public.save_dated_shelf_order(uuid, uuid[], text) to authenticated;
notify pgrst, 'reload schema';
