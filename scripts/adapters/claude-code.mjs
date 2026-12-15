// Claude Code: ~/.claude/projects/<encoded cwd>/<sessionId>.jsonl
// Each line is { type: 'user' | 'assistant' | 'summary', timestamp, cwd, isMeta, isSidechain, message: { role, content } }.
import fs from 'node:fs';
import path from 'node:path';
import { toMs } from '../lib/util.mjs';
import { cleanAssistantText, toUserText } from '../lib/sanitize.mjs';
import { buildTurns, parseJsonl, readHead } from './common.mjs';

const ID = 'claude-code';

export default {
  id: ID,
  label: 'Claude Code',

  open(ctx) {
    const dir = path.join(ctx.userHome, '.claude', 'projects');
    if (!fs.existsSync(dir)) return null;
    return { dir };
  },

  close() {},

  listSessions(ctx, h) {
    const out = [];
    let projectDirs = [];
    try {
      projectDirs = fs.readdirSync(h.dir, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'subagents');
    } catch {
      return out;
    }
    for (const d of projectDirs) {
      const dir = path.join(h.dir, d.name);
      // Sub-agent transcripts live in a nested "subagents" folder; only direct files are sessions.
      for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
        if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
        const file = path.join(dir, f.name);
        let cwd = '';
        try {
          for (const { obj } of parseJsonl(readHead(file, 64 * 1024))) {
            if (obj.cwd) {
              cwd = obj.cwd;
              break;
            }
          }
        } catch {
          cwd = '';
        }
        if (cwd) out.push({ agent: ID, id: f.name.slice(0, -'.jsonl'.length), title: '', directory: cwd, dirs: [cwd], file });
      }
    }
    return out;
  },

  extractTurns(ctx, s, h) {
    if (!s.file) return [];
    let text;
    try {
      text = fs.readFileSync(s.file, 'utf8');
    } catch {
      return [];
    }
    const messages = [];
    for (const { line, obj } of parseJsonl(text)) {
      const ts = toMs(obj.timestamp);
      if (obj.type === 'summary' && obj.summary && !s.title) {
        s.title = String(obj.summary);
        continue;
      }
      // isSidechain = sub-agent transcript; isMeta = harness-generated user turn (local commands, reminders).
      if ((obj.type !== 'user' && obj.type !== 'assistant') || obj.isSidechain || obj.isMeta || ts == null) continue;
      const content = (obj.message || {}).content;
      const parts = Array.isArray(content) ? content : [];
      const texts = typeof content === 'string' ? [content] : parts.filter((c) => c.type === 'text').map((c) => c.text);
      if (obj.type === 'user') {
        const user = toUserText(texts);
        if (user) messages.push({ ref: obj.uuid || `L${line}`, ts, role: 'user', text: user.text, relay: user.relay });
      } else {
        messages.push({ ref: obj.uuid || `L${line}`, ts, role: 'assistant', text: cleanAssistantText(texts.join('\n\n')), tools: parts.filter((c) => c.type === 'tool_use').map((c) => c.name).filter(Boolean) });
      }
    }
    return buildTurns(messages);
  },
};
