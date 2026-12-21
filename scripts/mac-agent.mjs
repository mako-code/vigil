#!/usr/bin/env node
// Vigil's agent on a Mac, as a launchd agent: installed from this repository, kept current from a git ref, restarted
// by launchd. Docker on a Mac runs in a Linux VM without KVM, so sandboxes boot only in an
// agent on the Mac itself (docs/site/deploying/sandboxes.md › On a Mac with Core in a container). Vigil's own upgrader
// upgrades agents that run in containers; this does the same for this one.
//
//   node scripts/mac-agent.mjs install --core-key <Core's public key> [--port 8122] [--docker off] [--auto]
//   node scripts/mac-agent.mjs update [--ref main] [--force]   build the ref, boot it on a spare port, swap, restart
//                                   (a ref is a branch, tag or commit; `release` is the newest v* tag)
//   node scripts/mac-agent.mjs status
//   node scripts/mac-agent.mjs set docker=off|on port=8122 ref=main msb=<path> core-key=<key>
//                                   (main=<branch>: the branch releases are merged into, `main` unless set)
//   node scripts/mac-agent.mjs auto on|off      an hourly check that updates when the ref moved (launchd)
//   node scripts/mac-agent.mjs uninstall
//
// Everything lives in ~/.vigil-mac-agent (VIGIL_MAC_AGENT_DIR): app/ (an archive of the ref, and the Go agent built
// from it, app/agent/bin/vigil-agent, which launchd runs), data/ (its keys and state), agent.json (these settings),
// VERSION (the commit it runs), agent.log, update.log.
// An update builds next to the running copy and only swaps when the new copy has answered /health; when the restarted
// agent does not answer, the old copy comes back. The agent never listens beyond loopback and trusts only the Core keys
// given; Core in a container reaches it at ws://host.docker.internal:<port>.
//
// What an update of its own may take (scripts/mac-agent-guard.mjs): only a commit that contains
// the one it runs, and for `release` only a tag whose commit is on main. A tag made on a branch of work, an older
// commit or a rewritten history stops the hourly update with the reason in update.log; `update --ref <ref>` and
// `update --force` are a person's own decision. The agent is built by this Mac's own `go` (Go as agent/go.mod asks,
// `brew install go`), never another toolchain fetched (GOTOOLCHAIN=local), its modules checked against the commit's own
// go.sum (`go mod verify`, -mod=readonly). The updater itself is the ref's own scripts/mac-agent.mjs, run by Node. The
// folder is the owner's alone (0700).
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  appendFileSync,
  statSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { moveRefusal, newestRelease } from './mac-agent-guard.mjs';

const HOME = homedir();
const DIR = process.env.VIGIL_MAC_AGENT_DIR ?? join(HOME, '.vigil-mac-agent');
// another label (and VIGIL_MAC_AGENT_DIR) for a second agent beside the first, as the script's own test does
const LABEL = process.env.VIGIL_MAC_AGENT_LABEL ?? 'dev.vigil.mac-agent';
const AUTO_LABEL = `${LABEL}-update`;
const AGENTS = join(HOME, 'Library', 'LaunchAgents');
const PLIST = join(AGENTS, `${LABEL}.plist`);
const AUTO_PLIST = join(AGENTS, `${AUTO_LABEL}.plist`);
const CONFIG = join(DIR, 'agent.json');
const APP = join(DIR, 'app');
const DOMAIN = `gui/${process.getuid()}`;
const THIS_REPO = resolve(import.meta.dirname, '..');

const [cmd = 'status', ...rest] = process.argv.slice(2);
const flags = {};
const words = [];
for (let i = 0; i < rest.length; i++) {
  const a = rest[i];
  if (a.startsWith('--')) {
    const [k, v] = a.slice(2).split('=', 2);
    flags[k] = v ?? (rest[i + 1] && !rest[i + 1].startsWith('--') ? rest[++i] : true);
  } else words.push(a);
}
const quiet = !!flags.quiet;
const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const say = (...a) => console.log(`${stamp()} ${a.join(' ')}`);
const fail = (msg) => {
  console.error(`${stamp()} ${msg}`);
  process.exit(1);
};
const run = (file, args, opts = {}) => execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim();
const tryRun = (file, args) => {
  const r = spawnSync(file, args, { encoding: 'utf8' });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
};

// ---- settings ---------------------------------------------------------------------------------------------------

/** The settings (agent.json), or nothing when no agent is installed here. */
function loadConfig() {
  return existsSync(CONFIG) ? JSON.parse(readFileSync(CONFIG, 'utf8')) : undefined;
}
const saveConfig = (c) => {
  writeFileSync(CONFIG, `${JSON.stringify(c, null, 2)}\n`, { mode: 0o600 });
  chmodSync(CONFIG, 0o600);
};

