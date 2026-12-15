// Distillation: which turns still need to be summarized, and how curated milestones are stored.
import path from 'node:path';
import { RAW_DIRNAME, loadConfig, loadProjectState, saveProjectState, withLock } from './paths.mjs';
import { deleteMilestone, loadDistilledIds, loadMilestones, loadTurns, markDistilled, sortTurns, upsertMilestones } from './store.mjs';
import { sha1, short, toMs, uniq } from './util.mjs';
import { MILESTONE_TYPES, normalizeType } from './types.mjs';
import { renderAll } from './render.mjs';

// Whitespace and quote-glyph differences must not make a verbatim quote count as "not found".
const loose = (s) =>
  String(s ?? '')
    .replace(/\s+/g, '')
    .replace(/[“”「」『』＂]/g, '"')
    .replace(/[‘’]/g, "'")
    .toLowerCase();

/** Turns that no distillation batch has covered yet, oldest first. Low-value turns are skipped by default. */
export function pendingList(dir, turnMap = loadTurns(dir), done = loadDistilledIds(dir), { includeLow = false } = {}) {
  return sortTurns(turnMap.values()).filter((t) => !done.has(t.id) && (includeLow || !t.low));
}

/**
 * One slice of the pending turns. The batch id is derived from its turn ids, so `curate --batch`
 * marks exactly the turns the model was shown, even when several batches run in parallel.
 */
export function pendingBatch({ dir, from = 0, size, includeLow = false, remember = true }) {
  const cfg = loadConfig(dir);
  const limit = Number.isInteger(size) && size > 0 ? size : cfg.pendingBatchSize;
  const all = pendingList(dir, loadTurns(dir), loadDistilledIds(dir), { includeLow });
  const turns = all.slice(from, from + limit);
  const batchId = turns.length ? `b${sha1(turns.map((t) => t.id).join(',')).slice(0, 10)}` : null;
  if (batchId && remember) {
    withLock(path.join(dir, RAW_DIRNAME, '.sync.lock'), () => {
      const state = loadProjectState(dir);
      delete state.batches[batchId];
      state.batches[batchId] = { turnIds: turns.map((t) => t.id), issuedAt: Date.now() };
      const keys = Object.keys(state.batches);
      for (const k of keys.slice(0, Math.max(0, keys.length - 200))) delete state.batches[k];
      saveProjectState(dir, state);
    });
  }
  return { total: all.length, from, turns, batchId };
}

const lines = (v) => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/\n+/) : []).map((x) => String(x).trim()).filter(Boolean);

/**
 * Validate and store distilled milestones. `payload` is either an array of milestones or
 * `{ milestones: [...], snapshot?: { direction, decisions, open } }`.
 * Quotes that are not verbatim user words are dropped (never shown as 原话); a milestone that is
 * not linked to a real turn is skipped.
 */
