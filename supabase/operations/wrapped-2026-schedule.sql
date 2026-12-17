-- Run as postgres in the Supabase SQL Editor after migration 20261217050000.
-- Enable the Cron integration in the Dashboard before executing this block.
begin;

select cron.schedule(
  'media-room-wrapped-2026',
  '* * * * *',
  $job$select wrapped_history.advance_2026();$job$
);
select wrapped_history.advance_2026();

commit;
