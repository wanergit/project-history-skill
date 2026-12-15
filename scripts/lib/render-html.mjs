// 时间轴.html — one self-contained long-axis page: a single vertical line, compact entries
// (date · type · title · quote), details + conversation behind a native <details> toggle.
// No dashboard chrome: no stats chips, no filters, no search, no pending list.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentLabel } from '../adapters/index.mjs';
import { TYPE_LABEL } from './types.mjs';
import { clip, fmtDate, fmtDateTime, fmtRange } from './util.mjs';

const assetsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets');
const asset = (name) => fs.readFileSync(path.join(assetsDir, name), 'utf8');

const escapeHtml = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function renderTimelineHtml({ name, root, generatedAt, state, turnMap, milestones, minTs, maxTs }) {
  const sessions = state.sessions || {};
  const sessionTitle = (agent, sid) => sessions[`${agent}:${sid}`]?.title || '';

  // Newest first.
  const entries = [...milestones].sort((a, b) => b.ts - a.ts || String(b.id).localeCompare(String(a.id)));

  const snap = state.snapshot;
  let snapHtml = '';
  if (snap && (snap.direction || snap.decisions?.length || snap.open?.length)) {
    const li = (arr) => arr.map((x) => `<li>${escapeHtml(x)}</li>`).join('');
    snapHtml = `<section class="snap">
    <h2>当前状态</h2>
    ${snap.direction ? `<p class="snap-direction">${escapeHtml(snap.direction)}</p>` : ''}
    ${snap.decisions?.length ? `<div class="snap-label">决策</div><ul>${li(snap.decisions)}</ul>` : ''}
    ${snap.open?.length ? `<div class="snap-label">待定</div><ul>${li(snap.open)}</ul>` : ''}
  </section>`;
  }

  const evHtml = entries
    .map((m) => {
      const linked = (m.turnIds || [])
        .map((id) => turnMap.get(id))
        .filter(Boolean)
        .sort((a, b) => a.ts - b.ts);
      const detail = String(m.detail ?? '').trim();
      const hasMore = detail.length > 0 || linked.length > 0;
      const turnsHtml = linked
        .map((t) => {
          const who = t.relay ? '转发 · 非本人原话' : '用户';
          const title = sessionTitle(t.agent, t.sessionId);
          const metaBits = [fmtDate(t.ts), agentLabel(t.agent), title ? `「${title}」` : '']
            .filter(Boolean)
            .map(escapeHtml)
            .join(' · ');
          return `<div class="turn">
        <div class="turn-meta">${metaBits}</div>
        <div class="bubble user"><b>${who}</b>${escapeHtml(clip(t.user, 800) || '（无文字内容）')}</div>
        <div class="bubble ai"><b>AI</b>${escapeHtml(clip(t.assistant, 400) || '（只执行了操作）')}</div>
      </div>`;
        })
        .join('');
      return `<article class="ev ev-${escapeHtml(m.type)}">
    <time class="ev-date" datetime="${new Date(m.ts).toISOString()}">${fmtDate(m.ts)}</time>
    <span class="ev-dot" aria-hidden="true"></span>
    <div class="ev-body">
      <div class="ev-head"><span class="ev-type">${escapeHtml(TYPE_LABEL[m.type] || m.type)}</span><h3>${escapeHtml(m.title)}</h3></div>
      ${m.quote ? `<blockquote class="ev-quote">「${escapeHtml(m.quote)}」</blockquote>` : ''}
      ${hasMore ? `<details class="ev-more"><summary>详情与当轮对话</summary>${detail ? `<p class="ev-detail">${escapeHtml(detail)}</p>` : ''}${turnsHtml}</details>` : ''}
    </div>
  </article>`;
    })
    .join('\n');

  const metaLine = [minTs != null && maxTs != null ? fmtRange(minTs, maxTs) : '', `${milestones.length} 个节点`]
    .filter(Boolean)
    .map(escapeHtml)
    .join(' · ');

  const body = `<div class="page">
  <header class="head">
    <div class="head-row"><h1>${escapeHtml(name)}</h1><button id="theme-btn" class="btn" type="button" aria-label="切换主题"></button></div>
    <div class="meta">${metaLine} · <a href="历史.md">历史.md</a></div>
  </header>
  ${snapHtml}
  <main class="axis" aria-label="时间轴">
${evHtml || '    <p class="empty">还没有关键节点。对 Agent 说「整理这个项目的历史时间轴」即可开始。</p>'}
  </main>
  <footer class="foot">由 project-history 生成于 ${escapeHtml(fmtDateTime(generatedAt))}</footer>
</div>`;

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(name)} · 项目历史</title>
<style>${asset('timeline.css')}</style>
</head>
<body>
${body}
<script>${asset('timeline.js')}</script>
</body>
</html>
`;
}
