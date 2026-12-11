# PiWeb — Web UI for Pi Coding Agent

<p align="center">
  <a href="https://www.npmjs.com/package/@rexvane/piweb"><img src="https://img.shields.io/npm/v/@rexvane/piweb.svg" alt="npm version" /></a>
  <a href="https://github.com/RexVane/PiWeb/actions/workflows/check.yml"><img src="https://github.com/RexVane/PiWeb/actions/workflows/check.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT License" /></a>
</p>

<p align="center">
  <strong>A self-hosted AI coding agent web UI for desktop and mobile.</strong>
</p>

<p align="center">
  <strong>English</strong> | <a href="README_zh.md">简体中文</a> | <a href="README_zh-Hant.md">繁體中文</a> | <a href="README_ja.md">日本語</a> | <a href="README_ru.md">Русский</a>
</p>

**PiWeb** is an open-source, self-hosted web interface for the [Pi Coding Agent](https://github.com/earendil-works/pi). Install it with npm, run it on your computer or server, and use a desktop or phone browser to follow tool calls, review diffs, and pick up a conversation where you left off.

It bundles the official `@earendil-works/pi-*` SDK and shares your existing pi settings, models, skills, extensions, and Model Context Protocol (MCP) configuration.

<p align="center">
  <img src="assets/readme-chat.jpg" alt="PiWeb: self-hosted Pi Coding Agent web UI with project workspaces, AI chat and tool calls" width="840" />
</p>

<p align="center">
  <strong>More screenshots (desktop and mobile)</strong> — Simplified Chinese interface with sample workspaces and data.
</p>

<table>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-project.jpg" alt="Desktop project files and growth tree" /><br /><strong>Project files &amp; growth tree</strong></td>
    <td width="50%"><img src="assets/readme-desktop-files.jpg" alt="Desktop split diff and FileViewer zoom" /><br /><strong>Side-by-side diff &amp; zoom</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-import.jpg" alt="Desktop session import" /><br /><strong>Session import</strong></td>
    <td width="50%"><img src="assets/readme-desktop-models.jpg" alt="Desktop model provider picker" /><br /><strong>Model providers</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-context.jpg" alt="Desktop context inspector treemap" /><br /><strong>Context inspector</strong></td>
    <td width="50%"><img src="assets/readme-desktop-skills.jpg" alt="Desktop skills workspace" /><br /><strong>Skills</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-prompts.jpg" alt="Desktop prompt templates workspace" /><br /><strong>Prompt templates</strong></td>
    <td width="50%"><img src="assets/readme-desktop-dusk.jpg" alt="Desktop Dusk &amp; Mist theme" /><br /><strong>Dusk &amp; Mist theme</strong></td>
  </tr>
  <tr>
    <td colspan="2" align="center"><img src="assets/readme-mobile.png" width="270" alt="Mobile conversation" /><br /><strong>Mobile chat</strong></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="assets/readme-mobile-workspaces.png" width="250" alt="Mobile workspace sidebar" /><br /><strong>Workspaces</strong></td>
    <td width="50%" align="center"><img src="assets/readme-mobile-import.png" width="250" alt="Mobile session import" /><br /><strong>Mobile import</strong></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="assets/readme-mobile-files.png" width="250" alt="Mobile file viewer" /><br /><strong>File viewer</strong></td>
    <td width="50%" align="center"><img src="assets/readme-mobile-models.png" width="250" alt="Mobile model provider picker" /><br /><strong>Providers</strong></td>
  </tr>
  <tr>
    <td width="50%" align="center"><img src="assets/readme-mobile-context.png" width="250" alt="Mobile context inspector" /><br /><strong>Mobile context inspector</strong></td>
    <td width="50%" align="center"><img src="assets/readme-mobile-prompts.png" width="250" alt="Mobile prompt templates" /><br /><strong>Mobile prompt templates</strong></td>
  </tr>
</table>

## Contents

- [Features](#features)
- [Quick start](#quick-start)
- [Usage and remote access](#usage-and-remote-access)
- [Configuration](#configuration)
- [How it works](#how-it-works)
- [Documentation](#documentation)
- [Contributing](#contributing)
- [Acknowledgements](#acknowledgements)
- [License](#license)

## Features

- **Chat, Markdown, and images** — Stream reasoning, tool calls, Markdown, offline **KaTeX** math (`$...$`, `$$...$$`, `\(...\)`, `\[...\]`, ```` ```math ````), and lazy strict **Mermaid** diagrams (with Diagram/Source toggle and zoom lightbox). Use the composer **`+`** menu, drag-and-drop, or paste to upload files/images or attach **folder references** via the native/built-in directory picker; switch local or remote-tracking branches from the inline **Git branch selector**; send, copy, and inline-edit/resend standalone image or skill+image turns; navigate via the **day-grouped outline timeline**; steer or queue messages with inline queue editing; and inspect turn duration/tokens and context usage.
- **Workspaces and sessions** — Organize sessions by project folder. Create, rename, branch/fork, pin, archive, restore drafts, and export sessions as JSONL or HTML (redacted by default).
- **Session import** — Search and import local history from Claude Code, Codex, OpenCode, Grok, ZCode, dsh, Kimi Code, WorkBuddy, Antigravity, Antigravity CLI, Qwen Code, and Cursor. PiWeb reads the original files in place.
- **Files, diffs, and growth tree** — Inspect changes by round in the project growth tree, including `SKILL.md` reads and calls inside codemode. Open source with syntax highlighting, rendered Markdown (resolving bare filenames across the workspace index), **standalone zoom controls** (`- / 100% / +`), unified or side-by-side diffs with hunk staging, line citations into chat, and Git pull/push/commit actions.
- **Models, skills, extensions, and prompt templates** — Configure built-in/custom providers (with endpoint capability discovery and thinking-level probing), use Pi's MCP tools, and manage **Global / Project** packages, skills, and **Prompt templates** (in-page `.md` creation, multi-file drag-and-drop or paste Markdown import, one-click copy and `.md` export, **inline Markdown editing inside the file viewer**, toggling, and Trash removal). [Install packages through Pi](docs/resources.md); native interactions and JSON UI use the built-in web interface.
- **Context inspector** — Explore context allocation in an interactive treemap (**Map view**) or 400-cell waffle grid (**List view**) across five semantic groups (`System prompt`, `Tools`, `Files`, `Tool results`, `Conversation`), inspect prompt cache hit rates and remaining-request estimates, drill down into item details, and edit the model **Context window** capacity (`200K`/`1M`) inline.
- **Mobile access, themes, and languages** — Scan the QR code in **Settings → Remote access**, and customize Appearance (**Nord & Paper** and **Dusk & Mist** palettes + Light/Dark/System) and Font size (UI and chat) in General settings. The UI is available in Simplified Chinese, Traditional Chinese, English, Japanese, and Russian.

## Quick start

Requires **Node.js ≥ 22.19.0** (`engines` in `package.json`); Node 24 is recommended. Git is needed for project growth-history features.

```bash
npm install -g @rexvane/piweb
piweb
```

PiWeb opens `http://127.0.0.1:30141` directly for local loopback browser requests without requiring login (unless `PI_WEB_REQUIRE_LOCAL_AUTH=1` or `--public-url` is set), while LAN and tunnel connections remain authenticated (the port auto-increments if busy). Configure a model provider in Settings, or reuse your existing pi configuration. The package registers only the `piweb` command, so it does not conflict with the official `pi` CLI. It ships a sealed production build; if install lifecycle scripts were skipped, the first start builds once before serving. Details are in [install and build](docs/operations/install-and-build.md).

## Usage and remote access

```bash
piweb                    # http://127.0.0.1:30141
piweb -p 30143 --no-open # custom port, don't open the browser
piweb -H 0.0.0.0         # also bind the main server to the LAN (authentication stays on)
```

| Option | Description |
| --- | --- |
| `-p, --port <port>` | Listen port (default 30141, env `PORT`) |
| `-H, --hostname <host>` | Bind address (default 127.0.0.1, env `PI_WEB_HOSTNAME`) |
| `--public-url <url>` | Public address for the login link; also added to the Host allowlist (env `PI_WEB_PUBLIC_URL`) |
| `--dev` | Development mode (loopback only) |
| `--no-open` | Do not auto-open the browser |
| `-h, --help` | Show usage |

Direct loopback requests skip login by default (unless `PI_WEB_REQUIRE_LOCAL_AUTH=1`, non-loopback `-H`, or `--public-url` is used), while LAN, tunnel, and proxied connections remain authenticated via one-time launch token or QR pairing (`0.0.0.0:30142` mobile proxy + Cloudflare quick tunnel in **Settings → Remote access**). Running `piweb` again reopens an existing instance.

In-app **Update** works on macOS, Linux, and Windows global npm installs; manual upgrades (`npm install -g @rexvane/piweb@latest`), uninstall, downgrades, and `.next-releases` recovery are documented in [release and rollback](docs/operations/release-and-rollback.md). Authentication details, cookie/token rules, and reverse-proxy setup (`PI_WEB_TRUSTED_HOSTS`, `PIWEB_REMOTE_LAN=0`) live in the [security &amp; environment guide](docs/operations/environment.md#认证与密钥).

## Configuration

Values come from the process environment. CLI flags override the equivalent variables. A maintained reference, including OS path conventions, is in the [environment guide](docs/operations/environment.md).

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `30141` | Main listen port. `piweb -p` takes precedence; the launcher retries with `+1` when the port is busy. |
| `PI_WEB_HOSTNAME` | `127.0.0.1` | Main bind address (same as `-H`). A non-loopback bind keeps authentication on. |
| `PI_WEB_AUTH` | `1` | Authentication switch. Direct loopback requests bypass login unless `PI_WEB_REQUIRE_LOCAL_AUTH=1`; `0` is accepted only for a loopback bind with no public URL. |
| `PI_WEB_REQUIRE_LOCAL_AUTH` | unset | `1` disables loopback direct-connection auth bypass and enforces launch-token/cookie login on `127.0.0.1` / `localhost` too. |
| `PI_WEB_PUBLIC_URL` | unset | Public URL (same as `--public-url`). Its hostname is added to the Host allowlist. |
| `PI_WEB_TRUSTED_HOSTS` | empty | Comma-separated Host allowlist for a custom reverse proxy or named tunnel. |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Shared Pi / PiWeb agent directory. It is not the only data root; see [data and privacy](docs/operations/data-and-privacy.md). |
| `PIWEB_REMOTE_LAN` | enabled | `0` / `false` / `off` / `no` disables automatic LAN proxy and Cloudflare quick tunnel preparation. |
| `PIWEB_REMOTE_LAN_PORT` | `30142` | Built-in LAN / mobile-proxy listen port. |
| `HTTP_PROXY` / `HTTPS_PROXY` | unset | Proxy for model requests. Settings → General → Network proxy defaults to the system proxy and also supports Direct, detected, or custom proxies. |
| `PI_WEB_UPDATE_CHECK` | `1` | `0` skips the startup update check. Settings → Check for updates still works. |
| `PI_OFFLINE` | unset | `1` / `true` / `yes` skips PiWeb / SDK network actions such as update checks. |

See the [full environment reference](docs/operations/environment.md) for all proxy, secret, retention, build/release, and limit variables.

## How it works

PiWeb is a Next.js 16 + React 19 TypeScript app around the official `@earendil-works/pi-*` SDK. The `piweb` command (`bin/piweb.js` → `scripts/launcher.mjs`) picks a free port, generates a one-time launch token, starts the Next.js server, and opens the local URL. Direct loopback requests bypass login unless `PI_WEB_REQUIRE_LOCAL_AUTH=1`, `--public-url`, or a non-loopback bind is set; remote, LAN, and tunnel clients redeem the token or pairing code for an HMAC-signed session cookie, and in production (when auth is on) the server prepares the LAN entry and a Cloudflare quick tunnel.

PiWeb does not replace a separately installed `pi` CLI. They **share the same agent directory** (`~/.pi/agent` by default, or `PI_CODING_AGENT_DIR`). That directory is the main store but not the only data root — session import reads other tools' history from your home directory, and global skills may live in `~/.agents/skills`. See [data, privacy and retention](docs/operations/data-and-privacy.md).

## Documentation

- [Install and build](docs/operations/install-and-build.md)
- [Environment reference](docs/operations/environment.md)
- [Data, privacy and retention](docs/operations/data-and-privacy.md)
- [Release, downgrade and rollback](docs/operations/release-and-rollback.md)
- [Latest release notes (0.3.44)](docs/releases/0.3.44.md)
- [Extension web UI](docs/extension-web-ui.md) and [extension examples](examples/piweb-extensions/README.md)
- Documentation index: [docs/README.md](docs/README.md)

## Contributing

Issues and pull requests are welcome at [github.com/RexVane/PiWeb](https://github.com/RexVane/PiWeb). See [CONTRIBUTING.md](CONTRIBUTING.md) for the development setup, project layout, checks to run before a PR, and how to report bugs.

## Acknowledgements

Credits for upstream projects, themes (including [@webkubor](https://github.com/webkubor)'s historical Ripple and Dawn palettes), and referenced work are in [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md). Dependency licenses are listed in [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## License

[MIT](LICENSE)
