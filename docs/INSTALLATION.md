# 安装与升级

这是通过源码导入的 Raycast 扩展，目前没有 Raycast Store 安装入口，也没有双击即可安装的扩展包。无需 Raycast Pro。

## 环境

- macOS 和已安装、登录的 Raycast，或试用 Tinycast。可以只选一个启动器。
- Node.js 22.22.2（与 `.nvmrc` 和 CI 一致）及 npm。使用 nvm 时运行 `nvm install && nvm use`。
- 首次安装需要联网下载 npm 依赖；中国工作日计算也需要获取公共假期数据。

## 安装指定版本

已有 v0.3.0 源码时直接跳到[选择启动器](#选择启动器)。正式发版后，可从 [Releases](https://github.com/slzjw26/china-days-countdown/releases) 下载 `china-days-countdown-0.3.0-source.zip` 和 `SHA256SUMS`，将它们放在同一个目录。先校验文件，看到 `OK` 后再解压。

```bash
shasum -a 256 -c SHA256SUMS
unzip china-days-countdown-0.3.0-source.zip
cd china-days-countdown-0.3.0
```

使用 Git 时，在标签发布后执行 `git switch --detach v0.3.0` 获取同一版本。

## 选择启动器

### Raycast

在项目根目录执行 `npm ci` 和 `npm run dev`。运行 [Manage Widgets](https://manual.raycast.com/widgets)，搜索「近期倒计时」或「首选倒计时」。菜单栏可以单独隐藏。要停止菜单命令的定时调度，可在启动器设置中禁用该命令或其后台刷新。

在 Raycast 搜索“查看倒计时”或“创建倒计时”。没有出现时，运行 Raycast 的 **Import Extension**，选择包含 `package.json` 的项目根目录，再运行 `npm run dev`。

`npm run dev` 负责本地导入和监视源码。安装后可按 Ctrl+C 停止监视；使用扩展时需要 Raycast 运行。重新修改或升级源码后，应再次执行导入命令。`dist/` 仅是构建输出，不是源码导入目录。

### Tinycast（试用）

1. 在项目根目录执行 `npm ci` 和 `npm run build`。无需启动 Raycast。
2. 在 Tinycast 的 Settings → Extensions → Install 中用 [Add from folder](https://tinycast.dev/docs/extensions/installing/#add-from-folder) 选择 `dist/`，其中包含 `package.json` 和编译后的命令。更新时重新构建并添加该目录。
3. 运行一次「倒计时速览」并加入收藏。若副标题没有定时更新，在 `⌘K` 中检查 [Background Refresh](https://tinycast.dev/docs/extensions/customising/#background-refresh)。副标题会显示事项名，即使菜单栏已精简。
4. 需要迁移数据时，先将原启动器的扩展升级到 v0.3.0，在「查看倒计时」→ `⌘K` 中选择「导出事项备份」。在新启动器从同一菜单选择「导入事项备份」，核对新增、重复、冲突和固定项后再确认。详情见 [备份与迁移](../README.md#备份与迁移)。

Tinycast 0.19.1 不加载 Raycast 搜索页小组件。两个启动器的事项、设置和假期留档彼此独立，建议日常只在一边维护。两边同时启用菜单命令时，可能出现两个图标。

## 升级与回退

从 v0.1.0 升级时，原有事项和设置可以直接使用。**回退到 v0.1.0 后，旧版不会扣除个人排除日期，用旧版编辑并保存事项还会清除该事项的排除日期和原因。**

1. 先阅读目标版本的 Release notes，确认有无数据或安装方式变化。
2. 停止旧的 `npm run dev` 进程，保留原项目目录作为源码回退副本。
3. 下载并解压新版本；执行 `npm ci` 和 `npm run dev`，保持 `package.json` 中的扩展名称 `china-days-countdown` 不变。
4. 打开列表确认已有事件、备注及菜单栏选择；启用菜单栏的用户再运行一次“倒计时菜单栏”。

Git 安装且没有本地改动时，可用以下方式选择新版本（用真实目标标签替换 `vX.Y.Z`）：

```bash
git fetch origin --tags
git switch --detach vX.Y.Z
npm ci
npm run dev
```

不要为了升级先删除扩展或清除其数据。源码副本不含启动器内的事项。已有导出功能时先保存备份，v0.2.0 及更早版本请另行记录重要事项。

源码回退使用同样步骤安装旧标签或旧 ZIP。未来若版本说明包含数据迁移，应先确认旧版仍能读取新格式，不能仅凭源码能够回退就认为数据一定兼容。

## 常见问题

- **Node 版本提示不满足要求**：运行 `node --version`，切换到 `.nvmrc` 指定版本，再执行 `npm ci`。
- **下载依赖失败**：确认 npm registry 和网络可用后重试 `npm ci`，不要提交含私有 registry 凭据的配置。
- **出现“估算”**：打开假期日历查看所需年度是否缺失，尝试刷新；未来年度可能尚未公布。
- **菜单栏没有出现**：运行“倒计时菜单栏”，允许 Raycast 后台刷新，并检查 macOS 菜单栏是否还有空间。
- **卡片或速览显示旧数字时**，先打开详情核对最新数据，再检查启动器后台刷新。卡片和速览的后台调度间隔为 15 分钟，电脑休眠或启动器退出期间可能延迟。
- **导入中断后**，重新打开列表，选择同一份文件再次预览。已成功保存的记录会保留，尚未导入的冲突仍需逐条选择是否另存副本。
- **删除扩展后事件消失**：数据保存在 Raycast 的本地扩展存储，源码或 Release 不包含这些数据，重装无法保证恢复。
