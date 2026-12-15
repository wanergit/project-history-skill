// Sync: read every agent's local store for one project and append the new turns to
// <project>/项目历史/.raw/turns.jsonl. Nothing here writes to an agent's data.
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { selectAdapters } from '../adapters/index.mjs';
import {
  RAW_DIRNAME,
  canonicalPath,
  ensureHistory,
  historyDirFor,
  historyExists,
  isInside,
  isTooBroad,
  loadConfig,
  loadProjectState,
  resolveProjectRoot,
  saveProjectState,
  userHomeDir,
  withLock,
} from './paths.mjs';
import { appendJsonl, loadDistilledIds, loadTurns, turnIdFor, turnsFile } from './store.mjs';
import { classifyTurn } from './classify.mjs';
import { clip } from './util.mjs';
import { redact, normalizeText } from './sanitize.mjs';
import { renderAll } from './render.mjs';

export const GIT_SESSION = 'git:git';

/** Thrown when a hook touches a project that has no 项目历史/ directory yet. */
export class NoHistoryError extends Error {}

/** Does this session belong to the project rooted at `root`? */
export function sessionBelongs(s, root) {
  for (const d of s.dirs || [s.directory]) {
    if (!d) continue;
    const c = canonicalPath(d);
    // The session ran inside the project, or elsewhere in the same repository (a linked worktree).
    if (c === root || isInside(c, root) || resolveProjectRoot(c) === root) return true;
  }
  return false;
}

function materialize(raw, session, cfg, prevTurn) {
  const cls = classifyTurn({ user: raw.user, assistant: raw.assistant, toolCalls: raw.toolCalls }, prevTurn);
  return {
    id: turnIdFor(session.agent, session.id, raw.ref),
    agent: session.agent,
    sessionId: session.id,
    ts: Math.round(raw.ts),
    user: clip(redact(normalizeText(raw.user)), cfg.maxTurnChars),
    assistant: clip(redact(normalizeText(raw.assistant)), cfg.maxTurnChars),
    // 1 = a message another agent sent (WorkBuddy teammate relay), not words the user typed.
    relay: raw.relay ? 1 : 0,
    // 1 = trivial / low-value turn: kept in raw storage, hidden from pending, page and prompts.
    low: cls.low ? 1 : 0,
    lowReason: cls.reason || undefined,
    steps: raw.steps,
    toolCalls: raw.toolCalls,
    tools: raw.tools,
  };
}

const turnChanged = (a, b) =>
  a.user !== b.user ||
  a.assistant !== b.assistant ||
  a.relay !== b.relay ||
  (a.low ? 1 : 0) !== (b.low ? 1 : 0) ||
  a.steps !== b.steps ||
  a.toolCalls !== b.toolCalls;

const newStat = (id) => ({ id, sessions: 0, turns: 0, newTurns: 0, updatedTurns: 0, minTs: null, maxTs: null });

function addStat(a, b) {
  for (const k of ['sessions', 'turns', 'newTurns', 'updatedTurns']) a[k] += b[k];
  a.minTs = Math.min(a.minTs ?? Infinity, b.minTs ?? Infinity);
  a.maxTs = Math.max(a.maxTs ?? 0, b.maxTs ?? 0);
  return a;
}

/**
 * Merge the raw turns of one session into the in-memory log and record the session in `state`.
 * A turn that was synced before the assistant had finished replying is re-appended with its
 * complete text; the later line wins when the log is loaded.
 */
