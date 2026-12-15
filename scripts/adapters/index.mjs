// Registry of the per-agent readers. Every adapter is strictly read-only against the agent's data.
import opencode from './opencode.mjs';
import codex from './codex.mjs';
import workbuddy from './workbuddy.mjs';
import zcode from './zcode.mjs';
import claudeCode from './claude-code.mjs';

export const ADAPTERS = [opencode, codex, workbuddy, zcode, claudeCode];

// Display names also cover the two synthetic sources (git history, imported chats).
export const AGENT_LABELS = Object.fromEntries([
  ...ADAPTERS.map((a) => [a.id, a.label]),
  ['git', 'Git 提交'],
  ['import', '导入'],
]);

export function agentLabel(id) {
  return AGENT_LABELS[id] || id;
}

/** Parse an `--agents a,b` option; undefined / "all" selects everything. */
export function selectAdapters(ids) {
  if (!ids || ids === true || String(ids).toLowerCase() === 'all') return ADAPTERS;
  const wanted = new Set(String(ids).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean));
  const picked = ADAPTERS.filter((a) => wanted.has(a.id) || wanted.has(a.label.toLowerCase()));
  if (!picked.length) throw new Error(`未知的 Agent「${ids}」，可选：${ADAPTERS.map((a) => a.id).join(', ')}`);
  return picked;
}

/** One adapter by id (hooks name the agent they run in), or null. */
export function adapterById(id) {
  return ADAPTERS.find((a) => a.id === String(id).trim().toLowerCase()) || null;
}

/** Run `fn(adapter, handle)` with the adapter opened, skipping agents that are not installed. */
export function withAdapter(id, ctx, fn) {
  const adapter = adapterById(id);
  if (!adapter) return undefined;
  const h = adapter.open(ctx);
  if (!h) return undefined;
  try {
    return fn(adapter, h);
  } finally {
    adapter.close?.(h);
  }
}

/** Look up one session, for hooks that only receive a session id. */
export function findSession(id, ctx, sessionId) {
  return withAdapter(id, ctx, (adapter, h) => adapter.listSessions(ctx, h).find((s) => s.id === sessionId) || null) ?? null;
}
