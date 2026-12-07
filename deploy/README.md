# Ubuntu 与 1Panel 启动

把本项目完整上传到 `/opt/SRC-Web-IP`。代码、配置、数据、字体和第三方许可都要保留；本地 `.runtime`、日志和开发截图不要上传。下列命令在服务器终端执行，将示例 IP 或域名换成实际值。

## Ubuntu

```bash
cd /opt/SRC-Web-IP && sudo bash deploy/start-ubuntu.sh --public-ip 你的服务器IPv4
```

首次启动会通过 Docker 官方 Ubuntu 软件仓库安装 Docker Engine 和 Compose 插件，再构建 Linux Node.js 24 镜像，启动主站、Live、报名站和代码站。已有 Docker 时沿用当前安装；需要已安装 Compose v2。构建时从 Gitea 官方下载固定版本并校验 SHA-256，同时安装 Git；需要访问 Docker、npm、Debian 和 Gitea 软件源。[Docker 官方安装说明](https://docs.docker.com/engine/install/ubuntu/)

镜像内的 Debian 软件包通过中科大镜像下载，保留 Debian 软件包签名验证。APT 使用 IPv4、30 秒连接超时和最多 3 次重试，以减少软件源长时间等待。该设置只影响镜像构建，不修改 Ubuntu 宿主机的软件源。[中科大 Debian 镜像说明](https://mirrors.ustc.edu.cn/help/debian.html)

IP 模式的入口分别为主站 `http://服务器IP:5173/`、Live `http://服务器IP:8787/`、报名站 `http://服务器IP:5175/`、代码站 `http://服务器IP:5176/`。需要服务器防火墙和云安全组允许相应端口。HTTP 模式适合先检查运行；收集玩家账号时使用下一节的 HTTPS 域名方式。

## 1Panel

1Panel 中先安装并启动 Docker，然后进入终端执行：

```bash
cd /opt/SRC-Web-IP && sudo bash deploy/start-1panel.sh --domain example.com
```

脚本会配置四个公开站点及管理员专用的队伍模板域名，共享同一登录域。网站服务仍在服务器本机提供 HTTP，由 1Panel 或雷池管理 HTTPS。它不会占用 80、443 或覆盖面板的 OpenResty 配置。

在“网站 → 创建网站 → 反向代理”创建以下代理，并为每条配置有效的 HTTPS 证书：

| 域名 | 代理地址 |
| --- | --- |
| `example.com` | `http://127.0.0.1:5173` |
| `live.example.com` | `http://127.0.0.1:8787` |
| `signup.example.com` | `http://127.0.0.1:5175` |
| `open.example.com` | `http://127.0.0.1:5176` |
| `tmlst.example.com`（队伍模板，仅管理员） | `http://127.0.0.1:5173` |

队伍模板与主站复用内部服务，按保留的 `Host` 区分。`tmlst.example.com` 的根路径直接打开模板工坊，不显示官网首页；入口不加入首页和站点切换列表。`tmlst.mcsrc.cn` 的同服务器配置、登录返回与检查步骤见 [队伍模板独立域名](队伍模板独立域名.md)。

域名 A 记录指向服务器 IP，80、443 端口需可访问。示例使用 1Panel 默认的 OpenResty host 网络；若自行修改了 OpenResty 网络，先确认代理能访问宿主机回环端口。[1Panel 创建网站说明](https://proxy.1panel.cn/docs/v2/user_manual/websites/website_create/)

公网入口启用 HTTP 强制跳转 HTTPS 后，反向代理保留 `Host`，覆盖传入的 `X-Forwarded-For` 为真实客户地址，并设置 `X-Forwarded-Proto: https`。Live 的代理关闭缓存和响应缓冲，以支持 SSE 实时更新。Nginx / OpenResty 的 HTTPS 转发配置为：

```nginx
proxy_set_header Host $host;
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Proto https;
proxy_buffering off;
proxy_cache off;
proxy_read_timeout 3600s;
```

正式账号系统使用 HTTPS，并在外层代理启用 HTTP 到 HTTPS 的跳转。报名站只读取配置的受信代理提供的 HTTPS 标志；多层代理缺失或改写该标志时，仅对来自受信代理、Host 匹配正式域名、Origin 精确匹配正式 HTTPS 地址的浏览器请求启用兼容判断。HTTP Origin、其他域名及非受信来源不会触发该兼容判断。登录页面直接提供公开页面内容，避免在代理后反复跳转到自身，账号提交和 Secure Cookie 保护仍启用。HTTPS 站点可添加 `add_header Strict-Transport-Security "max-age=31536000" always;`，让浏览器后续强制使用 HTTPS。

### signup 登录页循环跳转

3.18.12 修复了登录页反复重定向到同一个 HTTPS 地址的问题。更新现有服务器时保留服务器当前的 `data`，替换代码后运行原启动命令。无需清空账号或浏览器 Cookie。

如果使用“雷池 → 1Panel / OpenResty → signup”，最后转发到 `127.0.0.1:5175` 的代理应保留公网原始 HTTPS 标记。外层已强制 HTTPS 时，使用上方的 `X-Forwarded-Proto https`；内层 `$scheme` 可能是代理之间的 HTTP，不能代表浏览器连接方式。

玩家密码采用独立随机盐和 scrypt 慢哈希保存，新参数为 `N=32768, r=8, p=3`。旧账号在密码登录成功后自动升级，保留原有身份、报名和管理员权限。会话在数据库中只保存摘要；退出登录和重置密码会撤销对应会话。本机免输入登录调试工具仅位于开发工作区 `.runtime`，不得包含在完整包或更新包中。

在 1Panel 中使用临时 IP 地址也可以：

```bash
cd /opt/SRC-Web-IP && sudo bash deploy/start-1panel.sh --public-ip 你的服务器IPv4
```

Ubuntu 已有 Nginx 或其他 HTTPS 代理时，同样可以使用 `start-ubuntu.sh --domain example.com`。自定义域名可先编辑 `data/settings.json` 中的 `publicOrigins` 和 `playerCookieDomain`，再不带参数执行启动脚本。首次迁移前沿用根目录的 `settings.json`。Gitea 内部端口 `3007` 和启动器 `8790` 仅供本机使用，无需对外开放。

## 保存的数据与维护

### 2026 年 10 月 Node.js 安全更新

部署镜像已固定为官方 Node.js 24.22.1，并校验镜像摘要；Windows 随附运行时也更新为 24.22.1。该版本修复 2026-10-21 公告中的 Node.js 漏洞：[官方发布说明](https://nodejs.org/en/blog/release/v24.22.1/)。

服务器更新代码时保留原有整个 `data` 目录，然后重新构建并重建容器。仅执行 `restart` 会继续使用旧镜像内的 Node.js。

```bash
sudo docker compose -f deploy/compose.yaml build --pull websites
sudo docker compose -f deploy/compose.yaml up -d --force-recreate --wait websites
sudo docker compose -f deploy/compose.yaml exec -T websites node --version
```

最后一行应输出 `v24.22.1`。本项目没有 PHP 运行服务。若不确定 1Panel 是否给其他应用安装过 PHP，可在项目根目录运行 `sudo bash deploy/check-php.sh`；脚本只检查，不安装、修改或停止服务。

容器以普通用户运行。项目目录挂载到容器中，配置、报名、账号、比赛数据、SMTP 设置、后台密码和上传资源统一保存在项目根目录的 `data` 文件夹；代码仓库、提交记录和发布附件保存在 `data/gitea`。首次启动新版时会先停止旧容器，再迁移旧数据。Linux 版 nodemailer 每次启动从镜像复制到临时挂载，esbuild 使用镜像中的 Linux 版本。构建镜像仅上传依赖清单和 Gitea 安装脚本、版本清单。

代码站沿用 signup 的玩家登录和管理员权限。管理员在 signup 的“用户与权限”页面授予或撤销权限后，该玩家下次请求代码站时同步生效。管理员权限统一在 signup 修改。更新时保留整个 `data`，包括 `data/gitea`。

首次启动会调整项目目录的属主为 UID/GID 1000，并补齐属主的读写权限与目录访问权限；其他用户的权限保持原值。可通过 `sudo env SRC_UID=编号 SRC_GID=编号 bash ...` 指定其他非 root 用户。部署配置修改前保存 `data/settings.json.before-linux.bak`。不要同时启动两份共享同一数据目录的服务。

```bash
cd /opt/SRC-Web-IP
sudo docker compose -f deploy/compose.yaml ps
sudo docker compose -f deploy/compose.yaml logs --tail=100 -f websites
sudo docker compose -f deploy/compose.yaml restart websites
sudo docker compose -f deploy/compose.yaml stop
sudo docker compose -f deploy/compose.yaml up -d --wait
```

Docker 重启策略会在服务异常退出或宿主机重启后恢复；手动停止后用 `up -d` 再次开启。更新前先停止网站，保留项目根目录的整个 `data` 文件夹，再替换代码并运行原启动命令。账号、后台密码、邮件设置、比赛和冠军记录、上传资源均随 `data` 保留。`data` 中的现有文件优先，不会被旧目录或新版示例配置覆盖。

升级 Node 或 nodemailer 后重新运行启动脚本即可构建并加载新依赖；赛事数据和本机原有 node_modules 保留。不要直接删除线上数据目录。

本目录提供完整部署脚本。当前开发环境为 Windows，没有 Docker Engine，因此未在真实 Ubuntu / 1Panel 服务器执行镜像构建、域名代理或证书签发。

## 容器提示找不到 configure.mjs

镜像构建成功后出现 `Cannot find module '/app/deploy/configure.mjs'`，表示容器无法读取项目部署脚本。需要确认服务器文件是否齐全，以及 Docker 实际挂载的目录和权限。启动入口现在会检查宿主机必需文件、固定 Compose 的路径基准，并在写入配置前检查容器是否能读取三站文件。

下面的命令只输出挂载路径，不输出环境变量或后台密码：

```bash
cd /opt/SRC-Web-IP
ls -l deploy/configure.mjs
docker compose -f deploy/compose.yaml config --format json | python3 -c 'import json,sys; s=json.load(sys.stdin)["services"]["websites"]; print(json.dumps(s.get("volumes", []), ensure_ascii=False, indent=2))'
docker compose -f deploy/compose.yaml run --rm --no-deps websites sh -c 'id; ls -ld /app /app/deploy; ls -l /app/deploy/configure.mjs'
```

`/app` 的 bind 挂载来源应为 `/opt/SRC-Web-IP`。若来源正确而容器仍看不到文件，继续确认 Docker 的安装位置、运行上下文和访问权限。挂载属于 Docker daemon 所在的宿主机；使用远程 daemon 或其他隔离安装方式时，不能只凭当前终端能看到目录判断挂载正常。[Docker bind mount 说明](https://docs.docker.com/engine/storage/bind-mounts/)

## 容器提示 EACCES

`EACCES` 表示容器访问项目时被拒绝。当前启动脚本会先修复项目属主权限，再检查容器读取能力。使用旧启动入口、容器用户为 `1000:1000` 时，可以在服务器执行：

```bash
sudo bash <<'SH'
set -e
cd /opt/SRC-Web-IP
chown -hR -- 1000:1000 /opt/SRC-Web-IP
chmod -R u+rwX -- /opt/SRC-Web-IP
SRC_UID=1000 SRC_GID=1000 bash deploy/start-1panel.sh --domain mcsrc.cn
SH
```

替换为自己的项目路径与域名。该操作只调整项目属主和属主权限，保留现有数据，不向其他用户增加权限。若已配置其他 UID/GID，两处 `1000` 也要对应修改。

修复后仍出现 `EACCES` 时，先收集下面的输出，不要反复放宽权限：

```bash
sudo stat -c '%u:%g %a %n' /opt/SRC-Web-IP /opt/SRC-Web-IP/deploy /opt/SRC-Web-IP/deploy/configure.mjs
sudo docker info --format '{{json .SecurityOptions}}'
command -v docker
sudo journalctl -k --since '-10 min' --no-pager | rg 'apparmor="DENIED"|avc:.*denied' || true
```

服务器没有 `rg` 时，最后一条命令可以使用 `grep -E`。Docker 用户映射会改变容器用户对应的宿主机 UID/GID，需要按实际映射处理挂载权限；Snap、AppArmor 或 SELinux 的拒绝也需要结合系统日志判断。[Docker 用户映射说明](https://docs.docker.com/engine/security/userns-remap/)