export function storeTurns({ state, existing, appended, session, rawTurns, cfg, keepEmpty = false }) {
  const key = `${session.agent}:${session.id}`;
  const before = state.sessions[key];
  if (!rawTurns.length) {
    // A targeted sync of a session that is still empty must not make an earlier session vanish.
    if (!keepEmpty) delete state.sessions[key];
    return null;
  }
  const stat = newStat(session.agent);
  stat.sessions = 1;
  let prevTurn = null;
  for (const r of rawTurns) {
    const turn = materialize(r, session, cfg, prevTurn);
    prevTurn = turn;
    const prev = existing.get(turn.id);
    if (!prev) {
      existing.set(turn.id, turn);
      appended.push(turn);
      stat.newTurns++;
    } else if (turnChanged(prev, turn)) {
      existing.set(turn.id, turn);
      appended.push(turn);
      stat.updatedTurns++;
    }
    stat.turns++;
    stat.minTs = Math.min(stat.minTs ?? Infinity, turn.ts);
    stat.maxTs = Math.max(stat.maxTs ?? 0, turn.ts);
  }
  state.sessions[key] = {
    agent: session.agent,
    title: session.title || before?.title || '',
    startTs: stat.minTs,
    endTs: stat.maxTs,
    turns: stat.turns,
    updatedAt: session.updatedAt ?? Date.now(),
  };
  return stat;
}

