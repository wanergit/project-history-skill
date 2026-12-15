// Where a project's history lives: inside the project itself, under 项目历史/.
//   <root>/项目历史/历史.md          readable timeline
//   <root>/项目历史/时间轴.html       long-axis page
//   <root>/项目历史/.raw/…          raw turns, milestones, state, config (hidden)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { safeJson, sleepSync } from './util.mjs';

export const VERSION = '2.0.0';
export const HISTORY_DIRNAME = '项目历史';
export const RAW_DIRNAME = '.raw';

export const DEFAULT_CONFIG = {
  version: 2,
  // Safety cap for one side of a stored turn; real conversations stay far below it.
  maxTurnChars: 100_000,
  // Turns per distillation batch (only meaningful, non-filtered turns are counted).
  pendingBatchSize: 10,
  // false: distillation only happens when the user asks. true: hooks suggest it at session start.
  autoDistill: false,
  autoDistillMaxTurns: 20,
  // Inject a short recap at session start (hooks only, projects that already have a history).
  injectContext: true,
};

export function expandHome(p) {
  if (typeof p !== 'string') return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

/** The OS home directory, where the agents keep their own data (overridable for tests). */
export function userHomeDir(env = process.env) {
  return path.resolve(expandHome(env.PROJECT_HISTORY_USER_HOME || '~'));
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

export function writeFileAtomic(file, content) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

export function loadJson(file, fallback) {
  const raw = readText(file);
  return raw == null ? fallback : safeJson(raw, fallback);
}

export function saveJson(file, value) {
  writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`);
}

// ---------------------------------------------------------------- path identity

export function canonicalPath(input) {
  if (!input || typeof input !== 'string') return input;
  let abs = path.resolve(expandHome(input));
  try {
    abs = fs.realpathSync.native(abs);
  } catch {
    // The path may no longer exist; keep the resolved form.
  }
  if (abs.length > 1 && abs.endsWith(path.sep)) abs = abs.slice(0, -1);
  return abs;
}

/** True when `child` is strictly below `parent`. */
export function isInside(child, parent) {
  if (!child || !parent || child === parent) return false;
  const rel = path.relative(parent, child);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

const gitRootCache = new Map();

/**
 * Git information for a directory: `{ root, top, common }` or null when it is not in a repository.
 * For a linked worktree `root` is the main checkout, so one repository yields one timeline.
 */
export function gitRootFor(dir) {
  if (gitRootCache.has(dir)) return gitRootCache.get(dir);
  let result = null;
  try {
    let cur = dir;
    let hasGit = false;
    for (;;) {
      if (fs.existsSync(path.join(cur, '.git'))) {
        hasGit = true;
        break;
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
    if (hasGit) {
      const out = execFileSync('git', ['-C', dir, 'rev-parse', '--show-toplevel', '--git-common-dir'], {
        encoding: 'utf8',
        timeout: 5000,
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim().split('\n');
      const top = canonicalPath(out[0]);
      const common = out[1] ? canonicalPath(path.resolve(dir, out[1])) : '';
      const root = common && path.basename(common) === '.git' ? path.dirname(common) : top;
      result = { root: canonicalPath(root), top, common };
    }
  } catch {
    // git missing, or not a repository after all
  }
  gitRootCache.set(dir, result);
  return result;
}

const SYSTEM_ROOTS = new Set(['/', '/Users', '/home', '/private', '/var', '/etc', '/opt', '/usr', '/Applications']);

/** Too broad to be "one project": the home directory, anything above it, or a system directory. */
export function isTooBroad(dir) {
  if (!dir) return true;
  if (SYSTEM_ROOTS.has(dir)) return true;
  // Only the temp roots themselves; a throwaway project *inside* them is still a valid target.
  if (['/tmp', '/private/tmp', '/var/tmp', '/var/folders'].includes(dir)) return true;
  const home = os.homedir();
  return dir === home || isInside(home, dir);
}

/** The directory a timeline is keyed on: the git main root when in a repository, otherwise the directory itself. */
export function resolveProjectRoot(input) {
  const c = canonicalPath(input);
  const g = gitRootFor(c);
  // A repository that *is* the home directory (dotfiles setups) must not swallow every project.
  return g && !isTooBroad(g.root) ? g.root : c;
}

// ---------------------------------------------------------------- project-local history

export function historyDirFor(root) {
  return path.join(root, HISTORY_DIRNAME);
}

export function historyRawDir(dir) {
  return path.join(dir, RAW_DIRNAME);
}

export function historyExists(root) {
  try {
    return fs.statSync(historyDirFor(root)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Keep the history out of Git by default without touching .gitignore: a local-only entry in
 * `<git-dir>/info/exclude`. Does nothing outside a Git repository.
 */
export function ensureGitExclude(root) {
  const git = gitRootFor(root);
  if (!git || !git.common) return false;
  try {
    const infoDir = path.join(git.common, 'info');
    const file = path.join(infoDir, 'exclude');
    let text = '';
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      text = '';
    }
    const present = text.split('\n').some((line) => {
      const t = line.trim();
      return t === `${HISTORY_DIRNAME}/` || t === HISTORY_DIRNAME;
    });
    if (present) return true;
    ensureDir(infoDir);
    const prefix = text && !text.endsWith('\n') ? '\n' : '';
    fs.appendFileSync(file, `${prefix}# project-history\n${HISTORY_DIRNAME}/\n`);
    return true;
  } catch {
    return false;
  }
}

/** Create `<root>/项目历史/.raw/` and locally exclude the folder from Git. Returns the history dir. */
export function ensureHistory(root) {
  const dir = historyDirFor(root);
  ensureDir(path.join(dir, RAW_DIRNAME));
  ensureGitExclude(root);
  return dir;
}

export function loadConfig(dir) {
  const loaded = loadJson(path.join(historyRawDir(dir), 'config.json'), {});
  return { ...DEFAULT_CONFIG, ...(loaded && typeof loaded === 'object' ? loaded : {}) };
}

export function saveConfig(dir, config) {
  saveJson(path.join(historyRawDir(dir), 'config.json'), config);
}

// ---------------------------------------------------------------- project state

export function newProjectState() {
  return {
    version: 2,
    name: '',
    nameSource: 'dir',
    root: '',
    createdAt: Date.now(),
    updatedAt: null,
    lastSyncAt: null,
    lastSync: null,
    sessions: {},
    snapshot: null,
    batches: {},
  };
}

export function loadProjectState(dir) {
  return { ...newProjectState(), ...loadJson(path.join(historyRawDir(dir), 'state.json'), {}) };
}

export function saveProjectState(dir, state) {
  state.updatedAt = Date.now();
  saveJson(path.join(historyRawDir(dir), 'state.json'), state);
}

// ---------------------------------------------------------------- locking

/** Thrown by withLock when another process holds the lock for longer than the caller wants to wait. */
export class LockBusy extends Error {}

/**
 * Run `fn` while holding a lock file, so a hook and a manual sync never interleave their appends.
 * A lock older than `staleMs` belongs to a process that died and is taken over.
 */
export function withLock(file, fn, { waitMs = 30_000, staleMs = 60_000 } = {}) {
  ensureDir(path.dirname(file));
  const deadline = Date.now() + waitMs;
  for (;;) {
    let held = false;
    try {
      const fd = fs.openSync(file, 'wx');
      fs.writeFileSync(fd, String(process.pid));
      fs.closeSync(fd);
      held = true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      let age;
      try {
        age = Date.now() - fs.statSync(file).mtimeMs;
      } catch {
        continue; // it vanished meanwhile; try to take it
      }
      if (age > staleMs) {
        try {
          fs.unlinkSync(file);
        } catch {
          // someone else removed it first
        }
        continue;
      }
    }
    if (held) break;
    if (Date.now() >= deadline) throw new LockBusy(`另一个同步正在占用 ${path.basename(file)}`);
    sleepSync(40);
  }
  try {
    return fn();
  } finally {
    try {
      fs.unlinkSync(file);
    } catch {
      // already gone
    }
  }
}