export function applyCurate({ dir, payload, batchId = null, render = true }) {
  const input = Array.isArray(payload) ? { milestones: payload } : payload && typeof payload === 'object' ? payload : {};
  const rawList = Array.isArray(input.milestones) ? input.milestones : [];

  return withLock(path.join(dir, RAW_DIRNAME, '.sync.lock'), () => {
    const state = loadProjectState(dir);
    const turnMap = loadTurns(dir);
    const existing = loadMilestones(dir);
    const taken = new Set(existing.map((m) => m.id));
    let seq = existing.reduce((max, m) => {
      const n = /^m_(\d+)$/.exec(String(m.id));
      return n ? Math.max(max, Number(n[1])) : max;
    }, 0);
    const nextId = () => {
      let id;
      do {
        seq++;
        id = `m_${String(seq).padStart(4, '0')}`;
      } while (taken.has(id));
      return id;
    };

    const applied = [];
    const skipped = [];
    const warnings = [];
    rawList.forEach((raw, i) => {
      const tag = `第 ${i + 1} 条`;
      const title = raw && typeof raw.title === 'string' ? raw.title.trim() : '';
      const skip = (reason) => skipped.push({ item: tag, title: short(title, 24), reason });
      if (!raw || typeof raw !== 'object') return skip('不是 JSON 对象');
      const type = normalizeType(raw.type);
      if (!type) return skip(`type「${raw.type ?? ''}」无效，可选：${MILESTONE_TYPES.map(([id, label]) => `${id}=${label}`).join('、')}`);
      if (!title) return skip('缺少 title');
      const turnIds = uniq(
        (Array.isArray(raw.turnIds) ? raw.turnIds : typeof raw.turnIds === 'string' ? raw.turnIds.split(/[\s,]+/) : [])
          .map((x) => String(x).trim())
          .filter(Boolean),
      );
      const known = turnIds.filter((id) => turnMap.has(id));
      const unknown = turnIds.filter((id) => !turnMap.has(id));
      if (!known.length) {
        return skip(turnIds.length ? `turnIds 都不存在：${unknown.slice(0, 3).join(', ')}` : '缺少 turnIds（至少引用一轮真实对话）');
      }
      if (unknown.length) warnings.push(`${tag}「${short(title, 24)}」引用了不存在的 turnId，已忽略：${unknown.join(', ')}`);
      const linked = known.map((id) => turnMap.get(id)).sort((a, b) => a.ts - b.ts);
      let quote = typeof raw.quote === 'string' ? raw.quote.trim() : '';
      // Quotable text is only what the person actually typed; relays came from another agent.
      const quotable = linked.filter((t) => !t.relay).map((t) => t.user).join('\n');
      if (quote && !quotable) {
        warnings.push(`${tag}「${short(title, 24)}」引用的轮次均为转发消息，quote 不是用户原话，已移除`);
        quote = '';
      } else if (quote && !loose(quotable).includes(loose(quote))) {
        warnings.push(`${tag}「${short(title, 24)}」的 quote 不是所引用对话里的用户原话，已移除`);
        quote = '';
      }
      const milestone = {
        id: raw.id ? String(raw.id) : nextId(),
        ts: toMs(raw.ts) ?? linked[0].ts,
        type,
        title: title.slice(0, 120),
        detail: String(raw.detail ?? '').trim(),
        quote,
        turnIds: known,
        tags: uniq((Array.isArray(raw.tags) ? raw.tags : []).map((t) => String(t).trim()).filter(Boolean)).slice(0, 8),
      };
      applied.push(milestone);
      taken.add(milestone.id);
    });
    if (applied.length) upsertMilestones(dir, applied);

    if (input.snapshot && typeof input.snapshot === 'object') {
      state.snapshot = {
        direction: String(input.snapshot.direction ?? '').trim(),
        decisions: lines(input.snapshot.decisions).slice(0, 12),
        open: lines(input.snapshot.open).slice(0, 12),
        updatedAt: Date.now(),
      };
    }

    // Every turn the batch showed counts as reviewed, whether or not it produced a milestone.
    let marked;
    const batch = batchId ? state.batches[batchId] : null;
    if (batch) marked = batch.turnIds;
    else {
      if (batchId) warnings.push(`批次 ${batchId} 没有记录（状态可能被重置过），只标记了本次节点引用的轮次`);
      marked = uniq(applied.flatMap((m) => m.turnIds));
    }
    if (marked.length) markDistilled(dir, marked, { batch: batchId, milestones: applied.length });
    saveProjectState(dir, state);

    const done = new Set([...loadDistilledIds(dir), ...marked]);
    const remaining = pendingList(dir, turnMap, done).length;
    if (render) renderAll({ dir });
    return { applied, skipped, warnings, marked: marked.length, remaining, totalTurns: turnMap.size };
  });
}

export function removeMilestone({ dir, id, render = true }) {
  const found = loadMilestones(dir).some((m) => m.id === id);
  if (found) deleteMilestone(dir, id);
  if (render) renderAll({ dir });
  return found;
}

/** Case-insensitive AND-of-terms search over milestones and raw turns. */
export function searchProject(dir, { keyword = '', type = null, limit = 20, from = null, to = null } = {}) {
  const terms = String(keyword).toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (text) => {
    const t = String(text ?? '').toLowerCase();
    return terms.every((k) => t.includes(k));
  };
  const inRange = (ts) => (from == null || ts >= from) && (to == null || ts <= to);
  const milestones = loadMilestones(dir).filter(
    (m) => (!type || m.type === type) && inRange(m.ts) && (!terms.length || hit([m.title, m.detail, m.quote, ...(m.tags || [])].join('\n'))),
  );
  let turns = [];
  if (terms.length) turns = sortTurns(loadTurns(dir).values()).filter((t) => inRange(t.ts) && (hit(t.user) || hit(t.assistant)));
  return { milestones, turns: turns.slice(0, limit), totalTurnHits: turns.length };
}
