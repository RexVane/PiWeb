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
    <td width="50%"><img src="assets/readme-desktop-git.jpg" alt="Desktop Git workbench and branch switcher popover" /><br /><strong>Git workbench &amp; branch switcher</strong></td>
    <td width="50%"><img src="assets/readme-desktop-usage.jpg" alt="Desktop Pi usage analytics and subscription quota" /><br /><strong>Pi usage &amp; subscription quota</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-project.jpg" alt="Desktop project files and growth tree" /><br /><strong>Project files &amp; growth tree</strong></td>
    <td width="50%"><img src="assets/readme-desktop-files.jpg" alt="Desktop split diff and FileViewer zoom" /><br /><strong>Side-by-side diff &amp; zoom</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-context.jpg" alt="Desktop context inspector treemap" /><br /><strong>Context inspector</strong></td>
    <td width="50%"><img src="assets/readme-desktop-dusk.jpg" alt="Desktop Dusk &amp; Mist theme with attachments and Artifacts panel" /><br /><strong>Dusk &amp; Mist theme &amp; Artifacts</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-import.jpg" alt="Desktop session import" /><br /><strong>Session import</strong></td>
    <td width="50%"><img src="assets/readme-desktop-models.jpg" alt="Desktop model provider picker" /><br /><strong>Model providers</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-skills.jpg" alt="Desktop skills workspace" /><br /><strong>Skills</strong></td>
    <td width="50%"><img src="assets/readme-desktop-prompts.jpg" alt="Desktop prompt templates workspace" /><br /><strong>Prompt templates</strong></td>
  </tr>
</table>

<p align="center">
  <img src="assets/readme-mobile-showcase.png" width="840" alt="Mobile UI screens: chat, attachments and dark theme, project files, branch switcher, context treemap, usage and quota, 400-cell grid, and Git workbench" /><br />
  <strong>Mobile UI</strong> — Chat · Attachments · Project files · Branch switcher · Context treemap · Usage &amp; quota · 400-cell grid · Git
</p>

## Contents

- [Features](#features)
- [Install &amp; update](#install--update)
- [Documentation](#documentation)
- [Contributing &amp; License](#contributing--license)

## Features

- **Chat and title menu** — Redesigned new-session start page (quick-start chips and recent sessions), streaming reasoning and tools, automatic coalescing of consecutive model switches, offline **KaTeX** and **Mermaid**, day-grouped timeline, session title dropdown (rename, pin, branch, archive, export), inline user-message edit or re-edit rewind keeping file changes, drafts, and redacted JSONL/HTML export.
- **Composer and status tray** — Attach files, folders, and images inside the composer via `+`, `@`, paste, or drop. Below the composer sit independent clickable controls for project and **Git branch switching**, **output speed**, **cache hit rate**, and **context percentage**.
- **Board, files, and right panel** — Top-right buttons open the **board**, **project files**, or **right panel**. Files browses and searches the live workspace directory tree, while Git shows working-tree changes. Dock the board or float it beside chat, and reorder Git, agent activity, terminals, status, and outputs.
- **Panel home and tools** — Open a **shared visible PTY terminal** (`node-pty` + `xterm`, shared with Pi, with `Ctrl+C` foreground interrupt, local URL detection, a streamlined single-terminal header, and configurable default shell in General settings), **Git** (staging, commit, history, GitHub PR drafts), **Artifacts** (current-session file outputs), or **session import** from the panel home or the 4-item `+` quick-add menu, with a tab overview menu and panel maximize. The file viewer adds zoomable Markdown, inline/split diffs, and hunk staging.
- **Session import** — Read-only search and import from Claude Code, Codex, OpenCode, Cursor, Antigravity, Kimi Code, WorkBuddy, Qwen Code, Grok, ZCode, and dsh.
- **Context inspector** — Click the context bar below the composer or the board ring to view usage, remaining capacity, and prompt-cache summary cards, switch between the **treemap** and **400-cell grid**, filter categories, inspect items, and adjust the context window.
- **Pi usage and subscriptions** — First-screen summary with today/30-day totals and **subscription quota** windows (reset countdowns and provider switching), four clickable metrics, trend, breakdown, heatmap, and hourly charts, CSV/JSON export, and narrow-screen mobile layout.
- **Models, skills, extensions, and mobile** — PiWeb fills missing model capabilities from endpoint metadata and the matching Pi catalog entry. You can hide and restore environment providers without changing the CLI. Other features include host font discovery with a 4×3 font and size table (UI, chat, code, and terminal fonts, sizes, and code ligatures), opt-in thinking probes, MCP tools, package/skill toggles, editable `.md` [prompt templates](docs/resources.md), inline [extension Web UI](docs/extension-web-ui.md), QR mobile pairing, five languages, and four themes including **Ink Fox**.

## Install &amp; update

Requires **Node.js ≥ 22.19.0** (Node 24 recommended; Git required for the Git workbench). Ships with a sealed build, opens `http://127.0.0.1:30141` directly for local loopback requests (no login by default), and shares `~/.pi/agent` with the `pi` CLI.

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