/** The agent's binary in a copy of the ref. */
const BIN = (app) => join(app, 'agent/bin/vigil-agent');
/** what the binary says it is (`vigil-agent version`); an agent's /health no longer tells its version (protocol 4) */
const binVersion = (app) => {
  try {
    return execFileSync(BIN(app), ['version'], { encoding: 'utf8', timeout: 10_000 }).trim().split(/\s+/).pop();
  } catch {
    return 'unknown';
  }
};

/** Where the agent finds git, docker and go under launchd; install puts the folder of this shell's `docker` first. */
const DEFAULT_PATH = [join(HOME, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'];

/** The environment the agent runs with. */
function agentEnv(c, over = {}) {
  const env = {
    PATH: c.path ?? DEFAULT_PATH.join(':'),
    VIGIL_PORT: String(c.port),
    VIGIL_BIND: c.bind,
    VIGIL_ROOT_DIR: join(DIR, 'data'),
    VIGIL_CORE_PUBLIC_KEYS: c.core_keys,
    ...(c.msb_bin ? { VIGIL_MSB_BIN: c.msb_bin } : {}),
    // the release it runs (a v* tag), so Core sees the same version it runs and raises no mismatch
    ...(c.version ? { VIGIL_VERSION: c.version } : {}),
    ...(c.docker === 'off' ? { VIGIL_DOCKER: 'off' } : c.docker_host ? { DOCKER_HOST: c.docker_host } : {}),
    ...over,
  };
  return env;
}

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const dict = (o) =>
  Object.entries(o)
    .map(([k, v]) => `    <key>${xml(k)}</key><string>${xml(v)}</string>`)
    .join('\n');

function agentPlist(c) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Vigil's agent on this Mac (scripts/mac-agent.mjs in Vigil's repository writes this file; change it with
     "node scripts/mac-agent.mjs set …", not by hand). Code: ${xml(APP)}, keys and state: ${xml(join(DIR, 'data'))}. -->
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(BIN(APP))}</string>
  </array>
  <key>WorkingDirectory</key><string>${xml(APP)}</string>
  <key>EnvironmentVariables</key>
  <dict>
${dict(agentEnv(c))}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xml(join(DIR, 'agent.log'))}</string>
  <key>StandardErrorPath</key><string>${xml(join(DIR, 'agent.log'))}</string>
</dict>
</plist>
`;
}

function autoPlist(c) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Keeps Vigil's agent on this Mac current: every hour, "mac-agent.mjs update" from the copy it runs (so the updater is
     always the ref's own). Off: node scripts/mac-agent.mjs auto off -->
<plist version="1.0">
<dict>
  <key>Label</key><string>${AUTO_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xml(c.node)}</string>
    <string>${xml(join(APP, 'scripts/mac-agent.mjs'))}</string>
    <string>update</string>
    <string>--quiet</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${dict({ PATH: agentEnv(c).PATH, VIGIL_MAC_AGENT_DIR: DIR, VIGIL_MAC_AGENT_LABEL: LABEL })}
  </dict>
  <key>StartInterval</key><integer>3600</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>${xml(join(DIR, 'update.log'))}</string>
  <key>StandardErrorPath</key><string>${xml(join(DIR, 'update.log'))}</string>
</dict>
</plist>
`;
}

// ---- launchd ----------------------------------------------------------------------------------------------------

const pidOf = (label) => /\bpid = (\d+)/.exec(tryRun('launchctl', ['print', `${DOMAIN}/${label}`]).out)?.[1];
const loaded = (label) => tryRun('launchctl', ['print', `${DOMAIN}/${label}`]).ok;
/** write a launchd plist and (re)load it when it changed; true when it was reloaded */
const nap = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
/** bootout returns before launchd has let go of the job; a bootstrap then fails with "5: Input/output error" */
function unload(label) {
  if (!loaded(label)) return;
  tryRun('launchctl', ['bootout', `${DOMAIN}/${label}`]);
  for (let i = 0; i < 50 && loaded(label); i++) nap(200);
}
/** write a launchd plist and (re)load it when it changed; true when it was reloaded */
function writeJob(path, label, text) {
  const same = existsSync(path) && readFileSync(path, 'utf8') === text;
  if (same && loaded(label)) return false;
  mkdirSync(AGENTS, { recursive: true });
  unload(label);
  writeFileSync(path, text);
  let r;
  for (let i = 0; i < 10; i++) {
    r = tryRun('launchctl', ['bootstrap', DOMAIN, path]);
    if (r.ok || loaded(label)) return true;
    nap(500);
  }
  fail(`launchctl bootstrap ${label}: ${r.out}`);
}
function dropJob(path, label) {
  unload(label);
  rmSync(path, { force: true });
}

