-- Run on a fresh disposable migrated PostgreSQL database as its local superuser.
-- Requires dblink and a local Unix socket that accepts connections for current_user.
-- This test commits synthetic catalogue rows, removes them on success, and never changes legacy rows.
-- Discard the fixture database after any failure.
\set ON_ERROR_STOP on
\if :{?isolated_rehearsal}
\else
  \set isolated_rehearsal false
\endif
\if :isolated_rehearsal
\else
  do $$ begin raise exception 'Explicit confirmation of an isolated rehearsal database is required'; end $$;
\endif

begin isolation level read committed;
set local statement_timeout = '30s';
create extension if not exists dblink with schema extensions;

-- Force a known lock state before committing or rolling back the first session.
create function pg_temp.await_title_registration(follower integer)
returns void language plpgsql as $$
begin
  for attempt in 1..200 loop
    perform pg_stat_clear_snapshot();
    if exists (select from pg_stat_activity where pid = follower and wait_event_type = 'Lock' and wait_event = 'advisory') then
      return;
    end if;
    perform pg_sleep(0.025);
  end loop;
  raise exception 'The second registration did not wait for the first transaction';
end;
$$;

do $$
declare
  socket_dir text := btrim(split_part(current_setting('unix_socket_directories'), ',', 1));
  connection text;
  follower_pid integer;
  registered uuid;
  repeated uuid;
  aborted uuid;
  recovered uuid;
  committed_request constant text := $q$select media_catalogue.register_verified_title(
    'film', 'tmdb', '9999999998', '{"title":"Concurrency fixture"}', 'synthetic concurrency fixture')$q$;
  rolled_back_request constant text := $q$select media_catalogue.register_verified_title(
    'film', 'tmdb', '9999999999', '{"title":"Rollback fixture"}', 'synthetic concurrency fixture')$q$;
begin
  if socket_dir !~ '^/[a-zA-Z0-9_./-]+$' or current_database() !~ '^[a-zA-Z0-9_-]+$'
    or current_user !~ '^[a-zA-Z0-9_-]+$' then
    raise exception 'Use a local socket path and simple fixture database and role names';
  end if;
  if exists (
    select from media_catalogue.title_identities
    where (media_type, provider) = ('film', 'tmdb') and work_id in ('9999999998', '9999999999')
  ) then
    raise exception 'Fixture provider IDs are already in use';
  end if;

  connection := format('host=%s port=%s dbname=%s user=%s', socket_dir, current_setting('port'), current_database(), current_user);
  perform extensions.dblink_connect('canonical_writer', connection);
  perform extensions.dblink_connect('canonical_follower', connection);
  select pid into strict follower_pid from extensions.dblink('canonical_follower', 'select pg_backend_pid()') as remote(pid integer);

  perform extensions.dblink_exec('canonical_writer', 'begin');
  select title into strict registered from extensions.dblink('canonical_writer', committed_request) as remote(title uuid);
  perform extensions.dblink_send_query('canonical_follower', committed_request);
  perform pg_temp.await_title_registration(follower_pid);
  perform extensions.dblink_exec('canonical_writer', 'commit');
  select title into strict repeated from extensions.dblink_get_result('canonical_follower') as remote(title uuid);
  perform * from extensions.dblink_get_result('canonical_follower') as remote(title uuid);
  if registered is distinct from repeated or (
    select count(*) from media_catalogue.title_identities
    where (media_type, provider, work_id, title_id) = ('film', 'tmdb', '9999999998', registered)
  ) <> 1 then
    raise exception 'Concurrent registration failed to reuse the committed canonical UUID';
  end if;

  perform extensions.dblink_exec('canonical_writer', 'begin');
  perform extensions.dblink_exec('canonical_follower', 'begin');
  select title into strict aborted from extensions.dblink('canonical_writer', rolled_back_request) as remote(title uuid);
  perform extensions.dblink_send_query('canonical_follower', rolled_back_request);
  perform pg_temp.await_title_registration(follower_pid);
  perform extensions.dblink_exec('canonical_writer', 'rollback');
  select title into strict recovered from extensions.dblink_get_result('canonical_follower') as remote(title uuid);
  perform * from extensions.dblink_get_result('canonical_follower') as remote(title uuid);
  perform extensions.dblink_exec('canonical_follower', 'rollback');
  if aborted = recovered or exists (select from media_catalogue.media_titles where id in (aborted, recovered)) then
    raise exception 'Rollback did not recover cleanly from concurrent registration';
  end if;

  perform extensions.dblink_exec('canonical_writer', format(
    'delete from media_catalogue.title_identities where title_id = %L;
     delete from media_catalogue.media_titles where id = %L', registered, registered
  ));
  perform extensions.dblink_disconnect('canonical_follower');
  perform extensions.dblink_disconnect('canonical_writer');
  raise notice 'Concurrent registration, idempotent reuse and rollback recovery passed';
end;
$$;
rollback;
