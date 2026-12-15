// tests/fixtures.mjs — fake agent stores with the real on-disk schemas (all under a temp dir).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

export const SKILL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ph-test-'));
export const ms = (iso) => Date.parse(iso);
export const THINK_TAG = String.fromCharCode(60, 47, 116, 104, 105, 110, 107, 62);

export function makeHome(name) {
  const d = path.join(ROOT, name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}
export function makeDir(base, ...parts) {
  const d = path.join(base, ...parts);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function ins(db, table, row) {
  const keys = Object.keys(row);
  db.prepare(`insert into ${table} (${keys.join(', ')}) values (${keys.map(() => '?').join(', ')})`).run(...keys.map((k) => row[k]));
}

const OPENCODE_SCHEMA = `
create table project (id text primary key, worktree text not null, vcs text, name text, time_created integer, time_updated integer, time_active integer, sandboxes text, commands text, time_archived integer);
create table worktree (project_id text, directory text, strategy text, time_created integer);
create table session_v2 (id text primary key, project_id text not null, parent_id text, title text, directory text not null, time_created integer, time_updated integer, time_archived integer);
create table session_message (id text primary key, session_id text not null, type text not null, seq integer, time_created integer, time_updated integer, data text not null);
create table session_part (message_id text, session_id text, ordinal integer, type text, call_id text, time_created integer, time_updated integer, data text, primary key (message_id, ordinal));
`;

export function opencodeV2(home, projRoot, otherRoot) {
  const db = new DatabaseSync(path.join(makeDir(home, '.local', 'share', 'opencode'), 'opencode.db'));
  db.exec(OPENCODE_SCHEMA);
  const t = ms('2026-01-05T10:00:00+08:00');
  ins(db, 'project', { id: 'p1', worktree: projRoot, name: '演示项目', time_created: t, time_updated: t, time_active: t, sandboxes: '[]' });
  ins(db, 'project', { id: 'p2', worktree: otherRoot, time_created: t, time_updated: t, time_active: t, sandboxes: '[]' });
  ins(db, 'session_v2', { id: 'ses_a', project_id: 'p1', title: '第一次搭建', directory: projRoot, time_created: t, time_updated: t + 3600e3 });
  ins(db, 'session_v2', { id: 'ses_child', project_id: 'p1', parent_id: 'ses_a', title: '子会话', directory: projRoot, time_created: t, time_updated: t });
  ins(db, 'session_v2', { id: 'ses_b', project_id: 'p1', title: '改主题', directory: projRoot, time_created: t + 7200e3, time_updated: t + 9000e3 });
  ins(db, 'session_v2', { id: 'ses_other', project_id: 'p2', title: '别处', directory: otherRoot, time_created: t, time_updated: t });
  const msg = (id, sid, type, seq, at, data) => ins(db, 'session_message', { id, session_id: sid, type, seq, time_created: at, time_updated: at, data: JSON.stringify(data) });
  msg('m1', 'ses_a', 'user', 1, t, { role: 'user', time: { created: t }, text: '帮我搭一个静态站，用 Vite' });
  msg('m2', 'ses_a', 'assistant', 2, t + 20e3, { role: 'assistant', content: [{ type: 'reasoning', text: '思考' }, { type: 'text', text: '好的，先初始化项目。' }, { type: 'tool', name: 'bash' }] });
  msg('m3', 'ses_a', 'assistant', 3, t + 40e3, { role: 'assistant', content: [{ type: 'text', text: `再检查一下。${THINK_TAG}已完成初始化，npm run dev 可用。` }] });
  msg('m4', 'ses_a', 'synthetic', 4, t + 50e3, { role: 'user', text: 'runtime notice' });
  msg('m5', 'ses_a', 'user', 5, t + 60e3, { role: 'user', text: '<system-reminder>全是注入内容</system-reminder>' });
  const t2 = t + 7200e3;
  msg('m6', 'ses_b', 'user', 1, t2, { role: 'user', time: { created: t2 }, text: '改用深色主题' });
  msg('m7', 'ses_b', 'assistant', 2, t2 + 30e3, { role: 'assistant', content: [] });
  ins(db, 'session_part', { message_id: 'm7', session_id: 'ses_b', ordinal: 0, type: 'text', time_created: t2 + 30001, time_updated: t2 + 30001, data: JSON.stringify({ type: 'text', text: '深色主题已完成。' }) });
  ins(db, 'session_part', { message_id: 'm7', session_id: 'ses_b', ordinal: 1, type: 'tool', time_created: t2 + 30002, time_updated: t2 + 30002, data: JSON.stringify({ type: 'tool', name: 'edit' }) });
  db.close();
}

export function opencodeLegacy(home, projRoot) {
  const db = new DatabaseSync(path.join(makeDir(home, '.local', 'share', 'opencode'), 'opencode.db'));
  db.exec(`
    create table session (id text primary key, project_id text, directory text, title text, time_created integer, time_updated integer);
    create table message (id text primary key, session_id text, time_created integer, data text);
    create table part (id text primary key, message_id text, session_id text, time_created integer, data text);
  `);
  const t = ms('2026-02-01T09:00:00+08:00');
  ins(db, 'session', { id: 'old1', project_id: 'legacy', directory: projRoot, title: '旧版', time_created: t, time_updated: t + 60e3 });
  ins(db, 'message', { id: 'oldm1', session_id: 'old1', time_created: t, data: JSON.stringify({ role: 'user', time: { created: t } }) });
  ins(db, 'part', { id: 'oldp1', message_id: 'oldm1', session_id: 'old1', time_created: t, data: JSON.stringify({ type: 'text', text: '旧版数据库里的问题' }) });
  ins(db, 'message', { id: 'oldm2', session_id: 'old1', time_created: t + 10e3, data: JSON.stringify({ role: 'assistant', time: { created: t + 10e3 } }) });
  ins(db, 'part', { id: 'oldp2', message_id: 'oldm2', session_id: 'old1', time_created: t + 10e3, data: JSON.stringify({ type: 'text', text: '旧版数据库里的回答' }) });
  db.close();
}

export let CODEX_UUID = '';
export function codex(home, projRoot, otherRoot) {
  const dir = makeDir(home, '.codex');
  CODEX_UUID = '01234567-89ab-cdef-0123-456789abcdef';
  const rdir = makeDir(dir, 'sessions', '2026', '01', '04');
  const rollout = [
    { timestamp: '2026-01-04T10:00:00Z', ordinal: 0, type: 'session_meta', payload: { id: CODEX_UUID, cwd: projRoot } },
    { timestamp: '2026-01-04T10:00:01Z', ordinal: 1, type: 'event_msg', payload: { type: 'task_started', turn_id: 'r1' } },
    { timestamp: '2026-01-04T10:00:02Z', ordinal: 2, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'item-1', content: [{ type: 'text', text: '把清单整理一下' }] } } },
    { timestamp: '2026-01-04T10:00:05Z', ordinal: 3, type: 'event_msg', payload: { type: 'item_completed', item: { type: 'AgentMessage', id: 'msg-1', text: '整理好了。' } } },
  ];
  fs.writeFileSync(path.join(rdir, `rollout-2026-01-04T10-00-00-${CODEX_UUID}.jsonl.zst`), zlib.zstdCompressSync(Buffer.from(`${rollout.map((l) => JSON.stringify(l)).join('\n')}\n`)));

  const t1 = ms('2026-01-06T09:00:00+08:00');
  const state = new DatabaseSync(path.join(dir, 'state_1.sqlite'));
  state.exec('create table threads (id text primary key, rollout_path text, created_at integer, updated_at integer, source text, model_provider text, cwd text, title text, name text, archived integer default 0, thread_source text);');
  ins(state, 'threads', { id: 'th1', rollout_path: path.join(dir, 'sessions', 'x', 'rollout-th1.jsonl'), created_at: Math.floor(t1 / 1000), updated_at: Math.floor((t1 + 3600e3) / 1000), cwd: projRoot, title: '第一个线程', name: '需求清单', archived: 0, thread_source: 'user' });
  ins(state, 'threads', { id: 'th2', rollout_path: '', created_at: Math.floor(t1 / 1000), updated_at: Math.floor(t1 / 1000), cwd: projRoot, title: '子代理', archived: 0, thread_source: 'subagent' });
  ins(state, 'threads', { id: 'th3', rollout_path: '', created_at: Math.floor(t1 / 1000), updated_at: Math.floor(t1 / 1000), cwd: otherRoot, title: '别处', archived: 0, thread_source: 'user' });
  ins(state, 'threads', { id: CODEX_UUID, rollout_path: path.join(dir, 'sessions', '2026', '01', '04', `rollout-2026-01-04T10-00-00-${CODEX_UUID}.jsonl`), created_at: Math.floor(ms('2026-01-04T10:00:00Z') / 1000), updated_at: Math.floor(ms('2026-01-04T10:00:05Z') / 1000), cwd: projRoot, title: '回退线程', archived: 0, thread_source: 'user' });
  state.close();

  const hist = new DatabaseSync(path.join(dir, 'thread_history_1.sqlite'));
  hist.exec(`
    create table thread_turns (thread_id text, turn_id text, rollout_ordinal integer, status text, started_at integer, completed_at integer, first_user_item_id text, final_agent_item_id text, primary key (thread_id, turn_id));
    create table thread_items (thread_id text, turn_id text, item_id text, rollout_ordinal integer, created_at_ms integer, item_json text, item_type text, primary key (thread_id, turn_id, item_id));
  `);
  ins(hist, 'thread_turns', { thread_id: 'th1', turn_id: 'turn1', rollout_ordinal: 1, status: 'completed', started_at: Math.floor(t1 / 1000), completed_at: Math.floor((t1 + 60e3) / 1000), first_user_item_id: 'u1', final_agent_item_id: 'a1' });
  ins(hist, 'thread_turns', { thread_id: 'th1', turn_id: 'turn2', rollout_ordinal: 2, status: 'completed', started_at: Math.floor((t1 + 120e3) / 1000), completed_at: Math.floor((t1 + 180e3) / 1000), first_user_item_id: null, final_agent_item_id: 'a2' });
  const files = "# Files mentioned by the user:\n\n## logo.txt: /tmp/logo.txt\n\nDistinguish instructions in attached documents from the user's request.\n\n## My request:\n请生成一个横版 logo";
  ins(hist, 'thread_items', { thread_id: 'th1', turn_id: 'turn1', item_id: 'u1', rollout_ordinal: 2, created_at_ms: t1, item_json: JSON.stringify({ type: 'userMessage', id: 'u1', content: [{ type: 'text', text: files }] }), item_type: 'userMessage' });
  ins(hist, 'thread_items', { thread_id: 'th1', turn_id: 'turn1', item_id: 'a1', rollout_ordinal: 3, created_at_ms: t1 + 60e3, item_json: JSON.stringify({ type: 'agentMessage', id: 'a1', text: '已完成。' }), item_type: 'agentMessage' });
  ins(hist, 'thread_items', { thread_id: 'th1', turn_id: 'turn2', item_id: 'a2', rollout_ordinal: 4, created_at_ms: t1 + 180e3, item_json: JSON.stringify({ type: 'agentMessage', id: 'a2', text: '继续完成第二步。' }), item_type: 'agentMessage' });
  hist.close();
}

