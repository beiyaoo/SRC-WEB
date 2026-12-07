# SRC 网站项目

主站、Live、报名站和代码站在同一台服务器运行，由统一启动器管理。队伍模板工坊复用主站进程，使用独立域名和管理员账号权限。

这是代码工作区。账号、报名、邀请、比赛、上传文件和服务器设置保存在 `data/`；代码更新不应覆盖该目录。发布包内容以对应清单为准，不以历史数据数量为依据。

## 启动与部署

- Windows 本地使用根目录 `run.bat`，正常停止使用 `stop.bat`。
- Ubuntu / 1Panel 正式部署使用 [统一部署说明](deploy/README.md)。正式部署入口为 `deploy/`，不混用各站早期单独部署模板。
- 已有服务器更新时使用 [发布目录中的更新脚本与说明](releases/README.md)，保留现有整个 `data/`。应用代码后由原启动器重建前端并重启网站。

域名部署示例：

```bash
cd /opt/SRC-Web-IP
sudo bash deploy/start-1panel.sh --domain mcsrc.cn
```

已有部署继续使用原有参数和反向代理设置；不要为了更新代码重新更换域名或公网 IP。

| 服务 | 当前域名 | 默认内部端口 |
| --- | --- | --- |
| 主站 | `mcsrc.cn` | 5173 |
| Live | `live.mcsrc.cn` | 8787 |
| 报名站 | `signup.mcsrc.cn` | 5175 |
| 代码站 | `open.mcsrc.cn` | 5176 |
| 队伍模板 | `tmlst.mcsrc.cn` | 复用主站 5173 |

公网入口使用 HTTPS。实际端口和域名以服务器 `data/settings.json` 为准；启动器 8790 和内部 Gitea 3007 仅供本机使用。代理到队伍模板时保留 `Host: tmlst.mcsrc.cn`，详见 [模板域名说明](deploy/队伍模板独立域名.md)。

## 项目目录

| 目录 | 职责 |
| --- | --- |
| `main/` | 官网、内容管理、队伍模板工坊 |
| `live/` | 赛事实时数据、管理员后台、OBS 工具 |
| `registration/` | 玩家账号、报名、分队、邀请与邮件 |
| `forge/` | 代码站登录网关、项目访问与下载审计 |
| `launcher/` | 四站启动、数据迁移、公共资源同步及前端构建 |
| `deploy/` | 正式部署、健康检查与环境配置 |
| `shared/` | 共享文件的源及生成清单 |
| `tools/` | 工程检查、共享同步和正式打包工具 |
| `docs/` | 当前架构、运维和开发说明 |
| `data/` | 当前服务器的全部持久数据与私有配置 |
| `runtime/` | Windows 本地运行所需程序及第三方许可 |
| `releases/` | 已交付文件、校验值及历史发布索引 |
| `mc-plugin/`、`director-mod/` | Minecraft 联动插件及可选导播扩展 |

`.runtime/` 和各站 `.protected-assets/` 属于本地运行或生成目录，不作为源码编辑，也不混入代码发布包。服务目录与公开 URL 保持稳定，便于现有部署和更新器继续使用。

## 开发入口

```bash
node tools/project.mjs check
node tools/project.mjs build
node tools/project.mjs test
```

Windows 可将 `node` 换成 `runtime/node.exe`。安装了 Node.js 24 的环境也可使用对应的 `npm run check`、`npm run build` 和 `npm test`。

## 当前管理流程

报名邀请确认与公开分队互相独立。Live 和报名后台共用「公布分队」状态，管理员可选择每批 1、4 或 8 支队伍。接受邀请、同步名单和发布赛事信息不会自动公开新的分队；未公布成员从公开榜单、详情、导出和实时推送中隐藏。

OBS 不出现在公开导航。管理员玩家账号登录 Live 后台后可进入 OBS 工具；OBS 浏览器源也需通过自己的会话登录。队伍模板同样要求具有管理员权限的玩家账号。独立后台密码不能代替这些账号权限。详见 [分队公布与 OBS 说明](live/docs/ROSTER-PUBLICATION.md)。

## 文档索引

- [架构与目录边界](docs/ARCHITECTURE.md)
- [启动、更新、备份与排障](docs/OPERATIONS.md)
- [开发、构建与测试](docs/DEVELOPMENT.md)
- [统一服务器部署](deploy/README.md)
- [Live 功能说明](live/README.md)
- [报名与账号流程](registration/README.md)
- [QQ 官方机器人绑定与管理群公布分队](docs/QQ-BOT.md)
- [代码站说明](forge/README.md)

第三方运行程序、字体和图形资源的许可随对应目录保留。自定义字体的使用条件见字体目录说明，清理工程目录不会移除必需的许可文件。
