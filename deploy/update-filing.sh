#!/usr/bin/env bash
set -Eeuo pipefail
src_project_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
for src_file in main/lib/site-filing.cjs main/public/site-filing.js main/public/site-filing.css live/server/site-filing.cjs live/public/site-filing.js live/public/site-filing.css registration/lib/site-filing.cjs registration/public/site-filing.js registration/public/site-filing.css; do
  [[ -f "$src_project_root/$src_file" ]] || { printf '更新文件缺失：%s\n' "$src_file" >&2; exit 1; }
done
if [[ "$#" -eq 0 ]]; then set -- --domain mcsrc.cn; fi
exec bash "$src_project_root/deploy/start-1panel.sh" "$@"