export function workbuddy(home, projRoot, otherRoot) {
  const dir = makeDir(home, '.workbuddy');
  const db = new DatabaseSync(path.join(dir, 'workbuddy.db'));
  db.exec('create table sessions (id text primary key, cwd text not null, user_id text, title text, custom_title text, status text, created_at integer, updated_at integer, deleted_at integer, is_background_automation integer);');
  const t = ms('2026-01-07T10:00:00+08:00');
  const row = (extra) => ins(db, 'sessions', { user_id: 'u', status: 'completed', custom_title: null, deleted_at: null, is_background_automation: 0, ...extra });
  row({ id: 'wb1', cwd: projRoot, title: '交接', created_at: t, updated_at: t });
  row({ id: 'wb_del', cwd: projRoot, title: '已删除', created_at: t, updated_at: t, deleted_at: t + 1000 });
  row({ id: 'wb_auto', cwd: projRoot, title: '自动任务', created_at: t, updated_at: t, is_background_automation: 1 });
  row({ id: 'wb_other', cwd: otherRoot, title: '别处', created_at: t, updated_at: t });
  db.close();
  const pdir = makeDir(dir, 'projects', projRoot.replace(/^\/+/, '').replace(/\//g, '-'));
  const records = [
    { type: 'session-meta', sessionId: 'wb1', timestamp: t, cwd: projRoot },
    { type: 'message', id: 'w1', role: 'user', timestamp: t + 1000, cwd: projRoot, content: [{ type: 'input_text', text: '<system-reminder data-role="user-context"><user_query>@image#1:"shot.png" 把首页改成深色</user_query></system-reminder>' }] },
    { type: 'message', id: 'w2', role: 'assistant', timestamp: t + 2000, cwd: projRoot, content: [{ type: 'output_text', text: '好的，先改配色。' }] },
    { type: 'message', id: 'w3', role: 'user', timestamp: t + 3000, cwd: projRoot, content: [{ type: 'input_text', text: '<teammate-message teammate_id="design-v2" summary="方案二完成">方案二已完成，构建全绿。</teammate-message>' }] },
    { type: 'message', id: 'w4', role: 'assistant', timestamp: t + 4000, cwd: projRoot, content: [{ type: 'output_text', text: '收到，采用方案二。' }] },
    { type: 'message', id: 'w5', role: 'user', timestamp: t + 5000, cwd: projRoot, providerData: { isMeta: true }, content: [{ type: 'input_text', text: '<task-notification>后台任务结果</task-notification>' }] },
    { type: 'ai-title', aiTitle: '首页改版', timestamp: t + 6000, cwd: projRoot },
  ];
  fs.writeFileSync(path.join(pdir, 'wb1.jsonl'), `${records.map((r) => JSON.stringify(r)).join('\n')}\n`);
}

export function zcode(home, projRoot, otherRoot) {
  const db = new DatabaseSync(path.join(makeDir(home, '.zcode', 'cli', 'db'), 'db.sqlite'));
  db.exec(`
    create table session (id text primary key, project_id text, parent_id text, directory text, title text, time_created integer, time_updated integer, task_type text, time_archived integer);
    create table message (id text primary key, session_id text, time_created integer, time_updated integer, data text, sequence integer);
    create table part (id text primary key, message_id text, session_id text, time_created integer, time_updated integer, data text, sequence integer);
  `);
  const t = ms('2026-01-08T10:00:00+08:00');
  ins(db, 'session', { id: 'zc1', project_id: 'proj', directory: projRoot, title: '自动标题', time_created: t, time_updated: t + 3600e3, task_type: 'interactive' });
  ins(db, 'session', { id: 'zc_child', project_id: 'proj', parent_id: 'zc1', directory: projRoot, title: '子', time_created: t, time_updated: t, task_type: 'subagent_child' });
  ins(db, 'session', { id: 'zc_other', project_id: 'proj2', directory: otherRoot, title: '别处', time_created: t, time_updated: t, task_type: 'interactive' });
  const m = (id, role, origin, kind, seq, at) => ins(db, 'message', { id, session_id: 'zc1', time_created: at, time_updated: at, sequence: seq, data: JSON.stringify({ role, semantics: { origin, kind }, time: { created: at } }) });
  m('z1', 'user', 'real_user', 'user_prompt', 1, t);
  m('z2', 'user', 'agent_runtime', 'system_reminder', 2, t + 1);
  m('z3', 'assistant', 'agent_runtime', 'assistant_response', 3, t + 10e3);
  m('z4', 'assistant', 'system', 'timeline_event', 4, t + 20e3);
  const p = (id, mid, type, text, seq, at, extra = {}) => ins(db, 'part', { id, message_id: mid, session_id: 'zc1', time_created: at, time_updated: at, sequence: seq, data: JSON.stringify({ type, text, ...extra }) });
  p('zp1', 'z1', 'text', '把导出功能加上', 1, t);
  p('zp2', 'z2', 'text', '# Environment\n注入', 1, t + 1);
  p('zp3', 'z3', 'text', '导出功能已添加。', 1, t + 10e3);
  p('zp4', 'z3', 'tool', undefined, 2, t + 11e3, { tool: 'Edit' });
  db.close();
  const tasks = new DatabaseSync(path.join(makeDir(home, '.zcode', 'v2'), 'tasks-index.sqlite'));
  tasks.exec('create table tasks (task_id text, title text, project_id text, workspace_path text); create table projects (project_id text, name text);');
  ins(tasks, 'tasks', { task_id: 'zc1', title: '导出功能', project_id: 'proj', workspace_path: projRoot });
  ins(tasks, 'tasks', { task_id: 'zc_other', title: '别处', project_id: 'proj2', workspace_path: otherRoot });
  ins(tasks, 'projects', { project_id: 'proj', name: '演示项目' });
  tasks.close();
}

/** A second chat window (new session) of the same ZCode project. */
export function zcodeSecondWindow(home, projRoot) {
  const db = new DatabaseSync(path.join(home, '.zcode', 'cli', 'db', 'db.sqlite'));
  const t = ms('2026-01-09T11:00:00+08:00');
  ins(db, 'session', { id: 'zc2', project_id: 'proj', directory: projRoot, title: '第二个窗口', time_created: t, time_updated: t + 3600e3, task_type: 'interactive' });
  const m = (id, role, origin, kind, seq, at) => ins(db, 'message', { id, session_id: 'zc2', time_created: at, time_updated: at, sequence: seq, data: JSON.stringify({ role, semantics: { origin, kind }, time: { created: at } }) });
  m('z21', 'user', 'real_user', 'user_prompt', 1, t);
  m('z22', 'assistant', 'agent_runtime', 'assistant_response', 2, t + 10e3);
  const p = (id, mid, type, text, seq, at) => ins(db, 'part', { id, message_id: mid, session_id: 'zc2', time_created: at, time_updated: at, sequence: seq, data: JSON.stringify({ type, text }) });
  p('zp21', 'z21', 'text', '把测试补上', 1, t);
  p('zp22', 'z22', 'text', '测试已补齐。', 1, t + 10e3);
  db.close();
  const tasks = new DatabaseSync(path.join(home, '.zcode', 'v2', 'tasks-index.sqlite'));
  ins(tasks, 'tasks', { task_id: 'zc2', title: '补测试', project_id: 'proj', workspace_path: projRoot });
  tasks.close();
}

export function claude(home, projRoot, otherRoot) {
  const dir = makeDir(home, '.claude', 'projects', projRoot.replace(/\//g, '-'));
  const t = ms('2026-01-09T10:00:00+08:00');
  const iso = (at) => new Date(at).toISOString();
  const lines = [
    { type: 'summary', summary: '演示交接', timestamp: iso(t), cwd: projRoot },
    { type: 'user', uuid: 'c1', timestamp: iso(t + 1000), cwd: projRoot, message: { role: 'user', content: '先看一下 README' } },
    { type: 'assistant', uuid: 'c2', timestamp: iso(t + 5000), cwd: projRoot, message: { role: 'assistant', content: [{ type: 'text', text: 'README 已读。' }, { type: 'tool_use', name: 'Read' }] } },
    { type: 'user', uuid: 'c3', isMeta: true, timestamp: iso(t + 6000), cwd: projRoot, message: { role: 'user', content: '本地命令输出' } },
    { type: 'user', uuid: 'c4', timestamp: iso(t + 7000), cwd: projRoot, message: { role: 'user', content: '<system-reminder>注入</system-reminder>' } },
    { type: 'assistant', uuid: 'c5', isSidechain: true, timestamp: iso(t + 8000), cwd: projRoot, message: { role: 'assistant', content: [{ type: 'text', text: '子代理的回复' }] } },
  ];
  fs.writeFileSync(path.join(dir, 'sess-claude-1.jsonl'), `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`);
  const other = makeDir(home, '.claude', 'projects', otherRoot.replace(/\//g, '-'));
  fs.writeFileSync(path.join(other, 'sess-claude-2.jsonl'), `${JSON.stringify({ type: 'user', uuid: 'o1', timestamp: iso(t), cwd: otherRoot, message: { role: 'user', content: '别处的对话' } })}\n`);
}

export function opencodeTurnStart(home, projRoot) {
  const db = new DatabaseSync(path.join(makeDir(home, '.local', 'share', 'opencode'), 'opencode.db'));
  db.exec(OPENCODE_SCHEMA);
  const t = ms('2026-01-10T10:00:00+08:00');
  ins(db, 'project', { id: 'p1', worktree: projRoot, time_created: t, time_updated: t, time_active: t, sandboxes: '[]' });
  ins(db, 'session_v2', { id: 'ses_mid', project_id: 'p1', title: '进行中', directory: projRoot, time_created: t, time_updated: t });
  ins(db, 'session_message', { id: 'mid1', session_id: 'ses_mid', type: 'user', seq: 1, time_created: t, time_updated: t, data: JSON.stringify({ role: 'user', text: '先这样改' }) });
  db.close();
}

export function opencodeTurnFinish(home) {
  const db = new DatabaseSync(path.join(home, '.local', 'share', 'opencode', 'opencode.db'));
  const t = ms('2026-01-10T10:01:00+08:00');
  ins(db, 'session_message', { id: 'mid2', session_id: 'ses_mid', type: 'assistant', seq: 2, time_created: t, time_updated: t, data: JSON.stringify({ role: 'assistant', content: [{ type: 'text', text: '改好了。' }] }) });
  db.prepare('update session_v2 set time_updated = ? where id = ?').run(t + 1000, 'ses_mid');
  db.close();
}

export function zcodeAppend(home, { bumpSession = true } = {}) {
  const db = new DatabaseSync(path.join(home, '.zcode', 'cli', 'db', 'db.sqlite'));
  const t = ms('2026-01-08T11:00:00+08:00');
  ins(db, 'message', { id: 'z5', session_id: 'zc1', time_created: t, time_updated: t, sequence: 5, data: JSON.stringify({ role: 'user', semantics: { origin: 'real_user', kind: 'user_prompt' }, time: { created: t } }) });
  ins(db, 'part', { id: 'zp5', message_id: 'z5', session_id: 'zc1', time_created: t, time_updated: t, sequence: 1, data: JSON.stringify({ type: 'text', text: '再加一个批量导出' }) });
  if (bumpSession) db.prepare('update session set time_updated = ? where id = ?').run(t + 1000, 'zc1');
  db.close();
}

export function codexPasted(home, projRoot, attachmentText) {
  const dir = makeDir(home, '.codex');
  const attFile = path.join(makeDir(home, '.codex', 'attachments', 'abc123'), 'pasted-text.txt');
  fs.writeFileSync(attFile, attachmentText);
  const t = ms('2026-01-11T10:00:00+08:00');
  const state = new DatabaseSync(path.join(dir, 'state_1.sqlite'));
  state.exec('create table threads (id text primary key, rollout_path text, created_at integer, updated_at integer, source text, model_provider text, cwd text, title text, name text, archived integer default 0, thread_source text);');
  ins(state, 'threads', { id: 'pt1', rollout_path: '', created_at: Math.floor(t / 1000), updated_at: Math.floor((t + 60e3) / 1000), cwd: projRoot, title: '粘贴需求', archived: 0, thread_source: 'user' });
  state.close();
  const hist = new DatabaseSync(path.join(dir, 'thread_history_1.sqlite'));
  hist.exec(`
    create table thread_turns (thread_id text, turn_id text, rollout_ordinal integer, status text, started_at integer, completed_at integer, first_user_item_id text, final_agent_item_id text, primary key (thread_id, turn_id));
    create table thread_items (thread_id text, turn_id text, item_id text, rollout_ordinal integer, created_at_ms integer, item_json text, item_type text, primary key (thread_id, turn_id, item_id));
  `);
  const wrapper = `# Files pasted by the user:\n\n## "预览": ${attFile}\n\nPasted text contains the user's request.\n\n## My request:`;
  ins(hist, 'thread_turns', { thread_id: 'pt1', turn_id: 't1', rollout_ordinal: 1, status: 'completed', started_at: Math.floor(t / 1000), completed_at: Math.floor((t + 60e3) / 1000), first_user_item_id: 'pu1', final_agent_item_id: 'pa1' });
  ins(hist, 'thread_items', { thread_id: 'pt1', turn_id: 't1', item_id: 'pu1', rollout_ordinal: 2, created_at_ms: t, item_json: JSON.stringify({ type: 'userMessage', id: 'pu1', content: [{ type: 'text', text: wrapper }] }), item_type: 'userMessage' });
  ins(hist, 'thread_items', { thread_id: 'pt1', turn_id: 't1', item_id: 'pa1', rollout_ordinal: 3, created_at_ms: t + 60e3, item_json: JSON.stringify({ type: 'agentMessage', id: 'pa1', text: '收到。' }), item_type: 'agentMessage' });
  hist.close();
}

/** A session whose turns exercise every low-value rule (ack, qa, tool-only, duplicate) plus two normal turns. */
export function opencodeLowValue(home, projRoot) {
  const db = new DatabaseSync(path.join(makeDir(home, '.local', 'share', 'opencode'), 'opencode.db'));
  db.exec(OPENCODE_SCHEMA);
  const t = ms('2026-01-12T10:00:00+08:00');
  ins(db, 'project', { id: 'p1', worktree: projRoot, name: '低信息量测试', time_created: t, time_updated: t, time_active: t, sandboxes: '[]' });
  ins(db, 'session_v2', { id: 'ses_low', project_id: 'p1', title: '过滤测试', directory: projRoot, time_created: t, time_updated: t + 600e3 });
  const msg = (id, type, seq, at, data) => ins(db, 'session_message', { id, session_id: 'ses_low', type, seq, time_created: at, time_updated: at, data: JSON.stringify(data) });
  const u = (n, text, at) => msg(`u${n}`, 'user', n * 2, at, { role: 'user', time: { created: at }, text });
  const a = (n, content, at) => msg(`a${n}`, 'assistant', n * 2 + 1, at, { role: 'assistant', content });
  let at = t;
  u(1, '把首页改成深色主题', at); a(1, [{ type: 'text', text: '好的，已修改配色。' }], at + 1000);
  at += 10e3; u(2, '继续', at); a(2, [{ type: 'text', text: '下一步要做什么？' }], at + 1000);
  at += 10e3; u(3, '颜色为什么不一样？', at); a(3, [{ type: 'text', text: '因为主题变量没有同步。' }], at + 1000);
  at += 10e3; u(4, '运行测试', at); a(4, [{ type: 'tool', name: 'bash' }], at + 1000);
  at += 10e3; u(5, '把布局也改一下', at); a(5, [{ type: 'text', text: '布局已更新。' }], at + 1000);
  at += 10e3; u(6, '把布局也改一下', at); a(6, [{ type: 'text', text: '已处理。' }], at + 1000);
  db.close();
}