function gitCommits(root, limit = 500) {
  let out;
  try {
    out = execFileSync('git', ['-C', root, 'log', '-n', String(limit), '--pretty=format:%x1e%x1e%H%x1f%at%x1f%an%x1f%s%x1f%b'], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    return [];
  }
  return out
    .split('\x1e\x1e')
    .map((rec) => rec.trim())
    .filter(Boolean)
    .map((rec) => {
      const [hash, at, author, subject, ...body] = rec.split('\x1f');
      return { hash, ts: Number(at) * 1000, author, subject, body: body.join('\x1f').trim() };
    });
}

/**
 * Sync one project into `<project>/项目历史/`. Returns a report.
 * - `create: true` (explicit sync/import) creates the history folder and adds it to .git/info/exclude.
 * - `create: false` (hooks) refuses when the project has no history yet.
 * - `onlyChanged: true` skips sessions whose agent-side `updatedAt` has not moved.
 * - `sessionId` restricts the sync to one session (per-turn hooks).
 */
export function syncProject({
  targetPath = process.cwd(),
  userHome = userHomeDir(),
  agents,
  sessionId,
  includeGit = false,
  render = true,
  create = true,
  onlyChanged = false,
  lockWaitMs = 30_000,
}) {
  const root = resolveProjectRoot(targetPath);
  if (isTooBroad(root)) {
    throw new Error(`「${root}」范围过大（家目录或系统目录），不能作为单个项目。请指定具体项目目录。`);
  }
  if (!create && !historyExists(root)) throw new NoHistoryError(`「${root}」还没有项目历史`);
  if (create) ensureHistory(root);
  const dir = historyDirFor(root);
  const cfg = loadConfig(dir);
  const ctx = { userHome };
  const targeted = !!sessionId;

  const { state, stats, appended, existing } = withLock(
    path.join(dir, RAW_DIRNAME, '.sync.lock'),
    () => {
      const state = loadProjectState(dir);
      if (!state.root) {
        state.root = root;
        state.createdAt = Date.now();
      }
      if (!state.name) {
        state.name = path.basename(root) || root;
        state.nameSource = 'dir';
      }
      const existing = loadTurns(dir);
      const appended = [];
      const seen = new Set();
      const stats = {};
      let agentName = null;

      for (const adapter of selectAdapters(agents)) {
        const h = adapter.open(ctx);
        if (!h) continue;
        try {
          for (const s of adapter.listSessions(ctx, h)) {
            if (!sessionBelongs(s, root)) continue;
            if (s.projectName && !agentName) agentName = s.projectName;
            if (targeted && s.id !== sessionId) continue;
            seen.add(`${adapter.id}:${s.id}`);
            // Hooks call this after every turn; skip sessions whose agent-side timestamp has not moved.
            const prev = state.sessions[`${adapter.id}:${s.id}`];
            if (onlyChanged && prev && s.updatedAt && prev.updatedAt >= s.updatedAt) continue;
            const stat = storeTurns({ state, existing, appended, session: s, rawTurns: adapter.extractTurns(ctx, s, h), cfg, keepEmpty: targeted });
            if (stat) addStat((stats[adapter.id] ||= newStat(adapter.id)), stat);
          }
        } finally {
          adapter.close?.(h);
        }
      }

      if (includeGit && !targeted) {
        const rawTurns = gitCommits(root).map((c) => ({
          ref: c.hash,
          ts: c.ts,
          user: `[提交 ${c.hash.slice(0, 7)} · ${c.author}] ${c.subject}`,
          assistant: c.body,
          steps: 0,
          toolCalls: 0,
          tools: [],
        }));
        const stat = storeTurns({ state, existing, appended, session: { agent: 'git', id: 'git', title: 'Git 提交历史' }, rawTurns, cfg });
        if (stat) addStat((stats.git ||= newStat('git')), stat);
      }

      // A full sync may conclude that a session was deleted in its agent; a targeted one may not.
      if (!targeted) {
        for (const key of Object.keys(state.sessions)) if (!seen.has(key) && key !== GIT_SESSION) delete state.sessions[key];
      }
      // The first agent that knows a display name for the project (OpenCode / ZCode project names) wins.
      if (agentName && state.nameSource === 'dir') {
        state.name = agentName;
        state.nameSource = 'agent';
      }

      const updatedTurns = Object.values(stats).reduce((n, s) => n + s.updatedTurns, 0);
      if (appended.length) appendJsonl(turnsFile(dir), appended);
      state.lastSyncAt = Date.now();
      state.lastSync = { newTurns: appended.length - updatedTurns, updatedTurns };
      saveProjectState(dir, state);
      return { state, stats, appended, existing };
    },
    { waitMs: lockWaitMs },
  );

  const summary = render ? renderAll({ dir }) : null;
  const done = loadDistilledIds(dir);
  let pending = 0;
  let lowTurns = 0;
  for (const t of existing.values()) {
    if (t.low) lowTurns++;
    else if (!done.has(t.id)) pending++;
  }

  return {
    root,
    dir,
    name: state.name,
    stats,
    sessions: Object.keys(state.sessions).length,
    totalTurns: existing.size,
    newTurns: state.lastSync.newTurns,
    updatedTurns: state.lastSync.updatedTurns,
    pending,
    lowTurns,
    summary,
  };
}

/** Scan every installed agent and group all known sessions by project. Read-only. */
export function discoverProjects({ userHome = userHomeDir(), agents }) {
  const projects = new Map();
  const available = [];
  const ctx = { userHome };
  for (const adapter of selectAdapters(agents)) {
    const h = adapter.open(ctx);
    if (!h) continue;
    available.push(adapter.id);
    try {
      for (const s of adapter.listSessions(ctx, h)) {
        const base = s.projectDir || s.directory || (s.dirs || [])[0];
        if (!base) continue;
        const root = resolveProjectRoot(base);
        let p = projects.get(root);
        if (!p) {
          p = { root, name: path.basename(root) || root, nameIsCustom: false, sessions: 0, agentSessions: {}, minTs: null, maxTs: null };
          projects.set(root, p);
        }
        p.sessions++;
        p.agentSessions[adapter.id] = (p.agentSessions[adapter.id] || 0) + 1;
        if (s.createdAt) p.minTs = Math.min(p.minTs ?? Infinity, s.createdAt);
        if (s.updatedAt) p.maxTs = Math.max(p.maxTs ?? 0, s.updatedAt);
        if (s.projectName && !p.nameIsCustom) {
          p.name = s.projectName;
          p.nameIsCustom = true;
        }
      }
    } finally {
      adapter.close?.(h);
    }
  }
  const list = [...projects.values()].sort((a, b) => (b.maxTs ?? 0) - (a.maxTs ?? 0));
  for (const p of list) {
    p.hasHistory = historyExists(p.root);
    if (p.hasHistory) {
      try {
        const st = loadProjectState(historyDirFor(p.root));
        if (st.name) p.name = st.name;
      } catch {
        // unreadable state: keep the derived name
      }
    }
  }
  return { projects: list, available };
}
