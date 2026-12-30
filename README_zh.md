# PiWeb — Pi Coding Agent 网页界面与 AI 编程助手

<p align="center">
  <a href="https://www.npmjs.com/package/@rexvane/piweb"><img src="https://img.shields.io/npm/v/@rexvane/piweb.svg" alt="npm 版本" /></a>
  <a href="https://github.com/RexVane/PiWeb/actions/workflows/check.yml"><img src="https://github.com/RexVane/PiWeb/actions/workflows/check.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT 许可证" /></a>
</p>

<p align="center">
  <strong>可自行部署的 AI 编程智能体 Web 界面，支持桌面与手机浏览器。</strong>
</p>

<p align="center">
  <a href="README.md">English</a> | <strong>简体中文</strong> | <a href="README_zh-Hant.md">繁體中文</a> | <a href="README_ja.md">日本語</a> | <a href="README_ru.md">Русский</a>
</p>

**PiWeb** 是基于官方 `@earendil-works/pi-*` SDK 的自托管 AI 编程网页界面，兼容桌面与手机浏览器，并复用你现有的 `pi` 设置、模型、技能、扩展与 MCP 配置。

<p align="center">
  <img src="assets/readme-chat.jpg" alt="PiWeb：可自托管的 Pi Coding Agent 网页界面，展示项目工作区、AI 对话和工具调用" width="840" />
</p>

<p align="center">
  <strong>更多截图（桌面端与手机端）</strong> — 以下截图展示简体中文界面与示例工作区数据。
</p>

<table>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-git.jpg" alt="桌面端 Git 工作台与分支切换浮窗" /><br /><strong>Git 工作台与分支切换</strong></td>
    <td width="50%"><img src="assets/readme-desktop-usage.jpg" alt="桌面端 Pi 用量统计与订阅额度" /><br /><strong>Pi 用量与订阅额度</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-project.jpg" alt="桌面端项目文件与生长树" /><br /><strong>项目文件与生长树</strong></td>
    <td width="50%"><img src="assets/readme-desktop-files.jpg" alt="桌面端并排 Diff 与文件查看器缩放" /><br /><strong>并排 Diff 与缩放</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-context.jpg" alt="桌面端上下文检查器" /><br /><strong>上下文检查器</strong></td>
    <td width="50%"><img src="assets/readme-desktop-dusk.jpg" alt="桌面端暮色微光皮肤、附件与产物面板" /><br /><strong>暮色微光皮肤与产物面板</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-import.jpg" alt="桌面端会话导入" /><br /><strong>会话导入</strong></td>
    <td width="50%"><img src="assets/readme-desktop-models.jpg" alt="桌面端模型提供方选择" /><br /><strong>模型提供方</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-skills.jpg" alt="桌面端技能工作区" /><br /><strong>技能</strong></td>
    <td width="50%"><img src="assets/readme-desktop-prompts.jpg" alt="桌面端提示词模板工作区" /><br /><strong>提示词模板</strong></td>
  </tr>
</table>

<p align="center">
  <img src="assets/readme-mobile-showcase.png" width="840" alt="手机端界面合集：对话、附件与深色主题、项目文件、分支切换、上下文树图、用量与额度、400 格矩阵、Git" /><br />
  <strong>手机端界面</strong> — 对话 · 附件与深色主题 · 项目文件 · 分支切换 · 上下文树图 · 用量与额度 · 400 格矩阵 · Git
</p>

## 目录

