-- Credits are stored as seconds of refill time so fractional progress is
-- retained exactly. A full bucket holds 600 searches or 60 batches.
create table if not exists public.enrichment_token_buckets (
  user_id uuid not null references auth.users(id) on delete cascade,
  action text not null check (action in ('poster-search', 'details-search', 'poster-batch', 'details-batch')),
  credit_seconds numeric(10, 6) not null check (credit_seconds between 0 and 3600),
  last_claimed_at timestamptz not null,
  primary key (user_id, action)
);

alter table public.enrichment_token_buckets enable row level security;
revoke all on public.enrichment_token_buckets from public, anon, authenticated;

create or replace function public.claim_enrichment_request(target_action text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  actor uuid := auth.uid();
  full_credit constant integer := 3600;
  cooldown_seconds integer;
  hourly_limit integer;
  token_cost_seconds numeric;
  claimed_at timestamptz;
  previous_claim timestamptz;
  available_credit numeric;
  elapsed_seconds numeric;
  retry_after integer := 0;
begin
  if actor is null then
    raise exception 'Sign in is required.';
  end if;

  select limits.cooldown_seconds, limits.hourly_limit
    into cooldown_seconds, hourly_limit
  from (values
    ('poster-search', 1, 600),
    ('details-search', 1, 600),
    ('poster-batch', 10, 60),
    ('details-batch', 10, 60)
  ) as limits(action, cooldown_seconds, hourly_limit)
  where limits.action = target_action;

  if cooldown_seconds is null then
    raise exception 'Unknown enrichment action.';
  end if;

  token_cost_seconds := full_credit::numeric / hourly_limit;
  perform pg_advisory_xact_lock(hashtextextended(actor::text || ':' || target_action, 0));
  claimed_at := clock_timestamp();

  select credit_seconds, last_claimed_at into available_credit, previous_claim
  from public.enrichment_token_buckets
  where user_id = actor and action = target_action;

  if found then
    elapsed_seconds := extract(epoch from claimed_at - previous_claim);
    available_credit := least(full_credit, available_credit + greatest(0, elapsed_seconds));
    retry_after := ceil(greatest(0, cooldown_seconds - elapsed_seconds, token_cost_seconds - available_credit))::integer;
    if retry_after > 0 then
      return jsonb_build_object('allowed', false, 'retry_after', retry_after, 'hourly_limit', hourly_limit);
    end if;
  else
    available_credit := full_credit;
  end if;

  insert into public.enrichment_token_buckets (user_id, action, credit_seconds, last_claimed_at)
  values (actor, target_action, available_credit - token_cost_seconds, claimed_at)
  on conflict (user_id, action) do update
  set credit_seconds = excluded.credit_seconds, last_claimed_at = excluded.last_claimed_at;

  return jsonb_build_object('allowed', true, 'retry_after', 0, 'hourly_limit', hourly_limit);
end;
$$;

revoke all on function public.claim_enrichment_request(text) from public, anon;
grant execute on function public.claim_enrichment_request(text) to authenticated;

comment on function public.claim_enrichment_request(text) is
  'Atomically spends one token from a gradually refilling per-user, per-action bucket and enforces a minimum cooldown.';

notify pgrst, 'reload schema';
