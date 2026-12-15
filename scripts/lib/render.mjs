// Read a project's records once and render the two views inside 项目历史/: 历史.md and 时间轴.html.
import path from 'node:path';
import { loadProjectState, writeFileAtomic } from './paths.mjs';
import { loadDistilledIds, loadMilestones, loadTurns, sortTurns } from './store.mjs';
import { renderMarkdown } from './render-md.mjs';
import { renderTimelineHtml } from './render-html.mjs';

/** Everything the views need, read from disk exactly once. */
export function buildModel(dir) {
  const state = loadProjectState(dir);
  const turnMap = loadTurns(dir);
  const done = loadDistilledIds(dir);
  const turns = sortTurns(turnMap.values());
  const pending = turns.filter((t) => !done.has(t.id) && !t.low);
  const lowTurns = turns.filter((t) => t.low).length;
  const milestones = loadMilestones(dir);
  const agents = {};
  let minTs = null;
  let maxTs = null;
  for (const t of turns) {
    const a = (agents[t.agent] ||= { id: t.agent, turns: 0, sessions: 0 });
    a.turns++;
    if (minTs == null || t.ts < minTs) minTs = t.ts;
    if (maxTs == null || t.ts > maxTs) maxTs = t.ts;
  }
  for (const s of Object.values(state.sessions || {})) {
    const a = (agents[s.agent] ||= { id: s.agent, turns: 0, sessions: 0 });
    a.sessions++;
  }
  return {
    state,
    turnMap,
    turns,
    pending,
    lowTurns,
    milestones,
    agents: Object.values(agents).sort((a, b) => b.turns - a.turns),
    minTs,
    maxTs,
  };
}

/** Rewrite 历史.md and 时间轴.html. Returns a small summary. */
export function renderAll({ dir }) {
  const model = buildModel(dir);
  const generatedAt = Date.now();
  const name = model.state.name || path.basename(model.state.root || path.dirname(dir));
  const base = { name, root: model.state.root || '', generatedAt };
  writeFileAtomic(path.join(dir, '历史.md'), renderMarkdown({ ...base, ...model }));
  const html = renderTimelineHtml({ ...base, ...model });
  writeFileAtomic(path.join(dir, '时间轴.html'), html);
  return {
    sessions: Object.keys(model.state.sessions || {}).length,
    turns: model.turns.length,
    milestones: model.milestones.length,
    pending: model.pending.length,
    lowTurns: model.lowTurns,
    minTs: model.minTs,
    maxTs: model.maxTs,
    htmlBytes: Buffer.byteLength(html),
  };
}
