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

**PiWeb** は、[Pi Coding Agent](https://github.com/earendil-works/pi) 向けのオープンソースのセルフホスト型 Web インターフェースです。npm でインストールし、自分の PC やサーバーで実行すれば、デスクトップやスマートフォンのブラウザーからツールの呼び出しを追ったり、差分を確認したり、会話の続きを進めたりできます。

公式の `@earendil-works/pi-*` SDK を同梱しており、既存の pi の設定、モデル、スキル、拡張機能、MCP（Model Context Protocol）をそのまま利用できます。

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
  <tr>
    <td colspan="2" align="center"><img src="assets/readme-mobile.png" width="270" alt="モバイルの会話" /><br /><strong>モバイルのチャット</strong></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="assets/readme-mobile-workspaces.png" width="250" alt="モバイルのワークスペース" /><br /><strong>ワークスペース</strong></td>
    <td width="50%" align="center"><img src="assets/readme-mobile-import.png" width="250" alt="モバイルの会話インポート" /><br /><strong>モバイルのインポート</strong></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="assets/readme-mobile-files.png" width="250" alt="モバイルのファイルビューアー" /><br /><strong>ファイルビューアー</strong></td>
    <td width="50%" align="center"><img src="assets/readme-mobile-models.png" width="250" alt="モバイルのモデルプロバイダー選択" /><br /><strong>プロバイダー</strong></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="assets/readme-mobile-context.png" width="250" alt="モバイルのコンテキストインスペクター" /><br /><strong>モバイルのコンテキスト</strong></td>
    <td width="50%" align="center"><img src="assets/readme-mobile-prompts.png" width="250" alt="モバイルのプロンプトテンプレート" /><br /><strong>モバイルのテンプレート</strong></td>
  </tr>
</table>

## 目次

- [機能](#機能)
- [クイックスタート](#クイックスタート)
- [使い方とリモートアクセス](#使い方とリモートアクセス)
- [設定](#設定)
- [仕組み](#仕組み)
- [ドキュメント](#ドキュメント)
- [貢献](#貢献)
- [謝辞](#謝辞)
- [ライセンス](#ライセンス)

## 機能

- **チャット・Markdown・画像** — 思考過程、ツール呼び出し、Markdown、オフライン対応の **KaTeX** 数式（`$...$`、`$$...$$`、`\(...\)`、`\[...\]`、```` ```math ````）、遅延・厳格モードの **Mermaid** 図表（図/ソース切替と拡大ズーム付き）をストリーミング表示します。入力欄の **`+`** メニュー、ドラッグ＆ドロップ、貼り付けでファイルや画像をアップロードしたり、OS／内蔵ピッカーから**フォルダー参照**を添付でき、入力欄の **Git ブランチ選択**でローカル／追跡リモートブランチを切り替えられます。画像単体やスキル＋画像メッセージの送信・コピー・インライン再編集、**日別タイムラインのアウトライン**、実行中の割り込み・キュー送信とインライン編集、所要時間・トークン詳細も確認できます。
- **ワークスペースとセッション** — プロジェクトフォルダーごとに会話を整理します。作成、名前変更、分岐、ピン留め、アーカイブ、下書き復元、JSONL または HTML へのエクスポート（既定で秘匿化）に対応します。
- **会話のインポート** — Claude Code、Codex、OpenCode、Grok、ZCode、dsh、Kimi Code、WorkBuddy、Antigravity、Antigravity CLI、Qwen Code、Cursor のローカル履歴を検索して取り込みます。元のファイルはその場所のまま読み取ります。
- **ファイル・差分・変更履歴ツリー** — プロジェクトの変更履歴ツリーでターンごとの変更を確認し、`SKILL.md` の読み込みや codemode 内の呼び出しを追跡できます。シンタックスハイライト、Markdown プレビュー（ワークスペース索引からのファイル名自動解決に対応）、**ビューアーの独立ズーム**（`− / 100% / +`）、統合または左右並列の差分（ハンク単位のステージ操作）、選択行の引用、Git パネルでのプル・プッシュ・コミットを行えます。
- **モデル・スキル・拡張機能・プロンプトテンプレート** — 組み込み／カスタムプロバイダー（機能自動補完や思考レベル探索を含む）と Pi の MCP ツールを設定し、**グローバル／プロジェクト**のスコープでパッケージ、スキル、**プロンプトテンプレート**（画面内での `.md` 新規作成、複数ファイルのドロップ／貼り付け一括インポート、ワンクリックコピー・`.md` エクスポート、**ファイルビューアー内での直接編集保存**、有効/無効切替、ゴミ箱削除）を管理できます。[Pi で拡張機能をインストール](docs/resources.md)し、標準の対話 UI と JSON UI を利用できます。
- **コンテキストインスペクター** — 対話型の矩形ツリーマップ（**マップ表示**）と 400 マスのワッフルグリッド（**リスト表示**）で 5 つの意味グループ（`システム指示`、`ツール`、`ファイル`、`ツール結果`、`会話内容`）のコンテキスト内訳、プロンプトキャッシュのヒット率、残りリクエスト数の目安を確認し、項目の詳細へドリルダウンして、ヘッダーからモデルの**コンテキストウィンドウ**上限（`200K`/`1M`）をインライン編集できます。
- **モバイル・外観・表示言語** — 「設定 → リモート接続」の QR コードを読み取り、一般設定で外観（**Nord & Paper** と **Dusk & Mist** テーマ＋ライト／ダーク／システム）とフォントサイズ（UI・会話）を調整できます。簡体字中国語、繁体字中国語、英語、日本語、ロシア語に対応しています。

## クイックスタート

**Node.js ≥ 22.19.0** が必要です（`package.json` の `engines`）。Node 24 を推奨します。プロジェクトの変更履歴機能には Git が必要です。

```bash
npm install -g @rexvane/piweb
piweb
```

既定では、ローカルのループバックからの直接ブラウザーアクセスはログインなしで `http://127.0.0.1:30141` を直接開きます（`PI_WEB_REQUIRE_LOCAL_AUTH=1` または `--public-url` を指定した場合を除く）。一方、LAN とトンネル経由の接続では認証が引き続き有効です（ポート使用中は番号が自動で増えます）。設定でモデルプロバイダーを登録するか、既存の pi 設定を利用してください。公開パッケージが登録するのは `piweb` コマンドだけなので、公式の `pi` CLI と衝突しません。封入済みの本番ビルドが同梱されます。インストール時にライフサイクルスクリプトをスキップした場合、初回起動時に一度だけビルドしてから提供します。詳細は[インストールとビルド](docs/operations/install-and-build.md)を参照してください。

## 使い方とリモートアクセス

```bash
piweb                    # http://127.0.0.1:30141
piweb -p 30143 --no-open # ポートを指定し、ブラウザーを自動で開かない
piweb -H 0.0.0.0         # メインサーバーも LAN にバインドする（認証は有効のまま）
```

| オプション | 説明 |
| --- | --- |
| `-p, --port <port>` | 待ち受けポート（既定 30141、環境変数 `PORT`） |
| `-H, --hostname <host>` | バインドアドレス（既定 127.0.0.1、環境変数 `PI_WEB_HOSTNAME`） |
| `--public-url <url>` | ログインリンク用の公開アドレス。Host 許可リストにも追加されます（環境変数 `PI_WEB_PUBLIC_URL`） |
| `--dev` | 開発モード（ループバックのみ） |
| `--no-open` | ブラウザーを自動で開かない |
| `-h, --help` | 使い方を表示 |

既定ではローカルのループバック直連はログインをバイパスし（`PI_WEB_REQUIRE_LOCAL_AUTH=1`、非ループバックの `-H`、または `--public-url` 指定時を除く）、LAN・トンネル・プロキシ経由の接続はワンタイム起動トークンまたは **設定 → リモート接続** の QR ペアリング（`0.0.0.0:30142` モバイルプロキシ + Cloudflare クイックトンネル）で認証します。`piweb` を再実行すると既存インスタンスを再度開きます。

アプリ内の **更新** は macOS・Linux・Windows グローバル npm インストールで利用でき、手動アップグレード（`npm install -g @rexvane/piweb@latest`）・アンインストール・ダウングレード・`.next-releases` ロールバックは[リリースとロールバック](docs/operations/release-and-rollback.md)にまとめています。認証仕様、トークン／Cookie ルール、リバースプロキシ設定（`PI_WEB_TRUSTED_HOSTS`、`PIWEB_REMOTE_LAN=0`）は[環境変数とセキュリティガイド](docs/operations/environment.md#认证与密钥)を参照してください。

## 設定

値はプロセスの環境変数から読みます。CLI のフラグは対応する変数より優先されます。OS のパス規約を含む保守用の一覧は[環境変数リファレンス](docs/operations/environment.md)にあります。

| 変数 | 既定値 | 意味 |
| --- | --- | --- |
| `PORT` | `30141` | メインの待ち受けポート。`piweb -p` が優先され、使用中ならランチャーが `+1` して再試行します。 |
| `PI_WEB_HOSTNAME` | `127.0.0.1` | メインのバインドアドレス（`-H` と同じ）。ループバック以外でも認証は有効のままです。 |
| `PI_WEB_AUTH` | `1` | 認証スイッチ。ループバック直接アクセスは `PI_WEB_REQUIRE_LOCAL_AUTH=1` がない限りログイン不要です。`0` はループバックバインドかつ公開 URL がない場合にだけ受け付けられます。 |
| `PI_WEB_REQUIRE_LOCAL_AUTH` | 未設定 | `1` でループバック直接接続の認証バイパスを無効にし、`127.0.0.1` / `localhost` でも起動トークンまたは Cookie ログインを必須にします。 |
| `PI_WEB_PUBLIC_URL` | 未設定 | 公開 URL（`--public-url` と同じ）。ホスト名は Host 許可リストに追加されます。 |
| `PI_WEB_TRUSTED_HOSTS` | 空 | 独自のリバースプロキシやネームドトンネル用の Host 許可リスト（カンマ区切り）。 |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Pi / PiWeb が共有する agent ディレクトリ。唯一のデータルートではありません。[データとプライバシー](docs/operations/data-and-privacy.md) を参照してください。 |
| `PIWEB_REMOTE_LAN` | 有効 | `0` / `false` / `off` / `no` で、LAN プロキシと Cloudflare クイックトンネルの自動準備を無効にします。 |
| `PIWEB_REMOTE_LAN_PORT` | `30142` | 組み込み LAN / モバイルプロキシの待ち受けポート。 |
| `HTTP_PROXY` / `HTTPS_PROXY` | 未設定 | モデルリクエスト用のプロキシ。設定 → 一般 → ネットワークプロキシは既定でシステムプロキシを使用し、直接接続・自動検出されたプロキシ・カスタム指定も選べます。 |
| `PI_WEB_UPDATE_CHECK` | `1` | `0` で起動時の更新確認をスキップします。設定の「更新を確認」は引き続き使えます。 |
| `PI_OFFLINE` | 未設定 | `1` / `true` / `yes` で、更新確認など PiWeb / SDK のネットワーク動作をスキップします。 |

プロキシ、シークレット、保持期間、ビルド／リリース制限、内部変数を含む全環境変数の一覧は[環境変数リファレンス](docs/operations/environment.md)を参照してください。

## 仕組み

PiWeb は、公式の `@earendil-works/pi-*` SDK を包む Next.js 16 + React 19 の TypeScript アプリです。`piweb` コマンド（`bin/piweb.js` → `scripts/launcher.mjs`）は空きポートを選び、ワンタイムの起動トークンを生成し、Next.js サーバーを起動してローカル URL を開きます。`PI_WEB_REQUIRE_LOCAL_AUTH=1`、`--public-url`、または非ループバックバインドが指定されていない限り、ループバック直接接続はログインをバイパスします。リモート、LAN、トンネルのクライアントはトークンまたはペアリングコードを HMAC 署名付きセッション Cookie に交換し、本番（認証がオンのとき）では LAN 入口と Cloudflare クイックトンネルを準備します。

PiWeb は、別途インストールした `pi` CLI を置き換えません。両者は**同じ agent ディレクトリ**（既定は `~/.pi/agent`、または `PI_CODING_AGENT_DIR`）を共有します。このディレクトリが主な保存先ですが、唯一のデータルートではありません。セッションのインポートはホームディレクトリにある他ツールの履歴を読み、グローバルスキルは `~/.agents/skills` に置かれる場合があります。詳細は[データ、プライバシー、保持期間](docs/operations/data-and-privacy.md)を参照してください。

## ドキュメント

- [インストールとビルド](docs/operations/install-and-build.md)
- [環境変数リファレンス](docs/operations/environment.md)
- [データ、プライバシー、保持期間](docs/operations/data-and-privacy.md)
- [リリース、ダウングレード、ロールバック](docs/operations/release-and-rollback.md)
- [最新リリースノート（0.3.44）](docs/releases/0.3.44.md)
- [拡張機能の Web UI](docs/extension-web-ui.md) と[拡張機能の例](examples/piweb-extensions/README.md)
- ドキュメント案内：[docs/README.md](docs/README.md)

## 貢献

Issue とプルリクエストは [github.com/RexVane/PiWeb](https://github.com/RexVane/PiWeb) で受け付けています。開発環境、プロジェクト構成、PR 前の確認、不具合の報告方法は [CONTRIBUTING.md](CONTRIBUTING.md) を参照してください。

## 謝辞

上流プロジェクト、テーマ配色（[@webkubor](https://github.com/webkubor) による従来の Ripple / Dawn パレットを含む）、および参照元は [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md) にまとめています。依存関係のライセンスは [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md) を参照してください。

## ライセンス

[MIT](LICENSE)
