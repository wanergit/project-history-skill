// node --test tests/run-tests.mjs — unit and integration tests against fake agent stores.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';

import * as fx from './fixtures.mjs';
import { cleanAssistantText, cleanUserText, redact, toUserText } from '../scripts/lib/sanitize.mjs';
import { classifyTurn } from '../scripts/lib/classify.mjs';
import { LockBusy, RAW_DIRNAME, historyDirFor, historyExists, loadProjectState } from '../scripts/lib/paths.mjs';
import { NoHistoryError, discoverProjects, syncProject } from '../scripts/lib/sync.mjs';
import { applyCurate, pendingBatch, removeMilestone, searchProject } from '../scripts/lib/curate.mjs';
import { loadDistilledIds, loadMilestones, loadTurns, sortTurns } from '../scripts/lib/store.mjs';
import { renderAll } from '../scripts/lib/render.mjs';
import { importConversation } from '../scripts/lib/importer.mjs';
import { adapterById } from '../scripts/adapters/index.mjs';

const CLI = path.join(fx.SKILL_DIR, 'scripts', 'cli.mjs');
const HOOK = path.join(fx.SKILL_DIR, 'scripts', 'hook.mjs');
const INSTALL = path.join(fx.SKILL_DIR, 'scripts', 'install.mjs');
const TAG = fx.THINK_TAG;

// Remove the temporary fake agent stores after the run.
after(() => {
  try {
    fs.rmSync(fx.ROOT, { recursive: true, force: true });
  } catch {
    // best-effort cleanup
  }
});

const BIG = fx.makeHome('big');
const PROJ = fx.makeDir(BIG, 'projects', 'demo');
const OTHER = fx.makeDir(BIG, 'projects', 'other');
fx.opencodeV2(BIG, PROJ, OTHER);
fx.codex(BIG, PROJ, OTHER);
fx.workbuddy(BIG, PROJ, OTHER);
fx.zcode(BIG, PROJ, OTHER);
fx.claude(BIG, PROJ, OTHER);

function runNode(script, args, opts = {}) {
  const r = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8',
    input: opts.input,
    timeout: 120000,
    maxBuffer: 64 * 1024 * 1024,
    env: { ...process.env, PROJECT_HISTORY_USER_HOME: BIG, ...(opts.env || {}) },
  });
  return { code: r.status, out: r.stdout || '', err: r.stderr || '' };
}
const real = (p) => fs.realpathSync(p);
const histDir = (root) => historyDirFor(real(root));
function turnsOf(root) {
  return sortTurns(loadTurns(histDir(root)).values());
}
function adapterTurns(home, agentId, sid) {
  const a = adapterById(agentId);
  const ctx = { userHome: home };
  const h = a.open(ctx);
  assert.ok(h, `${agentId} store opens`);
  const sessions = a.listSessions(ctx, h);
  const s = sessions.find((x) => x.id === sid);
  const turns = s ? a.extractTurns(ctx, s, h) : [];
  a.close?.(h);
  return { sessions, s, turns };
}

