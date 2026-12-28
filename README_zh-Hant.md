# PiWeb — Pi Coding Agent 網頁介面與 AI 程式設計助手

<p align="center">
  <a href="https://www.npmjs.com/package/@rexvane/piweb"><img src="https://img.shields.io/npm/v/@rexvane/piweb.svg" alt="npm 版本" /></a>
  <a href="https://github.com/RexVane/PiWeb/actions/workflows/check.yml"><img src="https://github.com/RexVane/PiWeb/actions/workflows/check.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT 授權" /></a>
</p>

<p align="center">
  <strong>可自行部署的 AI 程式設計智慧體 Web 介面，支援桌面與手機瀏覽器。</strong>
</p>

<p align="center">
  <a href="README.md">English</a> | <a href="README_zh.md">简体中文</a> | <strong>繁體中文</strong> | <a href="README_ja.md">日本語</a> | <a href="README_ru.md">Русский</a>
</p>

**PiWeb** 是基於官方 `@earendil-works/pi-*` SDK 的自架 AI 程式設計網頁介面，支援桌面與手機瀏覽器，並共用你既有的 `pi` 設定、模型、技能、擴充功能與 MCP 配置。

<p align="center">
  <img src="assets/readme-chat.jpg" alt="PiWeb：可自架的 Pi Coding Agent 網頁介面，展示專案工作區、AI 對話和工具呼叫" width="840" />
</p>

<p align="center">
  <strong>更多截圖（桌面端與手機端）</strong> — 以下截圖展示簡體中文介面與範例工作區資料。
</p>

<table>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-project.jpg" alt="桌面端專案檔案與生長樹" /><br /><strong>專案檔案與生長樹</strong></td>
    <td width="50%"><img src="assets/readme-desktop-files.jpg" alt="桌面端並排 Diff 與檔案檢視器縮放" /><br /><strong>並排 Diff 與縮放</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-import.jpg" alt="桌面端會話匯入" /><br /><strong>會話匯入</strong></td>
    <td width="50%"><img src="assets/readme-desktop-models.jpg" alt="桌面端模型供應商選擇" /><br /><strong>模型供應商</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-context.jpg" alt="桌面端上下文檢查器" /><br /><strong>上下文檢查器</strong></td>
    <td width="50%"><img src="assets/readme-desktop-skills.jpg" alt="桌面端技能工作區" /><br /><strong>技能</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-prompts.jpg" alt="桌面端提示詞範本工作區" /><br /><strong>提示詞範本</strong></td>
    <td width="50%"><img src="assets/readme-desktop-dusk.jpg" alt="桌面端暮色微光外觀" /><br /><strong>暮色微光外觀</strong></td>
  </tr>
</table>

<p align="center">
  <img src="assets/readme-mobile-showcase.png" width="840" alt="手機端介面合集：對話、工作區、會話匯入、檔案檢視器、模型供應商、上下文檢查器、提示詞範本" /><br />
  <strong>手機端介面</strong> — 對話 · 工作區 · 會話匯入 · 檔案檢視器 · 模型供應商 · 上下文檢查器 · 提示詞範本
</p>

## 目錄

