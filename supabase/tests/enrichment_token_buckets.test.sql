begin;

create schema if not exists extensions;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;

select plan(21);

insert into auth.users (id, raw_user_meta_data) values
  ('62e58f08-d182-47f5-a79e-1c4540a1bd82', '{"username":"enrichment-bucket-fixture-a"}'),
  ('62e58f08-d182-47f5-a79e-1c4540a1bd83', '{"username":"enrichment-bucket-fixture-b"}');

select ok(not has_function_privilege('anon', 'public.claim_enrichment_request(text)', 'execute'),
  'anonymous users cannot call the rate-limit RPC');
select ok(has_function_privilege('authenticated', 'public.claim_enrichment_request(text)', 'execute'),
  'the Edge Functions can still call the rate-limit RPC as the requesting user');
select ok(not has_table_privilege('authenticated', 'public.enrichment_token_buckets', 'select')
  and not has_table_privilege('authenticated', 'public.enrichment_token_buckets', 'insert')
  and not has_table_privilege('authenticated', 'public.enrichment_token_buckets', 'update')
  and not has_table_privilege('authenticated', 'public.enrichment_token_buckets', 'delete'),
  'users cannot read or change bucket state directly');
select throws_ok($$select claim_enrichment_request('poster-search')$$, 'P0001', 'Sign in is required.',
  'requests without a user are rejected');

set local "request.jwt.claim.sub" = '62e58f08-d182-47f5-a79e-1c4540a1bd82';
select throws_ok($$select claim_enrichment_request('unknown')$$, 'P0001', 'Unknown enrichment action.',
  'an unrecognised action cannot create a bucket');

set local role authenticated;
select is(claim_enrichment_request('poster-search'), '{"allowed":true,"retry_after":0,"hourly_limit":600}'::jsonb,
  'poster searches start with an allowance of 600');
select is(claim_enrichment_request('poster-search'), '{"allowed":false,"retry_after":1,"hourly_limit":600}'::jsonb,
  'a second poster search respects the one-second cooldown');
select is(claim_enrichment_request('details-search'), '{"allowed":true,"retry_after":0,"hourly_limit":600}'::jsonb,
  'details searches have a separate allowance of 600');
select is(claim_enrichment_request('details-search'), '{"allowed":false,"retry_after":1,"hourly_limit":600}'::jsonb,
  'a second details search respects the one-second cooldown');
select is(claim_enrichment_request('poster-batch'), '{"allowed":true,"retry_after":0,"hourly_limit":60}'::jsonb,
  'poster batches start with an allowance of 60');
select is(claim_enrichment_request('poster-batch'), '{"allowed":false,"retry_after":10,"hourly_limit":60}'::jsonb,
  'a second poster batch respects the ten-second cooldown');
select is(claim_enrichment_request('details-batch'), '{"allowed":true,"retry_after":0,"hourly_limit":60}'::jsonb,
  'details batches have a separate allowance of 60');
select is(claim_enrichment_request('details-batch'), '{"allowed":false,"retry_after":10,"hourly_limit":60}'::jsonb,
  'a second details batch respects the ten-second cooldown');

set local "request.jwt.claim.sub" = '62e58f08-d182-47f5-a79e-1c4540a1bd83';
select is(claim_enrichment_request('poster-search')->>'allowed', 'true',
  'a different user has their own search allowance and cooldown');
reset role;

set local "request.jwt.claim.sub" = '62e58f08-d182-47f5-a79e-1c4540a1bd82';
select is((select credit_seconds from enrichment_token_buckets where user_id = auth.uid() and action = 'poster-search'),
  3594::numeric, 'a search spends six seconds of refill credit and a rejected search spends nothing');
select is((select credit_seconds from enrichment_token_buckets where user_id = auth.uid() and action = 'poster-batch'),
  3540::numeric, 'a batch spends sixty seconds of refill credit and a rejected batch spends nothing');

update enrichment_token_buckets
set credit_seconds = 0, last_claimed_at = clock_timestamp() - interval '2 seconds'
where user_id = auth.uid() and action = 'poster-search';
select is(claim_enrichment_request('poster-search'), '{"allowed":false,"retry_after":4,"hourly_limit":600}'::jsonb,
  'an empty search bucket returns the time until one full token refills');

update enrichment_token_buckets
set last_claimed_at = clock_timestamp() - interval '6.5 seconds'
where user_id = auth.uid() and action = 'poster-search';
select is(claim_enrichment_request('poster-search')->>'allowed', 'true',
  'one token refills without waiting for the hour to end');
select ok((select credit_seconds between 0.5 and 1.5 from enrichment_token_buckets
  where user_id = auth.uid() and action = 'poster-search'),
  'spending a refilled token retains fractional credit for the next one');

update enrichment_token_buckets
set credit_seconds = 0, last_claimed_at = clock_timestamp() - interval '15 seconds'
where user_id = auth.uid() and action = 'poster-batch';
select is(claim_enrichment_request('poster-batch'), '{"allowed":false,"retry_after":45,"hourly_limit":60}'::jsonb,
  'an empty batch bucket refills one token per minute even after the cooldown ends');

update enrichment_token_buckets
set last_claimed_at = clock_timestamp() - interval '2 hours'
where user_id = auth.uid() and action = 'poster-batch';
do $$begin perform claim_enrichment_request('poster-batch'); end$$;
select is((select credit_seconds from enrichment_token_buckets where user_id = auth.uid() and action = 'poster-batch'),
  3540::numeric, 'unused credit cannot accumulate beyond one full bucket');

select * from finish();
rollback;
