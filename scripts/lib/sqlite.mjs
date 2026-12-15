// Read-only SQLite access. Uses the built-in node:sqlite (Node >= 22.13) and falls back to the sqlite3 CLI.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

let DatabaseSync = null;
try {
  ({ DatabaseSync } = await import('node:sqlite'));
} catch {
  DatabaseSync = null;
}

class Native {
  constructor(file) {
    this.db = new DatabaseSync(file, { readOnly: true });
  }

  all(sql, params = []) {
    return this.db.prepare(sql).all(...params);
  }

  get(sql, params = []) {
    return this.db.prepare(sql).get(...params);
  }

  close() {
    try {
      this.db.close();
    } catch {
      // already closed
    }
  }
}

function literal(v) {
  if (v == null) return 'null';
  if (typeof v === 'number') return String(v);
  return `'${String(v).replace(/'/g, "''")}'`;
}

class Cli {
  constructor(file) {
    this.file = file;
  }

  #run(sql, params) {
    let i = 0;
    const inlined = sql.replace(/\?/g, () => literal(params[i++]));
    const out = execFileSync('sqlite3', ['-readonly', '-json', this.file, inlined], {
      encoding: 'utf8',
      maxBuffer: 512 * 1024 * 1024,
    });
    return out.trim() ? JSON.parse(out) : [];
  }

  all(sql, params = []) {
    return this.#run(sql, params);
  }

  get(sql, params = []) {
    return this.#run(sql, params)[0];
  }

  close() {}
}

/** Open a database read-only; returns null when the file is missing or no SQLite backend is available. */
export function openRo(file) {
  if (!file || !fs.existsSync(file) || fs.statSync(file).size === 0) return null;
  try {
    return DatabaseSync ? new Native(file) : new Cli(file);
  } catch {
    return null;
  }
}

export function sqliteBackend() {
  return DatabaseSync ? 'node:sqlite' : 'sqlite3-cli';
}

/** The newest `prefix<N>.sqlite` file in `dir` (Codex bumps N when it migrates), or null. */
export function latestNumbered(dir, prefix) {
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const candidates = names
    .filter((n) => n.startsWith(prefix) && n.endsWith('.sqlite'))
    .map((name) => ({ name, n: Number(name.slice(prefix.length).replace(/\.sqlite$/, '')) || 0 }))
    .sort((a, b) => b.n - a.n);
  return candidates.length ? path.join(dir, candidates[0].name) : null;
}

export function quoteIdent(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

export function columnsOf(db, table) {
  return new Set(db.all(`pragma table_info(${quoteIdent(table)})`).map((c) => c.name));
}

export function hasTable(db, table) {
  return !!db.get('select name from sqlite_master where type in (\'table\', \'view\') and name = ?', [table]);
}
