# 各 Agent 兼容说明

project-history 是**标准 Agent Skill**：一个目录（`SKILL.md` + `scripts/` + `references/`），不依赖特定客户端的专有格式。数据来自各 Agent 自己的本地存储（只读、增量、去重），生成的时间轴写在**当前项目的 `项目历史/`** 里。

## 支持矩阵

| Agent | 本地会话数据 | Skill 发现目录 | 自动增强（可选） |
|---|---|---|---|
| ZCode | `~/.zcode/cli/db/db.sqlite`（session / message / part）+ `~/.zcode/v2/tasks-index.sqlite` | `~/.agents/skills`、`~/.zcode/skills`、项目内 `.agents`/`.zcode` | `~/.zcode/cli/config.json` 的 `hooks`（SessionStart / UserPromptSubmit / Stop） |
| OpenCode | `~/.local/share/opencode/opencode.db`（2.x：session_v2 / session_message / session_part；1.x：session / message / part） | `~/.agents/skills`、`~/.claude/skills`、`~/.config/opencode/skills`、项目内 `.opencode/skills` | `~/.config/opencode/plugins/project-history.js`（V2 插件，会话空闲时同步） |
| Codex | `~/.codex/state_<N>.sqlite` + `~/.codex/thread_history_<N>.sqlite` + `~/.codex/{sessions,archived_sessions}/**/rollout-*.jsonl[.zst]`（回退） | `$HOME/.agents/skills`、仓库内 `.agents/skills` | `~/.codex/hooks.json` + `config.toml` 的 `features.hooks = true`（首次需在 `/hooks` 信任） |
| WorkBuddy | `~/.workbuddy/workbuddy.db`（sessions）+ `~/.workbuddy/projects/<编码目录>/<sessionId>.jsonl` | `~/.workbuddy/skills` | 无钩子机制（通用底座） |
| Claude Code | `~/.claude/projects/<编码目录>/<sessionId>.jsonl` | `~/.claude/skills`、`~/.agents/skills` | `~/.claude/settings.json` 的 `hooks` |
| 豆包工作 | 本机未发现原始会话存储（`~/DoubaoWork/chats/` 只有产物文件） | `~/DoubaoWork/skills` | 无（用 `import` 导入导出的对话） |

安装到这些位置：

```bash
node scripts/install.mjs skills            # 链接到所有已安装 Agent（--copy 改为复制）
node scripts/install.mjs status            # 查看状态
node scripts/install.mjs hooks --all --on  # 开启自动记录（WorkBuddy/豆包工作会自动跳过）
```

## 数据布局与 Git

```
<项目根>/项目历史/
├── 历史.md            # 可读时间轴（changelog 风格）
├── 时间轴.html        # 长轴页面（单文件、离线可用）
└── .raw/              # 隐藏：turns.jsonl、distilled.jsonl、milestones.jsonl、state.json、config.json
```

- **只在调用 Skill 时创建**（`sync` / `import`）；钩子只对已有 `项目历史/` 的项目生效，从不创建。
- 首次创建时把 `项目历史/` 追加到 `<git-dir>/info/exclude`（本地忽略，不改 `.gitignore`；worktree 用主仓的 `info/exclude`）。非 Git 目录跳过。
- 想随仓库提交时间轴：手动删掉 `info/exclude` 里 `项目历史/` 那一行，并自行决定 `.raw/` 是否一起提交（聊天原文在 `.raw/` 里，建议保持忽略）。
- 项目根沿用 `resolveProjectRoot()`：Git 主仓库根（linked worktree 合并到主仓），非 Git 目录取目录本身。

## 数据映射要点

