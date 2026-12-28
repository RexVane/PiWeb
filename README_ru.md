# PiWeb — веб-интерфейс для Pi Coding Agent

<p align="center">
  <a href="https://www.npmjs.com/package/@rexvane/piweb"><img src="https://img.shields.io/npm/v/@rexvane/piweb.svg" alt="версия npm" /></a>
  <a href="https://github.com/RexVane/PiWeb/actions/workflows/check.yml"><img src="https://github.com/RexVane/PiWeb/actions/workflows/check.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="лицензия MIT" /></a>
</p>

<p align="center">
  <strong>Веб-интерфейс для AI-агента программирования на вашем компьютере или сервере, доступный с ПК и телефона.</strong>
</p>

<p align="center">
  <a href="README.md">English</a> | <a href="README_zh.md">简体中文</a> | <a href="README_zh-Hant.md">繁體中文</a> | <a href="README_ja.md">日本語</a> | <strong>Русский</strong>
</p>

**PiWeb** — открытый автономный веб-интерфейс для ПК и мобильных устройств на базе официального SDK `@earendil-works/pi-*`, использующий ваши настройки `pi`, модели, навыки, расширения и MCP.

<p align="center">
  <img src="assets/readme-chat.jpg" alt="PiWeb: веб-интерфейс Pi Coding Agent с рабочими пространствами, AI-чатом и вызовами инструментов" width="840" />
</p>

<p align="center">
  <strong>Другие скриншоты (компьютер и телефон)</strong> — показан интерфейс на упрощённом китайском языке и демонстрационные данные.
</p>

<table>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-project.jpg" alt="Файлы проекта и дерево изменений на компьютере" /><br /><strong>Файлы проекта и история</strong></td>
    <td width="50%"><img src="assets/readme-desktop-files.jpg" alt="Параллельное сравнение и масштаб на компьютере" /><br /><strong>Параллельный diff и масштаб</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-import.jpg" alt="Импорт разговоров на компьютере" /><br /><strong>Импорт разговоров</strong></td>
    <td width="50%"><img src="assets/readme-desktop-models.jpg" alt="Выбор провайдера модели на компьютере" /><br /><strong>Провайдеры моделей</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-context.jpg" alt="Инспектор контекста на компьютере" /><br /><strong>Инспектор контекста</strong></td>
    <td width="50%"><img src="assets/readme-desktop-skills.jpg" alt="Навыки на компьютере" /><br /><strong>Навыки</strong></td>
  </tr>
  <tr>
    <td width="50%"><img src="assets/readme-desktop-prompts.jpg" alt="Шаблоны запросов на компьютере" /><br /><strong>Шаблоны запросов</strong></td>
    <td width="50%"><img src="assets/readme-desktop-dusk.jpg" alt="Тема Dusk &amp; Mist на компьютере" /><br /><strong>Тема Dusk &amp; Mist</strong></td>
  </tr>
</table>

<p align="center">
  <img src="assets/readme-mobile-showcase.png" width="840" alt="Мобильный интерфейс: чат, пространства, импорт, просмотр файлов, провайдеры, контекст и шаблоны" /><br />
  <strong>Мобильный интерфейс</strong> — Чат · Пространства · Импорт · Просмотр файлов · Провайдеры · Контекст · Шаблоны
</p>

## Содержание

