# 项目历史skill（project-history）—— 项目内的时间轴

在某个项目里调用本 Skill，会在该项目根目录创建 `项目历史/`，把你在 **ZCode、OpenCode、Codex、Claude Code、WorkBuddy** 等 AI 工具里关于这个项目的历史对话，汇总成**一条长的时间轴**：你的原话、当时的判断、方向为什么改、做到哪一步了。

最常见的是同一个项目下的**多个聊天窗口**；如果你中途换过 AI 工具，旧工具里的会话也会按项目目录一起接上（只用一个工具时，就只扫描那一个）。

## 产出长什么样

```
<项目>/项目历史/
├── 历史.md            # 可读时间轴（changelog：当前状态 + 按月节点 + 原话）
├── 时间轴.html        # 一条连续竖轴的长轴页面
└── .raw/              # 原始流水、关键节点、状态、配置（默认不入 Git）
```

- **时间轴.html**：极简长轴——一条竖线贯穿全页，每条是「日期 · 类型 · 标题 · 原话」；无卡片、无统计条、无筛选器、无待提炼列表；AI 回复只在「详情与当轮对话」里展开。单文件、离线可用、支持浅色/深色。
- **历史.md**：同样的时间轴，纯文本，几 KB 到十几 KB。
- **当前状态**：最新快照（方向 / 生效决策 / 待定），显示在时间轴顶部。
- 六类关键节点：`方向调整`、`决策`、`需求变更`、`里程碑`、`踩坑结论`、`待定问题`。
- **新项目基线**：新项目第一次调用即写入首条 `方向调整` 节点（项目目标 / 范围 / 约束）+ `当前状态` 快照，之后只做增量提炼。

## 快速开始

要求：Node.js ≥ 22.13（自带 SQLite；更老需系统有 `sqlite3` 命令）。

```bash
git clone https://github.com/wanergit/project-history-skill.git
cd project-history-skill

# 安装到各 Agent 的 skills 目录（软链接；--copy 改为复制）
node scripts/install.mjs skills

# 自检
node ~/.agents/skills/project-history/scripts/cli.mjs doctor
```

然后进入你的项目目录，对 Agent 说「整理这个项目的历史时间轴」（新项目说「建立项目基线」）。仓库请放在固定位置，移动或删除后需重跑 `install.mjs skills`。

会创建 `项目历史/`（并把它写进 `.git/info/exclude` 本地忽略），同步原始对话、分批提炼、生成网页。想直接看：

```bash
node ~/.agents/skills/project-history/scripts/cli.mjs open
```

常用命令（在项目目录下，或用 `--path` 指定）：

```bash
CLI=~/.agents/skills/project-history/scripts/cli.mjs
node $CLI sync              # 同步原始对话（首次创建 项目历史/）
node $CLI status            # 概况：轮数 / 过滤数 / 节点 / 待提炼 / 当前状态
node $CLI pending           # 取一批待提炼的有效对话（默认 10 轮，含批次号）
node $CLI curate --file x.json --batch b   # 写入提炼节点
node $CLI query "部署" --type decision       # 检索节点与原始对话
node $CLI show <轮次ID>      # 看某一轮完整原文
node $CLI render / open     # 重新生成 / 打开 时间轴.html
node $CLI import --file chat.json          # 导入网页 AI 导出的对话
node $CLI config set pendingBatchSize 10   # 项目级设置
node $CLI compact --drop-low               # 从原始流水删除低信息量轮次
node $CLI discover          # 本机哪些项目留有历史（★ = 已有 项目历史/）
```

## 内容过滤（标准档，默认生效）

sync 时给每轮打标记，以下轮次**不出现在时间轴、不进 `pending`、不送给模型**（原始流水仍留在 `.raw/`，可在需要时查看）：

- 闲聊与确认（继续 / 好 / 谢谢 / 收到 / ok…）
- 空轮次（无用户文字）与纯工具操作（AI 没有文字回复）
- 重复指令（与同会话上一轮相同）
- 日常问答（提问且本轮没有工具调用）

AI 回复只作为节点背景，在「详情与当轮对话」里展开；页面不再显示「待提炼原始对话」。

## 多窗口与旧项目

