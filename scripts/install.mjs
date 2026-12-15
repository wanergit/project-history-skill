#!/usr/bin/env node
// Install / inspect the project-history skill and its optional per-agent automation.
//
//   node scripts/install.mjs                     # same as `status`
//   node scripts/install.mjs skills [--copy]     # link (or copy) the skill into every installed agent
//   node scripts/install.mjs hooks --agent zcode --on|--off   (also claude-code, codex, opencode, or --all)
//   node scripts/install.mjs uninstall           # remove links and automation
//   node scripts/install.mjs status [--json]
//
// Everything is reversible: before a config file is modified it is copied to
// "<file>.bak-project-history-<timestamp>", and only entries created by this tool are ever removed.
// `--dry-run` prints every change without touching a file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VERSION } from './lib/paths.mjs';
import { errorMessage, parseArgs } from './lib/util.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SKILL_SRC = path.resolve(SCRIPT_DIR, '..');
const HOME = path.resolve(process.env.PROJECT_HISTORY_USER_HOME || os.homedir());
const DRY = process.argv.includes('--dry-run');

const { _: positional, flags } = parseArgs(process.argv.slice(2));
const action = positional[0] || 'status';
const json = flags.json === true;

const say = (...a) => console.log(...a);
const tilde = (p) => (p.startsWith(`${os.homedir()}/`) ? `~${p.slice(os.homedir().length)}` : p);

const HELP = `project-history install — 把 Skill 装到各 Agent，并按需开启自动记录

用法：
  node scripts/install.mjs                       查看安装状态
  node scripts/install.mjs skills [--copy]       把 skill 链接到已安装的 Agent（--copy 改为复制）
  node scripts/install.mjs hooks --agent <id> --on|--off
  node scripts/install.mjs hooks --all --on      为所有已安装且支持的 Agent 开启自动记录
  node scripts/install.mjs uninstall             移除链接与自动增强（恢复配置）
  node scripts/install.mjs status [--json]

Agent id：zcode · claude-code · codex · opencode（WorkBuddy / 豆包工作 没有钩子机制，只用通用底座）

自动增强做了什么（都可撤销）：
  ZCode       ~/.zcode/cli/config.json 增加 hooks（SessionStart / UserPromptSubmit / Stop）
  Claude Code ~/.claude/settings.json  增加同样的钩子
  Codex       ~/.codex/hooks.json + config.toml 的 features.hooks = true
              （Codex 需在 /hooks 里信任一次；本工具不碰你已有的 notify 设置）
  OpenCode    ~/.config/opencode/plugins/project-history.js 插件（会话空闲时同步）

可选参数：--dry-run 只显示将修改什么；--json 机器可读输出；--force 覆盖同名但非本 skill 的目录`;

// ---------------------------------------------------------------- helpers

function readFileOr(file, fallback = null) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return fallback;
  }
}

function lstat(file) {
  try {
    return fs.lstatSync(file);
  } catch {
    return null;
  }
}

function ensureDir(dir) {
  if (!DRY) fs.mkdirSync(dir, { recursive: true });
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function writeWithBackup(file, content) {
  const before = readFileOr(file, null);
  if (before === content) return 'unchanged';
  if (DRY) return before === null ? 'create' : 'update';
  ensureDir(path.dirname(file));
  if (before !== null) fs.copyFileSync(file, `${file}.bak-project-history-${stamp()}`);
  fs.writeFileSync(file, content);
  return before === null ? 'create' : 'update';
}

function copySkill(src, dest) {
  fs.cpSync(src, dest, {
    recursive: true,
    filter: (p) => !/(^|\/)(\.git|node_modules|tests)(\/|$)/.test(p.slice(src.length)),
  });
}

/** A stable node executable for hook commands: the PATH entry survives version upgrades. */
function stableNode() {
  let real;
  try {
    real = fs.realpathSync(process.execPath);
  } catch {
    real = process.execPath;
  }
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, 'node');
    try {
      if (fs.realpathSync(candidate) === real) return candidate;
    } catch {
      // not executable / not there
    }
  }
  return process.execPath;
}

