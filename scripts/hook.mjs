#!/usr/bin/env node
// Hook entry for ZCode / Claude Code / Codex. Only acts in projects that already have 项目历史/
// (it never creates one). SessionStart: incremental sync + a short recap (<= ~600 chars).
// Stop: incremental sync + render. UserPromptSubmit: sync the current session only.
//
//   node scripts/hook.mjs                       # real hook invocation (JSON on stdin)
//   node scripts/hook.mjs --event SessionStart --path /some/project   # manual/testing, no stdin
//   node scripts/hook.mjs --help
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LockBusy, historyDirFor, historyExists, isTooBroad, loadConfig, resolveProjectRoot, userHomeDir } from './lib/paths.mjs';
import { buildModel } from './lib/render.mjs';
import { NoHistoryError, syncProject } from './lib/sync.mjs';
import { errorMessage, fmtDate, parseArgs, short } from './lib/util.mjs';
import { typeLabel } from './lib/types.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'cli.mjs');

const HELP = `project-history hook — Agent 钩子入口（ZCode / Claude Code / Codex 通用）

用法：
  node scripts/hook.mjs                  事件 JSON 从 stdin 读取
  node scripts/hook.mjs --event SessionStart --path <目录> [--session-id <id>]
                                         手动触发（不读 stdin），用于测试

行为（只对已有 项目历史/ 的项目生效，从不创建历史）：
  SessionStart      增量同步 + 注入简短近况（方向 + 最近 3 条节点；可用 config injectContext=false 关闭）
  UserPromptSubmit  仅同步当前会话（快速路径），不输出任何内容
  Stop              仅同步当前会话并刷新 时间轴.html，不输出任何内容
  其他事件          忽略

项目没有 项目历史/、或另一个同步正在进行时：静默退出（exit 0）。`;

async function readStdinJson() {
  if (process.stdin.isTTY) return {};
  // The host writes one JSON object and closes stdin; a stuck writer must not hang the hook.
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve(null), 2000);
  });
  const read = new Promise((resolve) => {
    let raw = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => (raw += chunk));
    process.stdin.on('end', () => resolve(raw));
    process.stdin.on('error', () => resolve(raw));
  });
  const raw = await Promise.race([read, timeout]);
  clearTimeout(timer); // keep the process from lingering after the answer is printed
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

/** Compact recap: direction + latest 3 node titles + where the full history lives (~<= 600 chars). */
function buildContext({ dir, config }) {
  const model = buildModel(dir);
  if (!model.milestones.length) return '';
  const out = ['<project-history>'];
  out.push(`【${model.state.name}】项目历史`);
  const snap = model.state.snapshot;
  if (snap?.direction) out.push(`方向：${short(snap.direction, 70)}`);
  for (const m of model.milestones.slice(-3).reverse()) out.push(`- ${fmtDate(m.ts)} [${typeLabel(m.type)}] ${short(m.title, 48)}`);
  out.push(`完整历史：${dir}/历史.md`);
  if (config.autoDistill) {
    const pending = model.pending.length;
    if (pending) {
      out.push(`待提炼 ${pending} 轮。`);
      if (pending <= (config.autoDistillMaxTurns || 0)) {
        out.push(`先运行 node ${CLI} pending，按 SKILL.md 提炼后用 curate --batch 写入。`);
      }
    }
  }
  out.push('</project-history>');
  const text = out.join('\n');
  return text.length > 900 ? `${text.slice(0, 897)}…` : text;
}

async function main() {
  const { flags } = parseArgs(process.argv.slice(2));
  if (flags.help === true || flags.h === true) {
    console.log(HELP);
    return;
  }
  const input = await readStdinJson();
  const event = String(flags.event || input.hook_event_name || input.hookEventName || '');
  const targetPath = flags.path || input.cwd || process.cwd();
  const sessionId = flags['session-id'] || input.session_id || input.sessionId || null;
  // Only read the agent this hook belongs to; scanning every store after each turn would be wasteful.
  const agents = typeof flags.agent === 'string' ? flags.agent : undefined;

  const run = () => {
    const root = resolveProjectRoot(targetPath);
    // Hooks never create a history: no 项目历史/ → stay silent.
    if (isTooBroad(root) || !historyExists(root)) return '';
    const dir = historyDirFor(root);
    const config = loadConfig(dir);
    if (event === 'SessionStart') {
      syncProject({ targetPath, userHome: userHomeDir(), agents, create: false, onlyChanged: true, lockWaitMs: 5000, render: true });
      return config.injectContext === false ? '' : buildContext({ dir, config });
    }
    if ((event === 'UserPromptSubmit' || event === 'Stop') && sessionId) {
      syncProject({
        targetPath,
        userHome: userHomeDir(),
        agents,
        sessionId,
        create: false,
        onlyChanged: true,
        lockWaitMs: 2000,
        render: event === 'Stop',
      });
      return '';
    }
    return '';
  };

  let context = '';
  try {
    context = run();
  } catch (e) {
    // Expected and silent: no history, another sync holding the lock, no agent data.
    if (!(e instanceof NoHistoryError) && !(e instanceof LockBusy)) {
      process.stderr.write(`[project-history] ${errorMessage(e)}\n`);
    }
    context = '';
  }
  if (context) {
    process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName: event, additionalContext: context } })}\n`);
  }
  process.exitCode = 0;
}

// Top-level await keeps the process alive until stdout (a pipe for real hook runs) has flushed.
await main();