- **多个聊天窗口合并**：同一项目下所有聊天窗口的对话自动按时间合并成一条时间轴（包括在子目录启动的会话、同一 Git 仓库的 linked worktree）；窗口之间互不覆盖。如果你换用过 AI 工具，旧工具里的窗口也会按项目目录一起汇入。
- **原始流水不丢**：`.raw/turns.jsonl` 追加写入，每轮有稳定 id；重复 `sync` 幂等，后补的 AI 回复会更新同一轮。源会话日后被 Agent 清理或删除，也不会删掉已同步的轮次。
- **被过滤 ≠ 被删除**：闲聊/空轮次/纯工具/日常问答只是标 `low` 隐藏，仍可用 `show <轮次ID>`、`pending --all` 查看；只有显式 `compact --drop-low` 才物理删除。
- **抓不到的**：不受支持的客户端（豆包工作可用 `import --file` 导入导出的对话）、从未落盘或已被 Agent 清理的旧会话、工具中间输出与代码 diff（只保存用户文字、AI 文字回复与工具名/次数）、单轮超过 `maxTurnChars`（默认 10 万字符）的部分。

## Token 预算

| 环节 | 消耗 |
|---|---|
| sync / render / 钩子（Stop、UserPromptSubmit） | 0 模型 token（本地脚本） |
| SessionStart 注入 | ≤ ~600 字（≈ 300–400 token），仅已有 `项目历史/` 的项目；可 `config set injectContext false` 关闭 |
| 提炼 | 只在调用 skill 或 `pending` 时发生（默认不自动）；每批 10 个已过滤轮次，每轮只给「用户 600+150 字 + AI 300+100 字」≈ 一批 6–9k token；典型会话 1 批 |
| 页面 | 只内嵌节点关联的对话（截断）；不再内嵌待提炼原文，通常 20–60 KB |

## 自动记录（可选）

```bash
node ~/.agents/skills/project-history/scripts/install.mjs hooks --all --on
node ~/.agents/skills/project-history/scripts/install.mjs status
node ~/.agents/skills/project-history/scripts/install.mjs hooks --all --off
```

钩子**只对已有 `项目历史/` 的项目生效**，从不在别的目录创建历史；修改任何配置前都会备份为 `<文件>.bak-project-history-<时间戳>`；`--off` 只删本工具添加的条目；`--dry-run` 不落盘。`autoDistill` 默认关：不会在会话开头自动花 token 提炼。

## Git 忽略

首次创建 `项目历史/` 时，会向 `<git-dir>/info/exclude` 追加 `项目历史/`（本地忽略，不改 `.gitignore`）。想让团队看到时间轴：手动删掉那一行并提交 `历史.md`（`.raw/` 里是聊天原文，建议保持忽略）。

## 支持的 Agent

| Agent | 本地数据 | 自动增强 |
|---|---|---|
| ZCode | `~/.zcode/cli/db/db.sqlite` + tasks-index | `~/.zcode/cli/config.json` 钩子 |
| OpenCode | `~/.local/share/opencode/opencode.db` | `~/.config/opencode/plugins/project-history.js` 插件 |
| Codex | `~/.codex/state_*.sqlite` + `thread_history_*.sqlite` + rollout `.jsonl[.zst]` | `~/.codex/hooks.json` + `features.hooks`（首次在 `/hooks` 信任） |
| WorkBuddy | `~/.workbuddy/workbuddy.db` + `projects/*.jsonl` | 无（对话触发） |
| Claude Code | `~/.claude/projects/*/*.jsonl` | `~/.claude/settings.json` 钩子（本机未安装，未实测） |
| 豆包工作 | 未发现会话存储 | 无（用 `import`） |

详见 `references/agent-compatibility.md`。

## 已知限制

- OpenCode 插件按官方 V2 文档生成，本机未实测；WorkBuddy 是否识别软链 Skill 未验证（可用 `--copy`）。
- 原始流水只追加不删除：过滤规则改进后，旧历史需 `compact --drop-low` 或重新同步才会变干净。
- 脱敏是尽力而为，不要依赖它。
- Skill 默认通过软链接指向克隆下来的仓库目录；移动或删除仓库后需重跑 `install.mjs skills`。

## 开发

```bash
node --test tests/run-tests.mjs          # 自动化测试（临时目录，不碰真实数据）
node scripts/cli.mjs doctor
node scripts/install.mjs hooks --agent zcode --on --dry-run
```

目录：`scripts/cli.mjs`（入口）、`scripts/hook.mjs`（钩子）、`scripts/install.mjs`（安装）、`scripts/adapters/*`（各 Agent 读取器）、`scripts/lib/*`（存储、过滤、清洗、渲染）、`references/*`。

## 许可证

[MIT](./LICENSE) © 2026 wanergit
