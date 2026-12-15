---
name: project-history
description: 项目历史时间轴：在当前项目里创建并维护「项目历史/」（历史.md + 长轴 时间轴.html），汇总项目在各 AI Agent（OpenCode、Codex、Claude Code、ZCode、WorkBuddy）里多个会话窗口的历史对话，提炼用户原话、决策、方向调整与里程碑。当用户提到项目历史、时间轴、回顾项目、整理/更新历史、建立项目基线、新项目开始、交接、继续上次的活时使用。
---

# 项目历史（project-history）

在项目里调用本 Skill 时，会在项目根目录创建 `项目历史/`，把散落在各 AI Agent 里的对话汇总成一条时间轴：

```
<项目>/项目历史/
├── 历史.md            # 可读时间轴（changelog 风格）
├── 时间轴.html        # 一条连续竖轴的长轴页面（单文件、可离线打开）
└── .raw/              # 原始流水、关键节点、状态、配置（默认不入 Git）
```

- 首次 `sync` 会创建目录，并把 `项目历史/` 追加到 `.git/info/exclude`（本地忽略，不改 `.gitignore`）。
- **绝不修改任何 Agent 的数据**；写入只发生在 `项目历史/` 内。
- 同一项目下多个 Agent、多个聊天窗口的会话自动按项目目录归并到同一条时间轴；原始流水全部保留在 `.raw/`。
- 新项目第一次调用即建立**基线**（首条方向节点 + 当前状态快照），见「工作流 0」。
- 页面只展示**关键节点 + 你的原话**；大量低信息量对话（闲聊、确认、纯工具操作、日常问答）被过滤，不进入提炼与页面。

## 命令入口

下文用 `<SKILL>` 表示**本 SKILL.md 所在目录**（ZCode 为 `${ZCODE_SKILL_DIR}`，Claude Code 为 `${CLAUDE_SKILL_DIR}`；其他 Agent 按加载到的路径替换）。安装后稳定路径通常是 `~/.agents/skills/project-history`。

```bash
node <SKILL>/scripts/cli.mjs <命令> [--path <项目目录>]
```

要求 Node ≥ 22.13。先跑一次 `doctor` 确认检测到的 Agent。`--path` 缺省为当前目录。

## 工作流 0：新项目 → 自动建立基线

项目刚开始、`项目历史/` 尚不存在时调用本 Skill：

1. `node <SKILL>/scripts/cli.mjs sync` —— 创建 `项目历史/`（写入本地 Git 忽略）并同步当前会话。
2. `node <SKILL>/scripts/cli.mjs pending` —— 通常就是本轮请求（可能还有同窗口前几轮），记下批次号。
3. 写基线 JSON：一条 `direction` 节点 + `snapshot`。
   - 节点：`title` 写项目要做什么；`detail` 写背景、目标、范围与约束；`quote` 尽量逐字摘用户原话；`turnIds` 用本批里的轮次。即使本轮只是「帮我建个项目历史基线」这类指令，也引用该轮，但内容按同会话中用户说出的项目目标来写。
   - `snapshot`：`direction` 一句话方向；`decisions` 已明确的选择（没有就 `[]`）；`open` 尚未明确的点。
4. `node <SKILL>/scripts/cli.mjs curate --file <json> --batch <批次号>`，再 `open` 看时间轴。这条 `direction` 就是时间轴的第一条基线。
5. 项目还没产生有效对话（`pending` 为空）时，不要编节点：只用 `curate --file` 提交 `{"milestones": [], "snapshot": {...}}` 写入初始方向和待定；等第一轮有效对话出现后再补基线节点。

之后继续这个项目的工作时，每次同步走工作流 B（只提炼新增轮次）。

## 工作流 A：第一次整理一个（旧）项目

1. **同步**：`node <SKILL>/scripts/cli.mjs sync`（在当前项目目录执行）。
   首次会创建 `项目历史/`；输出给出总轮数、判为低信息量的轮数、待提炼轮数。
   多个 Agent 的会话会按项目目录自动归并到同一条时间轴。
2. **读提炼规范**：首次提炼前读 `references/distillation-guide.md`。
3. **分批提炼**（循环，直到 `pending` 返回无待提炼）：
   - `node <SKILL>/scripts/cli.mjs pending` — 默认取 **10 轮有效对话**（已过滤低信息量），给出 `批次号`。
   - 按规范写出节点 JSON 到**系统临时目录**（不要写进项目目录）。
   - `node <SKILL>/scripts/cli.mjs curate --file <json> --batch <批次号>` — 校验、写入、标记批次并重渲染。
4. **收尾**：`node <SKILL>/scripts/cli.mjs open` 打开长轴页面；用不超过五句话汇报：时间范围、最关键的几次方向变化、当前状态。

**大项目**：先告诉用户规模（待提炼轮数、每批 10 轮、共几批），让用户决定整理全部还是最近 N 轮；可用子 Agent 并行（每个子 Agent 用 `pending --from K --size 10` 取不同区间，各自 `curate --batch <自己的批次号>`）。不要用 `--all`，除非用户明确要求把低信息量轮次也提炼。
**空批次**：如果 `pending` 说没有待提炼的有效对话，直接结束并说明「全部是低信息量对话或已提炼」，不要编造节点。

