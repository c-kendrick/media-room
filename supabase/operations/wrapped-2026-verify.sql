-- Read-only. Run as postgres after applying migrations and installing the Cron job.
select
  c.year,
  c.boundary_at at time zone 'Australia/Sydney' as sydney_boundary,
  c.boundary_at at time zone 'UTC' as utc_boundary,
  current_setting('track_commit_timestamp') as commit_tracking,
  c.baseline_at,
  c.baseline_xid,
  c.boundary_recorded_at,
  c.journal_entries,
  c.applied_entries,
  c.last_commit_at,
  c.state_digest,
  (select count(*) from wrapped_history.edition_payloads e
    where e.year = c.year and e.revision = 1 and e.audience_id = '00000000-0000-0000-0000-000000000000'::uuid) as club_editions,
  (select count(*) from wrapped_history.edition_payloads e
    where e.year = c.year and e.revision = 1 and e.audience_id <> '00000000-0000-0000-0000-000000000000'::uuid) as personal_editions,
  public.media_activity_starts_at() as activity_starts_at,
  clock_timestamp() >= public.media_activity_starts_at() as activity_started,
  job.active as cron_active,
  job.schedule as cron_schedule,
  latest.status as last_cron_status,
  latest.start_time as last_cron_start,
  latest.return_message as last_cron_message
from wrapped_history.cutover c
left join cron.job job on job.jobname = 'media-room-wrapped-2026' and job.database = current_database()
left join lateral (
  select status, start_time, return_message
  from cron.job_run_details run where run.jobid = job.jobid
  order by start_time desc limit 1
) latest on true
where c.year = 2026;
