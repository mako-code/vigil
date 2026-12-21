/**
 * The script host: the Node process a workflow's script step runs in (docs/site/automation/workflows.md › Scripts).
 *
 * Core starts it with this file and writes the run's spec to its stdin, once: where Core answers, the key made for
 * this step alone, the inputs, what started the run and the script's file. The key never touches the environment, the
 * command line or a file; it lives in the closure below, which the script cannot reach. Then the script is imported
 * as it was written (no wrapper around it: its line numbers are the editor's) with these ready as globals:
 *
 *   vigil    read / write / execute / executeAndWait / waitForRun / coreVersion: Vigil's API as the run's key
 *   inputs   the run's inputs, frozen (the workflow's defaults under what the run was given)
 *   trigger  what started it: { kind: 'manual' | 'schedule' | 'webhook' | 'event' | 'workflow', … }
 *   YAML     parse / stringify / parseAll
 *   log      log(…), log.warn(…), log.error(…)
 *
 * How it ended goes back on file descriptor 3, never on stdout: nothing when the script ran to its end, one JSON line
 * when it stopped ({ kind: 'call', call, status, message } for a call Core refused, { kind: 'threw', message, line }
 * for anything else). Core says it in its own words; what the script prints is the script's own.
 */
import { realpathSync, writeSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import * as Y from 'yaml';

interface Spec {
  url: string;
  key: string;
  secret: string;
  file: string;
  inputs: Record<string, unknown>;
  trigger: Record<string, unknown>;
}

/** A call Core answered with an error: which call, its status, what Core said and its whole answer. */
class CallRefused extends Error {
  call: string;
  status: number;
  result: unknown;
  constructor(call: string, status: number, message: string, result: unknown) {
    super(message);
    this.name = 'CallRefused';
    this.call = call;
    this.status = status;
    this.result = result;
  }
}

const report = (o: Record<string, unknown>) => {
  try {
    writeSync(3, `${JSON.stringify(o)}\n`);
  } catch {
    // no channel (run by hand): the exit code says it
  }
};

async function readSpec(): Promise<Spec> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString('utf8')) as Spec;
}

/** The client, holding the key in its closure; fetch is taken now, so a script that replaces it sees no call of ours. */
function client(spec: Spec) {
  const send = globalThis.fetch;
  const base = spec.url;
  const headers = { 'content-type': 'application/json', 'x-api-key': spec.key, 'x-api-secret': spec.secret };
  spec.key = '';
  spec.secret = '';
  const call = async (name: string, params: unknown = {}) => {
    const r = await send(`${base}/api/v1/${encodeURIComponent(name)}`, { method: 'POST', headers, body: JSON.stringify(params ?? {}) });
    const text = await r.text();
    let data: unknown = text;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      // not JSON: the text is the answer
    }
    if (!r.ok) {
      const said = data && typeof data === 'object' && 'error' in data ? String((data as { error: unknown }).error) : text;
      throw new CallRefused(name, r.status, said || r.statusText, data);
    }
    return data as any;
  };
  const waitForRun = async (id: string, o: { intervalMs?: number; timeoutMs?: number } = {}) => {
    const until = o.timeoutMs ? Date.now() + o.timeoutMs : Infinity;
    for (;;) {
      const u = await call('GetRun', { id });
      if (u?.status === 'Complete') return u;
      if (Date.now() > until) throw new Error(`Run ${id} did not finish within ${o.timeoutMs} ms`);
      await new Promise((res) => setTimeout(res, o.intervalMs ?? 500));
    }
  };
  return Object.freeze({
    read: call,
    write: call,
    execute: call,
    /** start an execution and wait for it: its finished run (`success` says how it went) */
    executeAndWait: async (name: string, params?: unknown, o?: { timeoutMs?: number }) => waitForRun((await call(name, params)).id, o),
    waitForRun,
    coreVersion: async () => (await call('GetVersion')).version as string,
  });
}

/** The line of the script an error came from, read off its stack (the script's file is named in it). */
function lineOf(e: unknown, file: string): number | undefined {
  const href = pathToFileURL(file).href;
  const text = `${(e as Error)?.stack ?? ''}\n${(e as Error)?.message ?? ''}`;
  const at = text.indexOf(`${href}:`);
  if (at < 0) return undefined;
  const m = /^:(\d+)/.exec(text.slice(at + href.length));
  return m ? Number(m[1]) : undefined;
}

function stopped(e: unknown, file: string) {
  if (e instanceof CallRefused) {
    report({ kind: 'call', call: e.call, status: e.status, message: e.message.slice(0, 2000) });
    if (e.result && typeof e.result === 'object') console.error(JSON.stringify(e.result, null, 2));
    return;
  }
  const message = e instanceof Error ? e.message : String(e);
  report({ kind: 'threw', message: message.slice(0, 2000), line: lineOf(e, file) });
  // the stack, with the script's own file said as "script" (where it lives on Core's host is not the script's business)
  const stack = e instanceof Error && e.stack ? e.stack.split(pathToFileURL(file).href).join('script') : '';
  if (stack) console.error(stack);
}

const spec = await readSpec();
// as the stack names it (a temporary folder is often a link to another, as on macOS)
const file = realpathSync(spec.file);
const vigil = client(spec);
const log = Object.assign((...a: unknown[]) => console.log(...a), {
  info: (...a: unknown[]) => console.log(...a),
  warn: (...a: unknown[]) => console.warn(...a),
  error: (...a: unknown[]) => console.error(...a),
});
const YAML = Object.freeze({
  parse: Y.parse,
  stringify: Y.stringify,
  parseAll: (s: string) => Y.parseAllDocuments(s).map((d) => d.toJS()),
});
const deepFreeze = <T>(v: T): T => {
  if (v && typeof v === 'object') {
    for (const x of Object.values(v)) deepFreeze(x);
    Object.freeze(v);
  }
  return v;
};
Object.assign(globalThis, {
  vigil,
  inputs: deepFreeze(spec.inputs ?? {}),
  trigger: deepFreeze(spec.trigger ?? { kind: 'manual' }),
  YAML,
  log,
});

let ended = false;
const fail = (e: unknown) => {
  if (ended) return;
  ended = true;
  stopped(e, file);
  process.exit(1);
};
process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
try {
  await import(pathToFileURL(file).href);
} catch (e) {
  fail(e);
}
