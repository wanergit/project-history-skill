// On-disk records of one project: raw turns (append-only log), distillation coverage and curated milestones.
// Everything lives in <project>/项目历史/.raw/.
import fs from 'node:fs';
import path from 'node:path';
import { sha1 } from './util.mjs';
import { RAW_DIRNAME, writeFileAtomic } from './paths.mjs';

export const turnsFile = (dir) => path.join(dir, RAW_DIRNAME, 'turns.jsonl');
export const distilledFile = (dir) => path.join(dir, RAW_DIRNAME, 'distilled.jsonl');
export const milestonesFile = (dir) => path.join(dir, RAW_DIRNAME, 'milestones.jsonl');

function readJsonl(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const line of text.split('\n')) {
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // a torn final line (crash mid-append) is skipped
    }
  }
  return out;
}

export function appendJsonl(file, records) {
  if (!records.length) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${records.map((r) => JSON.stringify(r)).join('\n')}\n`);
}

/** Stable id for a turn, so re-syncing the same conversation never duplicates it. */
export function turnIdFor(agent, sessionId, ref) {
  return `t${sha1(`${agent}\u0000${sessionId}\u0000${ref}`).slice(0, 12)}`;
}

/** Map id -> turn. turns.jsonl is a log: when a turn is re-synced with new content, the later line wins. */
export function loadTurns(dir) {
  const map = new Map();
  for (const t of readJsonl(turnsFile(dir))) if (t && t.id) map.set(t.id, t);
  return map;
}

export function sortTurns(turns) {
  return [...turns].sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
}

export function loadDistilledIds(dir) {
  const set = new Set();
  for (const rec of readJsonl(distilledFile(dir))) for (const id of rec.ids || []) set.add(id);
  return set;
}

export function markDistilled(dir, ids, meta = {}) {
  appendJsonl(distilledFile(dir), [{ at: Date.now(), ...meta, ids }]);
}

export function loadMilestones(dir) {
  const map = new Map();
  for (const m of readJsonl(milestonesFile(dir))) {
    if (!m || !m.id) continue;
    if (m.deleted) map.delete(m.id);
    else map.set(m.id, m);
  }
  return [...map.values()].sort((a, b) => a.ts - b.ts || String(a.id).localeCompare(String(b.id), undefined, { numeric: true }));
}

export function upsertMilestones(dir, list) {
  appendJsonl(milestonesFile(dir), list);
}

export function deleteMilestone(dir, id) {
  appendJsonl(milestonesFile(dir), [{ id, deleted: true, at: Date.now() }]);
}

/** Rewrite the logs keeping only the latest record per id. With `dropLow`, filtered turns are removed physically. */
export function compactStore(dir, { dropLow = false } = {}) {
  const all = sortTurns(loadTurns(dir).values());
  const dropped = dropLow ? all.filter((t) => t.low).length : 0;
  const turns = dropLow ? all.filter((t) => !t.low) : all;
  writeFileAtomic(turnsFile(dir), turns.map((t) => JSON.stringify(t)).join('\n') + (turns.length ? '\n' : ''));
  const keep = new Set(turns.map((t) => t.id));
  const ids = [...loadDistilledIds(dir)].filter((id) => keep.has(id));
  writeFileAtomic(distilledFile(dir), ids.length ? `${JSON.stringify({ at: Date.now(), ids })}\n` : '');
  const milestones = loadMilestones(dir);
  writeFileAtomic(milestonesFile(dir), milestones.map((m) => JSON.stringify(m)).join('\n') + (milestones.length ? '\n' : ''));
  return { turns: turns.length, distilled: ids.length, milestones: milestones.length, dropped };
}
