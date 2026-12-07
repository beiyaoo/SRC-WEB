#!/usr/bin/env bash
set -Eeuo pipefail
src_project_root="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)"
cd -- "$src_project_root"
if [[ "$src_project_root" == / ]]; then
  printf '%s\n' '请上传完整的 SRC-Web-IP 项目目录。' >&2
  exit 1
fi
for src_required_file in deploy/compose.yaml deploy/Dockerfile deploy/configure.mjs deploy/container-entry.sh launcher/start.mjs launcher/common.mjs launcher/storage.cjs launcher/build-assets.mjs launcher/web-protection.cjs main/server.js main/tools/build-pages.js live/deploy/start.mjs live/server/server.js registration/server.mjs registration/package.json registration/package-lock.json forge/server.mjs forge/gateway.mjs forge/install.mjs forge/release.json; do
  if [[ ! -f "$src_required_file" || ! -r "$src_required_file" ]]; then
    printf '部署文件缺失或不可读：%s/%s\n' "$src_project_root" "$src_required_file" >&2
    exit 1
  fi
done
for src_state_pair in 'data/settings.json:settings.json' 'data/main/config/site.json:main/config/site.json'; do
  src_current_file="${src_state_pair%%:*}"
  src_legacy_file="${src_state_pair#*:}"
  if [[ ! -r "$src_current_file" && ! -r "$src_legacy_file" ]]; then
    printf '数据配置缺失或不可读：%s\n' "$src_current_file" >&2
    exit 1
  fi
done
src_compose=(docker compose --project-directory "$src_project_root/deploy" -f "$src_project_root/deploy/compose.yaml")
if ! command -v docker >/dev/null || ! docker compose version >/dev/null 2>&1; then
  printf '%s\n' '需要 Docker Engine 和 Compose 插件。Ubuntu 请运行 start-ubuntu.sh；1Panel 请在面板中安装 Docker。' >&2
  exit 1
fi
docker info >/dev/null
src_uid="${SRC_UID:-1000}"
src_gid="${SRC_GID:-1000}"
[[ "$src_uid" =~ ^[0-9]+$ && "$src_gid" =~ ^[0-9]+$ ]] || { printf '%s\n' 'SRC_UID 与 SRC_GID 必须是数字。' >&2; exit 1; }
[[ "$src_uid" -gt 0 && "$src_gid" -gt 0 ]] || { printf '%s\n' '请使用非 root 的 UID/GID。' >&2; exit 1; }
if [[ "$EUID" -eq 0 ]]; then
  chown -hR -- "$src_uid:$src_gid" "$src_project_root"
  export SRC_UID="$src_uid" SRC_GID="$src_gid"
else
  export SRC_UID="$(id -u)" SRC_GID="$(id -g)"
fi
chmod -R u+rwX -- "$src_project_root"
"${src_compose[@]}" build
"${src_compose[@]}" run --rm --no-deps websites node -e '
const fs=require("node:fs");
const required=["deploy/configure.mjs","deploy/container-entry.sh","launcher/start.mjs","launcher/common.mjs","launcher/storage.cjs","launcher/build-assets.mjs","launcher/web-protection.cjs","main/server.js","main/tools/build-pages.js","live/deploy/start.mjs","live/server/server.js","registration/server.mjs","registration/package.json","registration/package-lock.json","forge/server.mjs","forge/gateway.mjs","forge/install.mjs","forge/release.json"];
for(const candidates of [["data/settings.json","settings.json"],["data/main/config/site.json","main/config/site.json"]])required.push(candidates.find(file=>fs.existsSync("/app/"+file))||candidates[0]);
let failed=false;
for(const relative of required){
  const file="/app/"+relative;
  try{if(!fs.statSync(file).isFile())throw Error("不是文件");fs.accessSync(file,fs.constants.R_OK);}
  catch(error){failed=true;console.error("容器无法读取部署文件："+file+"（"+(error.code||error.message)+"）");}
}
if(failed){
  console.error("请检查项目目录挂载、文件权限及 Docker 是否运行在本机。不要清空数据目录。");
  console.error("容器用户："+process.getuid()+":"+process.getgid());
  for(const directory of ["/app","/app/deploy"]){
    try{const stat=fs.statSync(directory);console.error("挂载目录："+directory+"，属主 "+stat.uid+":"+stat.gid+"，权限 "+(stat.mode&0o777).toString(8));}
    catch(error){console.error("无法检查目录："+directory+"（"+(error.code||error.message)+"）");}
  }
  process.exit(1);
}
console.log("项目目录挂载检查通过。");
'
"${src_compose[@]}" stop
"${src_compose[@]}" run --rm --no-deps websites node deploy/configure.mjs "$@"
"${src_compose[@]}" up -d --force-recreate --wait --wait-timeout 180
"${src_compose[@]}" ps
printf '%s\n' '网站已启动。开源社区配置见 forge/README.md；域名模式请在反向代理中绑定域名和 HTTPS 证书。'
