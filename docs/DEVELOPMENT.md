# 开发、构建与测试

## 环境

项目使用 Node.js 24。Windows 工作区可使用 `runtime/node.exe`；整合 Docker 镜像提供对应运行环境、esbuild 和邮件依赖。各站保留自己的 `package.json`，安装依赖前确认所在目录及锁文件。

现行服务器代码位于四个站点目录。保留站点入口和公开资源路径，内部整理不改变服务器保存数据的位置。

## 统一工程命令

从根目录运行：

```bash
node tools/project.mjs check
node tools/project.mjs build
node tools/project.mjs test
node tools/project.mjs start
node tools/project.mjs stop
```

Windows 可把 `node` 换成 `runtime/node.exe`。已安装 Node.js 24 时，也可使用根 `package.json` 中对应的 npm 命令。

## 共享文件与构建

公共组件的来源位于 `shared/public/`、`shared/server/`，映射由 `shared/manifest.json` 声明。只编辑源文件，不单独改各站生成副本：

```bash
node tools/sync-shared.mjs --check
node tools/sync-shared.mjs
```

第一条只校验；第二条按清单同步。同步后使用统一 `build` 命令生成各站 JavaScript 和 CSS。

底层构建器是 `launcher/build-assets.mjs`，使用锁定版本的 esbuild；原生环境可通过 `SRC_ESBUILD` 指定相同版本的程序路径。结果位于各站 `.protected-assets/`，源文件与结果哈希记录在清单中。不要直接编辑压缩后的文件。

主站页面模板位于 `main/tools/build-pages.js`，也由服务运行时使用。需要重新生成磁盘页面时，可运行 `node main/tools/build-pages.js`，并通过 `SRC_STATE_DIR` 指向需要的隔离状态目录。先确认目标，避免把临时内容写入现行数据。

## 针对性验证

按修改范围选择检查，避免为了简单文案修改重复运行全部浏览器场景。跨账号、分队、实时推送或数据迁移的修改需要相应接口与权限回归。

Live 测试可从根目录执行：

```bash
node --test "live/tests/*.test.*"
```

报名站测试按该站工作目录运行：

```bash
cd registration
node --test "tests/*.test.mjs"
```

测试使用隔离数据库、临时账号和模拟 SMTP，不向真实玩家发信。浏览器检查使用独立会话，避免在现行后台触发真实公布、发信或删除操作。

启动器测试位于 `launcher/`，主站模块测试位于 `main/lib/`。测试代码不属于服务必需依赖，也不放入正式代码包。

## 发布

`tools/release/manifest.json` 声明批准的发布范围，`tools/release/build.py` 默认生成不带服务器数据的代码包，`verify.py` 核对包内文件及内容。旧单站打包器采用不同的数据路径和发布格式，不用于当前四站项目。

发布前核对代码、模板和第三方许可完整，入口及相对导入可解析；数据、环境文件、密钥、登录会话和本机工作目录不进入代码包。执行构建和针对性回归，并检查压缩包清单、内容及校验值。

旧审查记录、截图和临时构建副本属于开发过程资料，不放在源码根目录或站点公开目录。历史交付文件通过 `releases/README.md` 索引，避免把过期说明当作当前部署文档。
