// Bring in conversations that no local agent store holds: exported ChatGPT / Claude chats, markdown notes.
import fs from 'node:fs';
import path from 'node:path';
import { buildTurns } from '../adapters/common.mjs';
import { RAW_DIRNAME, ensureHistory, historyDirFor, isTooBroad, loadConfig, loadProjectState, resolveProjectRoot, saveProjectState, withLock } from './paths.mjs';
import { storeTurns } from './sync.mjs';
import { appendJsonl, loadTurns, turnsFile } from './store.mjs';
import { safeJson, sha1, toMs } from './util.mjs';
import { cleanUserText, isInjectedUserText } from './sanitize.mjs';
import { renderAll } from './render.mjs';

const USER_WORDS = ['user', 'human', 'person', '用户', '人类', '提问者', '我'];
const ASSISTANT_WORDS = ['assistant', 'chatgpt', 'claude', 'deepseek', 'gemini', 'copilot', 'ai助手', 'model', 'bot', 'gpt', 'ai', '助手', '回答'];

function roleOf(value) {
  const k = String(value ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (USER_WORDS.includes(k)) return 'user';
  if (ASSISTANT_WORDS.includes(k)) return 'assistant';
  return null;
}

function textOf(c) {
  if (c == null) return '';
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map(textOf).filter(Boolean).join('\n');
  if (typeof c === 'object') {
    if (typeof c.text === 'string') return c.text;
    if (Array.isArray(c.parts)) return c.parts.map(textOf).filter(Boolean).join('\n');
    if (c.content != null) return textOf(c.content);
  }
  return '';
}

function fromList(list, title = '') {
  const messages = [];
  for (const m of list) {
    if (!m || typeof m !== 'object') continue;
    const role = roleOf(m.role ?? m.author?.role ?? m.sender ?? m.speaker ?? m.type ?? m.from);
    if (!role) continue; // system / tool messages are not part of the human conversation
    const ts = toMs(m.timestamp ?? m.create_time ?? m.created_at ?? m.ts ?? m.time ?? m.date);
    const text = textOf(m.content ?? m.text ?? m.message ?? m.parts).trim();
    if (text) messages.push({ ts, role, text });
  }
  return { title, messages };
}

function parseJsonChat(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`JSON 解析失败：${String(e.message).slice(0, 80)}`);
  }
  if (Array.isArray(data)) return fromList(data);
  if (!data || typeof data !== 'object') throw new Error('无法识别的 JSON：顶层需要是数组或对象');
  for (const k of ['messages', 'conversation', 'history', 'chat', 'items']) {
    if (Array.isArray(data[k])) return fromList(data[k], String(data.title || data.name || ''));
  }
  // ChatGPT export: a tree under `mapping`; read along the path from the root to `current_node`.
  if (data.mapping && typeof data.mapping === 'object') {
    const chain = [];
    const seen = new Set();
    let id = data.current_node;
    while (id && data.mapping[id] && !seen.has(id)) {
      seen.add(id);
      chain.push(data.mapping[id].message);
      id = data.mapping[id].parent;
    }
    return fromList(chain.reverse(), String(data.title || ''));
  }
  throw new Error('无法识别的 JSON 结构：需要消息数组，或带有 messages 数组的对象');
}

function parseJsonlChat(text) {
  const list = [];
  for (const line of text.split('\n')) {
    const o = safeJson(line, null);
    if (o && typeof o === 'object') list.push(o.type && !o.role ? { ...o, role: o.type, message: o.message || o } : o);
  }
  return fromList(list);
}

const words = (list) => list.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|');
// "## 用户", "**Assistant:**", "> AI：" — a line that is only a speaker label.
const BARE = String.raw`^\s*(?:#{1,6}\s*)?[*_~>\s]*(?:%W%)[*_~\s]*[:：]?\s*$`;
// "**用户：** 请帮我…" — a bold or heading label with the message on the same line.
const INLINE = String.raw`^\s*(?:#{1,6}\s*)?(?:\*\*|__)[*_\s]*(?:%W%)[*_\s]*[:：]?[_\s]*(?:\*\*|__)\s*[:：]?\s*(.*)$`;
// "用户：请帮我…" — a bare label; only trusted when the whole file alternates between speakers.
const PLAIN = String.raw`^\s*(?:%W%)\s*[:：]\s+(.*)$`;
const build = (tpl, role) => new RegExp(tpl.replaceAll('%W%', words(role === 'user' ? USER_WORDS : ASSISTANT_WORDS)), 'i');
const LABELS = { user: [BARE, INLINE, PLAIN].map((t) => build(t, 'user')), assistant: [BARE, INLINE, PLAIN].map((t) => build(t, 'assistant')) };

/** `role` for a line that is a speaker label, else null. `plain` enables the bare "标签：内容" form. */
function speakerLine(line, plain) {
  for (const role of ['user', 'assistant']) {
    const [bare, inline, plainRe] = LABELS[role];
    if (bare.test(line)) return { role, rest: '' };
    const m = inline.exec(line);
    if (m) return { role, rest: m[1] || '' };
    if (plain) {
      const p = plainRe.exec(line);
      if (p && p[1].trim()) return { role, rest: p[1] };
    }
  }
  return null;
}

// A leading date on a block ("**2026-11-02 14:30**") dates that block and every block after it.
function leadingDate(line) {
  const body = line.replace(/^[*_>\s]+/, '');
  const m = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[T\s]+(\d{1,2}):(\d{2}))?/.exec(body);
  if (!m) return null;
  const [, y, mo, d, hh, mm] = m;
  const ts = new Date(Number(y), Number(mo) - 1, Number(d), Number(hh || 0), Number(mm || 0)).getTime();
  return { ts, rest: body.slice(m[0].length).replace(/^[*_>\s：:]+/, '') };
}

