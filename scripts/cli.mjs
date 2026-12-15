#!/usr/bin/env node
// project-history command line. The history of a project lives inside it: <project>/项目历史/.
//   node scripts/cli.mjs <command> [options]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ADAPTERS, agentLabel } from './adapters/index.mjs';
import { applyCurate, pendingBatch, pendingList, removeMilestone, searchProject } from './lib/curate.mjs';
import { importConversation } from './lib/importer.mjs';
import {
  RAW_DIRNAME,
  VERSION,
  historyDirFor,
  historyExists,
  isTooBroad,
  loadConfig,
  loadProjectState,
  resolveProjectRoot,
  saveConfig,
  saveProjectState,
  userHomeDir,
} from './lib/paths.mjs';
import { buildModel, renderAll } from './lib/render.mjs';
import { discoverProjects, syncProject } from './lib/sync.mjs';
import { compactStore, loadDistilledIds, loadMilestones, loadTurns } from './lib/store.mjs';
import { sqliteBackend } from './lib/sqlite.mjs';
import { MILESTONE_TYPES, typeLabel } from './lib/types.mjs';
import { errorMessage, excerpt, flagInt, fmtDateTime, fmtRange, fmtRelative, parseArgs, short } from './lib/util.mjs';
import { canZstd } from './lib/zstd.mjs';

const HELP = `project-history v${VERSION} — 项目内的时间轴（存在 <项目>/项目历史/）

用法：node scripts/cli.mjs <命令> [选项]

  discover                扫描本机各 Agent，列出留有历史会话的项目（★ = 已有 项目历史/）
  sync      [--path 目录] [--agents a,b] [--include-git]
                          在项目内同步原始对话（首次会创建 项目历史/ 并加入 .git/info/exclude）
  status    [--path 目录] 项目历史概况
  pending   [--path 目录] [--from K] [--size N] [--all]
                          取出一批尚未提炼的有效对话（默认 10 轮；--all 含低信息量轮次）
  curate    --file 节点.json [--path 目录] [--batch 批次号]
                          校验并写入关键节点，把该批次标记为已提炼
  remove    --id 节点ID [--path 目录]
                          删除一条关键节点
  query     关键词 [--path 目录] [--type 类型] [--from 日期] [--to 日期] [--limit N]
                          检索关键节点与原始对话
  show      轮次ID [--path 目录]
                          查看某一轮对话的完整原文
  render    [--path 目录] 重新生成 项目历史/历史.md 与 项目历史/时间轴.html
  open      [--path 目录] 在浏览器中打开时间轴
  import    --file 对话文件 [--path 目录] [--format auto|json|jsonl|markdown|text] [--title 标题]
                          导入外部对话（网页 AI 导出、笔记等），同样写入 项目历史/
  rename    名称 [--path 目录]
                          修改项目显示名
  config    [show|get <项>|set <项> <值>]
                          查看/修改项目级设置（pendingBatchSize、autoDistill、injectContext 等）
  compact   [--drop-low] [--path 目录]
                          压缩日志；--drop-low 同时物理删除低信息量轮次
  doctor                   环境自检：Node 版本、检测到的 Agent

通用选项：--json 机器可读输出 · --path 指定项目目录（默认当前目录）
节点类型：${MILESTONE_TYPES.map(([id, label]) => `${id}=${label}`).join('，')}
钩子与安装：node scripts/hook.mjs、node scripts/install.mjs（各自带 --help）`;

const { _: positional, flags } = parseArgs(process.argv.slice(2));
const command = positional[0];
const json = !!flags.json;
const quiet = flags.quiet === true || flags.q === true;
const targetPath = typeof flags.path === 'string' ? flags.path : process.cwd();
const HOME = os.homedir();
const userHome = userHomeDir();

const say = (...a) => console.log(...a);
const tilde = (p) => (typeof p === 'string' && p.startsWith(`${HOME}/`) ? `~${p.slice(HOME.length)}` : p);
const printJson = (obj) => console.log(JSON.stringify(obj, null, 2));

