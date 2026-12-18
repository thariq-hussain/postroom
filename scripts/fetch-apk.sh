#!/usr/bin/env bash
# Puts the signed Android app from the android-app branch (kept there by CI) into web/public/app/,
# so a build from source serves it at /app/postroom.apk and the app can offer itself as an update.
# Run from the repository root before `docker compose build`. Does nothing (and says so) if CI hasn't built one.
set -euo pipefail
if ! git fetch --depth=1 origin android-app 2>/dev/null; then
  echo "No android-app branch yet, so no Android app in this build."
  exit 0
fi
mkdir -p web/public/app
git show FETCH_HEAD:postroom.apk > web/public/app/postroom.apk
git show FETCH_HEAD:version.json > web/public/app/version.json
echo "Android app $(cat web/public/app/version.json)"