const NODE = stableNode();
const SKILL_LINK_DIR = path.join(HOME, '.agents', 'skills', 'project-history');
const HOOK = path.join(SKILL_LINK_DIR, 'scripts', 'hook.mjs');
const hookCommand = (agent) => `"${NODE}" "${HOOK}" --agent ${agent}`;
const isOurs = (command) => typeof command === 'string' && command.includes('project-history') && command.includes('hook.mjs');
const isOurPlugin = (text) => typeof text === 'string' && text.includes('id: "project-history"');

// ---------------------------------------------------------------- skill links

function skillTargets() {
  return [
    { id: 'agents', label: 'ZCode / OpenCode / Codex（~/.agents/skills）', dir: path.join(HOME, '.agents', 'skills'), always: true },
    { id: 'claude', label: 'Claude Code', dir: path.join(HOME, '.claude', 'skills'), needs: path.join(HOME, '.claude') },
    { id: 'workbuddy', label: 'WorkBuddy', dir: path.join(HOME, '.workbuddy', 'skills'), needs: path.join(HOME, '.workbuddy', 'skills') },
    { id: 'doubao', label: '豆包工作', dir: path.join(HOME, 'DoubaoWork', 'skills'), needs: path.join(HOME, 'DoubaoWork', 'skills') },
  ];
}

function isOurSkillDir(dir) {
  if (lstat(dir)?.isSymbolicLink()) {
    try {
      const target = fs.readlinkSync(dir);
      return path.resolve(path.dirname(dir), target) === SKILL_SRC || path.resolve(path.dirname(dir), target) === SKILL_LINK_DIR;
    } catch {
      return false;
    }
  }
  const skill = readFileOr(path.join(dir, 'SKILL.md'), '');
  return /^name:\s*project-history\s*$/m.test(skill);
}

function installSkillLinks({ copy }) {
  const results = [];
  for (const t of skillTargets()) {
    if (t.needs && !fs.existsSync(t.needs)) {
      results.push({ target: t, state: 'skip', note: '未安装' });
      continue;
    }
    const dest = path.join(t.dir, 'project-history');
    const st = lstat(dest);
    if (st && !isOurSkillDir(dest)) {
      if (flags.force !== true) {
        results.push({ target: t, state: 'conflict', dest, note: '已存在同名且不是本 skill 的目录（可加 --force 覆盖）' });
        continue;
      }
    }
    let state = st ? 'update' : 'create';
    if (!st && copy) state = 'create';
    if (!DRY) {
      ensureDir(t.dir);
      if (st) fs.rmSync(dest, { recursive: true, force: true });
      if (copy) copySkill(SKILL_SRC, dest);
      else fs.symlinkSync(SKILL_SRC, dest, 'dir');
    }
    results.push({ target: t, state, dest, copy });
  }
  return results;
}

/** Hooks reference ~/.agents/skills/project-history, so that link must exist first. */
function ensureAgentsLink() {
  const dest = SKILL_LINK_DIR;
  if (isOurSkillDir(dest)) return true;
  const st = lstat(dest);
  if (st && !DRY) fs.rmSync(dest, { recursive: true, force: true });
  if (!DRY) {
    ensureDir(path.dirname(dest));
    fs.symlinkSync(SKILL_SRC, dest, 'dir');
  }
  return true;
}

// ---------------------------------------------------------------- hook plans

const HOOK_EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop'];

function mergeEvent(events, event, entry, { groupKey = 'matcher' } = {}) {
  const groups = Array.isArray(events[event]) ? events[event] : (events[event] = []);
  let group = groups.find((g) => (g.hooks || []).some((h) => isOurs(h.command)));
  if (!group) {
    group = {};
    if (groupKey) group.matcher = '*';
    group.hooks = [];
    groups.push(group);
  }
  if (!group.hooks.some((h) => isOurs(h.command))) group.hooks.push(entry);
}

