#!/usr/bin/env bash
set -Eeuo pipefail
cp -R /opt/src-dependencies/node_modules/. /app/registration/node_modules/
exec node launcher/start.mjs
