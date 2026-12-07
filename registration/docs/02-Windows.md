# Windows Server 部署：计划任务 + IIS

本教程使用 Windows Server 2022 / 2025 的管理员 PowerShell，项目放在 `C:\src-registration`。计划任务让 Node 服务在注销远程桌面后继续运行，并随系统启动。

## 1. 安装并启动项目

从 [Node.js 官方网站](https://nodejs.org/en/download/)安装 **24.x Windows x64 MSI**，使用默认路径 `C:\Program Files\nodejs\node.exe`。重新打开 PowerShell：

```powershell
node --version
Expand-Archive -LiteralPath 'C:\Downloads\src-registration.zip' -DestinationPath 'C:\src-registration'
Set-Location -LiteralPath 'C:\src-registration'
Copy-Item -LiteralPath '.env.example' -Destination '.env'
notepad .env
```

填入：

```dotenv
HOST=127.0.0.1
PORT=5175
DATA_DIR=C:/src-registration/data
COOKIE_SECURE=false
TRUSTED_PROXY_IPS=127.0.0.1
```

先在服务器本机运行：

```powershell
node --env-file=.env server.mjs
```

用服务器上的浏览器打开 `http://127.0.0.1:5175/admin`，设置至少 12 字符的管理员密码。若迁移原数据库，先放入 `data\registration.sqlite`，然后用原密码登录。首次测试完成后在运行 Node 的窗口按 `Ctrl+C`，再配置下面的常驻任务，避免两个实例争用同一端口。

## 2. 设置开机启动

以下命令创建任务，不需登录桌面；应用以系统内置 LOCAL SERVICE 身份运行，仅授予项目读取以及数据、日志目录写入权限。

```powershell
$projectPath = 'C:\src-registration'
New-Item -ItemType Directory -Path "$projectPath\data", "$projectPath\logs" -Force | Out-Null
icacls $projectPath /grant '*S-1-5-19:(OI)(CI)RX'
icacls "$projectPath\data" /grant '*S-1-5-19:(OI)(CI)M'
icacls "$projectPath\logs" /grant '*S-1-5-19:(OI)(CI)M'
$taskAction = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "C:\src-registration\deploy\windows\start-server.ps1"' -WorkingDirectory $projectPath
$taskTrigger = New-ScheduledTaskTrigger -AtStartup
$taskPrincipal = New-ScheduledTaskPrincipal -UserId 'S-1-5-19' -LogonType ServiceAccount
$taskSettings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -StartWhenAvailable
Register-ScheduledTask -TaskName 'SRC Registration' -Action $taskAction -Trigger $taskTrigger -Principal $taskPrincipal -Settings $taskSettings
Start-ScheduledTask -TaskName 'SRC Registration'
```

如果 Node 安装路径不同，先修改 `deploy\windows\start-server.ps1`。如果任务名已存在，在任务计划程序中核对配置，不重复注册。

稍等几秒检查：

```powershell
Get-ScheduledTask -TaskName 'SRC Registration'
Invoke-RestMethod 'http://127.0.0.1:5175/api/health'
Get-Content -LiteralPath "C:\src-registration\logs\server-$(Get-Date -Format 'yyyy-MM-dd').log" -Tail 50
```

任务设置关闭默认的执行时长限制，并配置异常重启；参数说明见 [Microsoft 计划任务文档](https://learn.microsoft.com/en-us/powershell/module/scheduledtasks/new-scheduledtasksettingsset?view=windowsserver2025-ps)。日志按进程启动日期命名，可定期轮换旧日志。

## 3. 用 IIS 绑定域名与证书

1. 在服务器管理器中安装 **Web Server (IIS)** 和管理工具。
2. 从微软 IIS 官方站点安装 **URL Rewrite 2** 和 **Application Request Routing (ARR) 3**。打开 IIS 管理器，选服务器节点 → Application Request Routing Cache → Server Proxy Settings，启用 **Enable proxy**。工作方式见 [Microsoft ARR 反向代理教程](https://learn.microsoft.com/en-us/iis/extensions/url-rewrite-module/reverse-proxy-with-url-rewrite-v2-and-application-request-routing)。
3. 新建一个仅放代理配置的目录，例如 `C:\inetpub\src-proxy`。不要把 IIS 的网站目录指向包含数据库和 `.env` 的项目根目录。
4. 新建 IIS 站点，物理路径设为此代理目录，绑定你的报名域名、80 端口。
5. 在服务器证书中导入与域名匹配的证书（常用 PFX 格式），给站点增加 HTTPS 443 绑定并选择此证书。
6. 在服务器级「配置编辑器」中找到 `system.webServer/proxy`，设置 `enabled=True`、`preserveHostHeader=True`。
7. 在服务器级 URL Rewrite → View Server Variables 中允许 `HTTP_X_FORWARDED_FOR`，再复制模板：

```powershell
New-Item -ItemType Directory -Path 'C:\inetpub\src-proxy' -Force | Out-Null
Copy-Item -LiteralPath 'C:\src-registration\deploy\windows\web.config' -Destination 'C:\inetpub\src-proxy\web.config'
```

模板将 HTTP 重定向到 HTTPS，并把所有路径代理到 `127.0.0.1:5175`。IIS 身份需能读取此代理目录；默认 `inetpub` 目录通常已有相应继承权限。

## 4. 开放网站

域名 A 记录指向服务器公网 IP，在云安全组和 Windows 防火墙放行 TCP 80、443：

```powershell
New-NetFirewallRule -DisplayName 'SRC Web 80 443' -Direction Inbound -Protocol TCP -LocalPort 80,443 -Action Allow
```

编辑项目 `.env`，改成 `COOKIE_SECURE=true`，然后重启计划任务：

```powershell
Stop-ScheduledTask -TaskName 'SRC Registration'
Start-ScheduledTask -TaskName 'SRC Registration'
```

访问 `https://你的域名/` 和 `https://你的域名/admin`。使用 HTTPS 后通过域名登录；安全 Cookie 不会在普通 HTTP 下发送。

## 5. 备份与维护

```powershell
Set-Location -LiteralPath 'C:\src-registration'
node --env-file=.env scripts/backup.mjs
Get-ScheduledTaskInfo -TaskName 'SRC Registration'
```

更新前停止计划任务并确认端口 5175 不再监听，再替换程序，保留 `data` 和 `.env`，然后重新启动。不要批量结束所有 Node 进程，其他网站也可能使用它。

IIS 返回 500.19 时检查 Rewrite / ARR 是否安装以及配置权限；500.50 时检查允许的服务器变量；502 时先检查 Node 健康接口及日志。页面正常但保存提示“请求来源不正确”，检查 `preserveHostHeader=True`。
