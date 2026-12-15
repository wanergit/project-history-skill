// ZCode: ~/.zcode/cli/db/db.sqlite (session / message / part) and ~/.zcode/v2/tasks-index.sqlite (titles).
import path from 'node:path';
import { columnsOf, openRo } from '../lib/sqlite.mjs';
import { safeJson, toMs } from '../lib/util.mjs';
import { cleanAssistantText, toUserText } from '../lib/sanitize.mjs';
import { buildTurns } from './common.mjs';

const ID = 'zcode';

export default {
  id: ID,
  label: 'ZCode',

  open(ctx) {
    const db = openRo(path.join(ctx.userHome, '.zcode', 'cli', 'db', 'db.sqlite'));
    if (!db) return null;
    return { db, tasks: openRo(path.join(ctx.userHome, '.zcode', 'v2', 'tasks-index.sqlite')), sessionCols: columnsOf(db, 'session') };
  },

  close(h) {
    h?.db?.close();
    h?.tasks?.close();
  },

  listSessions(ctx, h) {
    const titles = new Map();
    const projectOf = new Map();
    const projectNames = new Map();
    if (h.tasks) {
      try {
        for (const t of h.tasks.all('select task_id, title, project_id from tasks')) {
          if (t.title) titles.set(t.task_id, t.title);
          if (t.project_id) projectOf.set(t.task_id, t.project_id);
        }
        for (const p of h.tasks.all('select project_id, name from projects')) if (p.name) projectNames.set(p.project_id, p.name);
      } catch {
        // index schema changed; titles fall back to session.title
      }
    }
    const cols = ['id', 'directory', 'owner_project_path', 'title', 'time_created', 'time_updated', 'parent_id', 'task_type', 'time_archived']
      .filter((c) => h.sessionCols.has(c))
      .join(', ');
    const out = [];
    for (const r of h.db.all(`select ${cols} from session`)) {
      // Sub-agent children share the parent's directory; the parent already carries the conversation.
      if (r.parent_id || (r.task_type && r.task_type !== 'interactive')) continue;
      const directory = r.directory || r.owner_project_path;
      if (!directory) continue;
      out.push({
        agent: ID,
        id: r.id,
        title: titles.get(r.id) || r.title || '',
        directory,
        dirs: [directory],
        projectName: projectNames.get(projectOf.get(r.id)) || '',
        createdAt: toMs(r.time_created),
        updatedAt: toMs(r.time_updated),
        archived: !!r.time_archived,
      });
    }
    return out;
  },

  extractTurns(ctx, s, h) {
    // Tool outputs can be huge and are not needed: let SQLite pick out only the text and the tool name.
    const byMsg = new Map();
    const rows = h.db.all(
      `select message_id, json_extract(data, '$.type') as type, json_extract(data, '$.text') as text, json_extract(data, '$.tool') as tool
       from part where session_id = ? and json_extract(data, '$.type') in ('text', 'tool') order by message_id, sequence, time_created`,
      [s.id],
    );
    for (const p of rows) {
      if (!byMsg.has(p.message_id)) byMsg.set(p.message_id, []);
      byMsg.get(p.message_id).push(p);
    }
    const messages = [];
    for (const m of h.db.all('select id, time_created, data from message where session_id = ? order by time_created, id', [s.id])) {
      const d = safeJson(m.data, {});
      const sem = d.semantics || {};
      const items = byMsg.get(m.id) || [];
      const ts = toMs(m.time_created ?? d.time?.created);
      const texts = items.filter((i) => i.type === 'text' && typeof i.text === 'string' && i.text.trim()).map((i) => i.text);
      if (d.role === 'user') {
        // Runtime reminders are stored as user rows; only origin "real_user" was typed by a person.
        if (sem.origin && sem.origin !== 'real_user') continue;
        const user = toUserText(texts);
        if (user) messages.push({ ref: m.id, ts, role: 'user', text: user.text, relay: user.relay });
      } else if (d.role === 'assistant' && sem.kind !== 'timeline_event') {
        messages.push({ ref: m.id, ts, role: 'assistant', text: cleanAssistantText(texts.join('\n\n')), tools: items.map((i) => i.tool).filter(Boolean) });
      }
    }
    return buildTurns(messages);
  },
};
