// Shared turn assembly for every adapter.
import fs from 'node:fs';

/**
 * Group a chronological list of messages into turns: a user message opens a turn and the assistant
 * messages after it belong to it. The last non-empty assistant text is taken as the final reply.
 * Adapters that know their turn boundaries tag messages with `turn`; the id changing starts a new
 * turn even when the user message of that turn was injected and dropped.
 * Message shape: { ref, ts, role: 'user' | 'assistant', text, relay?, turn?, tools? }.
 */
export function buildTurns(messages) {
  const turns = [];
  let cur = null;
  let curTurn;
  for (const m of messages) {
    if (!m || m.ts == null) continue;
    const startsTurn = m.role === 'user' || (m.turn !== undefined && m.turn !== curTurn);
    if (startsTurn) {
      if (cur) turns.push(cur);
      cur = { ref: m.ref, ts: m.ts, user: m.role === 'user' ? m.text : '', relay: !!m.relay, assistant: '', steps: 0, toolCalls: 0, tools: [] };
      curTurn = m.turn;
      // A turn can start with the assistant when its prompt was injected and dropped (Codex turns).
      if (m.role === 'assistant') {
        cur.steps = 1;
        cur.assistant = m.text || '';
        for (const t of m.tools || []) {
          cur.toolCalls++;
          if (t && !cur.tools.includes(t)) cur.tools.push(t);
        }
      }
    } else if (cur) {
      cur.steps++;
      if (m.text) cur.assistant = m.text;
      for (const t of m.tools || []) {
        cur.toolCalls++;
        if (t && !cur.tools.includes(t) && cur.tools.length < 12) cur.tools.push(t);
      }
    }
  }
  if (cur) turns.push(cur);
  return turns;
}

/** Read only the first chunk of a (possibly large) transcript, e.g. to learn its working directory. */
export function readHead(file, bytes = 256 * 1024) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/** Parse the JSON object on every line of a transcript; unparsable lines are skipped. */
export function parseJsonl(text) {
  const out = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    try {
      out.push({ line: i + 1, obj: JSON.parse(line) });
    } catch {
      // not JSON (or a torn line); ignore
    }
  }
  return out;
}