- [Возможности](#возможности)
- [Установка и обновление](#установка-и-обновление)
- [Документация](#документация)
- [Участие и лицензия](#участие-и-лицензия)

## Возможности

- **Чат и пространства** — потоковые рассуждения и вызовы инструментов, локальные **KaTeX** и **Mermaid**, ссылки `+`, переключатель **веток Git**, временная шкала по дням, ветвление/закрепление/черновики и экспорт JSONL/HTML (с редактированием секретов).
- **Импорт сеансов** — поиск и чтение истории Claude Code, Codex, OpenCode, Cursor, Antigravity, Kimi Code, WorkBuddy, Qwen Code, Grok, ZCode и dsh на месте.
- **Доска и файлы** — Кнопки справа вверху открывают доску и дерево файлов проекта. Доску можно закрепить или оставить поверх чата. Разделы Git, агента, терминалов, статусов и результатов можно менять местами.
- **Вкладки инструментов** — Правая панель открывает **PTY-терминал** (`node-pty` + `xterm`), Git и импорт сеансов. Выбирайте файлы для коммита, просматривайте историю и готовьте запросы на слияние в GitHub. Просмотрщик поддерживает историю по ходам, масштабирование Markdown, строчное и параллельное сравнение и индексацию отдельных фрагментов.
- **Использование Pi** — Статистику локальных сеансов можно разбить по моделям, проектам или типам токенов и экспортировать в CSV или JSON. Для поддерживаемых подписок видны остаток квоты и время сброса каждого лимита.
- **Модели, навыки и расширения** — Настройка провайдеров с проверкой мышления, инструменты MCP, управление пакетами и [шаблонами `.md`](docs/resources.md) в просмотрщике, неблокирующий встроенный [веб-интерфейс расширений](docs/extension-web-ui.md).
- **Контекст и мобильный доступ** — Нажмите кольцо рядом с индикатором скорости, чтобы увидеть заполнение контекста на древовидной карте или сетке из 400 ячеек и изменить размер окна. Доступны подключение по QR-коду, пять языков интерфейса и четыре темы, включая **«Чернильную лису»**.

## Установка и обновление

Требуется **Node.js ≥ 22.19.0** (рекомендуется Node 24; для истории изменений нужен Git). Поставляется с готовой сборкой, открывает `http://127.0.0.1:30141` без входа на локальном loopback и использует общий каталог `~/.pi/agent` с `pi` CLI.

```bash
# Установка и запуск
npm install -g @rexvane/piweb
piweb

# Обновление (CLI или кнопка обновления в левом нижнем углу / Настройки → Общие)
npm install -g @rexvane/piweb@latest
```

**Основные параметры CLI** (`piweb -p 30143 --no-open`, `piweb -H 0.0.0.0`):

| Параметр | Описание |
| --- | --- |
| `-p, --port <port>` | Порт прослушивания (`30141`, автоинкремент при занятости; `PORT`) |
| `-H, --hostname <host>` | Адрес привязки (`127.0.0.1`; `PI_WEB_HOSTNAME`, включает вход на LAN) |
| `--public-url <url>` | Публичный URL (`PI_WEB_PUBLIC_URL`, добавляется в список Host) |
| `--dev` / `--no-open` / `-h` | Режим разработки (loopback) / без браузера / справка |

Для подключения телефона отсканируйте QR-код в разделе **Настройки → Удалённое подключение** (прокси `0.0.0.0:30142` + туннель Cloudflare). DNS-запись нового туннеля может появиться через несколько минут. Оставьте соединение открытым, пока PiWeb проверяет публичный адрес. Если телефон и компьютер подключены к одной сети, пока можно использовать локальный адрес.

Все переменные среды (`PI_CODING_AGENT_DIR`, аутентификация, прокси) и откат версий описаны в документации ниже.

## Документация

- [Установка и сборка](docs/operations/install-and-build.md) · [Переменные среды](docs/operations/environment.md) · [Данные и конфиденциальность](docs/operations/data-and-privacy.md) · [Выпуск и откат](docs/operations/release-and-rollback.md)
- [Заметки о выпуске (0.4.0)](docs/releases/0.4.0.md) · [Ресурсы и шаблоны](docs/resources.md) · [Веб-интерфейс расширений](docs/extension-web-ui.md) · [Примеры расширений](examples/piweb-extensions/README.md) · [Все документы](docs/README.md)

## Участие и лицензия

- **Участие**: [CONTRIBUTING.md](CONTRIBUTING.md) · [GitHub Issues / PR](https://github.com/RexVane/PiWeb)
- **Благодарности и лицензии**: [ACKNOWLEDGEMENTS.md](ACKNOWLEDGEMENTS.md) · [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md)
- **Лицензия**: [MIT](LICENSE)
