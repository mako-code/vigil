/**
 * Core's log: one line per event, written as Core's agent writes its own (Go's slog), so one log reads as one:
 *
 *   time=2026-12-01T10:28:36.998+01:00 level=INFO msg="Pinned web-1's key 5f3a…"
 *
 * VIGIL_LOG_FORMAT=json writes one JSON object per line instead (for a log collector). VIGIL_LOG_LEVEL (debug, info,
 * warn or error; info when unset) is the least a line must be to be written. An error's stack is written only under
 * debug, unless the caller hands it over as a field (an unexpected error an API call met: faults.ts). Warnings and
 * errors go to stderr, the rest to stdout.
 */
type Level = 'debug' | 'info' | 'warn' | 'error';
export type LogFields = Record<string, unknown>;

const RANK: Record<Level, number> = { debug: 0, info: 1, warn: 2, error: 3 };

const least = (): Level => {
  const v = (process.env.VIGIL_LOG_LEVEL ?? '').toLowerCase();
  return v in RANK ? (v as Level) : 'info';
};
const json = () => (process.env.VIGIL_LOG_FORMAT ?? '').toLowerCase() === 'json';

/** RFC 3339 with milliseconds and the local offset, as slog writes it. */
function stamp(d = new Date()): string {
  const pad = (n: number, w = 2) => String(Math.abs(n)).padStart(w, '0');
  const off = -d.getTimezoneOffset();
  const zone = off === 0 ? 'Z' : `${off > 0 ? '+' : '-'}${pad(Math.trunc(off / 60))}:${pad(off % 60)}`;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}${zone}`;
}

/** A value as slog's text handler writes it: bare when it can be, quoted when it holds a space, `=`, `"` or a control character. */
function text(v: unknown): string {
  const s =
    typeof v === 'string' ? v : v instanceof Error ? v.message : typeof v === 'object' && v !== null ? JSON.stringify(v) : String(v);
  return s === '' || /[\s="\\\u0000-\u001f\u007f]/.test(s) ? JSON.stringify(s) : s;
}

function write(level: Level, msg: string, fields: LogFields = {}) {
  if (RANK[level] < RANK[least()]) return;
  const entries = Object.entries(fields).filter(([, v]) => v !== undefined);
  const line = json()
    ? JSON.stringify({
        time: stamp(),
        level: level.toUpperCase(),
        msg,
        ...Object.fromEntries(entries.map(([k, v]) => [k, v instanceof Error ? v.message : v])),
      })
    : [`time=${stamp()}`, `level=${level.toUpperCase()}`, `msg=${text(msg)}`, ...entries.map(([k, v]) => `${k}=${text(v)}`)].join(' ');
  (RANK[level] >= RANK.warn ? process.stderr : process.stdout).write(`${line}\n`);
}

/** What went wrong, as fields: its message, and its stack under debug. */
function cause(e: unknown): LogFields {
  if (e === undefined) return {};
  if (!(e instanceof Error)) return { err: e };
  return { err: e.message, ...(least() === 'debug' && e.stack ? { stack: e.stack } : {}) };
}

export const log = {
  debug: (msg: string, fields?: LogFields) => write('debug', msg, fields),
  info: (msg: string, fields?: LogFields) => write('info', msg, fields),
  warn: (msg: string, e?: unknown, fields?: LogFields) => write('warn', msg, { ...cause(e), ...fields }),
  error: (msg: string, e?: unknown, fields?: LogFields) => write('error', msg, { ...cause(e), ...fields }),
};

/** A line of Core's own agent, kept as the agent wrote it, marked as the agent's (in JSON, a field of its object). */
export function agentLine(line: string) {
  if (json()) {
    try {
      const o = JSON.parse(line) as unknown;
      if (o && typeof o === 'object' && !Array.isArray(o)) return void process.stdout.write(`${JSON.stringify({ ...o, src: 'agent' })}\n`);
    } catch {
      // not the agent's JSON (a line it wrote before its logger was set up): written as Core's own, from the agent
    }
    return write('info', line, { src: 'agent' });
  }
  process.stdout.write(`agent: ${line}\n`);
}