class Fail extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}

function projectRoot() {
  const root = resolveProjectRoot(targetPath);
  if (isTooBroad(root)) throw new Fail(`「${root}」范围过大（家目录或系统目录），不能作为单个项目。请用 --path 指定具体项目目录。`);
  return root;
}

function requireHistory() {
  const root = projectRoot();
  if (!historyExists(root)) {
    throw new Fail(`「${root}」还没有项目历史。在项目目录里运行 node scripts/cli.mjs sync（或对 Agent 说「整理这个项目的历史时间轴」）`, 2);
  }
  return { root, dir: historyDirFor(root) };
}

// "2026-11" / "2026-11-20" in local time; `end` moves an open-ended bound to the end of that month/day.
function dateFilter(value, end) {
  const m = /^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?$/.exec(String(value).trim());
  if (!m) throw new Fail(`日期格式无法识别「${value}」，请用 2026-11 或 2026-11-20`);
  const d = new Date(Number(m[1]), Number(m[2] || 1) - 1, Number(m[3] || 1));
  if (end) {
    if (m[3]) d.setDate(d.getDate() + 1);
    else d.setMonth(d.getMonth() + 1);
    return d.getTime() - 1;
  }
  return d.getTime();
}

function openInBrowser(file) {
  if (process.platform === 'darwin') execFileSync('open', [file], { stdio: 'ignore' });
  else if (process.platform === 'win32') execFileSync('cmd', ['/c', 'start', '', file], { stdio: 'ignore' });
  else execFileSync('xdg-open', [file], { stdio: 'ignore' });
}

// ------------------------------------------------------------------ commands

function cmdDiscover() {
  const { projects, available } = discoverProjects({ userHome, agents: flags.agents });
  if (json) {
    printJson({ available, projects: projects.map((p) => ({ ...p, tooBroad: isTooBroad(p.root) })) });
    return 0;
  }
  if (!available.length) {
    say('没有检测到任何已安装 Agent 的历史数据（支持：OpenCode、Codex、WorkBuddy、ZCode、Claude Code）。');
    return 0;
  }
  const missing = ADAPTERS.filter((a) => !available.includes(a.id)).map((a) => a.label);
  say(`检测到：${available.map(agentLabel).join('、')}${missing.length ? `　（未检测到：${missing.join('、')}）` : ''}`);
  if (!projects.length) {
    say('没有发现任何历史会话。');
    return 0;
  }
  const limit = flagInt(flags, 'limit', 80);
  const multi = projects.filter((p) => p.sessions >= 2);
  const single = projects.filter((p) => p.sessions < 2);
  const print = (p) => {
    const base = path.basename(p.root);
    const agents = Object.entries(p.agentSessions).map(([id, n]) => `${agentLabel(id)} ${n}`).join(' · ');
    const notes = [p.hasHistory ? '已有 项目历史/' : '', isTooBroad(p.root) ? '范围过大，不建议整体同步' : '', fs.existsSync(p.root) ? '' : '目录已不存在'].filter(Boolean);
    say(`${p.hasHistory ? '★' : '○'} ${p.name}${p.name !== base ? `（${base}）` : ''}`);
    say(`    ${tilde(p.root)}`);
    say(`    ${p.sessions} 个会话窗口：${agents}${p.minTs ? ` · ${fmtRange(p.minTs, p.maxTs)}` : ''}${notes.length ? ` · ${notes.join(' · ')}` : ''}`);
  };
  say('');
  say(`共发现 ${projects.length} 个目录留有历史会话，其中 ${multi.length} 个有多个会话窗口（★ = 已有 项目历史/），按最近活动排序：`);
  say('');
  for (const p of multi.slice(0, limit)) print(p);
  say('');
  if (!single.length) return 0;
  const byAgent = {};
  for (const p of single) for (const id of Object.keys(p.agentSessions)) byAgent[id] = (byAgent[id] || 0) + 1;
  say(`只有 1 个会话窗口的目录共 ${single.length} 个（多为一次性会话）：${Object.entries(byAgent).map(([id, n]) => `${agentLabel(id)} ${n}`).join(' · ')}${flags.all === true ? '' : '。用 --all 逐个列出'}`);
  if (flags.all === true) {
    say('');
    for (const p of single.slice(0, limit)) print(p);
  }
  say('');
  say('整理某个项目：进入该项目目录后对 Agent 说「整理这个项目的历史时间轴」，或运行 node scripts/cli.mjs sync --path <项目路径>');
  return 0;
}

