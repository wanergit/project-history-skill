// 历史.md — a compact, changelog-style timeline kept inside 项目历史/.
import { agentLabel } from '../adapters/index.mjs';
import { typeLabel } from './types.mjs';
import { fmtDate, fmtMonth, fmtRange } from './util.mjs';

const oneLine = (s) => String(s ?? '').replace(/\s*\n\s*/g, ' ').trim();

export function renderMarkdown({ name, root, state, milestones, agents, minTs, maxTs, turns }) {
  const out = [];
  out.push(`# ${name} · 项目历史`, '');
  const meta = [];
  if (minTs != null && maxTs != null) meta.push(fmtRange(minTs, maxTs));
  meta.push(`${milestones.length} 条关键节点`);
  meta.push(`${turns.length} 轮对话`);
  out.push(`> ${meta.join(' · ')}`);
  out.push('> 由 project-history 生成；完整页面见 `时间轴.html`，原始流水在 `.raw/`。', '');

  const snap = state.snapshot;
  if (snap && (snap.direction || snap.decisions?.length || snap.open?.length)) {
    out.push('## 当前状态', '');
    if (snap.direction) out.push(`- **方向**：${oneLine(snap.direction)}`);
    for (const d of snap.decisions || []) out.push(`- **决策**：${oneLine(d)}`);
    for (const o of snap.open || []) out.push(`- **待定**：${oneLine(o)}`);
    out.push('');
  }

  out.push('## 时间轴', '');
  if (!milestones.length) out.push('_还没有关键节点。对 Agent 说「整理这个项目的历史时间轴」即可提炼。_', '');
  let month = null;
  for (const m of milestones) {
    const mk = fmtMonth(m.ts);
    if (mk !== month) {
      month = mk;
      out.push(`### ${mk}`, '');
    }
    out.push(`- **${fmtDate(m.ts)}** · ${typeLabel(m.type)} · ${oneLine(m.title)}`);
    if (m.detail) out.push(`  - ${oneLine(m.detail)}`);
    if (m.quote) out.push(`  - 原话：「${oneLine(m.quote)}」`);
  }
  out.push('');
  return out.join('\n');
}