function stripOurs(events) {
  for (const event of Object.keys(events)) {
    events[event] = (events[event] || [])
      .map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => !isOurs(h.command)) }))
      .filter((g) => g.hooks.length);
    if (!events[event].length) delete events[event];
  }
}

function planZcode({ on }) {
  const file = path.join(HOME, '.zcode', 'cli', 'config.json');
  const before = readFileOr(file, null);
  if (before === null) return { id: 'zcode', label: 'ZCode', installed: false };
  let cfg;
  try {
    cfg = JSON.parse(before);
  } catch {
    return { id: 'zcode', label: 'ZCode', installed: true, error: 'config.json 不是合法 JSON，未修改' };
  }
  const hooks = cfg.hooks && typeof cfg.hooks === 'object' ? cfg.hooks : {};
  const events = hooks.events && typeof hooks.events === 'object' ? { ...hooks.events } : {};
  if (on) {
    const others = Object.values(events).flat().some((g) => (g.hooks || []).some((h) => !isOurs(h.command)));
    if (hooks.enabled === false && others) {
      return { id: 'zcode', label: 'ZCode', installed: true, error: '你的 hooks.enabled 为 false 且已有其他钩子；开启会同时启用它们，故未自动修改' };
    }
    hooks.enabled = true;
    for (const ev of HOOK_EVENTS) mergeEvent(events, ev, { type: 'command', command: hookCommand('zcode'), timeout: ev === 'SessionStart' ? 20 : 10 });
    hooks.events = events;
    cfg.hooks = hooks;
  } else {
    stripOurs(events);
    if (Object.keys(events).length) hooks.events = events;
    else delete hooks.events;
    if (!Object.keys(hooks).length || (Object.keys(hooks).length === 1 && 'enabled' in hooks)) delete cfg.hooks;
  }
  return { id: 'zcode', label: 'ZCode', installed: true, files: [{ file, after: `${JSON.stringify(cfg, null, 2)}\n` }] };
}

function planClaude({ on }) {
  const file = path.join(HOME, '.claude', 'settings.json');
  const before = readFileOr(file, null);
  if (before === null) return { id: 'claude-code', label: 'Claude Code', installed: false };
  let cfg;
  try {
    cfg = JSON.parse(before);
  } catch {
    return { id: 'claude-code', label: 'Claude Code', installed: true, error: 'settings.json 不是合法 JSON，未修改' };
  }
  const hooks = cfg.hooks && typeof cfg.hooks === 'object' ? { ...cfg.hooks } : {};
  if (on) {
    for (const ev of HOOK_EVENTS) mergeEvent(hooks, ev, { type: 'command', command: hookCommand('claude-code'), timeout: ev === 'SessionStart' ? 20 : 10 });
  } else {
    stripOurs(hooks);
    if (!Object.keys(hooks).length) delete cfg.hooks;
  }
  if (Object.keys(hooks).length || on) cfg.hooks = hooks;
  return { id: 'claude-code', label: 'Claude Code', installed: true, files: [{ file, after: `${JSON.stringify(cfg, null, 2)}\n` }] };
}