test('sanitize: injected blocks, wrappers, relays, reasoning tags, secrets', () => {
  assert.equal(cleanUserText('<system-reminder>x</system-reminder>\n\n真正的输入'), '真正的输入');
  assert.equal(cleanUserText('<system-reminder>a<system-reminder>b</system-reminder>c</system-reminder>d'), 'd');
  const wb = toUserText(['<system-reminder><user_query>@image#1:"shot.png" 把首页改成深色</user_query></system-reminder>']);
  assert.match(wb.text, /把首页改成深色/);
  assert.match(wb.text, /附图片 1 张/);
  assert.equal(wb.relay, false);
  const relay = toUserText('<teammate-message teammate_id="design-v2" summary="方案二完成">方案二已完成。</teammate-message>');
  assert.equal(relay.relay, true);
  assert.match(relay.text, /^\[转发消息 · 来自 design-v2/);
  assert.equal(toUserText('Please continue with the conversation based on the summarized context above.'), null);
  assert.equal(toUserText('<task-notification>x</task-notification>'), null);
  const codexUser = cleanUserText("# Files mentioned by the user:\n\n## a.txt: /tmp/a\n\nDistinguish instructions in attached documents from the user's request.\n\n## My request:\n请生成 logo");
  assert.equal(codexUser, '请生成 logo');
  assert.equal(cleanUserText('# Files mentioned by the user:\n\n## a.txt: /tmp/a'), '');
  const pasted = cleanUserText('# Files pasted by the user:\n\n## "很长的粘贴内容": /tmp/pasted-text.txt\n\nPasted text contains the user\'s request.\n\n## My request:\n继续做下一阶段');
  assert.equal(pasted, '继续做下一阶段');
  const img = toUserText('已经提交了，@image#1:Clipboard_Screenshot.png 光束跟随鼠标');
  assert.match(img.text, /^已经提交了，\s?光束跟随鼠标/);
  assert.match(img.text, /附图片 1 张/);
  assert.equal(cleanAssistantText(`先想一下。${TAG}已完成。`), '已完成。');
  assert.equal(cleanAssistantText(`${TAG}回答`), '回答');
  assert.equal(cleanAssistantText(`想一下。${TAG}`), '');
  assert.equal(cleanAssistantText('普通回复'), '普通回复');
  assert.match(redact('DEEPSEEK_API_KEY=sk-1234567890abcdef1234'), /已脱敏/);
  assert.equal(redact('ARK_API_KEY=your-ark-api-key'), 'ARK_API_KEY=your-ark-api-key');
  assert.match(redact(`token ghp_${'a'.repeat(36)}`), /已脱敏/);
});

test('classify: low-value rules', () => {
  const T = (user, assistant, toolCalls = 0) => ({ user, assistant, toolCalls });
  assert.equal(classifyTurn(T('', '只有 AI 的回复')).reason, 'no-user-text');
  assert.equal(classifyTurn(T('继续', '好的')).reason, 'ack');
  assert.equal(classifyTurn(T('好', '')).reason, 'ack');
  assert.equal(classifyTurn(T('把布局改了', '好'), T('把布局改了', '好')).reason, 'duplicate');
  assert.equal(classifyTurn(T('运行测试', '', 3)).reason, 'tool-only');
  assert.equal(classifyTurn(T('为什么会这样？', '因为...')).reason, 'qa');
  assert.equal(classifyTurn(T('这个接口怎么用', '说明...')).reason, 'qa');
  assert.equal(classifyTurn(T('把首页改成深色主题', '好的，已修改。')).low, false);
  assert.equal(classifyTurn(T('运行测试', '测试全部通过。', 3)).low, false);
});

test('adapter: OpenCode 2.x layout', () => {
  const { sessions, turns } = adapterTurns(BIG, 'opencode', 'ses_a');
  assert.ok(!sessions.some((s) => s.id === 'ses_child'));
  assert.equal(turns.length, 1);
  assert.equal(turns[0].user, '帮我搭一个静态站，用 Vite');
  assert.equal(turns[0].assistant, '已完成初始化，npm run dev 可用。');
  assert.deepEqual(turns[0].tools, ['bash']);
  const b = adapterTurns(BIG, 'opencode', 'ses_b');
  assert.equal(b.turns[0].assistant, '深色主题已完成。');
  assert.deepEqual(b.turns[0].tools, ['edit']);
});

test('adapter: OpenCode 1.x layout', () => {
  const home = fx.makeHome('legacy');
  const proj = fx.makeDir(home, 'proj');
  fx.opencodeLegacy(home, proj);
  const { turns } = adapterTurns(home, 'opencode', 'old1');
  assert.equal(turns.length, 1);
  assert.equal(turns[0].user, '旧版数据库里的问题');
  assert.equal(turns[0].assistant, '旧版数据库里的回答');
});

test('adapter: Codex history DB and zstd rollout fallback', () => {
  const { sessions, turns } = adapterTurns(BIG, 'codex', 'th1');
  assert.ok(!sessions.some((s) => s.id === 'th2'));
  assert.equal(turns.length, 2);
  assert.equal(turns[0].user, '请生成一个横版 logo');
  assert.equal(turns[0].assistant, '已完成。');
  assert.equal(turns[1].user, '');
  assert.equal(turns[1].assistant, '继续完成第二步。');
  const r = adapterTurns(BIG, 'codex', fx.CODEX_UUID);
  assert.equal(r.turns.length, 1);
  assert.equal(r.turns[0].user, '把清单整理一下');
  assert.equal(r.turns[0].assistant, '整理好了。');
});

test('adapter: Codex recovers a pasted brief from its local attachment', () => {
  const home = fx.makeHome('pasted');
  const proj = fx.makeDir(home, 'proj');
  fx.codexPasted(home, proj, '这是用户粘贴的完整需求。\n第二段。');
  const { turns } = adapterTurns(home, 'codex', 'pt1');
  assert.equal(turns.length, 1);
  assert.match(turns[0].user, /这是用户粘贴的完整需求/);
  assert.equal(turns[0].assistant, '收到。');
});

test('adapter: WorkBuddy relays, image tokens, deleted and automation sessions', () => {
  const { sessions, turns } = adapterTurns(BIG, 'workbuddy', 'wb1');
  assert.ok(!sessions.some((s) => s.id === 'wb_del'));
  assert.ok(!sessions.some((s) => s.id === 'wb_auto'));
  assert.equal(turns.length, 2);
  assert.equal(turns[0].user, '把首页改成深色\n（附图片 1 张）');
  assert.equal(turns[1].relay, true);
  assert.match(turns[1].user, /^\[转发消息/);
  assert.equal(sessions.find((s) => s.id === 'wb1').title, '交接');
});

test('adapter: ZCode and Claude Code filters', () => {
  const z = adapterTurns(BIG, 'zcode', 'zc1');
  assert.equal(z.turns.length, 1);
  assert.equal(z.turns[0].user, '把导出功能加上');
  assert.equal(z.turns[0].assistant, '导出功能已添加。');
  assert.deepEqual(z.turns[0].tools, ['Edit']);
  const c = adapterTurns(BIG, 'claude-code', 'sess-claude-1');
  assert.equal(c.turns.length, 1);
  assert.equal(c.turns[0].user, '先看一下 README');
  assert.equal(c.turns[0].assistant, 'README 已读。');
  assert.equal(c.sessions.find((s) => s.id === 'sess-claude-1').title, '演示交接');
});

test('sync: creates 项目历史/ inside the project, merges agents, dedupes, discovers', () => {
  assert.ok(!historyExists(PROJ));
  const rep = syncProject({ userHome: BIG, targetPath: PROJ });
  assert.equal(rep.totalTurns, 9);
  assert.equal(rep.newTurns, 9);
  assert.equal(rep.lowTurns, 1); // codex turn without a user prompt
  assert.equal(rep.pending, 8);
  assert.ok(historyExists(PROJ));
  const dir = histDir(PROJ);
  for (const f of ['历史.md', '时间轴.html', '.raw/turns.jsonl', '.raw/state.json']) {
    assert.ok(fs.existsSync(path.join(dir, f)), `expected ${f}`);
  }
  const turns = turnsOf(PROJ);
  assert.deepEqual([...new Set(turns.map((t) => t.agent))].sort(), ['claude-code', 'codex', 'opencode', 'workbuddy', 'zcode']);
  for (let i = 1; i < turns.length; i++) assert.ok(turns[i - 1].ts <= turns[i].ts);
  const again = syncProject({ userHome: BIG, targetPath: PROJ });
  assert.equal(again.newTurns, 0);
  assert.equal(again.updatedTurns, 0);
  const demo = discoverProjects({ userHome: BIG }).projects.find((p) => p.root === real(PROJ));
  assert.equal(demo.sessions, 7);
  assert.equal(demo.hasHistory, true);
});

test('sync: git exclude is added locally without touching .gitignore', () => {
  const home = fx.makeHome('gitproj');
  const proj = fx.makeDir(home, 'repo');
  execFileSync('git', ['init', '-q', proj]);
  syncProject({ userHome: home, targetPath: proj });
  assert.ok(fs.existsSync(path.join(proj, '项目历史')));
  const exclude = fs.readFileSync(path.join(proj, '.git', 'info', 'exclude'), 'utf8');
  assert.equal(exclude.split('\n').filter((l) => l.trim() === '项目历史/').length, 1);
  assert.equal(fs.existsSync(path.join(proj, '.gitignore')), false);
  syncProject({ userHome: home, targetPath: proj });
  const again = fs.readFileSync(path.join(proj, '.git', 'info', 'exclude'), 'utf8');
  assert.equal(again.split('\n').filter((l) => l.trim() === '项目历史/').length, 1);
});

test('sync: a reply written after the first sync updates its turn', () => {
  const home = fx.makeHome('mid');
  const proj = fx.makeDir(home, 'proj');
  fx.opencodeTurnStart(home, proj);
  assert.equal(syncProject({ userHome: home, targetPath: proj }).totalTurns, 1);
  assert.equal(turnsOf(proj)[0].assistant, '');
  fx.opencodeTurnFinish(home);
  const rep = syncProject({ userHome: home, targetPath: proj });
  assert.equal(rep.updatedTurns, 1);
  assert.equal(turnsOf(proj)[0].assistant, '改好了。');
});

test('sync: onlyChanged, NoHistoryError and lock contention', () => {
  const home = fx.makeHome('oc');
  const proj = fx.makeDir(home, 'proj');
  fx.zcode(home, proj, fx.makeDir(home, 'other'));
  syncProject({ userHome: home, targetPath: proj });
  fx.zcodeAppend(home, { bumpSession: false });
  assert.equal(syncProject({ userHome: home, targetPath: proj, onlyChanged: true }).newTurns, 0);
  assert.equal(syncProject({ userHome: home, targetPath: proj }).newTurns, 1);
  const empty = fx.makeDir(home, 'empty');
  assert.throws(() => syncProject({ userHome: home, targetPath: empty, create: false }), NoHistoryError);
  assert.ok(!historyExists(empty));
  const lock = path.join(histDir(proj), RAW_DIRNAME, '.sync.lock');
  fs.writeFileSync(lock, 'x');
  try {
    assert.throws(() => syncProject({ userHome: home, targetPath: proj, lockWaitMs: 0 }), LockBusy);
  } finally {
    fs.rmSync(lock, { force: true });
  }
});

test('sync: merges multiple chat windows of the same project without losing turns', () => {
  const home = fx.makeHome('windows');
  const proj = fx.makeDir(home, 'work', 'multi');
  const other = fx.makeDir(home, 'work', 'other');
  fx.zcode(home, proj, other);
  fx.zcodeSecondWindow(home, proj);
  const rep = syncProject({ userHome: home, targetPath: proj });
  assert.equal(rep.sessions, 2);
  assert.equal(rep.totalTurns, 2);
  assert.equal(rep.newTurns, 2);
  const turns = turnsOf(proj);
  assert.deepEqual(turns.map((t) => t.sessionId), ['zc1', 'zc2']);
  assert.deepEqual(turns.map((t) => t.user), ['把导出功能加上', '把测试补上']);
  assert.equal(new Set(turns.map((t) => t.id)).size, 2);
  const again = syncProject({ userHome: home, targetPath: proj });
  assert.equal(again.sessions, 2);
  assert.equal(again.totalTurns, 2);
  assert.equal(again.newTurns, 0);
  assert.equal(Object.keys(loadProjectState(histDir(proj)).sessions).length, 2);
});

test('baseline: empty new project stores an initial snapshot without inventing turns', () => {
  const home = fx.makeHome('baseline');
  const proj = fx.makeDir(home, 'work', 'fresh');
  const rep = syncProject({ userHome: home, targetPath: proj });
  assert.equal(rep.totalTurns, 0);
  assert.equal(rep.pending, 0);
  assert.ok(historyExists(proj));
  const res = applyCurate({
    dir: histDir(proj),
    payload: { milestones: [], snapshot: { direction: '做一个示例工具', decisions: ['不引入外部依赖'], open: ['是否支持 Windows'] } },
  });
  assert.equal(res.applied.length, 0);
  assert.equal(res.marked, 0);
  const st = loadProjectState(histDir(proj));
  assert.equal(st.snapshot.direction, '做一个示例工具');
  assert.deepEqual(st.snapshot.decisions, ['不引入外部依赖']);
  const md = fs.readFileSync(path.join(histDir(proj), '历史.md'), 'utf8');
  assert.ok(md.includes('做一个示例工具'));
  assert.ok(md.includes('是否支持 Windows'));
});

test('classify: pending skips low-value turns, --all includes them', () => {
  const home = fx.makeHome('low');
  const proj = fx.makeDir(home, 'proj');
  fx.opencodeLowValue(home, proj);
  const rep = syncProject({ userHome: home, targetPath: proj });
  assert.equal(rep.totalTurns, 6);
  assert.equal(rep.lowTurns, 4);
  assert.equal(rep.pending, 2);
  const dir = histDir(proj);
  const def = pendingBatch({ dir });
  assert.equal(def.total, 2);
  assert.equal(def.turns.length, 2);
  assert.equal(pendingBatch({ dir, includeLow: true }).total, 6);
  assert.equal(pendingBatch({ dir, includeLow: true }).turns.length, 6);
});

test('curate: validation, verbatim quotes, relay quotes, batches, snapshot', () => {
  const dir = histDir(PROJ);
  const batch = pendingBatch({ dir, size: 7 });
  assert.equal(batch.total, 8);
  assert.equal(batch.turns.length, 7);
  const [t0, t1] = batch.turns;
  const relay = turnsOf(PROJ).find((t) => t.relay);
  assert.ok(batch.turns.some((t) => t.id === relay.id));
  const res = applyCurate({
    dir,
    batchId: batch.batchId,
    payload: {
      milestones: [
        { type: 'decision', title: '演示决策', quote: t0.user, turnIds: [t0.id] },
        { type: 'banana', title: '无效类型', turnIds: [t0.id] },
        { type: 'milestone', title: '不存在的轮次', turnIds: ['tNOPE'] },
        { type: 'pitfall', title: '引文不符', quote: '这句话并不存在于对话里', turnIds: [t1.id] },
        { type: 'requirement', title: '转发引用', quote: '方案二已完成', turnIds: [relay.id] },
      ],
      snapshot: { direction: '演示方向', decisions: ['使用 SQLite'], open: ['暂无'] },
    },
  });
  assert.equal(res.applied.length, 3);
  assert.equal(res.skipped.length, 2);
  assert.equal(res.warnings.length, 2);
  assert.equal(res.marked, 7);
  assert.equal(res.remaining, 1);
  let milestones = loadMilestones(dir);
  assert.equal(milestones.find((m) => m.title === '引文不符').quote, '');
  assert.equal(milestones.find((m) => m.title === '转发引用').quote, '');
  assert.equal(loadProjectState(dir).snapshot.direction, '演示方向');
  assert.ok(loadDistilledIds(dir).has(t0.id));
  const id = milestones.find((m) => m.title === '演示决策').id;
  applyCurate({ dir, payload: [{ id, type: 'decision', title: '演示决策（修订）', turnIds: [t0.id] }] });
  milestones = loadMilestones(dir);
  assert.equal(milestones.filter((m) => m.id === id).length, 1);
  assert.equal(milestones.find((m) => m.id === id).title, '演示决策（修订）');
  assert.equal(searchProject(dir, { keyword: '演示决策' }).milestones.length, 1);
  assert.ok(searchProject(dir, { type: 'pitfall' }).milestones.length >= 1);
  assert.equal(removeMilestone({ dir, id }), true);
  assert.equal(loadMilestones(dir).some((m) => m.id === id), false);
});

test('importer: JSON array and markdown notes, idempotent, creates 项目历史/', () => {
  const home = fx.makeHome('imp');
  const proj = fx.makeDir(home, 'proj');
  const files = fx.makeDir(home, 'files');
  fs.writeFileSync(path.join(files, 'arr.json'), JSON.stringify([{ role: 'user', content: '先定路线' }, { role: 'assistant', content: '选 A 还是 B？' }, { role: 'user', content: '选 A' }]));
  fs.writeFileSync(path.join(files, 'chat.md'), '# 交接记录\n\n## 用户\n2026-03-01 10:00\n把旧方案整理一下\n\n## 助手\n好的，我整理成三条。\n');
  for (const f of ['arr.json', 'chat.md']) importConversation({ targetPath: proj, file: path.join(files, f) });
  assert.equal(turnsOf(proj).length, 3);
  assert.ok(fs.existsSync(path.join(histDir(proj), '历史.md')));
  for (const f of ['arr.json', 'chat.md']) importConversation({ targetPath: proj, file: path.join(files, f) });
  assert.equal(turnsOf(proj).length, 3);
});

test('render: compact markdown, long-axis HTML without dashboard chrome, escaping', () => {
  const dir = histDir(PROJ);
  const summary = renderAll({ dir });
  const md = fs.readFileSync(path.join(dir, '历史.md'), 'utf8');
  assert.match(md, /## 时间轴/);
  assert.match(md, /引文不符/);
  assert.ok(!md.includes('待提炼'));
  const html = fs.readFileSync(path.join(dir, '时间轴.html'), 'utf8');
  assert.match(html, /class="axis"/);
  assert.match(html, /class="ev ev-/);
  assert.match(html, /转发引用/);
  for (const banned of ['待提炼', 'searchbox', 'toolbar', 'chip', 'pending']) assert.ok(!html.includes(banned), banned);
  assert.ok(summary.htmlBytes < 200 * 1024);
  const home = fx.makeHome('esc');
  const proj = fx.makeDir(home, 'proj');
  const f = path.join(fx.makeDir(home, 'files'), 'x.json');
  fs.writeFileSync(f, JSON.stringify([{ role: 'user', content: '危险 </script><script>alert(1)</script>' }, { role: 'assistant', content: 'ok' }]));
  importConversation({ targetPath: proj, file: f });
  const escDir = histDir(proj);
  const turn = turnsOf(proj)[0];
  applyCurate({ dir: escDir, payload: [{ type: 'decision', title: '转义 <script> 测试', detail: 'a < b & c', quote: '危险 </script>', turnIds: [turn.id] }] });
  const escHtml = fs.readFileSync(path.join(escDir, '时间轴.html'), 'utf8');
  assert.ok(!escHtml.includes('</script><script>alert(1)'));
  assert.ok(escHtml.includes('&lt;/script&gt;'));
});

test('cli: sync, status, pending, curate, query, show, config, compact', () => {
  const sync = runNode(CLI, ['sync', '--path', PROJ, '--json']);
  assert.equal(sync.code, 0, sync.err);
  assert.ok(JSON.parse(sync.out).totalTurns >= 9);
  const st = JSON.parse(runNode(CLI, ['status', '--path', PROJ, '--json']).out);
  assert.equal(st.name, '演示项目');
  assert.ok(st.milestones >= 2);
  const pend = JSON.parse(runNode(CLI, ['pending', '--path', PROJ, '--json', '--size', '2']).out);
  assert.ok(pend.turns.length >= 1);
  const mf = path.join(fx.makeDir(BIG, 'tmp'), 'm.json');
  fs.writeFileSync(mf, JSON.stringify({ milestones: [{ type: 'milestone', title: 'CLI 节点', turnIds: [pend.turns[0].id] }] }));
  const cur = runNode(CLI, ['curate', '--path', PROJ, '--file', mf, '--batch', pend.batchId, '--json']);
  assert.equal(cur.code, 0, cur.err);
  const q = JSON.parse(runNode(CLI, ['query', 'CLI 节点', '--path', PROJ, '--json']).out);
  assert.ok(q.milestones.length >= 1);
  const sh = JSON.parse(runNode(CLI, ['show', pend.turns[0].id, '--path', PROJ, '--json']).out);
  assert.equal(sh.id, pend.turns[0].id);
  assert.equal(JSON.parse(runNode(CLI, ['config', 'get', 'pendingBatchSize', '--path', PROJ, '--json']).out).pendingBatchSize, 10);
  const comp = runNode(CLI, ['compact', '--drop-low', '--path', PROJ, '--json']);
  assert.equal(comp.code, 0, comp.err);
  assert.ok(turnsOf(PROJ).every((t) => !t.low));
  assert.equal(turnsOf(PROJ).length, 8);
});

test('hook: silent without history, compact recap with history, silent Stop', () => {
  const fresh = fx.makeDir(BIG, 'fresh');
  const quiet = runNode(HOOK, [], { input: JSON.stringify({ hook_event_name: 'SessionStart', cwd: fresh }) });
  assert.equal(quiet.code, 0);
  assert.equal(quiet.out.trim(), '');
  assert.ok(!historyExists(fresh));
  const start = runNode(HOOK, [], { input: JSON.stringify({ hook_event_name: 'SessionStart', cwd: PROJ }) });
  assert.equal(start.code, 0, start.err);
  const j = JSON.parse(start.out);
  assert.equal(j.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.match(j.hookSpecificOutput.additionalContext, /演示项目/);
  assert.ok(j.hookSpecificOutput.additionalContext.length <= 900);
  const stop = runNode(HOOK, [], { input: JSON.stringify({ hook_event_name: 'Stop', session_id: 'ses_a', cwd: PROJ }) });
  assert.equal(stop.code, 0);
  assert.equal(stop.out.trim(), '');
});

test('install: skill links, hook on/off, dry-run and idempotency', () => {
  const home = fx.makeHome('install-home');
  const zcodeCfg = path.join(fx.makeDir(home, '.zcode', 'cli'), 'config.json');
  const origZ = JSON.stringify({ plugins: { enabledPlugins: { x: true } } });
  fs.writeFileSync(zcodeCfg, origZ);
  fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
  const claudeCfg = path.join(home, '.claude', 'settings.json');
  const origC = JSON.stringify({ model: 'opus' });
  fs.writeFileSync(claudeCfg, origC);
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  const toml = path.join(home, '.codex', 'config.toml');
  fs.writeFileSync(toml, 'model = "gpt-x"\n\n[features]\nmemories = true\n\n[projects."/tmp/x"]\ntrust_level = "trusted"\n');
  fx.makeDir(home, '.config', 'opencode');
  fx.makeDir(home, '.workbuddy', 'skills');
  fx.makeDir(home, 'DoubaoWork', 'skills');
  const env = { PROJECT_HISTORY_USER_HOME: home };

  assert.match(runNode(INSTALL, ['status'], { env }).out, /未开启/);
  assert.equal(runNode(INSTALL, ['skills'], { env }).code, 0);
  assert.equal(fs.realpathSync(path.join(home, '.agents', 'skills', 'project-history')), fs.realpathSync(fx.SKILL_DIR));
  assert.equal(runNode(INSTALL, ['hooks', '--agent', 'zcode', '--on', '--dry-run'], { env }).code, 0);
  assert.equal(fs.readFileSync(zcodeCfg, 'utf8'), origZ);
  assert.equal(runNode(INSTALL, ['hooks', '--all', '--on'], { env }).code, 0);
  const zc = JSON.parse(fs.readFileSync(zcodeCfg, 'utf8'));
  assert.equal(zc.hooks.enabled, true);
  assert.deepEqual(Object.keys(zc.hooks.events).sort(), ['SessionStart', 'Stop', 'UserPromptSubmit']);
  assert.match(zc.hooks.events.Stop[0].hooks[0].command, /hook\.mjs/);
  const cc = JSON.parse(fs.readFileSync(claudeCfg, 'utf8'));
  assert.equal(cc.model, 'opus');
  assert.ok(cc.hooks.SessionStart);
  const cx = JSON.parse(fs.readFileSync(path.join(home, '.codex', 'hooks.json'), 'utf8'));
  assert.equal(cx.hooks.Stop[0].hooks[0].async, true);
  const t = fs.readFileSync(toml, 'utf8');
  assert.match(t, /\[features\](?:[^[])*hooks = true/);
  assert.match(t, /memories = true/);
  assert.match(t, /\[projects\."\/tmp\/x"\]\ntrust_level = "trusted"/);
  assert.ok(fs.existsSync(path.join(home, '.config', 'opencode', 'plugins', 'project-history.js')));
  assert.match(runNode(INSTALL, ['hooks', '--all', '--on'], { env }).out, /已是最新/);
  assert.equal(runNode(INSTALL, ['hooks', '--all', '--off'], { env }).code, 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(zcodeCfg, 'utf8')), JSON.parse(origZ));
  assert.deepEqual(JSON.parse(fs.readFileSync(claudeCfg, 'utf8')), JSON.parse(origC));
  assert.equal(fs.existsSync(path.join(home, '.codex', 'hooks.json')), false);
  assert.equal(fs.existsSync(path.join(home, '.config', 'opencode', 'plugins', 'project-history.js')), false);
});

test('assets: timeline stylesheet has balanced braces', () => {
  const css = fs.readFileSync(path.join(fx.SKILL_DIR, 'scripts', 'assets', 'timeline.css'), 'utf8');
  let depth = 0;
  for (const ch of css) {
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth < 0) break;
    }
  }
  assert.equal(depth, 0);
});
