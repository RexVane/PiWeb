# PiWeb — Pi Coding Agent の Web UI

<p align="center">
  <a href="https://www.npmjs.com/package/@rexvane/piweb"><img src="https://img.shields.io/npm/v/@rexvane/piweb.svg" alt="npm バージョン" /></a>
  <a href="https://github.com/RexVane/PiWeb/actions/workflows/check.yml"><img src="https://github.com/RexVane/PiWeb/actions/workflows/check.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT ライセンス" /></a>
</p>

<p align="center">
  <strong>デスクトップとモバイルで使える、セルフホスト型 AI コーディングエージェントの Web UI。</strong>
</p>

<p align="center">
  <a href="README.md">English</a> | <a href="README_zh.md">简体中文</a> | <a href="README_zh-Hant.md">繁體中文</a> | <strong>日本語</strong> | <a href="README_ru.md">Русский</a>
</p>

**PiWeb** は公式 `@earendil-works/pi-*` SDK をベースにしたセルフホスト型のデスクトップ＆モバイル対応 Web UI です。既存の `pi` の設定、モデル、スキル、拡張機能、MCP 環境をそのまま共有します。

<p align="center">
  <img src="assets/readme-chat.jpg" alt="PiWeb：プロジェクトのワークスペース、AI チャット、ツール呼び出しを表示する Pi Coding Agent の Web UI" width="840" />
</p>

<p align="center">
  <strong>スクリーンショット一覧（デスクトップとモバイル）</strong> — 簡体字中国語 UI とサンプルデータを使用しています。
</p>

<table>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-project.jpg" alt="デスクトップのプロジェクトファイルと変更履歴" /><br /><strong>プロジェクトファイルと変更履歴</strong></td>
    <td width="50%"><img src="assets/readme-desktop-files.jpg" alt="デスクトップの左右並列差分とズーム" /><br /><strong>左右並列の差分・ズーム</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-import.jpg" alt="デスクトップの会話インポート" /><br /><strong>会話のインポート</strong></td>
    <td width="50%"><img src="assets/readme-desktop-models.jpg" alt="デスクトップのモデルプロバイダー選択" /><br /><strong>モデルプロバイダー</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-context.jpg" alt="デスクトップのコンテキストインスペクター" /><br /><strong>コンテキストインスペクター</strong></td>
    <td width="50%"><img src="assets/readme-desktop-skills.jpg" alt="デスクトップのスキル" /><br /><strong>スキル</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-prompts.jpg" alt="デスクトップのプロンプトテンプレート" /><br /><strong>プロンプトテンプレート</strong></td>
    <td width="50%"><img src="assets/readme-desktop-dusk.jpg" alt="デスクトップの Dusk &amp; Mist テーマ" /><br /><strong>Dusk &amp; Mist テーマ</strong></td>
  </tr>
</table>

<p align="center">
  <img src="assets/readme-mobile-showcase.png" width="840" alt="モバイル UI まとめ：チャット、ワークスペース、会話インポート、ファイルビューアー、プロバイダー、コンテキスト、テンプレート" /><br />
  <strong>モバイル UI</strong> — チャット · ワークスペース · 会話インポート · ファイルビューアー · プロバイダー · コンテキスト · テンプレート
</p>

## 目次

- [機能](#機能)
- [インストールと更新](#インストールと更新)
- [ドキュメント](#ドキュメント)
- [貢献とライセンス](#貢献とライセンス)

## 機能

- **チャット＆ワークスペース** — ストリーミング推論とツール呼び出し、オフライン **KaTeX** / **Mermaid**、`+` ファイル参照、入力欄の **Git ブランチ切替**、日別タイムライン、分岐・ピン留め・下書き復元、JSONL/HTML 秘匿エクスポート。
- **セッションインポート** — Claude Code、Codex、OpenCode、Cursor、Antigravity、Kimi Code、WorkBuddy、Qwen Code、Grok、ZCode、dsh の履歴を元の場所のまま検索・取り込み。
- **概要・ターミナル・差分** — セッション概要ポップオーバー（環境・稼働中の PTY プロセス進捗・変更ファイル）、右ドロワー内のネイティブ **PTY ターミナル**（`node-pty` + `xterm`）、ターンごとの変更履歴ツリー、シンタックスハイライト、拡大可能な Markdown プレビュー、部分ステージング対応の左右並列差分。
- **モデル・スキル・拡張機能** — 思考レベル探索付きプロバイダー設定、MCP ツール、パッケージ／スキル切替、ビューアー内編集対応の `.md` [プロンプトテンプレート](docs/resources.md)、インライン非ブロッキング[拡張 Web UI](docs/extension-web-ui.md)。
- **コンテキスト＆モバイル UI** — ツリーマップ＆400 マスのコンテキスト検査（`200K`/`1M` インライン編集可）、QR コードでモバイル接続、**Nord & Paper** / **Dusk & Mist** テーマ、5 言語 UI に対応。

## インストールと更新

**Node.js ≥ 22.19.0** が必要です（Node 24 推奨、変更履歴機能には Git が必要）。封入済みビルドを同梱し、ローカルループバックからは認証不要で `http://127.0.0.1:30141` を開き、`pi` CLI と `~/.pi/agent` を共有します。

```bash
# インストールと起動
npm install -g @rexvane/piweb
piweb

# アップデート（CLI、またはアプリ内の左下通知 / 設定 → 一般から「更新」）
npm install -g @rexvane/piweb@latest
```

**主な CLI オプション**（`piweb -p 30143 --no-open`、`piweb -H 0.0.0.0`）：

| オプション | 説明 |
| --- | --- |
| `-p, --port <port>` | 待ち受けポート（既定 `30141`、使用中は自動インクリメント、環境変数 `PORT`） |
| `-H, --hostname <host>` | バインドアドレス（既定 `127.0.0.1`、環境変数 `PI_WEB_HOSTNAME`、LAN バインド時は認証有効） |
| `--public-url <url>` | 公開 URL（環境変数 `PI_WEB_PUBLIC_URL`、Host 許可リストへ自動追加） |
| `--dev` / `--no-open` / `-h` | 開発モード（ループバックのみ）/ ブラウザー起動抑止 / ヘルプ |

スマートフォンからは **設定 → リモート接続** の QR コードで接続できます（`0.0.0.0:30142` プロキシ + Cloudflare クイックトンネル）。環境変数一覧（`PI_CODING_AGENT_DIR`、認証、プロキシ等）とロールバック手順は下のドキュメントにあります。

## ドキュメント

- [インストールとビルド](docs/operations/install-and-build.md) · [環境変数リファレンス](docs/operations/environment.md) · [データとプライバシー](docs/operations/data-and-privacy.md) · [リリースとロールバック](docs/operations/release-and-rollback.md)
- [最新リリースノート（0.4.0）](docs/releases/0.4.0.md) · [リソースとテンプレート](docs/resources.md) · [拡張機能の Web UI](docs/extension-web-ui.md) · [拡張機能の例](examples/piweb-extensions/README.md) · [ドキュメント一覧](docs/README.md)

## 貢献とライセンス

- **貢献**: [CONTRIBUTING.md](CONTRIBUTING.md) · [GitHub Issues / PR](https://github.com/RexVane/PiWeb)
- **謝辞と通知**: [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md) · [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)
- **ライセンス**: [MIT](LICENSE)
