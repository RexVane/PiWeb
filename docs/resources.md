# Pi 扩展、技能与提示词模板

PiWeb 使用 Pi 原生的包管理器与资源加载器。左侧栏提供「技能」「扩展」「提示词模板」三个入口，按「全局」（原个人目录）和「项目」作用域查看及管理原生资源。

## 安装与管理

使用 `pi install <source>` 安装 npm、Git 或本地包，然后在 PiWeb 中刷新。扩展页只管理已安装的包，支持查看、启停、更新和卸载，不提供安装、设计或开发工作区入口。本地包引用源目录；卸载不会删除源代码。

全局包配置位于 `~/.pi/agent/settings.json`，项目包配置位于工作区的 `.pi/settings.json`。技能和提示词模板继续由 Pi 发现并加载。正在运行的会话会在本轮结束后应用资源变更。

## 扩展交互

Pi 原生选择、确认、输入和编辑请求使用 PiWeb 的内置界面。现有 JSON UI 支持见[扩展网页交互](extension-web-ui.md)。

PiWeb 不再提供推荐扩展目录、独立资源网页视图、资源后台服务、iframe 消息协议或扩展开发工作区。旧包中的 `piweb` 声明不再被读取；普通 Pi 扩展仍通过 Pi 原生机制加载。

## 提示词模板管理

侧栏的 **提示词模板** 位于 **扩展** 下方。这里只管理 Pi 官方的 Markdown 提示词模板，不包含 `AGENTS.md`、系统提示词文件、技能正文或工具定义；这些有效上下文条目可在**上下文检查器**（Context Inspector）中查看，或直接在文件查看器中打开对应文件。

PiWeb 不附带预设模板。模板来自运行用户的全局配置（`~/.pi/agent/prompts/`）、受信任的项目配置（`.pi/prompts/`）或已安装的 Pi 包，更新 PiWeb 不会覆盖这些文件。

### 添加模板

全局模板放在 `<agent 目录>/prompts/`（默认 `~/.pi/agent/prompts/`），项目模板放在 `<项目>/.pi/prompts/`。项目模板需要先信任该工作区。

例如自行创建 `prompts/review.md`：

```markdown
---
description: 审阅代码改动
argument-hint: "[重点]"
---
审阅当前代码改动，重点关注 ${1:-正确性与安全性}。
```

文件名成为 `/review` 命令，`description` 和可选的 `argument-hint` 用于命令提示。参数替换由 Pi SDK 负责；PiWeb 不自行改写模板语法。默认目录只发现直接包含的 `.md` 文件；嵌套模板可以通过 `settings.json` 的 `prompts` 路径或包的 `pi.prompts` 清单声明。

也可以在 **扩展** 页安装包含模板的 npm、Git 或本地 Pi 包。安装包仍需要审查整个包的来源和内容，而不只是模板文件。

### 管理操作

- **新建与在线编辑**：点击「新建模板」可在页面内直接创建全局（`~/.pi/agent/prompts/`）及已信任项目（`.pi/prompts/`）目录下的 `.md` 模板；点击卡片上的「查看模板」打开文件查看器后，可直接在工具栏点「编辑」就地修改整份 Markdown 原文并保存（支持 `Ctrl/⌘ + S`）。保存时采用原子写入，同名文件不静默覆盖，需明确确认；Pi 包内、外部路径和软链接模板保持只读。
- **导入与导出分享**：支持批量选择或拖入多个本地 `.md` 文件导入，也支持直接粘贴 Markdown 文本导入（存在同名冲突时先提示再由用户决定是否覆盖）；所有可读模板（含包内模板）均支持一键复制完整 Markdown 或导出为标准 `.md` 文件。
- **查看**：按需读取原始 Markdown，包括 frontmatter；单文件上限 1 MiB。无法读取或解析的条目保留在列表中并显示提示。查看器保留模板来源工作区，因此切换项目后或刷新页面时不会误用当前对话的工作区读取。
- **搜索**：按名称、`/命令`、描述、路径和来源筛选。
- **作用域**：区分全局、项目和临时来源；在项目页签中选择工作区。包来源单独标记，不与作用域混为一类。
- **启停**：使用 Pi 官方的资源过滤配置。全局和项目文件写入对应 `settings.json` 的 `prompts`；包模板只修改该包的 `prompts` 过滤条件，不改 Markdown，也不影响包里的其他资源。停用条目仍在管理页中，可以重新启用。
- **删除**：只允许删除全局或项目默认模板目录中的单个文件。先预览实际路径、确认，再直接移到运行 PiWeb 的电脑的系统回收站，不另存备份或索引。文件链接只移动链接，不触碰真实目标；目录链接、包缓存和外部来源不能在这里删除。回收站不可用或移动失败时保留文件并报错，不改为永久删除。

包内模板请用单个开关停用，卸载整个包请到 **扩展** 页。外部路径的模板请在其原始来源移除，或在这里停用。

### 生效规则

开关和 Pi 终端共用配置。例如停用全局模板时使用：

```json
{
  "prompts": ["-prompts/review.md"]
}
```

重新启用使用 `+prompts/review.md`。现有路径声明、其他模板的覆盖项、glob 过滤条件和无关设置都保留。包里的 `prompts: []` 表示全部停用；从该状态启用一个模板时不会顺带启用其余模板。

保存后 PiWeb 刷新资源和会话中的斜杠命令列表；正在执行的会话沿用现有的延后重载机制，在本轮结束后应用。刷新失败时保留已保存的配置并提示重载。单独运行的 Pi 终端需执行 `/reload` 才会读取新配置。

列表只读取本地已配置资源，不为读取清单安装缺失的包，不执行扩展工厂，也不自动发送模板内容给模型。

### 对应代码

- 界面：`src/components/workspace/PromptTemplatesWorkspaceView.tsx`、`src/components/settings/PromptTemplatesSection.tsx`、`src/components/settings/PromptTemplateEditorModal.tsx`、`src/components/settings/PromptTemplateImportModal.tsx`、`src/components/FileViewer.tsx`
- 服务：`src/lib/prompt-templates-service.ts`、`src/lib/prompt-template-markdown.ts`；系统回收站适配：`src/lib/recycle-bin.ts`
- 接口：`/api/prompt-templates`
- 文件查看器只读读取接口：`POST /api/prompts`（仅供 `FileViewer.tsx` 在已发现来源边界内读取单个技能/模板文件及文档内相对链接，同样支持恢复已打开的停用模板，不提供目录浏览，也不会因此授权读取其目录中的其他文件）
