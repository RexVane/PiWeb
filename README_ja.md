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
    <td width="50%"><img src="assets/readme-desktop-git.jpg" alt="デスクトップの Git ワークベンチとブランチ切替ポップオーバー" /><br /><strong>Git ワークベンチとブランチ切替</strong></td>
    <td width="50%"><img src="assets/readme-desktop-usage.jpg" alt="デスクトップの Pi 使用量とサブスクリプション枠" /><br /><strong>Pi 使用量とプラン枠</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-project.jpg" alt="デスクトップのプロジェクトファイルと変更履歴" /><br /><strong>プロジェクトファイルと変更履歴</strong></td>
    <td width="50%"><img src="assets/readme-desktop-files.jpg" alt="デスクトップの左右並列差分とズーム" /><br /><strong>左右並列の差分・ズーム</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-context.jpg" alt="デスクトップのコンテキストインスペクター" /><br /><strong>コンテキストインスペクター</strong></td>
    <td width="50%"><img src="assets/readme-desktop-dusk.jpg" alt="デスクトップの Dusk &amp; Mist テーマ、添付と成果物パネル" /><br /><strong>Dusk &amp; Mist テーマと成果物</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-import.jpg" alt="デスクトップの会話インポート" /><br /><strong>会話のインポート</strong></td>
    <td width="50%"><img src="assets/readme-desktop-models.jpg" alt="デスクトップのモデルプロバイダー選択" /><br /><strong>モデルプロバイダー</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-skills.jpg" alt="デスクトップのスキル" /><br /><strong>スキル</strong></td>
    <td width="50%"><img src="assets/readme-desktop-prompts.jpg" alt="デスクトップのプロンプトテンプレート" /><br /><strong>プロンプトテンプレート</strong></td>
  </tr>
</table>

<p align="center">
  <img src="assets/readme-mobile-showcase.png" width="840" alt="モバイル UI まとめ：チャット、添付とダークテーマ、プロジェクトファイル、ブランチ切替、ツリーマップ、使用量とプラン枠、400 マスグリッド、Git" /><br />
  <strong>モバイル UI</strong> — チャット · 添付とダークテーマ · プロジェクトファイル · ブランチ切替 · ツリーマップ · 使用量とプラン枠 · 400 マスグリッド · Git
</p>

## 目次

