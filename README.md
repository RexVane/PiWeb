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

**PiWeb** is an open-source, self-hosted desktop & mobile web UI built on the official `@earendil-works/pi-*` SDK, sharing your existing `pi` settings, models, skills, extensions, and MCP setup.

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
</table>

<p align="center">
  <img src="assets/readme-mobile-showcase.png" width="840" alt="Mobile UI screens: chat, workspaces, session import, file viewer, model providers, context inspector, and prompt templates" /><br />
  <strong>Mobile UI</strong> — Chat · Workspaces · Session import · File viewer · Providers · Context inspector · Prompt templates
</p>

## Contents

- [Features](#features)
- [Install &amp; update](#install--update)
- [Documentation](#documentation)
- [Contributing &amp; License](#contributing--license)

## Features

- **Chat &amp; workspaces** — Streaming reasoning/tools, offline **KaTeX** &amp; **Mermaid**, `+` file refs, inline **Git branch switching**, day-grouped timeline, session branching/pinning/drafts, and redacted JSONL/HTML export.
- **Session import** — Read-only search &amp; import from Claude Code, Codex, OpenCode, Cursor, Antigravity, Kimi Code, WorkBuddy, Qwen Code, Grok, ZCode, and dsh.
- **Board and files** — Open the board or the project tree from the top right. Dock the board or float it alongside chat, and reorder Git, agent activity, terminals, status and outputs.
- **Tool tabs** — Open a **PTY terminal** (`node-pty` + `xterm`), Git or session import from the right panel. Select files to commit, browse history or draft a GitHub pull request. The file viewer supports per-round history, zoomable Markdown, inline and side-by-side diffs and hunk staging.
- **Pi usage** — Explore local usage by model, project or token type and export CSV or JSON. The plan card shows remaining quota and reset times for supported subscriptions.
- **Models, skills &amp; extensions** — Custom/built-in providers with thinking probing, MCP tools, package/skill toggles, editable `.md` [prompt templates](docs/resources.md), and inline [extension Web UI](docs/extension-web-ui.md).
- **Context and mobile** — Click the ring beside the speed indicator to inspect context as a treemap or a 400-cell grid and adjust the context window. QR pairing, five interface languages and four themes including **Ink Fox** are available.

## Install &amp; update

Requires **Node.js ≥ 22.19.0** (Node 24 recommended; Git required for growth history). Ships with a sealed build, opens `http://127.0.0.1:30141` directly for local loopback requests (no login by default), and shares `~/.pi/agent` with the `pi` CLI.

```bash
# Install & run
npm install -g @rexvane/piweb
piweb

# Update (CLI; or click Update in-app at bottom-left / Settings → General)
npm install -g @rexvane/piweb@latest
```

**Common CLI options** (`piweb -p 30143 --no-open`, `piweb -H 0.0.0.0`):

| Option | Description |
| --- | --- |
| `-p, --port <port>` | Listen port (`30141`, auto-increments if busy; env `PORT`) |
| `-H, --hostname <host>` | Bind host (`127.0.0.1`; env `PI_WEB_HOSTNAME`, enables auth on LAN) |
| `--public-url <url>` | Public origin for login link &amp; Host allowlist (`PI_WEB_PUBLIC_URL`) |
| `--dev` / `--no-open` / `-h` | Dev mode (loopback only) / skip browser launch / help |

For mobile access, scan the QR code in **Settings → Remote access** (`0.0.0.0:30142` proxy + Cloudflare quick tunnel). A new tunnel's DNS record can take several minutes to appear. Leave the connection open while PiWeb checks the public address. You can use the LAN address in the meantime if both devices are on the same network.

The docs below cover environment variables (`PI_CODING_AGENT_DIR`, auth, proxies) and rollback steps.

## Documentation

- [Install &amp; build](docs/operations/install-and-build.md) · [Environment reference](docs/operations/environment.md) · [Data &amp; privacy](docs/operations/data-and-privacy.md) · [Release &amp; rollback](docs/operations/release-and-rollback.md)
- [Release notes (0.4.0)](docs/releases/0.4.0.md) · [Resources &amp; templates](docs/resources.md) · [Extension Web UI](docs/extension-web-ui.md) · [Extension examples](examples/piweb-extensions/README.md) · [Docs index](docs/README.md)

## Contributing &amp; License

- **Contributing**: [CONTRIBUTING.md](CONTRIBUTING.md) · [GitHub issues &amp; PRs](https://github.com/RexVane/PiWeb)
- **Acknowledgements &amp; notices**: [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md) · [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)
- **License**: [MIT](LICENSE)
