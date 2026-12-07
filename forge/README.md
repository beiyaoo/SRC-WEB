# SRC 开源社区

开源社区使用 Gitea 28.1.0。查看源码、提交记录、发布附件和源码压缩包，均需通过现有 signup 账号验证。首页的“开源入口”包含代码仓库与资源包公示。

## 本地启动

双击项目根目录的 `run.bat`，或运行 `runtime/node.exe launcher/start.mjs`。

- 主站：`http://127.0.0.1:5173/`
- 开源入口：`http://127.0.0.1:5173/open-source/`
- 代码站：`http://127.0.0.1:5176/`
- signup：`http://127.0.0.1:5175/login`

首次启动会下载并核验固定版本的 Gitea。Windows 还需安装 Git。Ubuntu / 1Panel 的 Docker 镜像会在构建时安装 Git 和经过 SHA256 校验的 Gitea 二进制文件。

## 数据保留

仓库、提交、附件、账号映射、数据库和内部凭据都在 `data/gitea/`。升级时保留整个 `data/` 文件夹；新版本代码不要覆盖生产服务器已有的数据。

`app.ini` 由启动器生成。端口通过 `data/settings.json` 中的 `ports.forge`（默认 5176）和 `ports.gitea`（默认 3007）配置。`forgeEnabled: false` 可以关闭代码站。

## 域名部署

在原部署命令中继续使用 `--domain mcsrc.cn`。为 `open.mcsrc.cn` 添加 DNS 解析及证书，并在雷池增加应用，上游填写 `http://127.0.0.1:5176`。主站仍为 `mcsrc.cn`，Live 和 signup 的地址沿用原配置。

公网入口使用 HTTPS 443（需要 HTTP 跳转或证书验证时同时使用 80）。内部 Gitea 3007 只监听本机，不对公网开放。与现有网站一样，域名模式下 5176 也只监听本机，由反向代理转发。

## 账号和仓库

用户首次进入代码站时自动建立对应账号。身份绑定现有 signup 的固定 UUID；页面姓名显示 MC ID。管理员权限从 signup 实时同步，包括 forever_ning 的现有管理员身份。代码站的账号无需单独注册或设置密码。

账号资料和管理员授权统一在 signup 管理。代码站限制独立改名、修改登录凭据和删除账号，避免仓库身份与 signup 脱离。

管理员可在代码站创建仓库、上传源码和创建 Release。需要让所有已登录玩家浏览的仓库请选择“公开”；全站仍强制 signup 登录。私有仓库还需要给对应成员授权。

HTTPS Git 操作支持代码站生成的访问令牌。令牌至少需要 `read:user` 和所需的仓库权限，Git 用户名采用代码站个人页面显示的账号名。浏览器查看和压缩包下载继续校验当前 signup 会话。SSH 访问及 Actions 执行默认关闭。

## 资源包公示

将资源包作为代码站仓库的 Release 附件上传。随后在主站后台填写“开源社区内的资源包发布地址”和“当前存档资源包名称”。只接受本项目代码站的地址，防止下载绕过登录。

资源包公示和开源入口都校验当前 signup 会话。打开资源说明、提交确认和实际下载时再次检查登录，过期会话需要重新登录。确认句需完整手动输入；页面拦截复制、剪切、粘贴、拖入和相关快捷键，中文输入法仍可正常使用。浏览器无法阻止截图、开发者工具或自动化提取文字。

服务端核对确认句后签发五分钟有效、绑定当前账号的一次性下载入口。直接打开旧下载入口、换账号使用或重复使用都回到资源包公示。代码站自身的仓库、附件和 Git 访问仍由代码站登录与仓库权限控制。

## 访问与下载记录

signup 管理员进入代码站后，导航中会出现“访问与下载记录”。本地地址为 `http://127.0.0.1:5176/-/src-audit`，域名部署为 `https://open.mcsrc.cn/-/src-audit`。

记录保存到 `data/gitea/access.sqlite`，包括 signup 的 MC ID、固定 UUID、项目、访问或下载类型、文件路径、北京时间、HTTP 状态、响应量和是否传输完成。可按账号、项目及操作筛选。源码页面、原始文件、压缩包、发布附件及 HTTPS Git 获取都会记录；普通用户不能查询，signup 撤销管理员权限后立即失去查询权限。

记录从本功能启用后开始生成，无法补回此前的访问历史。每次请求单独记录，因此 Git 协商、断点续传及重复访问可能产生多条记录。“成功”表示服务器完成响应，不能证明用户保存了文件。中断传输会保留并标记；不保存账号密码、访问令牌或请求 Cookie。升级和备份时保留整个 `data/`，包含这份数据库。

## 认证边界

入口验证 signup 会话后向 Gitea 传递可信身份。用户提交的身份头会被清除，内部服务只监听本机。匿名 API、原始文件、压缩包、发布附件均不能绕过验证。账号切换会隔离旧的 Gitea 会话，signup 退出后不能凭旧 Gitea Cookie 继续访问。

## 验证

`runtime/node.exe --test forge/audit.test.mjs forge/gateway.test.mjs registration/tests/accounts.test.mjs`

Gitea 的 MIT 许可和随附第三方许可完整保存在 `runtime/Gitea-*.txt`，并可从主站页脚“第三方开源声明”查看。

Gitea 配置参考：[官方配置说明](https://docs.gitea.com/administration/config-cheat-sheet/)、[官方反向代理说明](https://docs.gitea.com/administration/reverse-proxies/)。