function cmdSync() {
  const report = syncProject({
    targetPath,
    userHome,
    agents: flags.agents,
    sessionId: typeof flags.session === 'string' ? flags.session : undefined,
    includeGit: !!flags['include-git'],
    render: !flags['no-render'],
  });
  if (json) {
    printJson({ ...report, dir: tilde(report.dir), stats: Object.values(report.stats), summary: report.summary ? { ...report.summary } : null });
    return 0;
  }
  if (quiet) {
    say(`synced new=${report.newTurns} updated=${report.updatedTurns} pending=${report.pending} filtered=${report.lowTurns}`);
    return 0;
  }
  say(`✓ 已同步「${report.name}」→ ${tilde(report.dir)}/`);
  say(`  路径：${report.root}`);
  for (const s of Object.values(report.stats)) {
    say(`  ${agentLabel(s.id).padEnd(12)}${String(s.sessions).padStart(3)} 个窗口 ${String(s.turns).padStart(5)} 轮   ${fmtRange(s.minTs, s.maxTs)}`);
  }
  say(`  新增 ${report.newTurns} 轮 · 更新 ${report.updatedTurns} 轮 · 共 ${report.totalTurns} 轮（${report.lowTurns} 轮判为低信息量，不进入提炼与页面）`);
  say(`  待提炼 ${report.pending} 轮${report.pending ? `（约 ${Math.ceil(report.pending / 10)} 批，每批 10 轮）` : ''}`);
  say(`  时间轴：${tilde(report.dir)}/时间轴.html · ${tilde(report.dir)}/历史.md`);
  return 0;
}

function cmdStatus() {
  const { dir } = requireHistory();
  const model = buildModel(dir);
  const s = model.state;
  const sessions = Object.keys(s.sessions || {}).length;
  const byType = Object.fromEntries(MILESTONE_TYPES.map(([id]) => [id, model.milestones.filter((m) => m.type === id).length]));
  if (json) {
    printJson({
      name: s.name,
      root: s.root,
      dir,
      sessions,
      turns: model.turns.length,
      lowTurns: model.lowTurns,
      milestones: model.milestones.length,
      pending: model.pending.length,
      minTs: model.minTs,
      maxTs: model.maxTs,
      lastSyncAt: s.lastSyncAt,
      agents: model.agents,
      types: byType,
      snapshot: s.snapshot,
      historyMd: path.join(dir, '历史.md'),
      timelineHtml: path.join(dir, '时间轴.html'),
    });
    return 0;
  }
  say(`项目：${s.name}`);
  say(`路径：${s.root}`);
  say(`历史：${tilde(dir)}/`);
  say(`范围：${fmtRange(model.minTs, model.maxTs)}`);
  say(`对话：${model.turns.length} 轮 / ${sessions} 个窗口（${model.agents.map((a) => `${agentLabel(a.id)} ${a.sessions}`).join(' · ')}）；已过滤低信息量 ${model.lowTurns} 轮`);
  say(`关键节点：${model.milestones.length} 条${model.milestones.length ? `（${MILESTONE_TYPES.map(([id, label]) => `${label} ${byType[id]}`).join('，')}）` : ''}`);
  say(`待提炼：${model.pending.length} 轮${model.pending.length ? `，约 ${Math.ceil(model.pending.length / 10)} 批` : ''}`);
  say(`最近同步：${s.lastSyncAt ? `${fmtDateTime(s.lastSyncAt)}（${fmtRelative(s.lastSyncAt)}）` : '从未'}`);
  if (s.snapshot?.direction) say(`当前方向：${s.snapshot.direction}`);
  say('时间轴：项目历史/时间轴.html · 项目历史/历史.md');
  return 0;
}

