# Docker Compose 部署

推荐在 Linux 服务器使用 Docker Engine + Compose 插件。配套方案启动两个容器：Node 应用与 Nginx 代理，数据库保存在命名卷 `src-registration-data`。Docker Desktop 的 Linux 容器模式可用于本机测试；Windows Server 原生运行请使用 [Windows 教程](02-Windows.md)。

## 1. 准备环境

按 [Docker 官方安装步骤](https://docs.docker.com/engine/install/ubuntu/)安装适合服务器系统的 Engine 与 Compose 插件。安装后确认：

```bash
docker version
docker compose version
```

命令若提示权限不足，在前面加 `sudo`，或使用已配置 Docker 权限的账号。将部署包解压到目录后进入：

```bash
mkdir -p ~/src-registration
unzip /tmp/src-registration.zip -d ~/src-registration
cd ~/src-registration
cp .env.example .env
nano .env
```

## 2. 首次配置与启动

全新安装填写下面的 `.env`，把密码占位符换成自己的至少 12 字符密码。容器通过代理访问时无法使用“服务器本机初始化”入口，所以首次启动应设置 `ADMIN_PASSWORD`，或先迁移已有数据库。

```dotenv
COOKIE_SECURE=false
ADMIN_PASSWORD="在这里填写你自己的管理员密码"
BIND_ADDRESS=127.0.0.1
HTTP_PORT=8080
```

Compose 会固定容器内的 `HOST=0.0.0.0`、`PORT=5175`、`DATA_DIR=/app/data`，并只信任 Nginx 容器的 `172.30.51.2` 地址。不要把后端端口直接暴露到公网。

```bash
docker compose config --quiet
docker compose up -d --build
docker compose ps
curl -f http://127.0.0.1:8080/api/health
```

健康接口返回 `{"ok":true}` 后即可使用。默认只在主机本地开放 8080；可从自己的电脑执行 `ssh -L 8080:127.0.0.1:8080 用户@服务器IP`，保持连接，并打开 `http://127.0.0.1:8080/admin` 验证登录。

Compose 的 `.env` 和容器环境是不同层次，本项目使用 `env_file` 明确传入配置，见 [Docker 环境变量说明](https://docs.docker.com/compose/how-tos/environment-variables/set-environment-variables/)。初始化后可删除 `.env` 中的 `ADMIN_PASSWORD`，再执行一次 `docker compose up -d`；原数据库密码保持不变。

## 3. 域名和 HTTPS

域名 A 记录解析到服务器公网 IP，并在云安全组 / 系统防火墙开放 80、443。模板按 Nginx 容器直接接收访问配置，先不要在前面叠加 CDN 或其他反向代理。

准备与域名匹配的证书和私钥，保存为：

```text
deploy/certs/fullchain.pem
deploy/certs/privkey.pem
```

证书可从云证书控制台或现有面板签发。完整链放 `fullchain.pem`，私钥放 `privkey.pem`，两个文件均不能缺少。然后修改 `.env`：

```dotenv
COOKIE_SECURE=true
BIND_ADDRESS=0.0.0.0
HTTP_PORT=80
```

保留其他必要配置，执行：

```bash
docker compose -f compose.yaml -f compose.https.yaml config --quiet
docker compose -f compose.yaml -f compose.https.yaml up -d --build
docker compose -f compose.yaml -f compose.https.yaml exec proxy nginx -t
curl -f https://你的域名/api/health
```

现在访问 `https://你的域名/` 和 `/admin`。HTTP 会重定向至 HTTPS。

**启用 HTTPS 后，后续 `up`、更新、重建操作都带上这两个 `-f` 参数**，避免误切回 HTTP 配置。证书续期后用同样参数执行 `exec proxy nginx -s reload`。

## 4. 数据持久化与迁移

容器重建不会删除命名卷数据，Docker 卷的生命周期说明见[官方文档](https://docs.docker.com/engine/storage/volumes/)。不要用 `docker compose down -v`，因为 `-v` 会删除数据库所在卷。

首次迁移本机数据库时，在启动任何容器之前，将[一致备份](04-数据与运维.md)放到项目目录 `restore/registration.sqlite`，然后执行：

```bash
docker volume create src-registration-data
docker run --rm --user root \
  -v src-registration-data:/target \
  -v "$(pwd)/restore:/restore:ro" \
  node:24-bookworm-slim sh -c 'test ! -e /target/registration.sqlite && cp /restore/registration.sqlite /target/registration.sqlite && chown -R 1000:1000 /target'
```

该命令拒绝覆盖已有数据库。如果已运行过系统，应先备份，使用新的命名卷恢复，避免遗留 WAL 文件和覆盖现有数据。导入后正常启动，沿用原管理员密码，无需重新初始化。

## 5. 日志、备份、升级

```bash
# 日志
docker compose logs --tail=100 app
docker compose logs --tail=100 proxy
# 重启
docker compose restart app
# 停止，不删除数据卷
docker compose stop
```

在线备份示例（每次换一个文件名）：

```bash
mkdir -p backups
docker compose exec -T app node scripts/backup.mjs /app/data/backup-20260927.sqlite
docker compose cp app:/app/data/backup-20260927.sqlite ./backups/backup-20260927.sqlite
```

将生成的文件另存到可信备份位置。备份包含管理员和报名信息。

更新时先备份数据库，再用新版文件替换源码和模板，保留 `.env`、证书及命名卷，最后运行：

```bash
docker compose -f compose.yaml -f compose.https.yaml up -d --build
docker compose ps
```

未启用 HTTPS 时仅使用 `docker compose up -d --build`。

## 6. 常见问题

- **网络冲突**：若 `172.30.51.0/24` 已占用，在 `compose.yaml` 同时更换 subnet、两个容器的静态 IP，以及应用的 `TRUSTED_PROXY_IPS`。选择本机未使用的私有网段。
- **数据库权限失败**：命名卷中数据应归容器的 `1000:1000` 用户所有。迁移命令已设置。
- **代理无法启动**：检查端口占用、证书是否存在，以及 `docker compose logs proxy`。
- **头像显示备用图**：容器需可访问 `https://minotar.net`；外部头像服务不可用时不会影响审核。
- **所有玩家被判定相同 IP**：确认没有在容器 Nginx 前额外套反向代理或 CDN。本方案通过固定 Nginx IP 向应用传递客户端 IP；增加代理层时需重新配置真实 IP 和可信来源。

当前开发机没有 Docker，已提供完整镜像与 Compose 配置，但容器构建、证书和实际公网访问需在目标主机按以上命令验证。
