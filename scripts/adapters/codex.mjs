// Codex: ~/.codex/state_<N>.sqlite (threads -> cwd), ~/.codex/thread_history_<N>.sqlite (turns and
// items, the preferred source) and ~/.codex/{sessions,archived_sessions}/**/rollout-*.jsonl[.zst]
// (fallback). Older rollouts are zstd-compressed and the path stored in the index is stale.
import fs from 'node:fs';
import path from 'node:path';
import { columnsOf, latestNumbered, openRo } from '../lib/sqlite.mjs';
import { readMaybeZst } from '../lib/zstd.mjs';
import { safeJson, toMs } from '../lib/util.mjs';
import { cleanAssistantText, toUserText } from '../lib/sanitize.mjs';
import { buildTurns, parseJsonl } from './common.mjs';

const ID = 'codex';

// Threads that were not started by a person typing in the window (sub-agents, reviews, auto-forks).
const NON_USER_SOURCES = new Set(['subagent', 'agent_created_thread', 'guardian_review', 'agent_forked_thread']);
const THREAD_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/;

function readIndex(file) {
  const map = new Map();
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return map;
  }
  for (const line of text.split('\n')) {
    const o = safeJson(line, null);
    if (o && o.id && o.thread_name) map.set(o.id, o.thread_name);
  }
  return map;
}

/** thread id -> rollout file, found by file name (the name embeds the thread id). */
function rolloutIndex(h) {
  if (h.rollouts) return h.rollouts;
  const map = new Map();
  const scan = (dir, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (depth < 4) scan(p, depth + 1);
      } else if (/^rollout-.*\.jsonl(\.zst)?$/.test(e.name)) {
        const m = e.name.match(THREAD_ID);
        if (m && !map.has(m[0])) map.set(m[0], p);
      }
    }
  };
  scan(path.join(h.codexDir, 'sessions'), 0);
  scan(path.join(h.codexDir, 'archived_sessions'), 0);
  h.rollouts = map;
  return map;
}

function resolveRollout(h, s) {
  const candidates = [];
  if (s.rolloutPath) candidates.push(s.rolloutPath, `${s.rolloutPath}.zst`);
  const byName = rolloutIndex(h).get(s.id);
  if (byName) candidates.push(byName, `${byName}.zst`);
  return candidates.find((c) => fs.existsSync(c)) || null;
}

const lineTs = (o) => toMs(o.timestamp) ?? toMs(o.payload?.completed_at_ms);

// A brief pasted as an attachment is still the user's own words; its text sits in a local file.
const PASTED_FILE = /(?:pasted-text|已粘贴的文本)/i;