- **项目归属**：会话的 `cwd` 归一化后匹配项目根。OpenCode 额外用其 `project.worktree` 归并 worktree 会话。同一项目在多个 Agent 的窗口会合进同一条时间轴。
- **子 Agent 会话**默认忽略：ZCode `task_type = subagent_child` / 有 `parent_id`；OpenCode 有 `parent_id`；Codex `thread_source` 为 `subagent` / `guardian_review` / `agent_created_thread` / `agent_forked_thread`；Claude Code `isSidechain` 与 `subagents/` 目录。
- **注入内容过滤**（`scripts/lib/sanitize.mjs`）：`<system-reminder>`、`<task-notification>`、`<environment_context>`、`# AGENTS.md instructions` 等整块丢弃；WorkBuddy 的 `<user_query>` 取内部文本、`@image#…` 替换为「（附图片 N 张）」；Codex 的 `# Files mentioned/pasted by the user: … ## My request:` 只保留请求（请求为空时从本地附件 `pasted-text.txt` 还原粘贴的长文本）；`<teammate-message>` 保留内容但标 `relay`，**不能作为用户原话引用**；泄漏的 `</think>` 思考标签剥掉。
- **低信息量过滤**（`scripts/lib/classify.mjs`）：闲聊/确认、空轮次、纯工具操作、重复指令、日常问答（提问且无工具调用）在 sync 时标 `low`，不进入 `pending`、页面与钩子；原始流水仍保留在 `.raw/`。`pending --all` 或 `compact --drop-low` 可查看/删除。
- **脱敏**：常见密钥格式（`sk-…`、`ghp_…`、AKIA…、JWT、`KEY=value`）写入前替换为 `[已脱敏]`；`KEY=your-api-key` 这类占位符不会误伤。尽力而为，不要依赖它。

## 钩子（可选增强）行为

- **SessionStart**：若当前项目已有 `项目历史/`，增量同步并注入 ≤ ~600 字近况（项目名、当前方向、最近 3 条节点标题、`历史.md` 路径）；`config set injectContext false` 可关闭。
- **Stop**：仅同步当前会话并刷新 `历史.md` / `时间轴.html`（无输出）。
- **UserPromptSubmit**：仅同步当前会话（无输出）。
- `autoDistill` 默认 `false`；开启后 SessionStart 才会提示「待提炼 N 轮」，N ≤ `autoDistillMaxTurns` 时附提炼指令。
- 没有 `项目历史/` 的项目：钩子静默退出，不创建任何东西。

## 已知限制与排错

| 现象 | 原因 / 处理 |
|---|---|
| `discover` 找不到某项目 | 确认对应应用已安装并跑过 `doctor`。Codex 旧会话可能被归档，脚本会去 `archived_sessions` 找。 |
| 某会话轮数为 0 | 全是子 Agent 会话、或消息只有工具调用没有文字、或会话被删除/标记为自动化运行（WorkBuddy）。 |
| `pending` 说没有待提炼但 `status` 有待提炼 | 待提炼都是被过滤的低信息量轮次；`pending --all` 可查看。 |
| Codex 的 `.jsonl.zst` 读不了 | 需要 Node ≥ 22.15（内置 zstd），或系统有 `zstd` 命令。 |
| `sync` 提示「范围过大」 | 目标目录是家目录或系统目录；请指定具体项目目录。 |
| 钩子不触发（ZCode） | 确认 `~/.zcode/cli/config.json` 里 `hooks.enabled` 为 `true`；且当前项目有 `项目历史/`。可手动运行 `node ~/.agents/skills/project-history/scripts/hook.mjs --event SessionStart --path "$PWD"` 验证。 |
| 钩子不触发（Codex） | 需要 `features.hooks = true` 并在 `/hooks` 里信任一次；`hooks.json` 与 `config.toml` 内联 `[[hooks.*]]` 不要同时存在。 |
| 钩子不触发（Claude Code） | 检查 `~/.claude/settings.json` 的 `hooks` 是否保留，按提示允许信任。 |
| OpenCode 插件没反应 | 插件按官方 V2 文档生成，本机未实测；确认 OpenCode ≥ 2.x、插件在 `~/.config/opencode/plugins/` 下、重启应用。不生效时用对话触发同步。 |
| WorkBuddy 看不到 skill | 可能不跟随软链；用 `install.mjs skills --copy` 复制一份。 |
| 时间轴里看不到某轮对话 | 低信息量轮次被过滤；`show <id>` 仍可看全文，或 `pending --all`。 |
| 两个同步同时跑 | 有 `.raw/.sync.lock` 文件锁；钩子遇到锁会静默跳过，下一次同步会补齐。 |