function cmdPending() {
  const { dir } = requireHistory();
  const from = flagInt(flags, 'from', 0);
  const cfg = loadConfig(dir);
  const size = Math.max(1, Math.min(flagInt(flags, 'size', cfg.pendingBatchSize || 10), 200));
  const includeLow = flags.all === true;
  const batch = pendingBatch({ dir, from, size, includeLow, remember: !flags.forget });
  const sessions = buildModel(dir).state.sessions || {};
  const titleOf = (t) => sessions[`${t.agent}:${t.sessionId}`]?.title || '';
  const skippedLow = includeLow ? 0 : pendingList(dir, loadTurns(dir), loadDistilledIds(dir), { includeLow: true }).filter((t) => t.low).length;
  if (json) {
    printJson({
      total: batch.total,
      from,
      size,
      batchId: batch.batchId,
      includeLow,
      skippedLow,
      turns: batch.turns.map((t) => ({
        ...t,
        // Same excerpts as the text output; `show <id>` returns the complete record.
        user: excerpt(t.user, 600, 150),
        assistant: excerpt(t.assistant, 300, 100),
        userChars: t.user.length,
        assistantChars: t.assistant.length,
        relay: !!t.relay,
        low: !!t.low,
        iso: new Date(t.ts).toISOString(),
        agentLabel: agentLabel(t.agent),
        sessionTitle: titleOf(t),
      })),
    });
    return 0;
  }
  if (!batch.turns.length) {
    say(includeLow ? '没有待提炼的对话：全部已提炼。' : '没有待提炼的有效对话（低信息量轮次已过滤；加 --all 可查看全部）。');
    return 0;
  }
  say(`待提炼对话：共 ${batch.total} 轮，本批为第 ${from + 1}~${from + batch.turns.length} 轮（最早在前）`);
  if (skippedLow) say(`（已跳过 ${skippedLow} 轮低信息量对话：闲聊/确认、空轮次、纯工具操作、日常问答；需要时加 --all）`);
  say(`批次号：${batch.batchId}   ← 写入节点时用 --batch ${batch.batchId}`);
  say('');
  let last = null;
  batch.turns.forEach((t, i) => {
    const title = titleOf(t);
    say(`### ${from + i + 1}. [${t.id}] ${fmtDateTime(t.ts)} · ${agentLabel(t.agent)}${title && title !== last ? ` ·「${title}」` : ''}${t.relay ? ' · 转发消息' : ''}${t.low ? ' · 低信息量' : ''}`);
    last = title;
    say(`${t.relay ? '转发（非用户本人输入，不能当作原话引用）' : '用户'}：${excerpt(t.user, 600, 150) || '（无文字内容）'}`);
    say(`AI：${excerpt(t.assistant, 300, 100) || '（本轮只执行了操作，没有文字回复）'}`);
    if (t.steps) say(`（${t.steps} 步${t.toolCalls ? ` · ${t.toolCalls} 次工具调用${t.tools.length ? `：${t.tools.join('、')}` : ''}` : ''}）`);
    say('');
  });
  say(`— 本批结束。共 ${batch.total} 轮待提炼，本批之后还剩 ${Math.max(0, batch.total - from - batch.turns.length)} 轮。`);
  return 0;
}

