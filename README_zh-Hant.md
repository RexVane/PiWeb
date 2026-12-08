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

**PiWeb** 是 [Pi Coding Agent](https://github.com/earendil-works/pi) 的開源、自架網頁介面。用 npm 安裝，在自己的電腦或伺服器上執行，就能在桌面或手機瀏覽器中追蹤工具呼叫、審閱程式碼變更，並接著之前的會話繼續工作。

它內建官方 `@earendil-works/pi-*` SDK，沿用已有的 pi 設定、模型、技能、擴充功能和 MCP（Model Context Protocol）配置。

<p align="center">
  <img src="assets/readme-chat.jpg" alt="PiWeb：可自架的 Pi Coding Agent 網頁介面，展示專案工作區、AI 對話和工具呼叫" width="840" />
</p>

## 目錄

- [特色功能](#特色功能)
- [快速開始](#快速開始)
- [使用與遠端連線](#使用與遠端連線)
- [配置](#配置)
- [工作原理](#工作原理)
- [說明文件](#說明文件)
- [貢獻](#貢獻)
- [致謝](#致謝)
- [授權條款](#授權條款)

## 特色功能

- **對話、Markdown 與圖片** — 串流顯示思考過程、工具呼叫、Markdown 正文、離線 **KaTeX** 數學公式（`$...$`、`$$...$$`、`\(...\)`、`\[...\]`、```` ```math ````）與按需安全 **Mermaid** 圖表（支援「圖表 / 原始碼」切換與放大檢視）。支援透過輸入框 **`+`** 選單、拖放或貼上上傳檔案與圖片，或透過原生/內建目錄選擇器附加**資料夾參照**；在內嵌 **Git 分支選擇器**直接切換本機分支或追蹤遠端分支；支援單獨傳圖、複製圖片及帶圖/技能訊息就地編輯重傳；透過**按日分組時間軸大綱**快速跳轉，執行時可補充指示或排隊並就地修改佇列，亦可在回合膠囊與上下文圓環檢視耗時與 token 用量。
- **工作區與會話** — 按專案資料夾組織會話。支援新增、重新命名、分支、釘選、封存、恢復草稿，以及匯出為預設去識別化的 JSONL 或 HTML。
- **會話匯入** — 搜尋並匯入 Claude Code、Codex、OpenCode、Grok、ZCode、dsh、Kimi Code、WorkBuddy、Antigravity、Antigravity CLI、Qwen Code 和 Cursor 的本機歷史。PiWeb 就地唯讀讀取原始檔案。
- **檔案、Diff 與生長樹** — 在專案生長樹中按輪檢視改動，包括 `SKILL.md` 讀取步驟和 codemode 內的呼叫。支援原始碼高亮、Markdown 預覽（自動解析對話中的裸檔名跳轉）、**檔案檢視器獨立縮放**（`− / 100% / +`）、統一或並排 Diff（支援按區塊暫存）、對話引用選取行，以及 Git 抽屜的拉取/推送/提交操作。
- **模型、技能、擴充功能與提示詞範本** — 配置內建或自訂模型供應商（支援端點能力偵測與後台思考檔位探測），使用 Pi 的 MCP 工具並按**全域 / 專案**作用域管理 Pi 套件、技能與**提示詞範本**（支援頁面內新建 `.md`、多檔拖放或貼上 Markdown 批次匯入、一鍵複製/匯出 `.md`、在**檔案檢視器中就地編輯原始碼儲存**、啟停開關以及系統資源回收筒刪除）。[透過 Pi 安裝擴充功能套件](docs/resources.md)，原生互動與 JSON UI 使用內建網頁介面。
- **上下文檢查器** — 支援互動式矩形樹圖（**圖模式**）與 400 格華夫格（**清單模式**），按五大語意分組（`系統提示詞`、`工具`、`檔案`、`工具結果`、`對話內容`）檢視上下文分佈、提示詞快取命中率與剩餘請求估算，點擊下鑽檢視項目詳情，並可在標題列內嵌修改模型**上下文視窗**上限（支援 `200K`/`1M`）。
- **手機訪問、外觀與語言** — 在「設定 → 遠端連線」掃碼配對連線，並在一般設定中自訂外觀（**北歐紙墨**與**暮色微光**配色 + 淺色/深色/跟隨系統）與字體（介面與對話字型大小）。介面支援簡體中文、繁體中文、English、日本語和 Русский。

<details>
<summary>更多截圖（桌面端與手機端）</summary>

以下截圖展示簡體中文介面與範例工作區資料。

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
    <td width="50%"><img src="assets/readme-desktop-dusk.jpg" alt="桌面端暮色微光外觀與檔案檢視器" /><br /><strong>暮色微光外觀</strong></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="assets/readme-mobile.jpg" width="50%" alt="手機端對話" /><br /><strong>手機端對話</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-mobile-workspaces.jpg" alt="手機端工作區側欄" /><br /><strong>工作區</strong></td>
    <td width="50%"><img src="assets/readme-mobile-import.jpg" alt="手機端會話匯入" /><br /><strong>手機端匯入</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-mobile-files.jpg" alt="手機端檔案檢視器" /><br /><strong>檔案檢視器</strong></td>
    <td width="50%"><img src="assets/readme-mobile-models.jpg" alt="手機端模型供應商選擇" /><br /><strong>模型供應商</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-mobile-context.jpg" alt="手機端上下文檢查器" /><br /><strong>手機端上下文檢查器</strong></td>
    <td width="50%"><img src="assets/readme-mobile-prompts.jpg" alt="手機端提示詞範本" /><br /><strong>手機端提示詞範本</strong></td>
  </tr>
</table>

</details>

## 快速開始

需要 **Node.js ≥ 22.19.0**（`package.json` 中的 `engines`），推薦 Node 24。專案生長曆史功能需要 Git。

```bash
npm install -g @rexvane/piweb
piweb
```

PiWeb 預設直接在本機迴環開啟 `http://127.0.0.1:30141` 頁面且無需登入（除非設定 `PI_WEB_REQUIRE_LOCAL_AUTH=1` 或 `--public-url`），同時區域網與隧道連線仍保持認證開啟（連接埠被佔用時自動遞增）。在設定中配置模型供應商，或沿用既有的 pi 設定。發布套件只註冊 `piweb` 命令，不會與官方 `pi` CLI 衝突。包內已包含封存的生產構建；如果安裝時跳過了生命週期腳本，第一次啟動會先構建一次再提供服務。詳見[安裝與建置](docs/operations/install-and-build.md)。

## 使用與遠端連線

```bash
piweb                    # http://127.0.0.1:30141
piweb -p 30143 --no-open # 指定連接埠，不自動開啟瀏覽器
piweb -H 0.0.0.0         # 同時把主服務綁到區域網（認證仍然開啟）
```

| 選項 | 說明 |
| --- | --- |
| `-p, --port <port>` | 監聽連接埠（預設 30141，環境變數 `PORT`） |
| `-H, --hostname <host>` | 繫結地址（預設 127.0.0.1，環境變數 `PI_WEB_HOSTNAME`） |
| `--public-url <url>` | 公開地址，用於登入連結，並自動加入 Host 白名單（環境變數 `PI_WEB_PUBLIC_URL`） |
| `--dev` | 開發模式（僅迴環） |
| `--no-open` | 不自動開啟瀏覽器 |
| `-h, --help` | 顯示用法 |

在預設迴環繫結下（未設定 `--public-url` 或 `PI_WEB_REQUIRE_LOCAL_AUTH=1`），本機迴環直連會跳過登入，`/?token=…` 會乾淨跳轉回 `/` 而不消耗啟動令牌。當要求本機認證時（設定 `PI_WEB_REQUIRE_LOCAL_AUTH=1`、非迴環 `-H` 或 `--public-url`），啟動器會用私有一次性啟動令牌開啟瀏覽器且不會把令牌列印到終端；再次執行 `piweb` 會重新開啟已有例項。

透過 `piweb` 啟動器啟動時（`PIWEB_RESTART_SUPPORTED=1`），**macOS、Linux 與 Windows 全域 npm 安裝**均支援在網頁設定或更新提示條點擊「更新」：macOS 和 Linux 會在原地安裝並在原連接埠優雅重啟（退出碼 `75`）；Windows 全域 npm 安裝會讓服務先退出（退出碼 `76`）以釋放目錄佔用，啟動器在安裝目錄外完成升級並在原連接埠自動重啟、隨後自動重新整理頁面（若後台安裝失敗回退舊版本，會在介面展示錯誤原因）。非啟動器託管執行或後台安裝失敗時，請先停掉 `piweb` 再執行 `npm install -g @rexvane/piweb@latest`，然後重啟 `piweb`。解除安裝：`npm uninstall -g @rexvane/piweb` —— agent 資料和已匯入的工具歷史不會被改動。降級見[發布、降級與回滾](docs/operations/release-and-rollback.md)。

連線手機或其他裝置時，開啟 **設定 → 遠端連線**，掃描 QR Code（或複製連結）。同一張碼在同一 Wi-Fi 和區域網外都可以用，客戶端無需額外軟體。這是一個 256 位一次性憑據，有效期 120 秒。生產啟動會準備 `0.0.0.0:30142` 上的手機排版代理，以及 Cloudflare 快速隧道（`cloudflared`）。QR Code使用隧道的 HTTPS 地址，只有該地址可達後才會出現。本機的 `127.0.0.1:30141` 提供桌面頁面。開發模式保持本機訪問。「讓所有裝置重新登入」會使遠端 Cookie 和配對碼失效，同時保持處於本機迴環免認證狀態的宿主工作階段連線。

直連區域網的 HTTP 不加密。QR Code地址的 TLS 在 Cloudflare 終止。重啟後隧道地址可能變化。

### 安全說明

- 區域網、隧道、非迴環繫結、`--public-url` 與代理轉發請求預設開啟認證（`PI_WEB_AUTH=1`）。不帶代理轉發標頭（`x-piweb-remote`、`forwarded`、`x-real-ip`、`cf-connecting-ip`、`cf-ray`、`true-client-ip`、`via`，或非迴環/不匹配的 `x-forwarded-*`）的本機迴環直連請求會自動免登入，除非設定了 `PI_WEB_REQUIRE_LOCAL_AUTH=1`（迴環免登入啟用時，一般設定中的「存取驗證」列會隱藏）。
- `PI_WEB_AUTH=0` 只允許繫結迴環，且不能設定 `--public-url` / `PI_WEB_PUBLIC_URL`。其他組合會被啟動器拒絕。關閉認證時，不會準備內建區域網代理和 Cloudflare 隧道。
- 開發模式（`--dev` / `PI_WEB_DEV=1`）只允許迴環繫結，因為 Next.js 開發端點不受啟動令牌保護。
- 在需要認證的請求中，啟動令牌透過 `GET /?token=…` 兌換一張經 HMAC 簽名的 HttpOnly 會話 Cookie（有效期 30 天；在 HTTPS 下設定 `Secure`）；而在迴環免登入生效時，`/?token=…` 會直接跳轉回 `/` 而不消耗令牌。啟動令牌不能用在 API 路徑或 `Authorization` 頭中。沒有密碼登入；設定 `PI_WEB_PASSWORD` 會使啟動器拒絕啟動。
- 「讓所有裝置重新登入」會使現有 Cookie 和配對碼失效。
- 自建反向代理或隧道時，將代理指向 `127.0.0.1:30142`（手機排版）或 `127.0.0.1:30141`（桌面），保持認證開啟，並把外部主機名加入白名單（`PI_WEB_TRUSTED_HOSTS=<your-domain>` 或 `--public-url`）。否則請求會返回 403 `untrusted host`。`PIWEB_REMOTE_LAN=0` 會關閉內建代理和快速隧道的自動準備。

## 配置

取值來自程序環境。命令列引數會覆蓋對應的環境變數。含作業系統路徑約定的維護文件見[環境變數參考](docs/operations/environment.md)。

| 變數 | 預設值 | 含義 |
| --- | --- | --- |
| `PORT` | `30141` | 主監聽連接埠。`piweb -p` 優先；連接埠被佔用時啟動器會按 `+1` 重試。 |
| `PI_WEB_HOSTNAME` | `127.0.0.1` | 主繫結地址（等同 `-H`）。非迴環繫結仍會保持認證開啟。 |
| `PI_WEB_AUTH` | `1` | 認證開關。本機迴環直連預設免登入（除非設定 `PI_WEB_REQUIRE_LOCAL_AUTH=1`）；`0` 僅在繫結迴環且沒有公開地址時被接受。 |
| `PI_WEB_REQUIRE_LOCAL_AUTH` | 未設定 | 設為 `1` 時停用本機迴環直連免認證，強制 `127.0.0.1` / `localhost` 也必須透過啟動令牌或工作階段 Cookie 登入。 |
| `PI_WEB_PUBLIC_URL` | 未設定 | 公開地址（等同 `--public-url`）。其主機名會加入 Host 白名單。 |
| `PI_WEB_TRUSTED_HOSTS` | 空 | 自建反代或命名隧道的 Host 白名單，逗號分隔。 |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Pi / PiWeb 共用的 agent 目錄。它不是唯一資料根，見[資料與隱私](docs/operations/data-and-privacy.md)。 |
| `PIWEB_REMOTE_LAN` | 啟用 | `0` / `false` / `off` / `no` 關閉區域網代理和 Cloudflare 快速隧道的自動準備。 |
| `PIWEB_REMOTE_LAN_PORT` | `30142` | 內建區域網 / 手機代理的監聽連接埠。 |
| `HTTP_PROXY` / `HTTPS_PROXY` | 未設定 | 模型請求使用的代理。設定 → 通用 → 網路代理預設使用系統代理，也支援直連、識別出的代理或自訂位址。 |
| `PI_WEB_UPDATE_CHECK` | `1` | 設為 `0` 時跳過啟動時的更新檢查。設定 → 檢查更新仍可用。 |
| `PI_OFFLINE` | 未設定 | `1` / `true` / `yes` 跳過 PiWeb / SDK 的聯網動作，例如更新檢查。 |

<details>
<summary>全部環境變數</summary>

下表列出了在 `src/`、`scripts/` 和 `bin/` 中找到的全部 PiWeb 專用變數。內部程序變數在部署中不要設定。

#### 服務與網路

| 變數 | 預設值 | 含義 |
| --- | --- | --- |
| `PORT` | `30141` | 主監聽連接埠。`piweb -p` 優先；連接埠被佔用時啟動器會按 `+1` 重試。 |
| `PI_WEB_HOSTNAME` | `127.0.0.1` | 主繫結地址（等同 `-H` / `--hostname`）。非迴環繫結仍會保持認證開啟。 |
| `PI_WEB_PUBLIC_URL` | 未設定 | 公開地址（等同 `--public-url`）。其主機名會加入 Host 白名單，並用於開啟登入頁。 |
| `PI_WEB_TRUSTED_HOSTS` | 空 | 逗號分隔的 Host 白名單。自建反代或命名隧道必須列入，否則返回 403 `untrusted host`。 |
| `PI_WEB_ALLOWED_HOSTS` | 空 | 上游 `agegr/pi-web` 的舊變數名，與 `PI_WEB_TRUSTED_HOSTS` 合併生效。 |
| `PI_WEB_AUTH` | `1` | 認證開關。本機迴環直連預設免登入（除非設定 `PI_WEB_REQUIRE_LOCAL_AUTH=1`）；`0` 僅在繫結迴環且沒有公開地址時被接受，關閉認證時不會準備區域網/隧道入口。 |
| `PI_WEB_UPDATE_CHECK` | `1` | 設為 `0` 時跳過啟動時的一次性更新檢查。**設定 → 檢查更新** 仍可用。 |
| `PI_WEB_NO_OPEN` | 未設定 | `1` 表示啟動後不自動開啟瀏覽器（等同 `--no-open`）。 |
| `PI_WEB_DEV` | 未設定 | `1` 以開發模式啟動（等同 `--dev`）。開發模式只允許迴環繫結。 |
| `PI_WEB_ROOT` | 安裝根目錄 / `cwd` | 應用根目錄覆蓋，供啟動器和發布腳本使用。普通部署不要改。 |
| `PIWEB_REMOTE_LAN` | 啟用 | `0` / `false` / `off` / `no` 關閉內建區域網代理和 Cloudflare 快速隧道的自動準備。 |
| `PIWEB_REMOTE_LAN_PORT` | `30142` | 內建區域網 / 手機代理的監聽連接埠。 |
| `PIWEB_REMOTE_LAN_BIND` | `0.0.0.0` | 內建區域網 / 手機代理的繫結地址，例如只綁某塊網絡卡。 |
| `PIWEB_CLOUDFLARED` | 未設定 | `cloudflared` 可執行檔案路徑。查詢順序：本變數 → `<agent 目錄>/web-bin/cloudflared{,.exe}` → `PATH`。 |
| `PIWEB_SKIP_WARMUP` | 未設定 | `1` 跳過生產首屏預熱（僅排障用，首次開啟會變慢）。 |

#### 代理

| 變數 | 預設值 | 含義 |
| --- | --- | --- |
| `HTTP_PROXY` / `HTTPS_PROXY`（及小寫形式） | 未設定 | 模型請求使用的代理。未設定時，若當前使用者啟用了 Windows 或 macOS（`scutil --proxy`）系統代理則使用它。 |
| `NO_PROXY` / `no_proxy` | 本機地址繞過 | 代理繞過列表。Windows 和 macOS（`ExceptionsList`）的精確主機和域名字尾例外會繼承；PAC/WPAD 以及 `<local>`、`192.168.*` 等系統專用規則不會被執行。 |
| `NODE_USE_ENV_PROXY` | 在支援時由啟動器設為 `1` | 讓 Node 的 `fetch` / `http` 認代理環境變數。支援 Node 24+ 或 22.21+；使用者顯式設定的值會被保留。 |

設定 → 通用 → 網路代理支援選擇**系統代理（預設）**、**直連**（寫入 `web-proxy.json` 以相容 `pi` CLI 驗證，並停用環境變數與系統代理）、已識別的代理或**自訂**（寫入 `settings.json` 的 `httpProxy`）。修改後立即對新的模型請求與目錄拉取生效，無需重啟 `piweb`。

#### 認證與金鑰

| 變數 | 預設值 | 含義 |
| --- | --- | --- |
| `PI_WEB_SECRET_FILE` | `<agent 目錄>/web-secret` | 用於 Cookie 和配對碼 HMAC 簽名的金鑰檔案。 |
| `PI_WEB_SECRET` | 未設定（讀金鑰檔案） | 簽名金鑰，格式為 **32 位元組的 base64url 編碼**。設定後不再讀檔案。非法值會報錯，而不是靜默輪換金鑰。 |
| `PI_WEB_REQUIRE_LOCAL_AUTH` | 未設定 | 設為 `1` 時停用本機迴環直連免認證，即使是本機直連請求也要求透過啟動令牌或工作階段 Cookie 認證。 |
| `PI_WEB_PASSWORD` | 已移除 | 密碼登入已刪除。若設定此變數，啟動器會**拒絕啟動**。 |

#### 資料、工具與留存

| 變數 | 預設值 | 含義 |
| --- | --- | --- |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Pi / PiWeb 共用的 agent 目錄：設定、模型與憑據、會話、上傳。它不是唯一資料根，見[資料與隱私](docs/operations/data-and-privacy.md)。 |
| `PI_WEB_EDITOR` | `code` | 「在編輯器中開啟」使用的本機編輯器命令，僅對本機操作者有意義。 |
| `PI_WEB_UPLOAD_RETENTION` | `30`（天） | `web-uploads` 中未被引用檔案的後臺清掃閾值。`0` 關閉該清掃。清掃會先複製到 `~/.agents/backups/`，並記入 `INDEX.md`。 |
| `PI_WEB_DELETE_ATTACHMENT_CLEANUP` | 啟用 | 刪除會話時，一併把僅被該會話引用的上傳檔案移入**系統資源回收桶**（不另存備份副本）。`0` 保留這些上傳。 |
| `PI_WEB_ALLOW_PRIVATE_MODEL_DISCOVERY` | 關閉 | `1` 允許模型發現探測私網地址（本地推理常用）。預設關閉，以限制 SSRF。 |
| `PIWEB_AUTO_THINKING_PROBE` | 啟用 | `0` / `false` / `off` / `no` 關閉自訂 OpenAI 相容模型的背景思考等級探測。 |
| `PI_OFFLINE` | 未設定 | `1` / `true` / `yes` 跳過 PiWeb / SDK 的聯網動作，例如更新檢查、gh 身份查詢和安裝遙測。這不是作業系統級斷網。 |
| `PI_TELEMETRY` | 未設定 | Pi SDK 的安裝遙測開關（`1` / `true` / `yes` 開啟，`0` / `false` / `no` 關閉）。未設定時由 SDK 的 `enableInstallTelemetry`（預設開啟）決定。PiWeb 原始碼本身不讀取該變數，由捆綁的 SDK 消費。 |

#### 建置與發布

| 變數 | 預設值 | 含義 |
| --- | --- | --- |
| `PIWEB_BUILD_DIR` | 由 `.next-releases/active.json` 決定 | 只接受 `.next` 或 `.next-releases/<安全 id>`。與當前作用中的發布衝突時拒絕啟動。 |
| `PIWEB_MAX_RETAINED_RELEASES` | `10`（範圍 2–100） | 保留的成功發布構建數量上限。達到上限時拒絕新構建，不會自動刪除舊構建。 |
| `PIWEB_MAX_FAILED_RELEASES` | `3`（範圍 1–100） | 未完成或失敗的發布目錄上限，同樣會拒絕新構建。 |
| `PIWEB_SKIP_INSTALL_BUILD` | 未設定 | `1` 跳過生產安裝的首次自愈構建。只給已經自帶封存構建的部署使用。 |
| `PIWEB_BUILD_VERBOSE` | 未設定 | `1` / `true` / `yes` 列印完整構建輸出。 |

#### 可選限制

這些開關預設關閉或上限較寬鬆，不設定時不會改變既有行為。

| 變數 | 預設值 | 含義 |
| --- | --- | --- |
| `PIWEB_FS_STRICT_WORKSPACES` | 關閉 | `1` / `true` / `yes` 將已認證的檔案介面限制在已註冊工作區或 `PIWEB_FS_ALLOWED_ROOTS` 之內。 |
| `PIWEB_FS_ALLOWED_ROOTS` | 空 | 嚴格模式額外允許的根目錄，Windows 用 `;` 分隔，POSIX 用 `:`。 |
| `PIWEB_MAX_SESSION_SUBSCRIBERS` | 不限制 | 每個會話的 SSE 訂閱者上限（正整數）；超出後新訂閱改為快照模式。 |
| `PIWEB_SSE_MAX_BUFFERED_BYTES` | `4MiB` | 單條 SSE 連線的未讀緩衝上限；慢客戶端會被斷開，隨後應重連並走快照。 |
| `PIWEB_SHUTDOWN_TIMEOUT_MS` | `8000` | 收到 SIGINT / SIGTERM / SIGHUP 後等待停機鉤子的預算。第二次訊號會立即退出。 |
| `PIWEB_GRACEFUL_STOP_TIMEOUT_MS` | `10000` | 啟動器等待自己拉起的子行程退出的時間，超時後結束行程樹。 |
| `PIWEB_AGENT_MAX_STEPS` | 不限制 | 單回合最多模型步數。 |
| `PIWEB_AGENT_MAX_DURATION_MS` | 不限制 | 單回合最長執行時間（毫秒）。 |
| `PIWEB_AGENT_TOKEN_BUDGET` | 不限制 | 單回合累計 token 上限（input + output + cache）。 |
| `PIWEB_MOBILE_PROXY_MAX_HTML_BYTES` | `16MiB` | 手機代理 HTML 注入緩衝上限；超過則改為不注入、直接流式透傳。 |
| `PIWEB_MOBILE_PROXY_MAX_DECODED_BYTES` | `64MiB` | 手機代理解壓輸出上限；更大的響應返回 502。 |
| `PIWEB_MOBILE_PROXY_TIMEOUT_MS` | `30000` | 手機代理等待上游 HTML 響應的時間，超時後改為不注入、直接流式透傳。 |
| `PIWEB_AGENT_CONFIG_CACHE_MAX` | `512` | agent 配置快取條目上限。 |
| `PIWEB_AGENT_CONFIG_CACHE_TTL_MS` | `1800000`（30 分鐘） | 上述快取中失敗或缺失條目的 TTL。 |
| `PIWEB_PI_CACHE_MAX` | `512` | SettingsManager / 資源載入器 / 包管理器的快取條目上限。 |

#### 測試、CI 與內部變數

不要在部署中使用這些變數。`CI`、`VITEST`、`PIWEB_COVERAGE`、`PIWEB_COVERAGE_REPORT_DIR`、`PIWEB_TEST_REPORT`、`PIWEB_TEST_TUNNEL`、`PIWEB_TEST_TUNNEL_DIR`、`PIWEB_LARGE_WORKSPACE_TESTS` 和 `PIWEB_LINT_SKIP_INSTALL` 僅用於測試和 CI。

啟動器、鎖和測試還會注入：`PI_WEB_LAUNCH_TOKEN`（一次性本機登入令牌，每次啟動重新生成）、`PI_WEB_LISTEN_HOST`（寫入子行程的實際繫結主機名）、`PIWEB_PORT`（寫入子行程的實際連接埠）、`PIWEB_HTTP_GUARD`、`PIWEB_BUILD_LOCK_FILE` / `PIWEB_BUILD_LOCK_TOKEN`、`PIWEB_PROCESS_LOCK_FILE` / `PIWEB_PROCESS_LOCK_TOKEN`、`PIWEB_PROCESS_LOCK_TRACKED`、`PIWEB_PROXY_SOURCE`、`PIWEB_INHERITED_HTTP_PROXY` / `PIWEB_INHERITED_HTTPS_PROXY`、`PIWEB_MANAGED_NODE_USE_ENV_PROXY`、`PIWEB_MANAGED_NO_PROXY`、`PIWEB_RESTART_SUPPORTED`、`PIWEB_DEFERRED_UPDATE_ERROR`、`PIWEB_DEV_ASSET_ID`、`PIWEB_DISABLE_GRACEFUL_SHUTDOWN`、`PIWEB_DEBUG_PROMPT`，以及 `PIWEB_BROWSER_URL`（在 Windows 上開啟本機瀏覽器時的臨時地址）。`PYTHONUTF8` / `PYTHONIOENCODING`、`NODE_OPTIONS`、`NEXT_PHASE`、`NEXT_RUNTIME` 和 `NEXT_TELEMETRY_DISABLED` 屬於程序或 Next.js 約定（建置腳本會關閉 Next 遙測）。

PiWeb 還會讀取 `HOME`、`USERPROFILE`、`TEMP` / `TMP`、`APPDATA`、`LOCALAPPDATA`、`XDG_DATA_HOME`（Linux Freedesktop 回收桶根目錄）等作業系統路徑變數，以及可選的 `WORKBUDDY_CONFIG_DIR` 和 `QWEN_HOME`（用於對應的會話匯入來源）。

</details>

## 工作原理

PiWeb 是基於 Next.js 16 + React 19 的 TypeScript 應用，封裝了官方 `@earendil-works/pi-*` SDK。`piweb` 命令（`bin/piweb.js` → `scripts/launcher.mjs`）會選擇空閒連接埠、生成一次性啟動令牌、拉起 Next.js 服務，並開啟本機地址。未設定 `PI_WEB_REQUIRE_LOCAL_AUTH=1`、`--public-url` 或非迴環繫結時，本機迴環直連免登入；遠端、區域網與隧道用戶端則將令牌或配對碼兌換為經 HMAC 簽名的會話 Cookie，在生產模式且認證開啟時還會準備區域網入口和 Cloudflare 快速隧道。

PiWeb 不會取代單獨安裝的 `pi` CLI。兩者**共用同一個 agent 目錄**（預設 `~/.pi/agent`，或由 `PI_CODING_AGENT_DIR` 指定）。該目錄是主要儲存，但不是唯一資料根——會話匯入會讀取家目錄下其他工具的歷史，全域性技能可能位於 `~/.agents/skills`。詳見[資料、隱私與留存](docs/operations/data-and-privacy.md)。

## 說明文件

- [安裝與建置](docs/operations/install-and-build.md)
- [環境變數參考](docs/operations/environment.md)
- [資料、隱私與留存](docs/operations/data-and-privacy.md)
- [發布、降級與回滾](docs/operations/release-and-rollback.md)
- [最新發布說明（0.3.44）](docs/releases/0.3.44.md)
- [擴充功能 Web UI](docs/extension-web-ui.md) 與[擴充功能範例](examples/piweb-extensions/README.md)
- 文件導覽：[docs/README.md](docs/README.md)

## 貢獻

歡迎在 [github.com/RexVane/PiWeb](https://github.com/RexVane/PiWeb) 提交 issue 和 pull request。開發環境、專案結構、提交前檢查和問題反饋方式見 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 致謝

上游專案、配色方案（含 [@webkubor](https://github.com/webkubor) 提供的歷史天青、粉霞配色）與參考來源見 [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md)。依賴許可證見 [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)。

## 授權條款

[MIT](LICENSE)
