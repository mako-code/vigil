/**
 * A stand-in for microsandbox's `msb` that keeps state, for tests on hosts without KVM (CI, the test Docker). Its
 * sandboxes live in <dir>/state.json; every call's argv is logged to <dir>/calls (one JSON array a line). It answers
 * the way msb 0.7.11 did when measured on macOS and the 0.7.16 sources describe: the same JSON shapes for ls, ps,
 * metrics, inspect and logs --json, the same doctor lines, `run -d` running its command once (a start boots it idle).
 *
 * `exec` really runs the `sh -c` script on this machine, with the sandbox's environment (from its --runtime-conf) and
 * its workdir mapped to a folder under <dir>: output, exit codes and streaming can be tested end to end. `exec -t`
 * runs an interactive sh the same way (terminals). Each exec's output is also appended to the sandbox's log, as msb
 * captures every session. A test can crash a sandbox (`crash(name)`), or make the listing fail (`failListing`).
 */
import fs from 'node:fs';
import path from 'node:path';

interface FakeSandbox {
  name: string;
  image: string;
  status: string;
  cpus: number;
  memory: number;
  root_disk: number | null;
  workdir: string | null;
  command: string[] | null;
  env: Record<string, string>;
  labels: Record<string, string>;
  ports: string[];
  mounts: string[];
  net: { default_egress: string | null; rules: string[] };
  idle_timeout: string | null;
  max_duration: string | null;
  created_at: string;
  booted_at: number;
  logs: { t: string; s: string; d: string; id: number }[];
  jobs: string[][];
  /** --script-path NAME:PATH at create: what each file held when msb read it (msb keeps it, at /.msb/scripts/NAME) */
  scripts?: Record<string, string>;
}
export interface FakeState {
  version: string;
  sandboxes: Record<string, FakeSandbox>;
  /** what each --runtime-conf file held when msb read it (the agent removes the file after) */
  confs: string[];
}

