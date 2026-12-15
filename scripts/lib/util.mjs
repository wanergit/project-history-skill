// Small shared helpers: hashing, timestamp normalization, formatting, arg parsing.
import crypto from 'node:crypto';

export function sha1(input) {
  return crypto.createHash('sha1').update(typeof input === 'string' ? input : JSON.stringify(input)).digest('hex');
}

function fromNumeric(n) {
  const abs = Math.abs(n);
  if (abs < 1e11) return Math.round(n * 1000); // seconds
  if (abs < 1e14) return Math.round(n); // milliseconds
  return Math.round(n / 1e6); // microseconds / nanoseconds
}

// Agents disagree on units: Codex stores seconds, the others milliseconds.
export function toMs(v) {
  if (v == null || v === '') return null;
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.getTime();
  if (typeof v === 'string') {
    const s = v.trim();
    if (/^\d+(\.\d+)?$/.test(s)) return fromNumeric(Number(s));
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : t;
  }
  if (typeof v === 'number' && Number.isFinite(v)) return fromNumeric(v);
  return null;
}

const pad = (n) => String(n).padStart(2, '0');
const day = (ts) => new Date(ts);

export function fmtDate(ts) {
  if (ts == null) return '';
  const d = day(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function fmtTime(ts) {
  const d = day(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function fmtDateTime(ts) {
  return ts == null ? '' : `${fmtDate(ts)} ${fmtTime(ts)}`;
}

export function fmtMonth(ts) {
  const d = day(ts);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

export function fmtRange(from, to) {
  if (from == null || to == null) return '';
  const a = fmtDate(from);
  const b = fmtDate(to);
  if (a === b) return a;
  return a.slice(0, 5) === b.slice(0, 5) ? `${a} ~ ${b.slice(5).replace(/^-/, '')}` : `${a} ~ ${b}`;
}

export function fmtRelative(ts, now = Date.now()) {
  if (ts == null) return '';
  const diff = now - ts;
  if (diff < 60_000) return '刚刚';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`;
  return fmtDate(ts);
}

// `--key value`, `--key=value`, `--flag`, `-k value`; positional args land in `_`.
export function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') {
      out._.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--') && a.length > 2) {
      const eq = a.indexOf('=');
      if (eq !== -1) {
        out.flags[a.slice(2, eq)] = a.slice(eq + 1);
        continue;
      }
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        out.flags[key] = next;
        i++;
      } else {
        out.flags[key] = true;
      }
    } else if (a.startsWith('-') && a.length > 1) {
      const key = a.slice(1);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('-')) {
        out.flags[key] = next;
        i++;
      } else {
        out.flags[key] = true;
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

export function flagStr(flags, ...names) {
  for (const n of names) {
    const v = flags[n];
    if (v !== undefined && v !== true && v !== false) return String(v);
  }
  return null;
}

export function flagInt(flags, name, fallback) {
  const v = flags[name];
  if (v === undefined || v === true) return fallback;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
}

export function clip(text, max) {
  if (text == null) return '';
  const s = String(text);
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n…（已截断，原文共 ${s.length} 字）`;
}

/**
 * Head + tail excerpt: the conclusion of a long reply usually sits at the end, so cut out the middle.
 */
export function excerpt(text, head = 900, tail = 300) {
  const s = String(text ?? '');
  if (s.length <= head + tail + 40) return s;
  return `${s.slice(0, head)}\n…（中略 ${s.length - head - tail} 字）…\n${s.slice(-tail)}`;
}

export function short(text, max) {
  const s = String(text ?? '').replace(/\s+/g, ' ');
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

export function safeJson(text, fallback = null) {
  if (typeof text !== 'string') return text ?? fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function uniq(list) {
  return [...new Set(list)];
}

export function errorMessage(e) {
  return e instanceof Error ? e.message : String(e);
}

export function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}