- [機能](#機能)
- [インストールと更新](#インストールと更新)
- [ドキュメント](#ドキュメント)
- [貢献とライセンス](#貢献とライセンス)

## 機能

- **チャット＆タイトルメニュー** — 刷新された新規セッション画面（クイックスタートと最近のセッション）、ストリーミング推論とツール呼び出し、連続したモデル切替の自動統合、オフライン **KaTeX** / **Mermaid**、日別タイムライン、タイトルのドロップダウンメニュー（名前変更・ピン留め・分岐・アーカイブ・出力）、ユーザーメッセージのその場編集やファイル変更を残したやり直し再送信、下書き復元、JSONL/HTML 秘匿エクスポートに対応しています。
- **入力欄と下部トレイ** — 入力欄の中で `+`、`@`、貼り付け、ドラッグ＆ドロップによりファイルやフォルダー、画像を添付でき、入力欄の下ではプロジェクトと **Git ブランチ切替**、**出力速度**、**キャッシュヒット率**、**コンテキスト使用率**をそれぞれ個別にクリックできます。
- **ボードとファイル** — 右上のボタンから**ボード**、**プロジェクトファイル**、**右パネル**を直接開けます。ファイルは現在のワークスペースのディレクトリツリー閲覧・検索に特化し、変更内容は Git で確認できます。ボードは固定表示とフローティング表示を切り替えられ、Git・エージェント・ターミナル・ステータス・成果物をドラッグで並べ替えられます。
- **パネルホームとツール** — パネルホームと上部の 4 項目 `+` 追加メニューから、Pi と共有できる可視 **PTY ターミナル**（`node-pty` + `xterm`、`Ctrl+C` による前面コマンド停止、ローカル URL 検出、単一ターミナル時の上部バー簡素化、一般設定での既定 Shell 選択）、**Git**（コミット・履歴閲覧・GitHub PR 下書き）、**成果物**（現在セッションの出力ファイル）、**セッションインポート**を開け、上部にタブ一覧メニューとパネル最大化を備えています。ビューアーは Markdown 拡大縮小、インライン／並列差分、部分ステージングに対応しています。
- **セッションインポート** — Claude Code、Codex、OpenCode、Cursor、Antigravity、Kimi Code、WorkBuddy、Qwen Code、Grok、ZCode、dsh の履歴を元の場所のまま検索・取り込みできます。
- **コンテキストダイアログ** — 入力欄下の使用率バーやボードのリングを押すと、使用量・残量・キャッシュヒットの概要カードに加え、**ツリーマップ**と **400 マスグリッド**の切替、種別フィルター、項目詳細、コンテキスト長編集を利用できます。
- **Pi の使用量とサブスク枠** — ファーストビューで当日と直近 30 日の使用量や**プラン枠**（残量ウィンドウ・リセットカウントダウン・プロバイダー切替）を表示し、クリック可能な 4 枚の指標カード、推移・内訳・ヒートマップ・時間帯グラフ、CSV/JSON 書き出し、狭幅画面向けの最適化を備えています。
- **モデル・スキル・拡張機能・モバイル** — 未設定のモデル情報はエンドポイントと Pi カタログの同じバージョンから補います。環境変数由来のプロバイダーは CLI の認証情報を保ったまま PiWeb で非表示・復元できます。ホスト環境のフォント検出と 4×3 フォント・文字サイズ設定表（UI／返信／コード／ターミナルのフォント・サイズとコード合字切替）、任意の思考レベル検出、MCP ツール、パッケージ／スキル切替、ビューアー内編集対応の `.md` [プロンプトテンプレート](docs/resources.md)、インライン非ブロッキング[拡張 Web UI](docs/extension-web-ui.md)、QR コード接続、5 言語 UI、**墨曜**を含む 4 種類のテーマに対応しています。

## インストールと更新

**Node.js ≥ 22.19.0** が必要です（Node 24 推奨、Git ワークベンチ機能には Git が必要）。封入済みビルドを同梱し、ローカルループバックからは認証不要で `http://127.0.0.1:31415` を開き、`pi` CLI と `~/.pi/agent` を共有します。

```bash
# インストールと起動
npm install -g @rexvane/piweb
piweb

# アップデート（CLI、またはアプリ内の左下通知 / 設定 → 一般から「更新」）
npm install -g @rexvane/piweb@latest
```

**主な CLI オプション**（`piweb -p 31420 --no-open`、`piweb -H 0.0.0.0`）：

| オプション | 説明 |
| --- | --- |
| `-p, --port <port>` | 待ち受けポート（既定 `31415`、使用中は自動インクリメント、環境変数 `PORT`） |
| `-H, --hostname <host>` | バインドアドレス（既定 `127.0.0.1`、環境変数 `PI_WEB_HOSTNAME`、LAN バインド時は認証有効） |
| `--public-url <url>` | 公開 URL（環境変数 `PI_WEB_PUBLIC_URL`、Host 許可リストへ自動追加） |
| `--dev` / `--no-open` / `-h` | 開発モード（ループバックのみ）/ ブラウザー起動抑止 / ヘルプ |

スマートフォンからは **設定 → リモート接続** の QR コードで接続できます（`0.0.0.0:31416` プロキシ + Cloudflare クイックトンネル）。新しいトンネルの DNS レコードが反映されるまで数分かかることがあります。接続を維持すると、PiWeb が公開 URL を自動で確認します。スマートフォンと PC が同じネットワークにある場合は、先に LAN アドレスを使えます。

環境変数一覧（`PI_CODING_AGENT_DIR`、認証、プロキシ等）とロールバック手順は下のドキュメントにあります。

## ドキュメント

- [インストールとビルド](docs/operations/install-and-build.md) · [環境変数リファレンス](docs/operations/environment.md) · [データとプライバシー](docs/operations/data-and-privacy.md) · [リリースとロールバック](docs/operations/release-and-rollback.md)
- [最新リリースノート（0.4.0）](docs/releases/0.4.0.md) · [リソースとテンプレート](docs/resources.md) · [拡張機能の Web UI](docs/extension-web-ui.md) · [拡張機能の例](examples/piweb-extensions/README.md) · [ドキュメント一覧](docs/README.md)

## 貢献とライセンス

- **貢献**: [CONTRIBUTING.md](CONTRIBUTING.md) · [GitHub Issues / PR](https://github.com/RexVane/PiWeb)
- **謝辞と通知**: [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md) · [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)
- **ライセンス**: [MIT](LICENSE)