function cmdCurate() {
  const { dir } = requireHistory();
  const file = typeof flags.file === 'string' ? flags.file : positional[1];
  if (!file) throw new Fail('缺少 --file（节点 JSON 文件）');
  if (!fs.existsSync(file)) throw new Fail(`找不到文件：${file}`);
  let payload;
  try {
    payload = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Fail(`节点文件不是合法 JSON：${errorMessage(e).slice(0, 120)}`);
  }
  const result = applyCurate({ dir, payload, batchId: typeof flags.batch === 'string' ? flags.batch : null });
  const hasIssues = result.warnings.length > 0 || result.skipped.length > 0;
  if (json) {
    printJson({ ...result, dir });
    return hasIssues ? 3 : 0;
  }
  say(`✓ 已写入 ${result.applied.length} 条关键节点，${result.marked} 轮对话标记为已提炼`);
  for (const m of result.applied) say(`  ${m.id}  ${typeLabel(m.type)}  ${short(m.title, 50)}${m.quote ? '  「原话」' : ''}`);
  for (const w of result.warnings) say(`  ⚠ ${w}`);
  for (const s of result.skipped) say(`  ✗ 跳过 ${s.item}${s.title ? `「${short(s.title, 30)}」` : ''}：${s.reason}`);
  say(result.remaining ? `待提炼剩余 ${result.remaining} 轮 → 再次运行 pending 取下一批` : '全部对话都已提炼 ✓');
  say(`时间轴：${tilde(dir)}/时间轴.html`);
  return hasIssues ? 3 : 0;
}

function cmdRemove() {
  const { dir } = requireHistory();
  const id = typeof flags.id === 'string' ? flags.id : positional[1];
  if (!id) throw new Fail('缺少 --id（节点 ID，例如 m_0003）');
  const found = removeMilestone({ dir, id });
  if (!found) throw new Fail(`没有找到节点 ${id}（运行 query 可查看现有节点）`, 2);
  say(json ? JSON.stringify({ removed: id }) : `✓ 已删除节点 ${id}`);
  return 0;
}

function cmdRender() {
  const { dir } = requireHistory();
  const summary = renderAll({ dir });
  if (json) printJson({ ...summary, dir: tilde(dir) });
  else say(`✓ 已生成 ${tilde(dir)}/时间轴.html（${(summary.htmlBytes / 1024).toFixed(0)} KB）与 ${tilde(dir)}/历史.md`);
  return 0;
}

function cmdQuery() {
  const { dir } = requireHistory();
  const keyword = positional.slice(1).join(' ').trim();
  const type = typeof flags.type === 'string' ? flags.type : null;
  if (!keyword && !type && flags.from === undefined && flags.to === undefined) throw new Fail('用法：query <关键词> [--type 类型] [--from 日期] [--to 日期]');
  const result = searchProject(dir, {
    keyword,
    type,
    limit: flagInt(flags, 'limit', 20),
    from: flags.from ? dateFilter(flags.from, false) : null,
    to: flags.to ? dateFilter(flags.to, true) : null,
  });
  const sessions = buildModel(dir).state.sessions || {};
  const titleOf = (t) => sessions[`${t.agent}:${t.sessionId}`]?.title || '';
  if (json) {
    printJson({ ...result, turns: result.turns.map((t) => ({ ...t, sessionTitle: titleOf(t) })) });
    return 0;
  }
  say(`关键节点（${result.milestones.length} 条）：`);
  for (const m of result.milestones) {
    say(`- ${fmtDateTime(m.ts)} [${typeLabel(m.type)}] ${m.title}  (${m.id})`);
    if (m.detail) say(`  ${short(m.detail, 160)}`);
    if (m.quote) say(`  原话：「${m.quote}」`);
  }
  if (keyword) {
    say('');
    say(`原始对话（命中 ${result.totalTurnHits} 轮${result.totalTurnHits > result.turns.length ? `，显示前 ${result.turns.length} 轮，可用 --limit 调整` : ''}）：`);
    for (const t of result.turns) {
      const title = titleOf(t);
      say(`- [${t.id}] ${fmtDateTime(t.ts)} · ${agentLabel(t.agent)}${title ? `「${short(title, 30)}」` : ''}`);
      say(`  用户：${short(t.user, 200) || '（无文字内容）'}`);
      say(`  AI：${short(t.assistant, 200) || '（只执行了操作）'}`);
    }
  }
  if (!result.milestones.length && !result.turns.length) say('（没有匹配结果）');
  return 0;
}

