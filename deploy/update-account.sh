#!/usr/bin/env bash
set -Eeuo pipefail
src_project_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
for src_file in main/server.js main/lib/admin-access.cjs main/lib/site-filing.cjs main/tools/build-pages.js main/public/index.html main/public/js/resources.js main/public/css/home-extras.css main/public/admin/index.html main/public/admin/admin.js main/public/account.js main/public/admin-ui.css main/public/admin-ui.js live/server/server.js live/server/admin-access.cjs live/server/site-filing.cjs live/public/account.js live/public/admin-ui.css live/public/admin-ui.js registration/server.mjs registration/lib/players.mjs registration/lib/admin-access.cjs registration/lib/site-filing.cjs registration/public/account.js registration/public/admin-ui.css registration/public/admin-ui.js registration/public/login.js launcher/start.mjs launcher/common.mjs deploy/configure.mjs; do
  [[ -f "$src_project_root/$src_file" && -r "$src_project_root/$src_file" ]] || { printf '更新文件缺失或不可读：%s\n' "$src_file" >&2; exit 1; }
done
exec bash "$src_project_root/deploy/start-1panel.sh" "$@"