// ---- health -----------------------------------------------------------------------------------------------------

async function health(port, ms) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return await r.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  return undefined;
}
const freePort = () =>
  new Promise((res, rej) => {
    const s = createServer();
    s.on('error', rej);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => res(port));
    });
  });

// ---- the commands -----------------------------------------------------------------------------------------------

function current() {
  try {
    const [sha = '', ref = '', at = ''] = readFileSync(join(DIR, 'VERSION'), 'utf8').trim().split('\n');
    return { sha, ref, at };
  } catch {
    return { sha: '', ref: '', at: '' };
  }
}
/** a branch, tag or commit; `release` is the newest release's tag (the version Core's release channel has) */
const tagOf = (c, ref) =>
  ref === 'release' ? (newestRelease(run('git', ['-C', c.repo, 'tag', '--list', 'v*']).split('\n')) ?? 'no-release-tag') : ref;
const resolveRef = (c, ref) => {
  try {
    return run('git', ['-C', c.repo, 'rev-parse', '--verify', `${tagOf(c, ref)}^{commit}`]);
  } catch {
    fail(`No commit ${ref} in ${c.repo}`);
  }
};

/** one update at a time (a person's and the hourly one) */
function lock() {
  const l = join(DIR, '.update.lock');
  try {
    mkdirSync(l);
  } catch {
    const age = Date.now() - statSync(l).mtimeMs;
    if (age < 15 * 60_000) fail('Another update is running (.update.lock); try again in a moment.');
    rmSync(l, { recursive: true, force: true });
    mkdirSync(l);
  }
  const free = () => rmSync(l, { recursive: true, force: true });
  process.on('exit', free);
  for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => process.exit(130));
}

