#!/bin/sh
# Postroom starts as root only long enough to make sure its data folders exist and belong to
# the app user (uid 1000), then drops to that user. Docker often creates bind-mounted folders as root,
# which otherwise leaves the app unable to save images or backups.
set -e
APP_UID="${PUID:-1000}"
APP_GID="${PGID:-1000}"
if [ "$(id -u)" = "0" ]; then
  for d in "${MEDIA_DIR:-/data/media}" "${BACKUP_DIR:-/data/backups}"; do
    mkdir -p "$d"
    owner="$(stat -c %u "$d")"
    if [ "$owner" != "$APP_UID" ]; then
      echo "postroom: giving $d to uid $APP_UID (was $owner)"
      chown -R "$APP_UID:$APP_GID" "$d"
    fi
  done
  exec setpriv --reuid="$APP_UID" --regid="$APP_GID" --init-groups "$@"
fi
exec "$@"