function cmdShow() {
  const { dir } = requireHistory();
  const id = positional[1];
  if (!id) throw new Fail('用法：show <轮次ID>（ID 来自 pending / query 的输出）');
  const turn = loadTurns(dir).get(id);
  if (!turn) throw new Fail(`没有找到轮次 ${id}`, 2);
  const session = buildModel(dir).state.sessions[`${turn.agent}:${turn.sessionId}`] || {};
  const distilled = loadDistilledIds(dir).has(id);
  const linked = loadMilestones(dir).filter((m) => m.turnIds.includes(id));
  if (json) {
    printJson({ ...turn, sessionTitle: session.title, distilled, milestones: linked });
    return 0;
  }
  say(`轮次 ${turn.id}`);
  say(`时间：${fmtDateTime(turn.ts)}　来源：${agentLabel(turn.agent)}${session.title ? `「${session.title}」` : ''}　状态：${distilled ? '已提炼' : '待提炼'}${turn.low ? '　类型：低信息量' : ''}${turn.relay ? '　类型：转发消息（非用户本人原话）' : ''}`);
  if (turn.steps) say(`过程：${turn.steps} 步 · ${turn.toolCalls} 次工具调用${turn.tools.length ? `：${turn.tools.join('、')}` : ''}`);
  if (linked.length) say(`关联节点：${linked.map((m) => `${m.id} ${typeLabel(m.type)}「${m.title}」`).join('；')}`);
  say('');
  say(turn.relay ? '【转发消息 · 非用户本人原话】' : '【用户】');
  say(turn.user || '（无文字内容）');
  say('');
  say('【AI】');
  say(turn.assistant || '（本轮只执行了操作，没有文字回复）');
  return 0;
}

function cmdOpen() {
  const { dir } = requireHistory();
  renderAll({ dir });
  const file = path.join(dir, '时间轴.html');
  if (!fs.existsSync(file)) throw new Fail(`还没有生成页面：${file}`, 2);
  openInBrowser(file);
  say(json ? JSON.stringify({ opened: file }) : `已在浏览器打开：${tilde(file)}`);
  return 0;
}

function cmdImport() {
  const file = typeof flags.file === 'string' ? flags.file : positional[1];
  if (!file) throw new Fail('缺少 --file（要导入的对话文件）');
  const report = importConversation({
    targetPath,
    file,
    format: typeof flags.format === 'string' ? flags.format : 'auto',
    title: typeof flags.title === 'string' ? flags.title : '',
  });
  if (json) {
    printJson({ ...report, dir: tilde(report.dir) });
    return 0;
  }
  say(`✓ 已导入「${path.basename(file)}」到项目「${report.name}」`);
  say(`  识别出 ${report.messages} 条消息 / ${report.turns} 轮对话；新增 ${report.newTurns} 轮，更新 ${report.updatedTurns} 轮（重复导入同一文件不会重复记录）`);
  say(`  项目共 ${report.totalTurns} 轮 → ${tilde(report.dir)}/时间轴.html`);
  return 0;
}

function cmdRename() {
  const { dir } = requireHistory();
  const name = String(positional[1] ?? '').trim();
  if (!name) throw new Fail('用法：rename <新名称>');
  const state = loadProjectState(dir);
  state.name = name;
  state.nameSource = 'user';
  saveProjectState(dir, state);
  renderAll({ dir });
  say(json ? JSON.stringify({ name }) : `✓ 项目显示名已改为「${name}」`);
  return 0;
}