function pastedTexts(ctx, joined) {
  const found = [];
  const home = ctx?.userHome ? path.resolve(ctx.userHome) : null;
  for (const m of joined.matchAll(/^##\s+[^\n]*?:\s*(\/[^\n]+)$/gm)) {
    const file = m[1].trim();
    if (!PASTED_FILE.test(file)) continue;
    if (home && !file.startsWith(home + path.sep)) continue; // only the user's own files
    try {
      if (fs.statSync(file).size > 1024 * 1024) continue;
      const text = fs.readFileSync(file, 'utf8').trim();
      if (text) found.push(text);
    } catch {
      // unreadable attachment: ignore
    }
  }
  return found;
}

/** Clean a Codex user item; falls back to the pasted attachment when the wrapper holds the request. */
function codexUserText(ctx, raw) {
  const parts = Array.isArray(raw) ? raw : [raw];
  const joined = parts.filter((x) => typeof x === 'string').join('\n');
  const user = toUserText(joined);
  if (user) return user;
  if (!/^\s*# Files (?:mentioned|pasted) by the user:/i.test(joined)) return null;
  const texts = pastedTexts(ctx, joined);
  if (!texts.length) return null;
  return { relay: false, text: `（用户粘贴的长文本）\n${texts.join('\n\n')}` };
}

function rolloutMessages(h, s, ctx) {
  const file = resolveRollout(h, s);
  if (!file) return [];
  let text;
  try {
    text = readMaybeZst(file).toString('utf8');
  } catch {
    return [];
  }
  const items = [];
  const fallback = [];
  let turn;
  for (const { line, obj } of parseJsonl(text)) {
    const p = obj.payload || {};
    const ts = lineTs(obj);
    const ref = `L${line}`;
    if (obj.type === 'event_msg' && p.type === 'task_started') {
      turn = p.turn_id;
    } else if (obj.type === 'event_msg' && p.type === 'item_completed' && p.item) {
      // The structured view: UserMessage items are exactly what the person typed.
      const it = p.item;
      if (it.type === 'UserMessage') {
        const user = codexUserText(ctx, (it.content || []).map((c) => c.text));
        if (user) items.push({ ref, ts, role: 'user', text: user.text, relay: user.relay, turn });
      } else if (it.type === 'AgentMessage' && typeof it.text === 'string' && it.text.trim()) {
        items.push({ ref, ts, role: 'assistant', text: cleanAssistantText(it.text), turn });
      }
    } else if (obj.type === 'event_msg' && p.type === 'user_message' && typeof p.message === 'string') {
      const user = codexUserText(ctx, p.message);
      if (user) items.push({ ref, ts, role: 'user', text: user.text, relay: user.relay, turn });
    } else if (obj.type === 'response_item' && p.type === 'message') {
      const texts = (p.content || []).map((c) => c.text).filter((x) => typeof x === 'string');
      if (p.role === 'user') {
        const user = codexUserText(ctx, texts);
        if (user) fallback.push({ ref, ts, role: 'user', text: user.text, relay: user.relay, turn });
      } else if (p.role === 'assistant') {
        fallback.push({ ref, ts, role: 'assistant', text: cleanAssistantText(texts.join('\n')), turn });
      }
    }
  }
  return items.some((m) => m.role === 'user') ? items : fallback;
}

function historyMessages(h, threadId, ctx) {
  if (!h.history) return [];
  let turns;
  try {
    turns = h.history.all(
      'select turn_id, started_at, completed_at, first_user_item_id, final_agent_item_id from thread_turns where thread_id = ? order by rollout_ordinal',
      [threadId],
    );
  } catch {
    return [];
  }
  if (!turns.length) return [];
  const item = (turnId, itemId) => {
    if (!itemId) return null;
    try {
      const row = h.history.get('select item_json, created_at_ms from thread_items where thread_id = ? and turn_id = ? and item_id = ?', [threadId, turnId, itemId]);
      return row ? { data: safeJson(row.item_json, {}), ts: toMs(row.created_at_ms) } : null;
    } catch {
      return null;
    }
  };
  const messages = [];
  for (const t of turns) {
    const startedAt = toMs(t.started_at);
    const u = item(t.turn_id, t.first_user_item_id);
    if (u) {
      const user = codexUserText(ctx, (u.data.content || []).map((c) => c.text));
      if (user) messages.push({ ref: t.first_user_item_id, ts: u.ts ?? startedAt, role: 'user', text: user.text, relay: user.relay, turn: t.turn_id });
    }
    const a = item(t.turn_id, t.final_agent_item_id);
    if (a && typeof a.data.text === 'string' && a.data.text.trim()) {
      // The turn id keeps a reply separate from the previous turn even when its prompt was injected.
      messages.push({ ref: t.final_agent_item_id, ts: toMs(t.completed_at) ?? a.ts ?? startedAt, role: 'assistant', text: cleanAssistantText(a.data.text), turn: t.turn_id });
    }
  }
  return messages;
}

/** Without the thread index, the working directory has to come from each rollout's first lines. */
function listFromRollouts(h, names) {
  const out = [];
  for (const [id, file] of rolloutIndex(h)) {
    let cwd = '';
    try {
      for (const { obj } of parseJsonl(readMaybeZst(file).toString('utf8').split('\n', 400).join('\n'))) {
        if (obj.type === 'session_meta' && obj.payload?.cwd) {
          cwd = obj.payload.cwd;
          break;
        }
      }
    } catch {
      cwd = '';
    }
    if (cwd) out.push({ agent: ID, id, title: names.get(id) || '', directory: cwd, dirs: [cwd] });
  }
  return out;
}

export default {
  id: ID,
  label: 'Codex',

  open(ctx) {
    const codexDir = path.join(ctx.userHome, '.codex');
    if (!fs.existsSync(codexDir)) return null;
    const stateFile = latestNumbered(codexDir, 'state_');
    const historyFile = latestNumbered(codexDir, 'thread_history_');
    const state = stateFile ? openRo(stateFile) : null;
    const history = historyFile ? openRo(historyFile) : null;
    if (!state && !history) return null;
    return { codexDir, state, history, cols: state ? columnsOf(state, 'threads') : new Set() };
  },

  close(h) {
    h?.state?.close();
    h?.history?.close();
  },

  listSessions(ctx, h) {
    const names = readIndex(path.join(h.codexDir, 'session_index.jsonl'));
    if (!h.state) return listFromRollouts(h, names);
    const cols = ['id', 'cwd', 'title', 'name', 'archived', 'created_at', 'created_at_ms', 'updated_at', 'updated_at_ms', 'thread_source', 'rollout_path']
      .filter((c) => h.cols.has(c))
      .join(', ');
    const out = [];
    for (const r of h.state.all(`select ${cols} from threads`)) {
      if (NON_USER_SOURCES.has(r.thread_source) || !r.cwd) continue;
      out.push({
        agent: ID,
        id: r.id,
        // `name` is chosen by the user, `title` is derived from the first prompt.
        title: r.name || names.get(r.id) || r.title || '',
        directory: r.cwd,
        dirs: [r.cwd],
        createdAt: toMs(r.created_at_ms ?? r.created_at),
        updatedAt: toMs(r.updated_at_ms ?? r.updated_at),
        archived: !!r.archived,
        rolloutPath: r.rollout_path,
      });
    }
    return out;
  },

  extractTurns(ctx, s, h) {
    const messages = historyMessages(h, s.id, ctx);
    return buildTurns(messages.length ? messages : rolloutMessages(h, s, ctx));
  },
};
