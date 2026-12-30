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
    <td width="50%"><img src="assets/readme-desktop-git.jpg" alt="桌面端 Git 工作台與分支切換浮窗" /><br /><strong>Git 工作台與分支切換</strong></td>
    <td width="50%"><img src="assets/readme-desktop-usage.jpg" alt="桌面端 Pi 用量統計與訂閱額度" /><br /><strong>Pi 用量與訂閱額度</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-project.jpg" alt="桌面端專案檔案與生長樹" /><br /><strong>專案檔案與生長樹</strong></td>
    <td width="50%"><img src="assets/readme-desktop-files.jpg" alt="桌面端並排 Diff 與檔案檢視器縮放" /><br /><strong>並排 Diff 與縮放</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-context.jpg" alt="桌面端上下文檢查器" /><br /><strong>上下文檢查器</strong></td>
    <td width="50%"><img src="assets/readme-desktop-dusk.jpg" alt="桌面端暮色微光外觀、附件與產物面板" /><br /><strong>暮色微光外觀與產物面板</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-import.jpg" alt="桌面端會話匯入" /><br /><strong>會話匯入</strong></td>
    <td width="50%"><img src="assets/readme-desktop-models.jpg" alt="桌面端模型供應商選擇" /><br /><strong>模型供應商</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-skills.jpg" alt="桌面端技能工作區" /><br /><strong>技能</strong></td>
    <td width="50%"><img src="assets/readme-desktop-prompts.jpg" alt="桌面端提示詞範本工作區" /><br /><strong>提示詞範本</strong></td>
  </tr>
</table>

<p align="center">
  <img src="assets/readme-mobile-showcase.png" width="840" alt="手機端介面合集：對話、附件與深色主題、專案檔案、分支切換、上下文樹圖、用量與額度、400 格矩陣、Git" /><br />
  <strong>手機端介面</strong> — 對話 · 附件與深色主題 · 專案檔案 · 分支切換 · 上下文樹圖 · 用量與額度 · 400 格矩陣 · Git
</p>

## 目錄

- [特色功能](#特色功能)
- [安裝與更新](#安裝與更新)
- [更多文件](#更多文件)
- [貢獻與授權](#貢獻與授權)

## 特色功能

- **對話與標題選單** — 重做的新會話啟動頁（快捷起點與最近會話）、串流推理與工具呼叫、連續模型切換自動合併、離線 **KaTeX** 公式與 **Mermaid** 圖表、按日時間軸大綱、頂部標題下拉選單（重新命名、釘選、分支、封存、匯出）、使用者訊息原地編輯或撤銷重發並保留檔案改動、草稿恢復及去識別化 JSONL/HTML 匯出。
- **輸入框與底部托盤** — 輸入框內可透過 `+`、`@`、貼上或拖放加入檔案、資料夾與圖片附件，輸入框下方獨立排列專案與 **Git 分支切換**、**輸出速率**、**快取命中率**及**上下文百分比**按鈕並各自可點。
- **看板與檔案** — 右上角按鈕可直達**看板**、**專案檔案**或**右欄**。檔案頁預設瀏覽目前目錄，點選時鐘回顧工作階段歷史，在 Git 中查看工作區變更。看板支援停駐或浮動，Git、智慧體、終端機、狀態與產物五個區塊可拖曳排序。
- **右欄首頁與工具** — 右欄首頁與頂部 `+` 4 項快捷加入選單整合與 Pi 共用的可見 **PTY 終端機**（`node-pty` + `xterm`，支援 `Ctrl+C` 停止前景指令、本機 URL 辨識及右側／底部／浮動三態停駐）、**Git**（選檔提交、歷史瀏覽、GitHub PR 草稿）、**產物**（會話、專案與本機檔案產物及版本歷史）和**會話匯入**，頂部提供分頁總覽選單與面板最大化。檔案檢視器支援按輪回溯、縮放 Markdown、行內或並排差異及分區段暫存。
- **多端會話匯入** — 唯讀檢索並匯入 Claude Code、Codex、OpenCode、Cursor、Antigravity、Kimi Code、WorkBuddy、Qwen Code、Grok、ZCode 與 dsh 歷史。
- **上下文彈窗** — 點選輸入框下方上下文百分比或看板圓環，檢視佔用、餘量與快取命中卡片，切換**樹狀矩形圖**與 **400 格矩陣**、依分類篩選明細並調整上下文視窗。
- **Pi 用量與訂閱額度** — 首屏集中顯示今日與近 30 天用量及**訂閱額度**視窗（支援供應商切換與重設倒數），搭配四張可點指標卡、趨勢與明細圖表、熱力圖、小時分佈、CSV/JSON 匯出及窄螢幕適配。
- **模型、技能與擴充** — 模型設定保留手動值，依端點和同版本 Pi 目錄補齊缺漏欄位。可在 PiWeb 內移除、還原環境變數提供方，保留 CLI 憑證。另支援主機字型探索與 4×3 字型字號設定表（介面／回覆／程式碼／終端機字型與字號、程式碼連字開關）、選用的思考等級探測、MCP 工具、套件與技能開關、可直接在檢視器內編輯的 `.md` [提示詞範本](docs/resources.md)、非阻塞內嵌[擴充功能 Web UI](docs/extension-web-ui.md)、掃碼連手機、五種介面語言及包括**墨曜**在內的四套主題。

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
