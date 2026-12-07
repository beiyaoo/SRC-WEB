# 完整程序包：不含业务数据

本包包含官网、Live、报名站、代码站、队伍模板工坊、共享组件、部署脚本、图片与字体资源、可选 Minecraft 联动源码，以及 Windows x64 运行工具和正式邮件依赖。

**不包含现有 `data/`、账号、报名、邀请、比分、上传附件、私有配置、环境变量文件、管理员密码、证书、日志、缓存或本机调试工具。** `main/public/data/event-flow.json` 是固定的程序资源，正常保留，不含业务记录。

## 使用现有数据启动

1. 先按原方式停止网站，并备份完整原项目。
2. 将程序包解压到新的 `SRC-Web-IP` 目录；把原服务器的整个 `data/` 目录完整复制或移动到该目录下。首次验证时建议复制并保留原件。
3. Windows 双击 `run.bat`；代码站还需要系统已安装 Git，并能执行 `git --version`。
4. Ubuntu / 1Panel 使用原有 `deploy/` 部署方式；原已启用的服务继续沿用原 Compose、HTTPS 反向代理和域名设置。Docker 首次构建需要网络下载 Linux 运行工具，不能使用包内 Windows EXE 代替。

本包要求保留并接回原 `data/`，不是带默认账号或示例数据库的新服务器初始化包。若原服务器尚使用旧的分散数据布局，请先按原版本完成数据迁移，确认已生成完整 `data/`，再切换目录。

`data/settings.json`、`data/main/config/site.json` 及存储标记要求的文件必须完整。保持原数据、文件权限、服务器外部代理、挂载位置与环境设置，不要只复制单个数据库。采用新路径时检查 Docker Compose 挂载与外部进程配置。

本包没有删除旧文件的安装动作。需要自动核对并清除已废弃文件时，使用本次清理热更新脚本；不要在运行中的项目上直接整包覆盖。

## 校验与重建

包外 `.sha256` 与 `.manifest.json` 记录压缩包和逐文件校验。Linux 可以运行 `sha256sum -c 文件名.zip.sha256`，Windows 可使用 `Get-FileHash -Algorithm SHA256`。解压后也可用 Python 3.11 及以上运行：

```sh
python3 tools/release/full.py verify /path/to/package.zip
```

构建维护命令：

```sh
python3 tools/release/full.py build --version 3.18.18 --out releases/新的完整程序包.zip
```

构建器只读取明确的源码、运行工具和邮件包路径；`full-dependencies.json` 固定正式邮件包每个文件的大小与校验和，缺少文件、多出文件或内容变化都会停止。构建器拒绝覆盖既有交付文件、链接来源、缺失依赖及校验不匹配。校验器递归检查正式 ZIP/JAR 内容与内嵌更新内容。运行工具、字体和依赖的许可声明随包保留。
