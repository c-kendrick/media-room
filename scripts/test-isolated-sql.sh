#!/usr/bin/env bash
set -euo pipefail

# This runner starts its own cluster and never uses a configured database URL.
pg_bin=${MEDIA_ROOM_PG_BIN:-/usr/lib/postgresql/16/bin}
faketime_library=${MEDIA_ROOM_FAKETIME_LIBRARY:-/usr/lib/x86_64-linux-gnu/faketime/libfaketime.so.1}
test -r "$faketime_library"
pg_dir=$(mktemp -d "${RUNNER_TEMP:-/tmp}/media-room-pg.XXXXXX")
cleanup() {
  "$pg_bin/pg_ctl" -D "$pg_dir/data" -m fast stop >/dev/null 2>&1 || true
  rm -rf -- "$pg_dir"
}
trap cleanup EXIT

"$pg_bin/initdb" -D "$pg_dir/data" -U postgres --auth=trust --no-locale -E UTF8 >/dev/null
# The Wrapped preservation migration deliberately requires a pre-cutoff baseline.
# Simulate that date only inside this disposable PostgreSQL server.
FAKETIME='@2026-12-24 12:00:00' FAKETIME_DONT_FAKE_MONOTONIC=1 LD_PRELOAD="$faketime_library" \
  "$pg_bin/pg_ctl" -D "$pg_dir/data" -l "$pg_dir/postgres.log" \
  -o "-c listen_addresses='' -k $pg_dir -p 55432 -c track_commit_timestamp=on" start
export PGHOST="$pg_dir" PGPORT=55432 PGUSER=postgres PGDATABASE=postgres
psql() { "$pg_bin/psql" -X -v ON_ERROR_STOP=1 "$@"; }

psql <<'SQL'
create role anon;
create role authenticated;
create role service_role bypassrls;
create schema auth;
create schema extensions;
grant usage on schema auth, extensions to public;
create table auth.users (
  id uuid primary key, email text, aud text, role text, email_confirmed_at timestamptz,
  raw_app_meta_data jsonb, raw_user_meta_data jsonb default '{}',
  created_at timestamptz, updated_at timestamptz
);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
$$;
create function auth.role() returns text language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('role', true), 'none'));
$$;
create function auth.jwt() returns jsonb language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb, '{}'::jsonb);
$$;
alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated, service_role;
alter default privileges in schema public grant usage, select on sequences to anon, authenticated, service_role;
SQL

for migration in supabase/migrations/*.sql; do
  psql -q -f "$migration"
done
for suite in tests/canonical-title-*.sql; do
  printf 'Running %s\n' "$suite"
  psql -q -v isolated_rehearsal=true -f "$suite"
done

export PATH="$pg_bin:$PATH"
pg_prove supabase/tests/*.test.sql
psql -q <<'SQL'
update public.home_feature_flags
set live = true
where id in ('canonical_titles', 'canonical_identity');
SQL
pg_prove supabase/tests/item_social.test.sql supabase/tests/home_update.test.sql supabase/tests/notes_reviews.test.sql
