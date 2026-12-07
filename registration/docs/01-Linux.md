# Linux 部署：Node.js 24 + systemd + Nginx

本教程以 Ubuntu / Debian、安装目录 `/opt/src-registration` 为例。全程在服务器终端执行，命令中的域名与上传包路径请替换为自己的。

## 1. 安装运行环境并上传项目

先按 [Node.js 官方下载说明](https://nodejs.org/en/download/)安装适合服务器架构的 **24.x Linux 版本**。systemd 应使用固定、所有用户可执行的 Node 路径，不要使用位于个人家目录里的 nvm 路径。

```bash
node --version
command -v node
sudo apt update
sudo apt install -y nginx unzip
sudo install -d /opt/src-registration
```

将部署压缩包上传到服务器，例如 `/tmp/src-registration.zip`。解压后应直接出现 `server.mjs`：

```bash
sudo unzip /tmp/src-registration.zip -d /opt/src-registration
cd /opt/src-registration
sudo useradd --system --no-create-home --shell /usr/sbin/nologin src-registration
sudo install -d -o src-registration -g src-registration -m 700 data
sudo cp .env.example .env
sudo nano .env
```

如果用户或目录已经存在，保留原配置，不重复创建和覆盖。升级先看运维文档的备份步骤。

## 2. 设置环境变量

首次全新安装可用下列配置。请把密码占位符替换成你自己的至少 12 字符密码：

```dotenv
HOST=127.0.0.1
PORT=5175
DATA_DIR=/opt/src-registration/data
COOKIE_SECURE=true
TRUSTED_PROXY_IPS=127.0.0.1
ADMIN_PASSWORD="在这里填写你自己的管理员密码"
```

这是 HTTPS 对外访问的配置。如果仅在服务器本机用 HTTP 调试，暂时设置 `COOKIE_SECURE=false`，接好 HTTPS 后改回 `true` 并重启。

迁移现有数据库时先把备份放到 `data/registration.sqlite`，无需设置 `ADMIN_PASSWORD`。此变量只对无管理员的新数据库生效。

```bash
sudo chown root:src-registration .env
sudo chmod 640 .env
sudo chown -R src-registration:src-registration data
```

## 3. 安装开机启动服务

编辑模板的 `ExecStart`，将 `/usr/local/bin/node` 替换为步骤 1 中 `command -v node` 的实际路径。其他路径如有自定义，也需对应修改 `WorkingDirectory`、`ExecStart` 和 `ReadWritePaths`。

```bash
sudo nano deploy/linux/src-registration.service
sudo cp deploy/linux/src-registration.service /etc/systemd/system/src-registration.service
sudo systemctl daemon-reload
sudo systemctl enable --now src-registration
sudo systemctl status src-registration --no-pager
curl -f http://127.0.0.1:5175/api/health
```

健康检查应返回 `{"ok":true}`。进程异常退出后，模板设置为 5 秒后重新启动。

## 4. 域名与 HTTPS

将域名 A 记录指向服务器公网 IPv4。若配置 AAAA 记录，还需配套 IPv6 监听和防火墙；本模板只配置 IPv4。

把证书完整链和私钥上传到以下位置：

```text
/etc/nginx/certs/src/fullchain.pem
/etc/nginx/certs/src/privkey.pem
```

可先创建目录：

```bash
sudo install -d -m 700 /etc/nginx/certs/src
```

证书可使用云证书服务或现有证书管理工具签发；若工具已有证书文件路径，直接在 Nginx 模板中引用它们即可。续期后需要重新加载 Nginx。

```bash
sudo cp deploy/linux/nginx.conf /etc/nginx/conf.d/src-registration.conf
sudo nano /etc/nginx/conf.d/src-registration.conf
```

把两处 `signup.example.com` 替换为你的域名，并核对证书路径：

```bash
sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl reload nginx
curl -f https://你的域名/api/health
```

若 UFW 已启用，放行 `80/tcp` 和 `443/tcp`；同时在云平台安全组放行。不要因部署网站关闭现有 SSH 规则。

访问：

- 报名：`https://你的域名/`
- 管理：`https://你的域名/admin`

代理模板保留原始 Host，并把真实客户端地址传给后端，否则来源校验或 IP 去重可能不正常。相关配置见 [Nginx 官方代理文档](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_set_header)。当前模板按 Nginx 直接接收公网流量配置；如额外使用 CDN，需另行配置可信 CDN 来源地址。

## 5. 日常管理

```bash
# 查看最近日志
sudo journalctl -u src-registration -n 100 --no-pager
# 持续查看日志（Ctrl+C 退出查看，不停止服务）
sudo journalctl -u src-registration -f
# 改完环境变量或程序后重启
sudo systemctl restart src-registration
# 停止服务
sudo systemctl stop src-registration
```

备份可在项目目录运行：

```bash
sudo node --env-file=.env scripts/backup.mjs
```

备份保存在 `backups/`，包含管理员和报名数据，应下载到可信的备份位置。更新程序、恢复数据库的完整步骤见[数据与运维](04-数据与运维.md)。