## 工作流 B：日常增量更新

用户说「更新一下时间轴」「继续上次的活」，或钩子提示有新对话时：

1. `node <SKILL>/scripts/cli.mjs sync`。
2. 待提炼为 0 → 只回复「已是最新」并给出 `项目历史/时间轴.html` 路径。
3. 否则按工作流 A 第 3 步只处理 pending 返回的批次。完成后一句话说明写入了哪几条节点。

## 工作流 C：回答关于项目历史的提问

1. 先查：`node <SKILL>/scripts/cli.mjs query "<关键词>" [--type direction|decision|requirement|milestone|pitfall|open] [--from 2026-11] [--to 2026-11-30]`。
2. 需要原文：`node <SKILL>/scripts/cli.mjs show <轮次ID>`，或直接读 `项目历史/历史.md`（很短，通常几十行）。
3. 回答时标注日期与来源；引用用户原话必须逐字、用「」；找不到就直说没有记录，不要推测成事实。`status` 可看当前状态（方向 / 决策 / 待定）。

## 节点 JSON 格式

`curate --file` 接受数组，或 `{ "milestones": [...], "snapshot": {...} }`：

```json
{
  "milestones": [
    {
      "type": "direction",
      "title": "放弃浏览器插件方案，改为独立 CLI 工具",
      "detail": "原因：插件审核周期 2~3 周；影响：入口改为 `ph` 命令。",
      "quote": "插件审核太慢了，我们直接做命令行工具吧",
      "turnIds": ["t3f8a1c2b9e0"],
      "tags": ["架构"]
    }
  ],
  "snapshot": {
    "direction": "面向 GEO 服务团队的本地诊断 CLI。",
    "decisions": ["存储用 SQLite 单文件"],
    "open": ["是否支持多项目并行诊断"]
  }
}
```

- `type`：`direction`(方向调整)、`decision`(决策)、`requirement`(需求变更)、`milestone`(里程碑)、`pitfall`(踩坑结论)、`open`(待定问题)。也接受中文名。
- `title` 必填；`detail` 写原因与影响；`quote` 必须是所引用轮次里用户原话的连续片段；`turnIds` 至少一轮。
- `ts` 省略时取所引用第一轮的时间；`snapshot` 每次整体覆盖，只在能概括全局时提交。

## Token 预算（省着用）

- `sync`、`render`、`show`、`query --json`（结果少时）都是本地脚本，**不消耗模型 token**；钩子的 Stop / UserPromptSubmit 也不产生上下文。
- 只有 `pending → 提炼 → curate` 消耗 token：**默认每轮只给「用户 600+150 字 + AI 300+100 字」**，每批 10 轮，一批约 6–9k token；典型会话 1 批就够。
- SessionStart 钩子最多注入约 600 字摘要（可 `config set injectContext false` 关闭）；`autoDistill` 默认关。
- 不要把 `raw/turns.jsonl` 整份读进上下文，也不要重复读已经提炼过的对话；一次只读 `pending` 返回的那一批。需要某轮全文时用 `show <id>`。

## 标准过滤（默认生效）

`sync` 时给每轮打确定性标记，以下轮次**不进入 `pending`、页面与钩子**（原始流水仍留在 `.raw/`）：

- 闲聊/确认（继续、好、谢谢、收到、ok…）
- 空轮次（无用户文字）与纯工具操作（AI 没有文字回复）
- 重复指令（与同会话上一轮用户文字相同）
- 日常问答（用户提问且本轮没有工具调用）

需要时 `pending --all` 才包含它们；`compact --drop-low` 可从原始流水物理删除。
低信息量轮次不要提炼成节点；提炼时也不要记录日常问答、解释、工具步骤。

## 硬性规则

- **不臆造**：节点只能来自 `pending` 里的对话；`quote` 只能逐字摘取用户输入。
- **转发消息不是用户原话**：`pending` 里标了 `转发（非用户本人输入…）` 的轮次不能作为 `quote`。
- **不改生成物**：`历史.md`、`时间轴.html` 由脚本生成，不要手改；修正用 `curate` 同 id 覆盖或 `remove --id`。
- **不写项目目录以外的东西**：节点 JSON 放临时目录，用完删除；除 `项目历史/` 外不新增文件。
- **不泄露**：不要把密钥、令牌、密码写进 title/detail/quote。
- 命令都可加 `--json`；出错先看 stderr 的 `✗` 行，再考虑 `doctor`。

## 自动记录（可选增强）

用户可开启钩子（`node <SKILL>/scripts/install.mjs hooks --all --on`）：**只对已有 `项目历史/` 的项目生效**，从不创建历史。SessionStart 静默同步并注入简短近况；Stop 静默同步并刷新页面。WorkBuddy、豆包工作没有钩子机制，用对话触发即可。

## 参考文档

- `references/distillation-guide.md` —— 六类节点的判定标准、正反例、批次与快照、省 token 的读法。
- `references/agent-compatibility.md` —— 各 Agent 的数据位置、安装方式、钩子行为、排错。