- [特色功能](#特色功能)
- [安裝與更新](#安裝與更新)
- [更多文件](#更多文件)
- [貢獻與授權](#貢獻與授權)

## 特色功能

- **對話與工作區** — 串流推理與工具呼叫、離線 **KaTeX** 公式與 **Mermaid** 圖表、`+` 檔案/資料夾參照、內嵌 **Git 分支切換**、按日時間軸大綱、會話分支/釘選/草稿恢復及去識別化 JSONL/HTML 匯出。
- **多端會話匯入** — 唯讀檢索並匯入 Claude Code、Codex、OpenCode、Cursor、Antigravity、Kimi Code、WorkBuddy、Qwen Code、Grok、ZCode、dsh 歷史。
- **看板與檔案** — 從右上角開啟看板或專案檔案樹。看板可停駐或浮動，Git、智慧體、終端機、狀態和產物五個區塊可拖曳排序。
- **工具分頁** — 從右側面板開啟 **PTY 終端機**（`node-pty` + `xterm`）、Git 或匯入會話。可勾選檔案提交、瀏覽歷史、草擬 GitHub PR。檔案檢視器支援按輪回溯、縮放 Markdown、行內或並排檢視差異與分區段暫存。
- **Pi 用量** — 依模型、專案或 token 類型檢視本機用量，匯出 CSV 或 JSON。連結支援的訂閱後，方案額度卡會顯示各時段的剩餘額度和重設時間。
- **模型、技能與擴充** — 端點能力偵測與思考檔位探測、MCP 工具、套件與技能開關、可直接在檢視器內編輯的 `.md` [提示詞範本](docs/resources.md)，以及非阻塞內嵌[擴充功能 Web UI](docs/extension-web-ui.md)。
- **上下文與行動體驗** — 點選速度旁的上下文圓環，以樹狀矩形圖或 400 格華夫格檢視用量並調整上下文視窗。支援掃碼連線手機、五種介面語言和包括**墨曜**在內的四套主題。

## 安裝與更新

需要 **Node.js ≥ 22.19.0**（推薦 Node 24；專案生長歷史功能需要 Git）。發布套件自帶封存構建，啟動後直接開啟 `http://127.0.0.1:30141`（本機迴環預設免登入），並與既有 `pi` CLI 共用 `~/.pi/agent`。

```bash
# 安裝並啟動
npm install -g @rexvane/piweb
piweb

# 更新版本（終端執行，或點擊左下角提示 / 設定 → 一般中的「更新」）
npm install -g @rexvane/piweb@latest
```

**常用 CLI 參數**（`piweb -p 30143 --no-open`、`piweb -H 0.0.0.0`）：

| 選項 | 說明 |
| --- | --- |
| `-p, --port <port>` | 監聽連接埠（預設 `30141`，佔用自動遞增；環境變數 `PORT`） |
| `-H, --hostname <host>` | 繫結主機（預設 `127.0.0.1`；環境變數 `PI_WEB_HOSTNAME`，非本機繫結開啟認證） |
| `--public-url <url>` | 公開訪問地址（環境變數 `PI_WEB_PUBLIC_URL`，自動加入 Host 白名單） |
| `--dev` / `--no-open` / `-h` | 開發模式（僅迴環）/ 不自動開啟瀏覽器 / 幫助 |

手機可在 **設定 → 遠端連線** 掃描 QR 碼連線（內建 `0.0.0.0:30142` 代理 + Cloudflare 快速隧道）。新隧道的網域名稱可能需要幾分鐘才會生效。保持連線，PiWeb 會自動檢查公開網址。手機和電腦在同一個網路時，可先使用區域網路位址。

完整環境變數（`PI_CODING_AGENT_DIR`、認證、代理等）與升級回滾細則見下方文件。

## 更多文件

- [安裝與建置](docs/operations/install-and-build.md) · [環境變數參考](docs/operations/environment.md) · [資料、隱私與留存](docs/operations/data-and-privacy.md) · [發布、降級與回滾](docs/operations/release-and-rollback.md)
- [最新發布說明（0.4.0）](docs/releases/0.4.0.md) · [資源與提示詞範本](docs/resources.md) · [擴充功能 Web UI](docs/extension-web-ui.md) · [擴充功能範例](examples/piweb-extensions/README.md) · [文件導覽](docs/README.md)

## 貢獻與授權

- **參與貢獻**：[CONTRIBUTING.md](CONTRIBUTING.md) · [GitHub Issues / PR](https://github.com/RexVane/PiWeb)
- **致謝與合規**：[ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md) · [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)
- **開源授權**：[MIT](LICENSE)