export function fakeMsb(dir: string, o: { version?: string } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'state.json');
  if (!fs.existsSync(file))
    fs.writeFileSync(file, JSON.stringify({ version: o.version ?? '0.7.16', sandboxes: {}, confs: [] } satisfies FakeState));
  const bin = path.join(dir, 'msb');
  fs.writeFileSync(
    bin,
    `#!${process.execPath}
const fs = require('fs'), path = require('path'), cp = require('child_process');
const dir = ${JSON.stringify(dir)}, file = path.join(dir, 'state.json');
const a = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'calls'), JSON.stringify(a) + '\\n');
const load = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (s) => { const t = file + '.' + process.pid; fs.writeFileSync(t, JSON.stringify(s)); fs.renameSync(t, file); };
const lockDir = path.join(dir, 'lock');
const lock = () => { for (let i = 0; ; i++) { try { fs.mkdirSync(lockDir); return; } catch { if (i > 4000) return; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2); } } };
const unlock = () => { try { fs.rmdirSync(lockDir); } catch {} };
process.on('exit', unlock);
const out = (j) => { process.stdout.write(JSON.stringify(j, null, 2) + '\\n'); process.exit(0); };
const fail = (msg, code = 1) => { process.stderr.write('Error: ' + msg + '\\n'); process.exit(code); };
const opt = (...f) => { for (const x of f) { const i = a.indexOf(x); if (i >= 0 && i < a.indexOf('--') || (i >= 0 && a.indexOf('--') < 0)) return a[i + 1]; } return undefined; };
const all = (f) => { const r = []; const end = a.indexOf('--') < 0 ? a.length : a.indexOf('--'); for (let i = 0; i < end; i++) if (a[i] === f) r.push(a[i + 1]); return r; };
const now = () => new Date().toISOString();
const log = (v, s, d) => { v.logs.push({ t: now(), s, d, id: v.logs.length ? v.logs[v.logs.length - 1].id : 1 }); };
const guestDir = (v) => { const d = path.join(dir, 'guest', v.name, (v.workdir || '/').replace(/^\\/+/, '')); fs.mkdirSync(d, { recursive: true }); return d; };
let s = load();
switch (a[0]) {
  case '--version': console.log('msb ' + s.version); break;
  case 'doctor':
    console.log('  \\u2022 Platform            Linux x86_64\\n  \\u2022 Version             v' + s.version + '\\n  \\u2713 msb                 ' + process.argv[1] + '\\n  \\u2713 libkrunfw           /usr/local/lib/libkrunfw.so.5\\n  \\u2713 KVM device          /dev/kvm\\nwarn: MSB_HOME does not support reflink clones\\n  \\u2192 clone=auto will use independent sparse copies for flat sandbox roots\\n  \\u2713 Host setup is ready.');
    break;
  case 'ls':
    if (fs.existsSync(path.join(dir, 'fail-ls'))) fail('database is locked');
    out(Object.values(s.sandboxes).map((v) => ({ created_at: v.created_at, image: v.image, name: v.name, status: v.status })));
  case 'ps': {
    if (fs.existsSync(path.join(dir, 'fail-ls'))) fail('database is locked');
    const row = (v) => ({ command: JSON.stringify(v.command ? v.command.join(' ') : '/bin/sh'), cpus: v.cpus, image: v.image, max_cpus: v.cpus, max_memory_mib: v.memory, memory_mib: v.memory, name: v.name, ports: v.ports.map((p) => { const m = p.split(':'); const [bind, host, guest] = m.length === 3 ? m : ['127.0.0.1', m[0], m[1]]; const [g, proto] = guest.split('/'); return bind + ':' + host + '->' + g + '/' + (proto || 'tcp'); }), status: v.status, thp: 'madvise' });
    const named = a[1] && !a[1].startsWith('-') ? a[1] : null;
    if (named) { const v = s.sandboxes[named]; if (!v) fail("sandbox not found: '" + named + "'"); out(row(v)); }
    out(Object.values(s.sandboxes).filter((v) => a.includes('-a') || v.status === 'Running').map(row));
  }
  case 'create': case 'run': {
    lock(); s = load();
    const dash = a.indexOf('--');
    const name = opt('--name', '-n');
    if (!name) fail('a name is required');
    if (s.sandboxes[name] && !a.includes('--replace')) fail("sandbox already exists: '" + name + "'");
    const conf = opt('--runtime-conf');
    let env = {};
    if (conf) { const text = fs.readFileSync(conf, 'utf8'); s.confs.push(text); env = JSON.parse(text).env || {}; }
    for (const e of all('-e')) { const i = e.indexOf('='); env[e.slice(0, i)] = e.slice(i + 1); }
    const labels = {}; for (const l of all('--label')) { const i = l.indexOf('='); labels[i < 0 ? l : l.slice(0, i)] = i < 0 ? '' : l.slice(i + 1); }
    const image = a[dash > 0 ? dash - 1 : a.length - 1];
    if (/^fail\\//.test(image)) fail('registry error: manifest unknown: ' + image);
    process.stderr.write('  Pulling ' + image + '\\n');
    const scripts = {}; for (const sp of all('--script-path')) { const i = sp.indexOf(':'); scripts[sp.slice(0, i)] = fs.readFileSync(sp.slice(i + 1), 'utf8'); }
    const v = { scripts, name, image, status: 'Running', cpus: Number(opt('-c', '--cpus') || 1), memory: parseInt(opt('-m', '--memory') || '512'), root_disk: opt('--root-disk') ? parseInt(opt('--root-disk')) : null, workdir: opt('-w', '--workdir') || null, command: dash > 0 ? a.slice(dash + 1) : null, env, labels, ports: all('-p'), mounts: all('-v'), net: { default_egress: opt('--net-default-egress') || null, rules: all('--net-rule') }, idle_timeout: opt('--idle-timeout') || null, max_duration: opt('--max-duration') || null, created_at: now(), booted_at: Date.now(), logs: [], jobs: [] };
    log(v, 'system', '--- sandbox started ---\\n');
    if (a[0] === 'run' && v.command) { log(v, 'stdout', 'started: ' + v.command.join(' ') + '\\n'); v.jobs.push(v.command); }
    s.sandboxes[name] = v; save(s);
    process.stderr.write('  \\u2713 ' + (a[0] === 'run' ? 'Started' : 'Created') + '             ' + name + '\\n');
    if (a[0] === 'run') console.log(name);
    break;
  }
  case 'start': case 'stop': case 'restart': {
    lock(); s = load();
    const name = a[a.length - 1], v = s.sandboxes[name];
    if (!v) fail("sandbox not found: '" + name + "'");
    if (a[0] === 'start' && v.status === 'Running') fail('cannot start sandbox: already running');
    if (a[0] === 'stop' && v.status !== 'Running') fail("sandbox '" + name + "' is not running (status: " + v.status + ')');
    // a boot runs nothing: msb runs a sandbox's command only when it makes it
    v.status = a[0] === 'stop' ? 'Stopped' : 'Running';
    v.jobs = [];
    if (a[0] !== 'stop') { v.booted_at = Date.now(); log(v, 'system', '--- sandbox started ---\\n'); }
    save(s);
    process.stderr.write('  \\u2713 ' + { start: 'Started', stop: 'Stopped', restart: 'Restarted' }[a[0]] + '             ' + name + '\\n');
    break;
  }
  case 'rm': {
    lock(); s = load();
    const name = a[a.length - 1], v = s.sandboxes[name];
    if (!v) fail("sandbox not found: '" + name + "'");
    if (v.status === 'Running' && !a.includes('--force') && !a.includes('-f')) fail("sandbox still running: cannot remove sandbox '" + name + "': still running");
    delete s.sandboxes[name]; save(s);
    process.stderr.write('  \\u2713 Removed             ' + name + '\\n');
    break;
  }
  case 'exec': {
    const dash = a.indexOf('--');
    const name = a[dash - 1], v = s.sandboxes[name];
    if (!v) fail("sandbox not found: '" + name + "'");
    if (v.status !== 'Running') fail("sandbox '" + name + "' is not running");
    const cmd = a.slice(dash + 1), pre = a.slice(0, dash);
    if (pre.includes('-d') || pre.includes('--detach')) { lock(); s = load(); s.sandboxes[name].jobs.push(cmd); log(s.sandboxes[name], 'stdout', 'job: ' + cmd.join(' ') + '\\n'); save(s); console.log('job_' + Date.now().toString(16)); break; }
    const wd = opt('-w', '--workdir');
    const cwd = guestDir({ ...v, workdir: wd || v.workdir });
    const tmp = path.join(dir, 'guest', v.name, 'tmp'); fs.mkdirSync(tmp, { recursive: true });
    const env = { PATH: process.env.PATH, HOME: cwd, TMPDIR: tmp, ...v.env };
    for (const e of all('-e')) { const i = e.indexOf('='); env[e.slice(0, i)] = e.slice(i + 1); }
    if (pre.includes('-t') || pre.includes('--tty')) {
      const r = cp.spawnSync(cmd[0], cmd.slice(1), { stdio: 'inherit', cwd, env });
      process.exit(r.status === null ? 137 : r.status);
    }
    const t = opt('--timeout');
    // a command (or a script to write) may come on stdin, as msb passes it into the sandbox
    const child = cp.spawn(cmd[0], cmd.slice(1), { stdio: [pre.includes('--no-stdin') ? 'ignore' : 'inherit', 'pipe', 'pipe'], cwd, env });
    let captured = [];
    child.stdout.on('data', (d) => { process.stdout.write(d); captured.push(['stdout', String(d)]); });
    child.stderr.on('data', (d) => { process.stderr.write(d); captured.push(['stderr', String(d)]); });
    let timer = t ? setTimeout(() => { child.kill('SIGKILL'); }, parseInt(t) * 1000) : null;
    child.on('close', (code, sig) => {
      if (timer) clearTimeout(timer);
      lock(); s = load(); const w = s.sandboxes[name]; if (w) { for (const [src, d] of captured) log(w, src, d); save(s); } unlock();
      if (sig) { process.stderr.write('Error: command timed out\\n'); process.exit(1); }
      process.exit(code ?? 1);
    });
    break;
  }
  case 'logs': {
    const name = a[1], v = s.sandboxes[name];
    if (!v) fail("sandbox not found: '" + name + "'");
    const src = (opt('--source') || 'stdout,stderr,output').split(',');
    const pick = (ls) => ls.filter((l) => src.includes('all') || src.includes(l.s));
    const show = (l) => a.includes('--json') ? JSON.stringify({ d: l.d, e: null, id: l.id, s: l.s, t: l.t }) : l.d.replace(/\\n$/, '');
    const tail = Number(opt('--tail') || 0);
    let ls = pick(v.logs);
    if (tail) ls = ls.slice(-tail);
    for (const l of ls) console.log(show(l));
    if (a.includes('-f') || a.includes('--follow')) {
      let seen = v.logs.length;
      const tick = () => {
        const w = load().sandboxes[name];
        if (!w || w.status !== 'Running') process.exit(0);
        for (const l of pick(w.logs.slice(seen))) console.log(show(l));
        seen = w.logs.length;
        setTimeout(tick, 100);
      };
      setTimeout(tick, 100);
    }
    break;
  }
  case 'metrics': {
    const name = a[1], v = s.sandboxes[name];
    if (!v) fail("sandbox not found: '" + name + "'");
    out({ cpu_percent: v.status === 'Running' ? 12.5 : 0, cpus: v.cpus, disk_read_bytes: 1803264, disk_write_bytes: 118784, memory_available_bytes: v.memory * 1048576 - 50860032, memory_bytes: 50860032, memory_host_resident_bytes: 29212672, memory_limit_bytes: v.memory * 1048576, name, net_rx_bytes: 2048, net_tx_bytes: 666, state: v.status === 'Running' ? 'running' : 'exited', timestamp: now(), upper_free_bytes: 4135198720, upper_host_allocated_bytes: 3915776, upper_used_bytes: 57344, uptime_secs: (Date.now() - v.booted_at) / 1000, vcpu_time_ns: 89960000 });
  }
  case 'inspect': {
    const name = a[1], v = s.sandboxes[name];
    if (!v) fail("sandbox not found: '" + name + "'");
    const config = { env: [{ key: 'PATH', value: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin' }, ...Object.entries(v.env).map(([key, value]) => ({ key, value }))], image: { Oci: { reference: v.image, root_disk: { kind: 'managed', size_mib: v.root_disk || 4096 } } }, labels: v.labels, lifecycle: { ephemeral: false, idle_timeout_secs: v.idle_timeout ? parseInt(v.idle_timeout) * 60 : null, max_duration_secs: v.max_duration ? parseInt(v.max_duration) * 60 : null }, name, network: { enabled: true, ports: v.ports }, resources: { cpus: v.cpus, max_cpus: v.cpus, memory_mib: v.memory, max_memory_mib: v.memory }, runtime: { cmd: v.command, workdir: v.workdir || '/' } };
    out({ name, status: v.status, config, active_config: config, created_at: v.created_at, updated_at: v.created_at });
  }
  default: fail('unrecognized subcommand ' + JSON.stringify(a[0]), 2);
}
`,
    { mode: 0o755 },
  );
  const state = (): FakeState => JSON.parse(fs.readFileSync(file, 'utf8'));
  const save = (s: FakeState) => {
    fs.writeFileSync(`${file}.t`, JSON.stringify(s));
    fs.renameSync(`${file}.t`, file);
  };
  return {
    bin,
    dir,
    state,
    save,
    /** a sandbox stops (or crashes) on its own, as msb would list it next */
    crash: (name: string, status: 'Crashed' | 'Stopped' = 'Crashed') => {
      const s = state();
      const v = s.sandboxes[name];
      if (v) {
        v.status = status;
        save(s);
      }
    },
    /** a terminal session's line, as msb logs a `msb exec -t` (source `output`, its own session id) */
    session: (name: string, text: string, id = 9) => {
      const s = state();
      s.sandboxes[name]?.logs.push({ t: new Date().toISOString(), s: 'output', d: `${text}\r\n`, id });
      save(s);
    },
    failListing: (on: boolean) =>
      on ? fs.writeFileSync(path.join(dir, 'fail-ls'), '') : fs.rmSync(path.join(dir, 'fail-ls'), { force: true }),
    calls: (): string[][] =>
      fs.existsSync(path.join(dir, 'calls'))
        ? fs
            .readFileSync(path.join(dir, 'calls'), 'utf8')
            .split('\n')
            .filter(Boolean)
            .map((l) => JSON.parse(l) as string[])
        : [],
  };
}