/** build the ref beside the running copy; the new copy has answered /health on a spare port when this returns */
async function build(c, sha) {
  const next = join(DIR, 'app.next');
  rmSync(next, { recursive: true, force: true });
  mkdirSync(next, { recursive: true });
  const log = join(DIR, 'update.log');
  const sh = (script, cwd) => {
    const r = spawnSync('/bin/sh', ['-c', script], { cwd, encoding: 'utf8', env: { ...process.env, PATH: agentEnv(c).PATH } });
    appendFileSync(log, `${r.stdout ?? ''}${r.stderr ?? ''}`);
    if (r.status !== 0) fail(`Failed: ${script.split(' ').slice(0, 3).join(' ')} … (see ${log})`);
  };
  sh(`git -C '${c.repo}' archive --format=tar ${sha} | tar -x -C '${next}'`);
  // the Go agent, built here from the commit (its modules against its go.sum), with the version the commit says
  sh('cd agent && GOTOOLCHAIN=local go mod verify', next);
  sh(`GOTOOLCHAIN=local GOFLAGS=-mod=readonly ${c.version ? `VIGIL_VERSION=${c.version} ` : ''}'${c.node}' scripts/agent-go.mjs`, next);
  // boot it once on a spare port, with keys of its own, before it replaces the running one
  const port = await freePort();
  const scratch = mkdtempSync(join(tmpdir(), 'vigil-mac-agent-try-'));
  const child = spawn(BIN(next), [], {
    cwd: next,
    env: agentEnv(c, { VIGIL_PORT: String(port), VIGIL_BIND: '127.0.0.1', VIGIL_ROOT_DIR: scratch }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (out += d));
  const exited = new Promise((r) => child.on('exit', () => r(undefined)));
  const h = await Promise.race([health(port, 20_000), exited]);
  child.kill('SIGTERM');
  rmSync(scratch, { recursive: true, force: true });
  if (!h?.ok) {
    appendFileSync(log, out);
    rmSync(next, { recursive: true, force: true });
    fail(`The new copy did not start (its output is in ${log}); the running agent is unchanged.`);
  }
  return { next, version: binVersion(next) };
}

async function update(c, { ref = c.ref, force = false, byHand = false } = {}) {
  lock();
  const sha = resolveRef(c, ref);
  const was = current();
  if (!force && was.sha && sha.startsWith(was.sha) && existsSync(APP)) {
    if (!quiet) say(`Up to date: ${ref} is ${sha.slice(0, 10)}.`);
    return;
  }
  // an update nobody named a ref for goes forward on the main line only (mac-agent-guard.mjs)
  if (!force && !byHand) {
    const refused = moveRefusal({ repo: c.repo, ref, sha, was: existsSync(APP) ? was.sha : '', main: c.main ?? 'main' });
    if (refused) fail(refused);
  }
  say(`Updating from ${was.sha ? was.sha.slice(0, 10) : 'nothing'} to ${ref} ${sha.slice(0, 10)}…`);
  const t0 = Date.now();
  // a release tag names the version the agent says it is; a branch or a commit leaves the package's own
  const prevVersion = c.version;
  const tag = tagOf(c, ref);
  let tagSha = '';
  try {
    tagSha = /^v\d/.test(tag) ? run('git', ['-C', c.repo, 'rev-parse', '--verify', `${tag}^{commit}`]) : '';
  } catch {}
  if (tagSha && tagSha === sha) c.version = tag.slice(1);
  else delete c.version;
  saveConfig(c);
  const { next, version } = await build(c, sha);
  const prev = join(DIR, 'app.prev');
  const pid0 = pidOf(LABEL);
  rmSync(prev, { recursive: true, force: true });
  if (existsSync(APP)) renameSync(APP, prev);
  renameSync(next, APP);
  writeFileSync(join(DIR, 'VERSION'), `${sha}\n${ref}\n${new Date().toISOString()}\n`);
  if (!writeJob(PLIST, LABEL, agentPlist(c))) tryRun('launchctl', ['kickstart', '-k', `${DOMAIN}/${LABEL}`]);
  const h = await health(c.port, 30_000);
  const pid = pidOf(LABEL);
  if (h?.ok && pid && pid !== pid0) {
    say(
      `Running ${sha.slice(0, 10)} (Vigil agent ${version}) as pid ${pid} on ${c.bind}:${c.port}, in ${Math.round((Date.now() - t0) / 1000)} s.`,
    );
    return;
  }
  // the restarted agent did not answer: the old copy comes back, with the version it said
  if (prevVersion) c.version = prevVersion;
  else delete c.version;
  saveConfig(c);
  if (existsSync(prev)) {
    rmSync(join(DIR, 'app.failed'), { recursive: true, force: true });
    renameSync(APP, join(DIR, 'app.failed'));
    renameSync(prev, APP);
    writeFileSync(join(DIR, 'VERSION'), `${was.sha}\n${was.ref}\n${was.at}\n`);
    tryRun('launchctl', ['kickstart', '-k', `${DOMAIN}/${LABEL}`]);
    const back = await health(c.port, 30_000);
    fail(
      `The updated agent did not answer on :${c.port}; put ${was.sha.slice(0, 10)} back (${back?.ok ? 'answering' : 'NOT answering either'}). Its code is in app.failed, its output in agent.log.`,
    );
  }
  fail(`The agent did not answer on :${c.port} (see ${join(DIR, 'agent.log')}).`);
}

async function status(c) {
  const v = current();
  const pid = pidOf(LABEL);
  const h = await health(c.port, 2000);
  let head = '';
  try {
    head = run('git', ['-C', c.repo, 'rev-parse', '--verify', `${tagOf(c, c.ref)}^{commit}`]);
  } catch {}
  console.log(`Vigil agent on this Mac (${DIR})`);
  console.log(
    `  runs     ${v.sha ? v.sha.slice(0, 10) : '?'} (${v.ref || '?'}, ${v.at || '?'})${head ? (head.startsWith(v.sha) ? ', current' : `; ${c.ref} is now ${head.slice(0, 10)}`) : ''}`,
  );
  console.log(`  process  ${pid ? `pid ${pid}` : 'not running'} (launchd ${LABEL})`);
  console.log(`  health   ${h?.ok ? `answers on ${c.bind}:${c.port}, version ${binVersion(APP)}` : `no answer on :${c.port}`}`);
  console.log(`  docker   ${c.docker === 'off' ? 'off (sandboxes and host only)' : (c.docker_host ?? 'default')}`);
  console.log(`  updates  ${loaded(AUTO_LABEL) ? `hourly from ${c.ref} in ${c.repo}` : 'by hand (node scripts/mac-agent.mjs auto on)'}`);
}

// ---- main -------------------------------------------------------------------------------------------------------

// the owner's alone: its keys are in data/, and what is in app/ is what runs
mkdirSync(DIR, { recursive: true, mode: 0o700 });
chmodSync(DIR, 0o700);
let c = loadConfig();

if (cmd === 'install') {
  c = {
    repo: THIS_REPO,
    ref: 'main',
    node: process.execPath.startsWith('/opt/homebrew/Cellar/') ? '/opt/homebrew/bin/node' : process.execPath,
    port: 8122,
    bind: '127.0.0.1',
    docker: 'on',
    ...(c ?? {}),
    ...(flags.port ? { port: Number(flags.port) } : {}),
    ...(flags.ref ? { ref: flags.ref } : {}),
    ...(flags.repo ? { repo: resolve(flags.repo) } : {}),
    ...(flags['core-key'] ? { core_keys: flags['core-key'] } : {}),
    ...(flags.msb ? { msb_bin: flags.msb } : {}),
    ...(flags.docker ? { docker: flags.docker === 'off' ? 'off' : 'on' } : {}),
  };
  if (!c.core_keys) fail("Give Core's public key: --core-key <key> (Settings › Core in Vigil; copying the fingerprint copies the key).");
  if (!c.msb_bin) {
    const found = [join(HOME, '.local/bin/msb'), join(HOME, '.microsandbox/bin/msb')].find((p) => existsSync(p));
    if (found) c.msb_bin = found;
  }
  if (!c.path) {
    const docker = tryRun('sh', ['-c', 'command -v docker']);
    const dir = docker.ok && docker.out.startsWith('/') ? dirname(docker.out) : '';
    if (dir && !DEFAULT_PATH.includes(dir)) c.path = [dir, ...DEFAULT_PATH].join(':');
  }
  if (c.docker !== 'off' && !c.docker_host) {
    // the socket of the Docker this shell's `docker` talks to (its current context)
    const host = tryRun('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
    if (host.ok && host.out.startsWith('unix://') && existsSync(host.out.slice('unix://'.length))) c.docker_host = host.out;
  }
  saveConfig(c);
  await update(c, { force: !existsSync(APP) });
  writeJob(PLIST, LABEL, agentPlist(c));
  if (flags.auto) writeJob(AUTO_PLIST, AUTO_LABEL, autoPlist(c));
  await status(c);
} else {
  if (!c) fail(`No agent installed in ${DIR}. Install: node scripts/mac-agent.mjs install --core-key <key>`);
  if (!existsSync(CONFIG)) saveConfig(c);
  if (cmd === 'update') {
    await update(c, {
      ref: typeof flags.ref === 'string' ? flags.ref : c.ref,
      force: !!flags.force,
      byHand: typeof flags.ref === 'string',
    });
  } else if (cmd === 'status') {
    await status(c);
  } else if (cmd === 'set') {
    const keys = {
      docker: 'docker',
      port: 'port',
      ref: 'ref',
      main: 'main',
      msb: 'msb_bin',
      'core-key': 'core_keys',
      repo: 'repo',
      'docker-host': 'docker_host',
    };
    for (const w of words) {
      const at = w.indexOf('=');
      const [k, v] = at < 0 ? [w, undefined] : [w.slice(0, at), w.slice(at + 1)];
      if (!keys[k] || v === undefined)
        fail(`Not a setting: ${w} (docker=off|on, port=, ref=, main=, msb=, core-key=, repo=, docker-host=)`);
      c[keys[k]] =
        k === 'port' ? Number(v) : k === 'docker' ? (/^(off|0|false|no)$/i.test(v) ? 'off' : 'on') : k === 'repo' ? resolve(v) : v;
    }
    saveConfig(c);
    const pid0 = pidOf(LABEL);
    if (writeJob(PLIST, LABEL, agentPlist(c))) {
      const h = await health(c.port, 30_000);
      if (!h?.ok || pidOf(LABEL) === pid0)
        fail(`Restarted with the new settings, but no answer on :${c.port} (see ${join(DIR, 'agent.log')}).`);
      say(`Restarted with the new settings; answers on ${c.bind}:${c.port}.`);
    } else say('Nothing changed.');
    if (loaded(AUTO_LABEL)) writeJob(AUTO_PLIST, AUTO_LABEL, autoPlist(c));
  } else if (cmd === 'auto') {
    if (words[0] === 'off') {
      dropJob(AUTO_PLIST, AUTO_LABEL);
      say('Hourly updates off.');
    } else {
      writeJob(AUTO_PLIST, AUTO_LABEL, autoPlist(c));
      say(`Hourly updates on: from ${c.ref} in ${c.repo} (log: ${join(DIR, 'update.log')}).`);
    }
  } else if (cmd === 'uninstall') {
    dropJob(AUTO_PLIST, AUTO_LABEL);
    dropJob(PLIST, LABEL);
    say(`Stopped and removed the launchd jobs. Its files stay in ${DIR} (keys in data/); remove them with: rm -rf ${DIR}`);
  } else {
    fail(`Unknown command ${cmd}. Commands: install, update, status, set, auto on|off, uninstall.`);
  }
}