function cmdConfig() {
  const { dir } = requireHistory();
  const action = positional[1] || 'show';
  const config = loadConfig(dir);
  if (action === 'show' || action === 'get') {
    const key = positional[2];
    if (key) {
      if (!(key in config)) throw new Fail(`没有这个设置项：${key}（可用：${Object.keys(config).join(', ')}）`, 2);
      say(json ? JSON.stringify({ [key]: config[key] }) : `${key} = ${JSON.stringify(config[key])}`);
      return 0;
    }
    if (json) printJson(config);
    else {
      for (const [k, v] of Object.entries(config)) say(`${k} = ${JSON.stringify(v)}`);
      say(`\n配置文件：${tilde(path.join(dir, RAW_DIRNAME, 'config.json'))}`);
      say('修改：node scripts/cli.mjs config set <设置项> <值>');
    }
    return 0;
  }
  if (action === 'set') {
    const key = positional[2];
    const rawValue = positional[3];
    if (!key || rawValue === undefined) throw new Fail('用法：config set <设置项> <值>（值可按 JSON 写，如 true / 30 / "text"）');
    if (!(key in config)) throw new Fail(`没有这个设置项：${key}（可用：${Object.keys(config).join(', ')}）`, 2);
    let value;
    try {
      value = JSON.parse(rawValue);
    } catch {
      value = rawValue;
    }
    config[key] = value;
    saveConfig(dir, config);
    say(json ? JSON.stringify({ [key]: value }) : `✓ ${key} = ${JSON.stringify(value)}`);
    return 0;
  }
  throw new Fail('用法：config [show|get <项>|set <项> <值>]');
}

function cmdCompact() {
  const { dir } = requireHistory();
  const result = compactStore(dir, { dropLow: flags['drop-low'] === true });
  say(
    json
      ? JSON.stringify(result)
      : `✓ 已压缩：${result.turns} 轮对话${result.dropped ? `（删除 ${result.dropped} 轮低信息量）` : ''} · ${result.distilled} 条提炼记录 · ${result.milestones} 条关键节点`,
  );
  return 0;
}

function cmdDoctor() {
  const info = {
    version: VERSION,
    node: process.version,
    sqlite: sqliteBackend(),
    zstd: canZstd() ? 'node:zlib' : '需要 zstd 命令（Codex 的 .jsonl.zst）',
    userHome,
    storage: '每个项目根目录下的 项目历史/',
    agents: ADAPTERS.map((a) => {
      const h = a.open({ userHome });
      const detected = !!h;
      a.close?.(h);
      return { id: a.id, label: a.label, detected };
    }),
  };
  if (json) {
    printJson(info);
    return 0;
  }
  say(`project-history v${VERSION}`);
  say(`Node ${process.version} · SQLite 后端：${info.sqlite} · zstd：${info.zstd}`);
  say('数据位置：每个项目根目录下的 项目历史/（首次 sync 时创建）');
  say('检测到的 Agent：');
  for (const a of info.agents) say(`  ${a.detected ? '✓' : '–'} ${a.label}`);
  return 0;
}

const COMMANDS = {
  discover: cmdDiscover,
  sync: cmdSync,
  status: cmdStatus,
  pending: cmdPending,
  curate: cmdCurate,
  remove: cmdRemove,
  query: cmdQuery,
  show: cmdShow,
  render: cmdRender,
  open: cmdOpen,
  import: cmdImport,
  rename: cmdRename,
  config: cmdConfig,
  compact: cmdCompact,
  doctor: cmdDoctor,
};

main();

function main() {
  try {
    if (!command || command === 'help' || flags.help === true || flags.h === true) {
      say(HELP);
      process.exitCode = command ? 0 : 1;
      return;
    }
    const fn = COMMANDS[command];
    if (!fn) throw new Fail(`未知命令「${command}」。运行 node scripts/cli.mjs --help 查看用法。`);
    process.exitCode = fn() ?? 0;
  } catch (e) {
    console.error(`✗ ${errorMessage(e)}`);
    process.exitCode = e instanceof Fail ? e.code : 1;
  }
}