- [特色功能](#特色功能)
- [安装与更新](#安装与更新)
- [更多文档](#更多文档)
- [贡献与协议](#贡献与协议)

## 特色功能

- **对话与标题菜单** — 重做的新会话启动页（快捷起点与最近会话）、流式推理与工具调用、连续模型切换自动合并、离线 **KaTeX** 公式与 **Mermaid** 图表、按日时间轴大纲、顶部标题下拉菜单（重命名、置顶、分支、归档、导出）、用户消息原地编辑或撤销重发并保留文件改动、草稿恢复及脱敏 JSONL/HTML 导出。
- **输入框与底部托盘** — 输入框内可通过 `+`、`@`、粘贴或拖放添加文件、文件夹与图片附件，输入框下方独立排列项目与 **Git 分支切换**、**输出速率**、**缓存命中率**及**上下文百分比**按钮并各自可点。
- **看板与文件** — 右上角按钮可直达**看板**、**项目文件**或**右栏**。文件页默认浏览当前目录，点击时钟回看会话历史，在 Git 中查看工作区变更。看板支持停靠或悬浮，Git、智能体、终端、状态与产物五个分区可拖动排序。
- **右栏首页与工具** — 右栏首页与顶部 `+` 4 项快捷添加菜单集成与 Pi 共享的可见 **PTY 终端**（`node-pty` + `xterm`，支持 `Ctrl+C` 停止前台命令、本地 URL 识别及右侧/底部/悬浮三态停靠）、**Git**（选文件提交、历史浏览、GitHub PR 草稿）、**产物**（会话、项目与本机文件产物及版本历史）和**会话导入**，顶部提供标签总览菜单与面板最大化。文件查看器支持按轮追溯、缩放 Markdown、行内或并排差异及分块暂存。
- **多端会话导入** — 只读检索并导入 Claude Code、Codex、OpenCode、Cursor、Antigravity、Kimi Code、WorkBuddy、Qwen Code、Grok、ZCode 与 dsh 历史。
- **上下文弹窗** — 点击输入框下方上下文百分比或看板圆环，查看占用、余量与缓存命中卡片，切换**矩形树图**与 **400 格矩阵**、按分类筛选明细并调整上下文窗口。
- **Pi 用量与订阅额度** — 首屏集中展示今日与近 30 天用量及**订阅额度**窗口（支持提供方切换与重置倒计时），配合四张可点指标卡、趋势与明细图表、热力图、小时分布、CSV/JSON 导出及窄屏适配。
- **模型、技能与扩展** — 模型配置优先保留手填值，再按端点和同版本 Pi 目录补全。可在 PiWeb 内移除、恢复环境变量提供方，保留 CLI 凭证。另支持宿主机字体发现与 4×3 字体字号设置表（界面 / 回复 / 代码 / 终端字体与字号、代码连字开关）、可选的思考档位探测、MCP 工具、包与技能开关、可直接在查看器内编辑的 `.md` [提示词模板](docs/resources.md)、非阻塞内联[扩展 Web UI](docs/extension-web-ui.md)、扫码连手机、五种界面语言及包括**墨曜**在内的四套主题。

## 安装与更新

需要 **Node.js ≥ 22.19.0**（推荐 Node 24；项目生长历史功能需要 Git）。发布包自带封存构建，启动后直接打开 `http://127.0.0.1:30141`（本机回环默认免登录），并与已有 `pi` CLI 共用 `~/.pi/agent`。

```bash
# 安装并启动
npm install -g @rexvane/piweb
piweb

# 更新版本（终端执行，或点击左下角提示 / 设置 → 通用中的“更新”）
npm install -g @rexvane/piweb@latest
```

**常用 CLI 参数**（`piweb -p 30143 --no-open`、`piweb -H 0.0.0.0`）：

| 选项 | 说明 |
| --- | --- |
| `-p, --port <port>` | 监听端口（默认 `30141`，占用自动递增；环境变量 `PORT`） |
| `-H, --hostname <host>` | 绑定主机（默认 `127.0.0.1`；环境变量 `PI_WEB_HOSTNAME`，非本机绑定开启认证） |
| `--public-url <url>` | 公开访问地址（环境变量 `PI_WEB_PUBLIC_URL`，自动加入 Host 白名单） |
| `--dev` / `--no-open` / `-h` | 开发模式（仅回环）/ 不自动打开浏览器 / 帮助 |

手机端可在 **设置 → 远程连接** 扫码访问（内置 `0.0.0.0:30142` 代理 + Cloudflare 快速隧道）。新隧道的域名可能需要几分钟才生效。保持连接，PiWeb 会自动检查公网地址。手机和电脑在同一网络时，可先用局域网地址。

完整环境变量（`PI_CODING_AGENT_DIR`、认证、代理等）与升级回滚细则见下方文档。

## 更多文档

- [安装与构建](docs/operations/install-and-build.md) · [环境变量参考](docs/operations/environment.md) · [数据、隐私与留存](docs/operations/data-and-privacy.md) · [发布、降级与回滚](docs/operations/release-and-rollback.md)
- [最新发布说明（0.4.0）](docs/releases/0.4.0.md) · [资源与提示词模板](docs/resources.md) · [扩展 Web UI](docs/extension-web-ui.md) · [扩展示例](examples/piweb-extensions/README.md) · [文档导航](docs/README.md)

## 贡献与协议

- **参与贡献**：[CONTRIBUTING.md](CONTRIBUTING.md) · [GitHub Issues / PR](https://github.com/RexVane/PiWeb)
- **致谢与合规**：[ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md) · [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)
- **开源协议**：[MIT](LICENSE)
