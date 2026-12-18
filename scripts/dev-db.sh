#!/usr/bin/env bash
# Starts a throwaway local Postgres for development and tests on port 54329.
set -euo pipefail
RUN=""
if [ "$(id -u)" = "0" ]; then RUN="runuser -u postgres --"; fi
PGBIN=${PGBIN:-/usr/lib/postgresql/16/bin}
DATA=${PGDATA_DIR:-/tmp/postroom-pgdata}
if [ ! -d "$DATA" ]; then
  mkdir -p "$DATA"; [ -n "$RUN" ] && chown postgres "$DATA"
  $RUN "$PGBIN/initdb" -D "$DATA" -U postroom --auth=trust >/dev/null
fi
if ! $RUN "$PGBIN/pg_ctl" -D "$DATA" status >/dev/null 2>&1; then
  $RUN "$PGBIN/pg_ctl" -D "$DATA" -o "-p 54329 -k /tmp" -l "$DATA/log" start >/dev/null
fi
for db in postroom postroom_test; do
  psql -h /tmp -p 54329 -U postroom -d postgres -tc "select 1 from pg_database where datname='$db'" | grep -q 1 || \
    psql -h /tmp -p 54329 -U postroom -d postgres -c "create database $db" >/dev/null
done
echo "postgres://postroom@localhost:54329/postroom"
