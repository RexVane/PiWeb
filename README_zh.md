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

**PiWeb** 是 [Pi Coding Agent](https://github.com/earendil-works/pi) 的开源、自托管网页界面。用 npm 安装，在自己的电脑或服务器上运行，就能在桌面或手机浏览器中查看工具调用、审阅代码改动，并接着之前的会话继续工作。

它内置官方 `@earendil-works/pi-*` SDK，沿用已有的 pi 设置、模型、技能、扩展和 MCP（Model Context Protocol）配置。

<p align="center">
  <img src="assets/readme-chat.jpg" alt="PiWeb：可自托管的 Pi Coding Agent 网页界面，展示项目工作区、AI 对话和工具调用" width="840" />
</p>

<p align="center">
  <strong>更多截图（桌面端与手机端）</strong> — 以下截图展示简体中文界面与示例工作区数据。
</p>

<table>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-project.jpg" alt="桌面端项目文件与生长树" /><br /><strong>项目文件与生长树</strong></td>
    <td width="50%"><img src="assets/readme-desktop-files.jpg" alt="桌面端并排 Diff 与文件查看器缩放" /><br /><strong>并排 Diff 与缩放</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-import.jpg" alt="桌面端会话导入" /><br /><strong>会话导入</strong></td>
    <td width="50%"><img src="assets/readme-desktop-models.jpg" alt="桌面端模型提供方选择" /><br /><strong>模型提供方</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-context.jpg" alt="桌面端上下文检查器" /><br /><strong>上下文检查器</strong></td>
    <td width="50%"><img src="assets/readme-desktop-skills.jpg" alt="桌面端技能工作区" /><br /><strong>技能</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-prompts.jpg" alt="桌面端提示词模板工作区" /><br /><strong>提示词模板</strong></td>
    <td width="50%"><img src="assets/readme-desktop-dusk.jpg" alt="桌面端暮色微光皮肤" /><br /><strong>暮色微光皮肤</strong></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="assets/readme-mobile.png" width="270" alt="手机端对话" /><br /><strong>手机端对话</strong></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="assets/readme-mobile-workspaces.png" width="250" alt="手机端工作区侧栏" /><br /><strong>工作区</strong></td>
    <td width="50%" align="center"><img src="assets/readme-mobile-import.png" width="250" alt="手机端会话导入" /><br /><strong>手机端导入</strong></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="assets/readme-mobile-files.png" width="250" alt="手机端文件查看器" /><br /><strong>文件查看器</strong></td>
    <td width="50%" align="center"><img src="assets/readme-mobile-models.png" width="250" alt="手机端模型提供方选择" /><br /><strong>模型提供方</strong></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="assets/readme-mobile-context.png" width="250" alt="手机端上下文检查器" /><br /><strong>手机端上下文检查器</strong></td>
    <td width="50%" align="center"><img src="assets/readme-mobile-prompts.png" width="250" alt="手机端提示词模板" /><br /><strong>手机端提示词模板</strong></td>
  </tr>
</table>

## 目录

- [特色功能](#特色功能)
- [快速开始](#快速开始)
- [使用与远程访问](#使用与远程访问)
- [配置](#配置)
- [工作原理](#工作原理)
- [文档](#文档)
- [贡献](#贡献)
- [致谢](#致谢)
- [开源协议](#开源协议)

## 特色功能

- **对话、Markdown 与图片** — 流式显示思考过程、工具调用、Markdown正文、离线 **KaTeX** 数学公式（`$...$`、`$$...$$`、`\(...\)`、`\[...\]`、```` ```math ````）与按需安全 **Mermaid** 图表（支持「图表 / 源码」切换与放大镜缩放）。通过输入框 **`+`** 菜单、拖拽或粘贴上传文件与图片，或通过原生/内置目录选择器附带**文件夹引用**；在内嵌 **Git 分支选择器**直接切换本地分支或拉取追踪远端分支；支持单独发图、复制图片与带图/技能消息原地编辑重发；通过**按日分组时间轴大纲**跳转，运行时支持插话、排队与行内修改队列，并可在回合胶囊与上下文圆环查看耗时与 token 明细。
- **工作区与会话** — 按项目文件夹组织会话。支持新建、重命名、分支、置顶、归档、恢复草稿，以及导出为默认脱敏的 JSONL 或 HTML。
- **会话导入** — 搜索并导入 Claude Code、Codex、OpenCode、Grok、ZCode、dsh、Kimi Code、WorkBuddy、Antigravity、Antigravity CLI、Qwen Code 和 Cursor 的本机历史。PiWeb 就地只读读取原始文件。
- **文件、Diff 与生长树** — 在项目生长树中按轮查看改动，包括 `SKILL.md` 读取步骤和 codemode 内的调用。支持源码高亮、Markdown 渲染（自动解析对话中的裸文件名跳转）、**文件查看器独立缩放**（`− / 100% / +`）、统一或并排 Diff（支持按块暂存）、对话引用选中行，以及 Git 抽屉的拉取/推送/提交面板。
- **模型、技能、扩展与提示词模板** — 配置内置或自定义模型提供方（支持端点能力识别与后台思考档位探测），使用 Pi 的 MCP 工具并按**全局 / 项目**作用域管理 Pi 包、技能与**提示词模板**（支持页面内新建 `.md`、多文件拖拽或粘贴 Markdown 批量导入、一键复制/导出 `.md`、在**文件查看器中就地编辑源码保存**、启停开关以及系统回收站删除）。[通过 Pi 安装扩展包](docs/resources.md)，原生交互与 JSON UI 使用内置网页界面。
- **上下文检查器** — 支持交互式矩形树图（**图模式**）与 400 格华夫格（**列表模式**），按五大语义分组（`系统提示词`、`工具`、`文件`、`工具结果`、`会话内容`）查看上下文分布、提示词缓存命中率与剩余请求估算，点击下钻查看条目详情，并可在标题栏内联修改模型**上下文窗口**上限（支持 `200K`/`1M`）。
- **手机访问、主题与多语言** — 在「设置 → 远程连接」扫码配对连接，并在通用设置中自定义外观（**北欧纸墨**与**暮色微光**皮肤 + 浅色/深色/跟随系统）与字号（界面与对话字体）。界面支持简体中文、繁體中文、English、日本語和 Русский。

## 快速开始

需要 **Node.js ≥ 22.19.0**（`package.json` 中的 `engines`），推荐 Node 24。项目生长历史功能需要 Git。

```bash
npm install -g @rexvane/piweb
piweb
```

PiWeb 默认直接在本机回环打开 `http://127.0.0.1:30141` 页面且无需登录（除非设置 `PI_WEB_REQUIRE_LOCAL_AUTH=1` 或 `--public-url`），同时局域网与隧道连接仍保持认证开启（端口占用时自动递增）。在设置中配置模型提供方，或复用已有的 pi 配置。发布包只注册 `piweb` 命令，不会与官方 `pi` CLI 冲突。包内已包含封存的生产构建；如果安装时跳过了生命周期脚本，第一次启动会先构建一次再提供服务。详见[安装与构建](docs/operations/install-and-build.md)。

## 使用与远程访问

```bash
piweb                    # http://127.0.0.1:30141
piweb -p 30143 --no-open # 指定端口，不自动打开浏览器
piweb -H 0.0.0.0         # 同时把主服务绑到局域网（认证仍然开启）
```

| 选项 | 说明 |
| --- | --- |
| `-p, --port <port>` | 监听端口（默认 30141，环境变量 `PORT`） |
| `-H, --hostname <host>` | 绑定地址（默认 127.0.0.1，环境变量 `PI_WEB_HOSTNAME`） |
| `--public-url <url>` | 公开地址，用于登录链接，并自动加入 Host 白名单（环境变量 `PI_WEB_PUBLIC_URL`） |
| `--dev` | 开发模式（仅回环） |
| `--no-open` | 不自动打开浏览器 |
| `-h, --help` | 显示用法 |

本机回环直连默认免登录（除非设了 `PI_WEB_REQUIRE_LOCAL_AUTH=1`、非回环 `-H` 或 `--public-url`）；局域网、隧道与代理转发请求默认开启启动令牌认证，可在 **设置 → 远程连接** 扫码一键配对手机端（`0.0.0.0:30142` 手机排版代理 + Cloudflare 快速隧道）。再次运行 `piweb` 会重开已有实例。

macOS、Linux 与 Windows 全局 npm 安装均支持在网页端或左下角提示条一键点击**更新**；手动升级（`npm install -g @rexvane/piweb@latest`）、卸载、降级与 `.next-releases` 回退见[发布、降级与回滚](docs/operations/release-and-rollback.md)。完整认证细节、令牌/Cookie 规则及反向代理配置（`PI_WEB_TRUSTED_HOSTS`、`PIWEB_REMOTE_LAN=0`）见[环境与安全说明](docs/operations/environment.md#认证与密钥)。

## 配置

取值来自进程环境。命令行参数会覆盖对应的环境变量。含操作系统路径约定的维护文档见[环境变量参考](docs/operations/environment.md)。

| 变量 | 默认值 | 含义 |
| --- | --- | --- |
| `PORT` | `30141` | 主监听端口。`piweb -p` 优先；端口被占用时启动器会按 `+1` 重试。 |
| `PI_WEB_HOSTNAME` | `127.0.0.1` | 主绑定地址（等同 `-H`）。非回环绑定仍会保持认证开启。 |
| `PI_WEB_AUTH` | `1` | 认证开关。本机回环直连默认免登录（除非设置 `PI_WEB_REQUIRE_LOCAL_AUTH=1`）；`0` 仅在绑定回环且没有公开地址时被接受。 |
| `PI_WEB_REQUIRE_LOCAL_AUTH` | 未设置 | 设为 `1` 时禁用本机回环直连免认证，强制 `127.0.0.1` / `localhost` 也必须通过启动令牌或会话 Cookie 登录。 |
| `PI_WEB_PUBLIC_URL` | 未设置 | 公开地址（等同 `--public-url`）。其主机名会加入 Host 白名单。 |
| `PI_WEB_TRUSTED_HOSTS` | 空 | 自建反代或命名隧道的 Host 白名单，逗号分隔。 |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Pi / PiWeb 共用的 agent 目录。它不是唯一数据根，见[数据与隐私](docs/operations/data-and-privacy.md)。 |
| `PIWEB_REMOTE_LAN` | 启用 | `0` / `false` / `off` / `no` 关闭局域网代理和 Cloudflare 快速隧道的自动准备。 |
| `PIWEB_REMOTE_LAN_PORT` | `30142` | 内置局域网 / 手机代理的监听端口。 |
| `HTTP_PROXY` / `HTTPS_PROXY` | 未设置 | 模型请求使用的代理。设置 → 通用 → 网络代理默认使用系统代理，也支持直连、识别出的代理或自定义地址。 |
| `PI_WEB_UPDATE_CHECK` | `1` | 设为 `0` 时跳过启动时的更新检查。设置 → 检查更新仍可用。 |
| `PI_OFFLINE` | 未设置 | `1` / `true` / `yes` 跳过 PiWeb / SDK 的联网动作，例如更新检查。 |

完整环境变量（含代理、密钥、清理留存、构建发布上限与内部测试开关）见[环境变量参考](docs/operations/environment.md)。

## 工作原理

PiWeb 是基于 Next.js 16 + React 19 的 TypeScript 应用，封装了官方 `@earendil-works/pi-*` SDK。`piweb` 命令（`bin/piweb.js` → `scripts/launcher.mjs`）会选择空闲端口、生成一次性启动令牌、拉起 Next.js 服务，并打开本机地址。未设置 `PI_WEB_REQUIRE_LOCAL_AUTH=1`、`--public-url` 或非回环绑定时，本机回环直连免登录；远程、局域网与隧道客户端则将令牌或配对码兑换为经 HMAC 签名的会话 Cookie，在生产模式且认证开启时还会准备局域网入口和 Cloudflare 快速隧道。

PiWeb 不会取代单独安装的 `pi` CLI。两者**共用同一个 agent 目录**（默认 `~/.pi/agent`，或由 `PI_CODING_AGENT_DIR` 指定）。该目录是主要存储，但不是唯一数据根——会话导入会读取家目录下其他工具的历史，全局技能可能位于 `~/.agents/skills`。详见[数据、隐私与留存](docs/operations/data-and-privacy.md)。

## 文档

- [安装与构建](docs/operations/install-and-build.md)
- [环境变量参考](docs/operations/environment.md)
- [数据、隐私与留存](docs/operations/data-and-privacy.md)
- [发布、降级与回滚](docs/operations/release-and-rollback.md)
- [最新发布说明（0.3.44）](docs/releases/0.3.44.md)
- [扩展 Web UI](docs/extension-web-ui.md) 与[扩展示例](examples/piweb-extensions/README.md)
- 文档导航：[docs/README.md](docs/README.md)

## 贡献

欢迎在 [github.com/RexVane/PiWeb](https://github.com/RexVane/PiWeb) 提交 issue 和 pull request。开发环境、项目结构、提交前检查和问题反馈方式见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 致谢

上游项目、配色方案（含 [@webkubor](https://github.com/webkubor) 提供的历史天青、粉霞配色）与参考来源见 [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md)。依赖许可证见 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 开源协议

[MIT](LICENSE)