/** Insert or update `hooks = true` inside the [features] table without touching the rest of the TOML. */
function setTomlFeature(text, value) {
  const lines = text.split('\n');
  let start = -1;
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*\[[^\]]+\]/.test(lines[i])) continue;
    if (start !== -1) {
      end = i;
      break;
    }
    if (/^\s*\[features\]\s*(#.*)?$/.test(lines[i])) start = i;
  }
  if (start === -1) {
    lines.push('', '[features]', `hooks = ${value}`);
    return lines.join('\n');
  }
  for (let i = start + 1; i < end; i++) {
    const m = /^\s*hooks\s*=\s*(true|false)\s*(#.*)?$/.exec(lines[i]);
    if (m) {
      if (m[1] === String(value)) return text;
      lines[i] = `hooks = ${value}`;
      return lines.join('\n');
    }
  }
  lines.splice(start + 1, 0, `hooks = ${value}`);
  return lines.join('\n');
}

function planCodex({ on }) {
  const dir = path.join(HOME, '.codex');
  const tomlFile = path.join(dir, 'config.toml');
  if (!fs.existsSync(tomlFile)) return { id: 'codex', label: 'Codex', installed: false };
  const hooksFile = path.join(dir, 'hooks.json');
  const before = readFileOr(hooksFile, null);
  let doc = { hooks: {} };
  if (before !== null) {
    try {
      doc = JSON.parse(before);
    } catch {
      return { id: 'codex', label: 'Codex', installed: true, error: 'hooks.json 不是合法 JSON，未修改' };
    }
  }
  doc.hooks = doc.hooks && typeof doc.hooks === 'object' ? doc.hooks : {};
  if (on) {
    doc.description = 'project-history（跨 Agent 项目历史时间轴）';
    for (const ev of HOOK_EVENTS) {
      const entry = { type: 'command', command: hookCommand('codex'), timeout: ev === 'SessionStart' ? 20 : 10 };
      if (ev !== 'SessionStart') entry.async = true; // capture only: never delay the turn
      mergeEvent(doc.hooks, ev, entry);
    }
  } else {
    stripOurs(doc.hooks);
  }
  const files = [];
  if (on || Object.keys(doc.hooks).length) files.push({ file: hooksFile, after: `${JSON.stringify(doc, null, 2)}\n` });
  else if (before !== null) files.push({ file: hooksFile, remove: true });

  const tomlBefore = readFileOr(tomlFile, '');
  if (on) {
    const tomlAfter = setTomlFeature(tomlBefore, true);
    if (tomlAfter !== tomlBefore) files.push({ file: tomlFile, after: tomlAfter });
    if (/^\s*\[\[hooks\./m.test(tomlBefore)) {
      return { id: 'codex', label: 'Codex', installed: true, files, warning: 'config.toml 里还有内联的 [[hooks.*]]；Codex 会同时加载 hooks.json 并给出警告，建议合并到一处' };
    }
  }
  return { id: 'codex', label: 'Codex', installed: true, files };
}

function opencodePluginSource() {
  return `// project-history OpenCode plugin —— 由 install.mjs 生成，可随时删除（install.mjs hooks --agent opencode --off）。
// 作用：每次会话空闲时，把刚结束的对话同步进当前项目的 项目历史/（.raw/ 原始层）。
// 全部在本机完成：插件只是起一个后台进程调用 hook.mjs，不改动会话内容。
import { Plugin } from "@opencode/plugin";
import { spawn } from "node:child_process";

const NODE = ${JSON.stringify(NODE)};
const HOOK = ${JSON.stringify(HOOK)};
const recent = new Map(); // sessionID -> 最近一次触发时间

export default Plugin.define({
  id: "project-history",
  async setup(ctx) {
    const controller = new AbortController();
    (async () => {
      try {
        for await (const event of ctx.event.subscribe({ types: ["session.idle"], signal: controller.signal })) {
          // 不同版本的事件形状略有差异，这里把可能的位置都试一遍。
          const sessionID = event?.sessionID ?? event?.session_id ?? event?.data?.sessionID ?? event?.properties?.sessionID;
          if (!sessionID) continue;
          const last = recent.get(sessionID) || 0;
          if (Date.now() - last < 60_000) continue; // 同一会话一分钟内只同步一次
          recent.set(sessionID, Date.now());
          let directory = "";
          try {
            const info = await ctx.session.get({ sessionID });
            directory = info?.directory || info?.path?.root || info?.project?.worktree || "";
          } catch {
            directory = "";
          }
          if (!directory) continue;
          try {
            const child = spawn(NODE, [HOOK, "--agent", "opencode", "--event", "Stop", "--session-id", String(sessionID), "--path", directory], {
              detached: true,
              stdio: "ignore",
            });
            child.on("error", () => {});
            child.unref();
          } catch {
            // 同步失败不影响会话
          }
        }
      } catch {
        // 取消订阅（退出）是正常情况
      }
    })();
    return () => controller.abort();
  },
});
`;
}

function planOpencode({ on }) {
  const dir = path.join(HOME, '.config', 'opencode');
  if (!fs.existsSync(dir)) return { id: 'opencode', label: 'OpenCode', installed: false };
  const file = path.join(dir, 'plugins', 'project-history.js');
  const before = readFileOr(file, null);
  if (!on) {
    if (before === null || !isOurPlugin(before)) return { id: 'opencode', label: 'OpenCode', installed: true, files: [] };
    return { id: 'opencode', label: 'OpenCode', installed: true, files: [{ file, remove: true }] };
  }
  return { id: 'opencode', label: 'OpenCode', installed: true, files: [{ file, after: opencodePluginSource() }], note: '插件接口按官方 V2 文档生成；本机未实测（开启后请重启 OpenCode 验证一次）' };
}

const PLANNERS = { zcode: planZcode, 'claude-code': planClaude, claude: planClaude, codex: planCodex, opencode: planOpencode };

function selectedAgents() {
  const want = [];
  if (flags.all === true) want.push('zcode', 'claude-code', 'codex', 'opencode');
  const one = typeof flags.agent === 'string' ? flags.agent : null;
  if (one) want.push(one);
  return want;
}

function applyPlan(plan) {
  const applied = [];
  for (const f of plan.files || []) {
    if (f.remove) {
      if (lstat(f.file)) {
        if (!DRY) {
          fs.copyFileSync(f.file, `${f.file}.bak-project-history-${stamp()}`);
          fs.rmSync(f.file, { force: true });
        }
        applied.push({ file: f.file, action: 'removed' });
      }
      continue;
    }
    const action = writeWithBackup(f.file, f.after);
    applied.push({ file: f.file, action });
  }
  return applied;
}

// ---------------------------------------------------------------- status

function detectHooks(id) {
  try {
    if (id === 'zcode') {
      const cfg = JSON.parse(readFileOr(path.join(HOME, '.zcode', 'cli', 'config.json'), '{}'));
      const events = cfg?.hooks?.events || {};
      return { installed: !!cfg?.hooks?.enabled, events: Object.keys(events).filter((ev) => (events[ev] || []).some((g) => (g.hooks || []).some((h) => isOurs(h.command)))) };
    }
    if (id === 'claude-code') {
      const cfg = JSON.parse(readFileOr(path.join(HOME, '.claude', 'settings.json'), '{}'));
      const events = cfg?.hooks || {};
      return { installed: true, events: Object.keys(events).filter((ev) => (events[ev] || []).some((g) => (g.hooks || []).some((h) => isOurs(h.command)))) };
    }
    if (id === 'codex') {
      const cfg = JSON.parse(readFileOr(path.join(HOME, '.codex', 'hooks.json'), '{}'));
      const events = cfg?.hooks || {};
      const toml = readFileOr(path.join(HOME, '.codex', 'config.toml'), '');
      return { installed: /^\s*hooks\s*=\s*true/m.test(toml), events: Object.keys(events).filter((ev) => (events[ev] || []).some((g) => (g.hooks || []).some((h) => isOurs(h.command)))) };
    }
    if (id === 'opencode') {
      return { installed: isOurPlugin(readFileOr(path.join(HOME, '.config', 'opencode', 'plugins', 'project-history.js'), '')), events: [] };
    }
  } catch {
    // unreadable config counts as not installed
  }
  return { installed: false, events: [] };
}

function statusReport() {
  const links = skillTargets().map((t) => {
    const dest = path.join(t.dir, 'project-history');
    const st = lstat(dest);
    let state = 'missing';
    if (st && isOurSkillDir(dest)) state = st.isSymbolicLink() ? 'linked' : 'copied';
    else if (st) state = 'conflict';
    else if (t.needs && !fs.existsSync(t.needs)) state = 'na';
    return { id: t.id, label: t.label, dir: dest, state };
  });
  const agents = ['zcode', 'claude-code', 'codex', 'opencode'].map((id) => {
    const planMeta = { zcode: ['.zcode', 'ZCode'], 'claude-code': ['.claude', 'Claude Code'], codex: ['.codex', 'Codex'], opencode: ['.config/opencode', 'OpenCode'] }[id];
    const installed = fs.existsSync(path.join(HOME, planMeta[0]));
    const hooks = detectHooks(id);
    return { id, label: planMeta[1], installed, hooks: hooks.installed, events: hooks.events };
  });
  return {
    node: process.version,
    nodePath: NODE,
    skillSrc: SKILL_SRC,
    skillLink: SKILL_LINK_DIR,
    links,
    agents,
    home: HOME,
  };
}

function printStatus() {
  const s = statusReport();
  if (json) {
    console.log(JSON.stringify(s, null, 2));
    return 0;
  }
  say(`project-history v${VERSION}`);
  say(`  Skill 源：${tilde(s.skillSrc)}`);
  say(`  Node：${s.node}（钩子命令使用 ${tilde(s.nodePath)}）`);
  say('');
  say('Skill 安装：');
  const mark = (st) => ({ linked: '✓', copied: '✓', conflict: '!', missing: '–', na: '·' }[st] || '?');
  for (const l of s.links) say(`  ${mark(l.state)} ${l.label}${l.state === 'na' ? '（未安装）' : ''}${l.state === 'conflict' ? '（同名冲突）' : ''}  ${l.state === 'linked' || l.state === 'copied' ? tilde(l.dir) : ''}`);
  say('');
  say('自动记录（钩子）：');
  for (const a of s.agents) {
    if (!a.installed) {
      say(`  · ${a.label}：未安装`);
      continue;
    }
    if (a.id === 'opencode' && a.hooks) say('  ✓ OpenCode：已开启（会话空闲时同步）');
    else if (a.hooks && a.events.length) say(`  ✓ ${a.label}：已开启（${a.events.join(' / ')}）`);
    else say(`  ○ ${a.label}：未开启    开启：node scripts/install.mjs hooks --agent ${a.id} --on`);
  }
  say('  · WorkBuddy / 豆包工作：没有钩子机制，使用通用底座（在对话里触发同步/回顾即可）');
  say('');
  say('测试：在某个项目目录里对 Agent 说「整理这个项目的历史时间轴」。');
  return 0;
}

// ---------------------------------------------------------------- commands

async function main() {
  if (flags.help === true || flags.h === true) {
    say(HELP);
    return 0;
  }
  if (action === 'status' || action === 'doctor') return printStatus();

  if (action === 'skills' || action === 'install') {
    const results = installSkillLinks({ copy: flags.copy === true });
    if (json) {
      console.log(JSON.stringify(results.map((r) => ({ id: r.target.id, dest: r.dest, state: r.state, note: r.note })), null, 2));
      return results.some((r) => r.state === 'conflict') ? 2 : 0;
    }
    say(DRY ? '（dry-run，不会写入任何文件）' : '');
    for (const r of results) {
      const mark = { create: '✓', update: '✓', skip: '·', conflict: '!' }[r.state] || '?';
      say(`${mark} ${r.target.label}${r.state === 'skip' ? `（${r.note}）` : ''}  ${r.dest ? tilde(r.dest) : ''}${r.copy ? '（复制模式）' : ''}`);
    }
    if (results.some((r) => r.state === 'conflict')) {
      say('\n有同名冲突未处理：确认后可加 --force 覆盖。');
      return 2;
    }
    say('\n下一步：在项目目录里对 Agent 说「整理这个项目的历史时间轴」；想要全自动记录请再开启钩子（status 里列出了命令）。');
    return 0;
  }

  if (action === 'hooks') {
    const on = flags.on === true;
    const off = flags.off === true;
    if (on === off) throw new Error('请指定 --on 或 --off');
    const ids = selectedAgents();
    if (!ids.length) throw new Error('请用 --agent <id> 指定 Agent，或 --all');
    if (on) ensureAgentsLink();
    const plans = ids.map((id) => {
      const planner = PLANNERS[id];
      if (!planner) throw new Error(`未知的 Agent：${id}（可选：${Object.keys(PLANNERS).join(', ')}）`);
      return planner({ on });
    });
    if (json) {
      const out = plans.map((p) => ({ id: p.id, label: p.label, installed: p.installed, error: p.error || null, warning: p.warning || null, files: (p.files || []).map((f) => ({ file: f.file, remove: !!f.remove, changed: f.remove || f.after !== readFileOr(f.file, null) })) }));
      for (const p of plans) if (!p.error) applyPlan(p);
      console.log(JSON.stringify(out, null, 2));
      return out.some((p) => p.error) ? 2 : 0;
    }
    say(DRY ? '（dry-run，不会写入任何文件）' : '');
    let issues = 0;
    for (const p of plans) {
      if (!p.installed) {
        say(`· ${p.label}：未安装，跳过`);
        continue;
      }
      if (p.error) {
        issues++;
        say(`! ${p.label}：${p.error}`);
        continue;
      }
      const applied = applyPlan(p);
      const changed = applied.filter((a) => a.action !== 'unchanged');
      const summary = changed.length ? changed.map((a) => `${a.action === 'removed' ? '移除' : a.action === 'create' ? '新建' : '更新'} ${tilde(a.file)}`).join('；') : '已是最新，无需修改';
      say(`✓ ${p.label}：${summary}`);
      if (p.warning) say(`  ⚠ ${p.warning}`);
      if (p.note) say(`  · ${p.note}`);
    }
    if (!issues) {
      say('');
      say(
        DRY
          ? '以上为 dry-run：没有修改任何文件。去掉 --dry-run 后按上面的内容写入（会先备份）。'
          : on
            ? '自动记录已开启。重启对应 Agent 后生效；Codex 首次需在 /hooks 里信任一次。'
            : '自动记录已关闭（钩子与插件已移除，你的其他配置未改动；Codex 的 features.hooks 开关保留，无钩子时不起作用）。',
      );
    }
    return issues ? 2 : 0;
  }

  if (action === 'uninstall') {
    for (const id of ['zcode', 'claude-code', 'codex', 'opencode']) {
      const planner = PLANNERS[id];
      const plan = planner({ on: false });
      if (plan.error) say(`! ${plan.label}：${plan.error}`);
      else applyPlan(plan);
    }
    const results = skillTargets().map((t) => {
      const dest = path.join(t.dir, 'project-history');
      const st = lstat(dest);
      if (st && isOurSkillDir(dest)) {
        if (!DRY) fs.rmSync(dest, { recursive: true, force: true });
        return { label: t.label, dest, removed: true };
      }
      return { label: t.label, dest, removed: false };
    });
    if (json) {
      console.log(JSON.stringify(results, null, 2));
      return 0;
    }
    say(DRY ? '（dry-run，不会写入任何文件）' : '');
    for (const r of results) say(`${r.removed ? '✓ 已移除' : '· 未安装'}  ${r.label}`);
    say('\n已恢复到安装前状态。各项目的 项目历史/ 目录仍保留（如不需要可手动删除）。');
    return 0;
  }

  throw new Error(`未知命令「${action}」。运行 node scripts/install.mjs --help 查看用法。`);
}

main().then(
  (code) => {
    process.exitCode = code ?? 0;
  },
  (e) => {
    console.error(`✗ ${errorMessage(e)}`);
    process.exitCode = 1;
  },
);
