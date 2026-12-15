// OpenCode: ~/.local/share/opencode/opencode.db
//   2.x: session_v2 + session_message. Recent sessions keep assistant content in session_part;
//        older rows still carry it inline in session_message.data.content (never both).
//   1.x: session + message + part.
import path from 'node:path';
import { columnsOf, hasTable, openRo, quoteIdent as q } from '../lib/sqlite.mjs';
import { safeJson, toMs } from '../lib/util.mjs';
import { cleanAssistantText, toUserText } from '../lib/sanitize.mjs';
import { buildTurns } from './common.mjs';

const ID = 'opencode';

export default {
  id: ID,
  label: 'OpenCode',

  open(ctx) {
    const db = openRo(path.join(ctx.userHome, '.local', 'share', 'opencode', 'opencode.db'));
    if (!db) return null;
    const v2 = hasTable(db, 'session_v2');
    const sessionTable = v2 ? 'session_v2' : hasTable(db, 'session') ? 'session' : null;
    const messageTable = v2 ? 'session_message' : hasTable(db, 'message') ? 'message' : null;
    const partTable = hasTable(db, 'session_part') ? 'session_part' : hasTable(db, 'part') ? 'part' : null;
    if (!sessionTable || !messageTable) {
      db.close();
      return null;
    }
    return {
      db,
      sessionTable,
      messageTable,
      partTable,
      sessionCols: columnsOf(db, sessionTable),
      messageCols: columnsOf(db, messageTable),
      partCols: partTable ? columnsOf(db, partTable) : new Set(),
    };
  },

  close(h) {
    h?.db?.close();
  },

  listSessions(ctx, h) {
    const { db } = h;
    const projects = new Map();
    const extraDirs = new Map();
    if (hasTable(db, 'project')) {
      for (const p of db.all('select id, worktree, name from project')) projects.set(p.id, p);
    }
    for (const table of ['worktree', 'project_directory']) {
      if (!hasTable(db, table)) continue;
      for (const r of db.all(`select project_id, directory from ${q(table)}`)) {
        if (!extraDirs.has(r.project_id)) extraDirs.set(r.project_id, []);
        extraDirs.get(r.project_id).push(r.directory);
      }
    }
    const cols = ['id', 'project_id', 'directory', 'title', 'time_created', 'time_updated', 'parent_id', 'time_archived']
      .filter((c) => h.sessionCols.has(c))
      .map(q)
      .join(', ');
    const out = [];
    for (const r of db.all(`select ${cols} from ${q(h.sessionTable)}`)) {
      if (r.parent_id) continue; // sub-agent sessions repeat a prompt nobody typed
      const project = projects.get(r.project_id);
      const directory = r.directory || project?.worktree;
      if (!directory) continue;
      out.push({
        agent: ID,
        id: r.id,
        title: r.title || '',
        directory,
        // The project root as OpenCode itself sees it (it differs for a session run in a worktree).
        projectDir: project?.worktree || directory,
        dirs: [directory, project?.worktree, ...(extraDirs.get(r.project_id) || [])].filter(Boolean),
        projectName: project?.name || '',
        createdAt: toMs(r.time_created),
        updatedAt: toMs(r.time_updated),
        archived: !!r.time_archived,
      });
    }
    return out;
  },

  extractTurns(ctx, s, h) {
    const { db } = h;
    const typeCol = h.messageCols.has('type') ? 'type, ' : '';
    const rows = db.all(`select id, ${typeCol}time_created, data from ${q(h.messageTable)} where session_id = ? order by time_created, id`, [s.id]);
    // Only the text and the tool name are needed; let SQLite skip over large tool outputs.
    const parts = new Map();
    if (h.partTable) {
      const order = h.partCols.has('time_created') ? 'time_created' : 'id';
      for (const p of h.db.all(
        `select message_id, json_extract(data, '$.type') as type, json_extract(data, '$.text') as text, json_extract(data, '$.name') as name
         from ${q(h.partTable)} where session_id = ? and json_extract(data, '$.type') in ('text', 'tool') order by ${q(order)}`,
        [s.id],
      )) {
        if (!parts.has(p.message_id)) parts.set(p.message_id, []);
        parts.get(p.message_id).push(p);
      }
    }
    const messages = [];
    for (const m of rows) {
      const d = safeJson(m.data, {});
      const role = m.type || d.role;
      const ts = toMs(m.time_created ?? d.time?.created);
      const inline = Array.isArray(d.content) ? d.content : [];
      const items = inline.length ? inline : parts.get(m.id) || [];
      const texts = items.filter((i) => i.type === 'text' && typeof i.text === 'string' && i.text.trim()).map((i) => i.text);
      if (role === 'user') {
        const user = toUserText(d.text || d.metadata?.displayText || texts);
        if (user) messages.push({ ref: m.id, ts, role: 'user', text: user.text, relay: user.relay });
      } else if (role === 'assistant') {
        messages.push({ ref: m.id, ts, role: 'assistant', text: cleanAssistantText(texts.join('\n\n')), tools: items.map((i) => i.name).filter(Boolean) });
      }
    }
    return buildTurns(messages);
  },
};