function parseMarkdown(text, plain) {
  const messages = [];
  let role = null;
  let ts = null;
  let buf = [];
  const flush = () => {
    const body = buf.join('\n').trim();
    if (role && body) messages.push({ ts, role, text: body });
    buf = [];
  };
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trimEnd();
    const label = speakerLine(line, plain);
    if (label) {
      flush();
      role = label.role;
      buf = label.rest ? [label.rest] : [];
      continue;
    }
    if (!role) continue;
    if (!buf.length) {
      const d = leadingDate(line);
      if (d) {
        ts = d.ts;
        if (d.rest) buf.push(d.rest);
        continue;
      }
    }
    buf.push(line);
  }
  flush();
  const title = /^#\s+(.+)$/m.exec(text);
  return { title: title ? title[1].trim() : '', messages };
}

const isDialogue = (parsed) => {
  const roles = new Set(parsed.messages.map((m) => m.role));
  return parsed.messages.length >= 2 && roles.has('user') && roles.has('assistant');
};

function bestMarkdown(text) {
  // Decorated labels are unambiguous. Bare "用户：…" labels are only used when they yield a real dialogue.
  const decorated = parseMarkdown(text, false);
  return decorated.messages.length ? decorated : parseMarkdown(text, true);
}

/** Plain text: blank-line separated blocks alternate user / assistant, starting with the user. */
function parsePlainText(text) {
  const blocks = text
    .split(/\n\s*\n/)
    .map((b) => b.trim())
    .filter(Boolean);
  return { title: '', messages: blocks.map((body, i) => ({ ts: null, role: i % 2 === 0 ? 'user' : 'assistant', text: body })) };
}

export function parseConversation(file, format = 'auto') {
  const text = fs.readFileSync(file, 'utf8');
  const ext = path.extname(file).toLowerCase();
  const byExt = { '.jsonl': 'jsonl', '.json': 'json', '.txt': 'text', '.md': 'markdown', '.markdown': 'markdown' };
  const f = format === 'auto' ? byExt[ext] : format;
  if (f === 'json') return parseJsonChat(text);
  if (f === 'jsonl') return parseJsonlChat(text);
  if (f === 'text') return parsePlainText(text);
  if (f === 'markdown') return bestMarkdown(text);
  if (format !== 'auto') throw new Error(`不支持的格式「${format}」，可选：auto / json / jsonl / markdown / text`);
  // Unknown extension: let the content decide.
  const head = text.trimStart();
  if (head.startsWith('[') || head.startsWith('{')) return parseJsonChat(text);
  const md = bestMarkdown(text);
  return isDialogue(md) ? md : parsePlainText(text);
}

function fillTimestamps(messages, base) {
  if (!messages.some((m) => m.ts != null)) {
    // Undated: keep the order, one minute apart, ending at the file's modification time.
    const n = messages.length;
    messages.forEach((m, i) => (m.ts = base - (n - 1 - i) * 60_000));
    return;
  }
  let last = null;
  for (const m of messages) {
    if (m.ts == null) m.ts = last == null ? null : last + 1;
    else last = m.ts;
  }
  let next = null;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.ts == null) m.ts = next == null ? base : next - 1;
    else next = m.ts;
  }
}

/** Import one conversation file into <project>/项目历史/ (agent "import"); idempotent per file. */
export function importConversation({ targetPath = process.cwd(), file, format = 'auto', title = '' }) {
  if (!fs.existsSync(file)) throw new Error(`找不到文件：${file}`);
  const root = resolveProjectRoot(targetPath);
  if (isTooBroad(root)) throw new Error(`「${root}」范围过大，不能作为单个项目。请用 --path 指定具体项目目录。`);
  ensureHistory(root);
  const dir = historyDirFor(root);
  const cfg = loadConfig(dir);
  const parsed = parseConversation(file, format);
  const messages = [];
  for (const m of parsed.messages) {
    if (m.role === 'user') {
      const userText = cleanUserText(m.text);
      if (isInjectedUserText(userText)) continue;
      messages.push({ ts: m.ts, role: 'user', text: userText });
    } else {
      messages.push(m);
    }
  }
  fillTimestamps(messages, fs.statSync(file).mtimeMs);
  const sessionId = `import-${sha1(fs.readFileSync(file)).slice(0, 12)}`;
  const rawTurns = buildTurns(messages.map((m, i) => ({ ref: `L${i}`, ts: m.ts, role: m.role, text: m.text })));

  const result = withLock(path.join(dir, RAW_DIRNAME, '.sync.lock'), () => {
    const state = loadProjectState(dir);
    if (!state.root) state.root = root;
    if (!state.name) {
      state.name = path.basename(root) || root;
      state.nameSource = 'dir';
    }
    const existing = loadTurns(dir);
    const appended = [];
    const stat = storeTurns({
      state,
      existing,
      appended,
      session: { agent: 'import', id: sessionId, title: title || parsed.title || path.basename(file), updatedAt: Date.now() },
      rawTurns,
      cfg,
    });
    if (appended.length) appendJsonl(turnsFile(dir), appended);
    state.lastImportAt = Date.now();
    saveProjectState(dir, state);
    return { stat, total: existing.size };
  });
  const summary = renderAll({ dir });
  return {
    root,
    dir,
    name: loadProjectState(dir).name || path.basename(root),
    summary,
    messages: messages.length,
    turns: rawTurns.length,
    newTurns: result.stat?.newTurns ?? 0,
    updatedTurns: result.stat?.updatedTurns ?? 0,
    totalTurns: result.total,
  };
}
