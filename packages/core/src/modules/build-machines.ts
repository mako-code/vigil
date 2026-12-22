/**
 * Build machines (Settings › Build machines): where a build runs when it is not a server of the fleet. Reusable, kept by
 * admins, named (the name is what a build's `build_machine` says, and stays):
 *
 *   agent  a Vigil agent at an address, dialled with Core's key for each build (its key pinned at first contact);
 *   aws    an EC2 instance started for each build and terminated after it (SigV4 by hand, no SDK; Core's AWS
 *          credentials from its environment).
 *
 * Core hands a build machine the build's git and registry tokens and resolved secrets, and an aws one spends Core's AWS
 * account: only admins make, change or remove one, and a build runs on it only when an admin set the build up, unless
 * the machine says `any_build`. Calls: ListBuildMachines, CreateBuildMachine, UpdateBuildMachine, DeleteBuildMachine,
 * TestBuildMachine. `leaseFor(build)` (builds.ts) is where a build gets its peer: a server, a machine, or Core's host.
 */
import { BuildMachineSchema, slugify, type BuildMachine, type Log, type Resource, type RpcPeer } from '@vigil/shared';
import { sigv4 } from '@vigil/shared/node/sigv4';
import { dial, keepAlive, type WsLike } from '@vigil/shared/node/handshake';
import { read, write, type ExecuteContext } from '../api.ts';
import { agent, agentSocket, coreHostServer, isConnected, isPublicKey, serverWithKey } from '../agents.ts';
import { core } from '../core.ts';
import { json, newId } from '../db.ts';
import { log } from '../log.ts';
import { isAdmin, requireAdmin } from '../permissions.ts';
import { allResources, attachStillHolds, findResource, runnerFor } from '../resources.ts';
import { markAdminPeer } from '../secrets.ts';
import { recordWrite } from '../updates.ts';
import { raiseAlert, resolveAlert } from './alerts.ts';
import { HttpError } from '../users.ts';

type Build = Resource<'Build'>;
type Aws = Extract<BuildMachine, { kind: 'aws' }>;

/** What Core keeps of a machine beside its settings: when it was last used and how that went. */
export interface BuildMachineInfo {
  last_used_at?: number;
  last_ok_at?: number;
  last_error?: string;
}
export interface StoredBuildMachine {
  machine: BuildMachine;
  info: BuildMachineInfo;
  created_by: string;
  created_at: number;
  updated_at: number;
}
interface Row {
  name: string;
  kind: string;
  config: string;
  info: string;
  created_by: string;
  created_at: number;
  updated_at: number;
}

const fromRow = (r: Row): StoredBuildMachine => ({
  machine: BuildMachineSchema.parse({ ...json<object>(r.config, {}), name: r.name, kind: r.kind }),
  info: json<BuildMachineInfo>(r.info, {}),
  created_by: r.created_by,
  created_at: r.created_at,
  updated_at: r.updated_at,
});

function buildMachines(): StoredBuildMachine[] {
  return core.db.all<Row>('SELECT * FROM build_machines ORDER BY name').map(fromRow);
}
function findBuildMachine(name: string): StoredBuildMachine | undefined {
  const r = core.db.get<Row>('SELECT * FROM build_machines WHERE name = ?', name);
  return r ? fromRow(r) : undefined;
}
function getBuildMachine(name: string): StoredBuildMachine {
  const m = findBuildMachine(String(name ?? ''));
  if (!m) throw new HttpError(404, { code: 'err.buildMachines.noneNamed', params: { name: String(name ?? '') || '(none given)' } });
  return m;
}
function saveInfo(name: string, patch: BuildMachineInfo) {
  const m = findBuildMachine(name);
  if (!m) return;
  const next = { ...m.info, ...patch };
  for (const k of Object.keys(next) as (keyof BuildMachineInfo)[]) if (next[k] === undefined) delete next[k];
  core.db.run('UPDATE build_machines SET info = ? WHERE name = ?', JSON.stringify(next), name);
}
function saveMachine(m: BuildMachine) {
  const { name, kind, ...config } = m;
  core.db.run(
    'UPDATE build_machines SET kind = ?, config = ?, updated_at = ? WHERE name = ?',
    kind,
    JSON.stringify(config),
    Date.now(),
    name,
  );
}

/** The builds that run on a machine. */
const buildsOn = (name: string) => allResources('Build').filter((b) => b.config.build_machine === name);

// ------------------------------------------------------------------ AWS: SigV4 and EC2, by hand
// SigV4 lives in @vigil/shared/node/sigv4 (the agent signs its S3 requests for volume backups with it too)
export { sigv4 } from '@vigil/shared/node/sigv4';

export interface AwsCredentials {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  /** a different endpoint (a local fake in tests); default https://ec2.<region>.amazonaws.com/ */
  endpoint?: string;
}

export function awsCredentialsFromEnv(): AwsCredentials | undefined {
  const e = process.env;
  // Vigil's own names only. `AWS_*` in Core's environment is not read (and never reaches Core's own agent)
  const accessKeyId = e.VIGIL_AWS_ACCESS_KEY_ID;
  const secretAccessKey = e.VIGIL_AWS_SECRET_ACCESS_KEY;
  if (!accessKeyId || !secretAccessKey) return undefined;
  return { accessKeyId, secretAccessKey, sessionToken: e.VIGIL_AWS_SESSION_TOKEN, endpoint: e.VIGIL_AWS_EC2_ENDPOINT };
}

/** One EC2 Query API call. Returns the XML; throws with EC2's own error words. */
async function ec2(region: string, creds: AwsCredentials, params: Record<string, string>, now = new Date()): Promise<string> {
  const url = creds.endpoint || `https://ec2.${region}.amazonaws.com/`;
  const body = new URLSearchParams({ Version: '2016-11-15', ...params }).toString();
  const headers = sigv4({
    method: 'POST',
    url,
    region,
    service: 'ec2',
    headers: { 'content-type': 'application/x-www-form-urlencoded; charset=utf-8' },
    body,
    ...creds,
    date: now,
  });
  delete headers.host;
  const res = await fetch(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(30_000) });
  const text = await res.text();
  if (!res.ok) {
    const code = text.match(/<Code>([^<]+)<\/Code>/)?.[1];
    const msg = text.match(/<Message>([^<]+)<\/Message>/)?.[1];
    throw Object.assign(new Error(`EC2 ${params.Action} failed (${res.status}${code ? ` ${code}` : ''}): ${msg ?? text.slice(0, 300)}`), {
      status: res.status,
      ec2_code: code,
    });
  }
  return text;
}

function runInstancesParams(p: Aws, name: string): Record<string, string> {
  const q: Record<string, string> = {
    Action: 'RunInstances',
    ImageId: p.ami_id,
    InstanceType: p.instance_type,
    MinCount: '1',
    MaxCount: '1',
  };
  if (p.key_pair_name) q.KeyName = p.key_pair_name;
  q['NetworkInterface.1.DeviceIndex'] = '0';
  q['NetworkInterface.1.AssociatePublicIpAddress'] = String(p.assign_public_ip);
  q['NetworkInterface.1.DeleteOnTermination'] = 'true';
  if (p.subnet_id) q['NetworkInterface.1.SubnetId'] = p.subnet_id;
  p.security_group_ids.forEach((g, i) => (q[`NetworkInterface.1.SecurityGroupId.${i + 1}`] = g));
  q['BlockDeviceMapping.1.DeviceName'] = '/dev/sda1';
  q['BlockDeviceMapping.1.Ebs.VolumeSize'] = String(p.disk_gb);
  q['BlockDeviceMapping.1.Ebs.VolumeType'] = 'gp3';
  q['BlockDeviceMapping.1.Ebs.DeleteOnTermination'] = 'true';
  if (p.user_data.trim()) q.UserData = Buffer.from(p.user_data).toString('base64');
  q['TagSpecification.1.ResourceType'] = 'instance';
  q['TagSpecification.1.Tag.1.Key'] = 'Name';
  q['TagSpecification.1.Tag.1.Value'] = `vigil-build-${slugify(name)}`;
  q['TagSpecification.1.Tag.2.Key'] = 'vigil';
  q['TagSpecification.1.Tag.2.Value'] = 'build-machine';
  return q;
}

/** `token`: EC2's client token of the launch, by which an instance is found again when its answer never came */
export async function launchInstance(p: Aws, name: string, creds: AwsCredentials, token?: string): Promise<string> {
  const xml = await ec2(p.region, creds, { ...runInstancesParams(p, name), ...(token ? { ClientToken: token } : {}) });
  const id = xml.match(/<instanceId>([^<]+)<\/instanceId>/)?.[1];
  if (!id) throw new Error('EC2 answered RunInstances without an instance id');
  return id;
}

export async function describeInstance(region: string, id: string, creds: AwsCredentials) {
  const xml = await ec2(region, creds, { Action: 'DescribeInstances', 'InstanceId.1': id });
  return {
    state: xml.match(/<instanceState>\s*<code>\d+<\/code>\s*<name>([^<]+)<\/name>/)?.[1] ?? 'unknown',
    public_ip: xml.match(/<ipAddress>([^<]+)<\/ipAddress>/)?.[1],
    private_ip: xml.match(/<privateIpAddress>([^<]+)<\/privateIpAddress>/)?.[1],
  };
}

export async function terminateInstance(region: string, id: string, creds: AwsCredentials) {
  await ec2(region, creds, { Action: 'TerminateInstances', 'InstanceId.1': id });
}

// ------------------------------------------------------------------ instances under way
/**
 * Every instance is written down before it is launched and struck out once it is terminated, so none outlives its build:
 * a Core that stops in between terminates what is still written down as it stops, or when it starts again.
 */
const INSTANCE = 'build_instance:';
interface KeptInstance {
  machine: string;
  build: string;
  region: string;
  /** its Name tag */
  name: string;
  at: number;
  /** missing until EC2 has answered the launch */
  id?: string;
  /** what its alert and its machine's error name it, once one was raised: also when its id is learnt later */
  said?: string;
}
const keptInstance = (token: string) => core.db.kvGet<KeptInstance>(INSTANCE + token);
const keepInstance = (token: string, k: KeptInstance) => core.db.kvSet(INSTANCE + token, k);
/** a launch whose instance EC2 does not list yet is looked for this long */
const LAUNCH_SHOWS_MS = 10 * 60_000;
const RETRY_MS = 5 * 60_000;

function forgetInstance(token: string) {
  try {
    core.db.run('DELETE FROM kv WHERE key = ?', INSTANCE + token);
  } catch (e) {
    // a full disk: terminated once more when Core starts, which changes nothing
    log.error('A terminated build machine is still written down', e);
  }
}

/** BuildMachineLeftRunning (Critical; on the build, one per instance, open until it is terminated or someone closes it) */
function leftRunning(token: string, k: KeptInstance, e: Error) {
  const id = (k.said ??= k.id ?? k.name);
  raiseAlert(
    { type: 'Build', id: k.build },
    'BuildMachineLeftRunning',
    'Critical',
    {
      machine: k.machine,
      instance_id: id,
      region: k.region,
      message: `Could not terminate ${id} in ${k.region}: ${e.message}. Terminate it in the EC2 console.`,
      message_said: { code: 'alert.awsCouldNotTerminate', params: { id, region: k.region, err: e.message } },
    },
    { key: id },
  );
  saveInfo(k.machine, { last_error: `Termination of ${id} failed` });
  try {
    keepInstance(token, k);
  } catch (err) {
    log.error('What the alert of a build machine names was not written down', err);
  }
}

/** Terminates an instance no build uses any more. False while EC2 does not list one that may have been launched. */
async function endInstance(token: string, k: KeptInstance): Promise<boolean> {
  const creds = awsCredentialsFromEnv();
  if (!creds) throw new Error('Core has no AWS credentials in its environment');
  if (!k.id) {
    const xml = await ec2(k.region, creds, {
      Action: 'DescribeInstances',
      'Filter.1.Name': 'client-token',
      'Filter.1.Value.1': token,
    });
    k.id = xml.match(/<instanceId>([^<]+)<\/instanceId>/)?.[1];
    if (!k.id) return Date.now() - k.at > LAUNCH_SHOWS_MS;
  }
  await terminateInstance(k.region, k.id, creds).catch((e: Error & { ec2_code?: string }) => {
    // someone terminated it, and EC2 has forgotten it since
    if (e.ec2_code !== 'InvalidInstanceID.NotFound') throw e;
  });
  return true;
}

/** Ends an instance left behind, tried until it is: the network may not be up yet as Core starts, so the third failure alerts. */
async function endLeftInstance(token: string, failed: number): Promise<void> {
  const k = keptInstance(token);
  if (!k) return;
  try {
    if (!(await endInstance(token, k))) return tryAgain(token, failed);
  } catch (e) {
    log.error(`Could not terminate ${k.id ?? k.name} (${k.region})`, e);
    tryAgain(token, failed + 1);
    if (failed + 1 !== 3) return;
    return leftRunning(token, k, e as Error);
  }
  instanceGone(token, k);
}
/** It runs no more, or was never launched after all: struck out, and what was said of it with it. */
function instanceGone(token: string, k: KeptInstance) {
  forgetInstance(token);
  if (k.id) log.info(`Terminated ${k.id} (${k.region}), which a build on ${k.machine} had left running`);
  if (!k.said) return;
  resolveAlert({ type: 'Build', id: k.build }, 'BuildMachineLeftRunning', k.said);
  if (findBuildMachine(k.machine)?.info.last_error === `Termination of ${k.said} failed`) saveInfo(k.machine, { last_error: undefined });
}
const lookAt = (token: string, failed: number) =>
  void endLeftInstance(token, failed).catch((e) => log.error('A build machine left running was not looked at', e));
const tryAgain = (token: string, failed: number) => void setTimeout(() => lookAt(token, failed), failed < 3 ? 10_000 : RETRY_MS).unref();

const keptTokens = () =>
  core.db
    .all<{ key: string }>('SELECT key FROM kv WHERE key >= ? AND key < ?', INSTANCE, `${INSTANCE}~`)
    .map((r) => r.key.slice(INSTANCE.length));

/** On start: no build runs yet, so every instance written down was left by the Core before this one. */
export function startBuildMachineCleanup() {
  for (const token of keptTokens()) lookAt(token, 0);
}

/** As Core stops: the instances its builds hold, for a few seconds at most. What does not make it is ended at the next start. */
export async function endInstancesOnStop() {
  const tokens = keptTokens();
  if (!tokens.length) return;
  await Promise.race([
    Promise.all(
      tokens.map(async (token) => {
        const k = keptInstance(token);
        // one EC2 may only list later stays written down
        if (k && (await endInstance(token, k).catch(() => false))) instanceGone(token, k);
      }),
    ),
    sleep(4000),
  ]);
}

// ------------------------------------------------------------------ a peer to build on
export interface BuildLease {
  peer: RpcPeer;
  /** what the logs call it */
  label: string;
  /** set when the build runs on a server of the fleet (its tokens go to that server only) */
  server_id?: string;
  release: () => Promise<void>;
}

const note = (stage: string, text: string, success = true): Log => ({
  stage,
  command: '',
  stdout: success ? text : '',
  stderr: success ? '' : text,
  success,
  start_ts: Date.now(),
  end_ts: Date.now(),
});

/** Set up by an admin (or the platform): what may run on Core's own host, and on a machine that is not `any_build`. */
export const setUpByAdmin = (r: Resource) => runnerFor(r)?.id === 'System';

/** Dial an agent at an address with Core's key; trusts the pinned key (or the first one seen, then pins it). */
async function dialAgent(
  address: string,
  o: { insecure_tls: boolean; public_key: string; signal?: AbortSignal; onKey?: (pub: string) => void },
): Promise<{ peer: RpcPeer; close: () => void }> {
  const a = address.replace(/(?<!\/)\/+$/, '');
  const url = /^wss?:\/\//.test(a) ? a : /^https?:\/\//.test(a) ? a.replace(/^http/, 'ws') : `ws://${a}`;
  // checked as a server's address is, and dialled at the address that was checked (agents.ts agentSocket)
  const ws = await agentSocket(url, { insecure_tls: o.insecure_tls }).catch((e: Error) => {
    throw new Error(`Could not reach the agent at ${url}: ${e.message}`);
  });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', (e) => reject(new Error(`Could not reach the agent at ${url}: ${e.message}`)));
    o.signal?.addEventListener('abort', () => reject(new Error('Cancelled')));
  });
  try {
    const session = await dial(ws as unknown as WsLike, core.identity, {
      role: 'core',
      version: core.config.version,
      handlers: {},
      trust: (pub) => {
        if (o.public_key) return o.public_key === pub;
        o.onKey?.(pub);
        return true;
      },
    });
    // a machine that stops answering ends its build's calls instead of holding them for ever
    keepAlive(ws);
    return { peer: session.peer, close: () => ws.close() };
  } catch (e) {
    ws.close();
    throw e;
  }
}

/** Pin an agent machine's key on first contact, as agents.ts does for servers. */
function pinKey(name: string, pub: string) {
  if (!isPublicKey(pub)) throw new HttpError(502, { code: 'err.agents.nameSAgentDidNotAnswer', params: { name } });
  // one agent is one server or one build machine; a key held elsewhere is never pinned here
  const other = serverWithKey(pub, name);
  if (other) throw new HttpError(409, { code: 'err.agents.thatKeyIsTheAgentOf', params: { name: other.name } });
  // the machine as it is now (not the copy the run started with)
  const cur = findBuildMachine(name);
  if (cur?.machine.kind !== 'agent') return;
  saveMachine({ ...cur.machine, public_key: pub.trim() });
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(new Error('Cancelled'));
    });
  });

/**
 * Whether a build may run on this machine as its runner (the last saver): any build when the machine says so, else
 * only builds an admin set up. Asked when a build is saved pointing at it and again when it runs.
 */
function mayUse(m: BuildMachine, b: Build) {
  if (m.any_build || setUpByAdmin(b)) return;
  throw new HttpError(403, { code: 'err.buildMachines.adminsOnly', params: { machine: m.name, name: b.name } });
}

/** Where a build runs, for one run; release() gives it back (and terminates an aws instance). */
export async function leaseFor(b: Build, ctx: ExecuteContext): Promise<BuildLease> {
  const c = b.config;
  if (c.server_id && c.build_machine) throw new HttpError(400, { code: 'err.buildMachines.oneOrTheOther' });
  if (c.server_id) {
    const s = findResource('Server', c.server_id);
    if (!s) throw new HttpError(400, { code: 'err.builds.theServerNoLongerExists' });
    attachStillHolds(b, { type: 'Server', id: s.id }, s.name);
    if (!s.config.enabled || !isConnected(s.id))
      throw new HttpError(503, { code: 'err.builds.serverNotConnected', params: { name: s.name } });
    ctx.update.push(note('Runs on', `Building on ${s.name}`));
    return { peer: agent(s.id), label: s.name, server_id: s.id, release: async () => {} };
  }
  if (!c.build_machine) {
    // neither: Core's own host, so a fresh install just works. It is Core's process, user and keys: only work an admin
    // (or the platform) set up runs there
    if (!setUpByAdmin(b)) throw new HttpError(403, { code: 'err.builds.pickWhereItRuns' });
    const s = coreHostServer();
    if (!s) throw new HttpError(503, { code: 'err.builds.noServerToBuildOn' });
    ctx.update.push(note('Runs on', `Building on ${s.name}, Core's own host`));
    return { peer: agent(s.id), label: s.name, server_id: s.id, release: async () => {} };
  }
  const stored = findBuildMachine(c.build_machine);
  if (!stored) throw new HttpError(400, { code: 'err.buildMachines.noneNamed', params: { name: c.build_machine } });
  const m = stored.machine;
  mayUse(m, b);
  return m.kind === 'agent' ? leaseAgent(m, ctx) : leaseAws(m, b, ctx);
}

async function leaseAgent(m: Extract<BuildMachine, { kind: 'agent' }>, ctx: ExecuteContext): Promise<BuildLease> {
  if (!m.address) throw new HttpError(400, { code: 'err.buildMachines.noAddress', params: { name: m.name } });
  ctx.update.stage('Connect to the build machine', m.address);
  try {
    const c = await dialAgent(m.address, {
      insecure_tls: m.insecure_tls,
      public_key: m.public_key,
      signal: ctx.signal,
      onKey: (pub) => pinKey(m.name, pub),
    });
    // an agent too old to say its version still builds
    const v = await c.peer.call('agent.version', {}, { timeout: 10_000 }).catch(() => null);
    ctx.update.out(`Connected to ${m.name} at ${m.address}${v ? ` (agent ${v.version})` : ''}`);
    ctx.update.end(true);
    saveInfo(m.name, { last_used_at: Date.now(), last_ok_at: Date.now(), last_error: undefined });
    // only admins make and point build machines: its peer may hold Core's tokens (and it is asked again per call)
    markAdminPeer(c.peer);
    return { peer: c.peer, label: `${m.name} (${m.address})`, release: async () => c.close() };
  } catch (e) {
    ctx.update.err((e as Error).message);
    ctx.update.end(false);
    saveInfo(m.name, { last_error: (e as Error).message });
    throw e;
  }
}

async function leaseAws(p: Aws, b: Build, ctx: ExecuteContext): Promise<BuildLease> {
  const creds = awsCredentialsFromEnv();
  if (!creds) throw new HttpError(400, { code: 'err.buildMachines.awsNeedsCredentials' });
  if (!p.ami_id) throw new HttpError(400, { code: 'err.buildMachines.awsNeedsImage', params: { name: p.name, port: p.agent_port } });
  ctx.update.stage('Start the build machine', `ec2 run-instances ${p.instance_type} ${p.ami_id} (${p.region})`);
  let instance: string | undefined;
  const token = newId();
  const name = `${p.name}-${b.name}`;
  const kept: KeptInstance = { machine: p.name, build: b.id, region: p.region, name: `vigil-build-${slugify(name)}`, at: Date.now() };
  const terminate = async () => {
    if (!instance) return;
    const id = instance;
    instance = undefined;
    try {
      await terminateInstance(p.region, id, creds);
      forgetInstance(token);
      ctx.update.push(note('Stop the build machine', `Terminated ${id}`));
    } catch (e) {
      ctx.update.push(
        note('Stop the build machine', `Could not terminate ${id}: ${(e as Error).message}. Terminate it in the EC2 console.`, false),
      );
      tryAgain(token, 3);
      leftRunning(token, { ...kept, id }, e as Error);
    }
  };
  try {
    // written down first: a Core that cannot write (a full disk) launches nothing
    keepInstance(token, kept);
    try {
      instance = await launchInstance(p, name, creds, token);
    } catch (e) {
      // refused: nothing was launched. Anything else (no answer in time) may have launched one all the same
      if (((e as { status?: number }).status ?? 500) < 500) forgetInstance(token);
      else tryAgain(token, 0);
      throw e;
    }
    try {
      keepInstance(token, { ...kept, id: instance });
    } catch (e) {
      // found again by its token
      log.error(`The build machine ${instance} could not be written down`, e);
    }
    ctx.update.out(`Launched ${instance}`);
    let ip: string | undefined;
    const deadline = Date.now() + 5 * 60_000;
    while (Date.now() < deadline) {
      const d = await describeInstance(p.region, instance, creds);
      ip = p.reach_by_public_ip ? d.public_ip : d.private_ip;
      if (d.state === 'running' && ip) break;
      if (d.state === 'terminated' || d.state === 'shutting-down') throw new Error(`${instance} is ${d.state}`);
      await sleep(3000, ctx.signal);
    }
    if (!ip) throw new Error(`${instance} did not get an address in 5 minutes`);
    ctx.update.out(`${instance} is running at ${ip}`);
    const address = `${p.tls ? 'wss' : 'ws'}://${ip}:${p.agent_port}`;
    let lastErr = '';
    while (Date.now() < deadline + 5 * 60_000) {
      try {
        const c = await dialAgent(address, { insecure_tls: p.insecure_tls, public_key: p.public_key, signal: ctx.signal });
        ctx.update.out(`The agent on ${instance} answered`);
        ctx.update.end(true);
        saveInfo(p.name, { last_used_at: Date.now(), last_ok_at: Date.now(), last_error: undefined });
        markAdminPeer(c.peer);
        return {
          peer: c.peer,
          label: `${p.name} (${instance}, ${ip})`,
          release: async () => {
            c.close();
            await terminate();
          },
        };
      } catch (e) {
        lastErr = (e as Error).message;
        if (ctx.signal.aborted) throw e;
        await sleep(5000, ctx.signal);
      }
    }
    throw new Error(`The agent on ${instance} never answered: ${lastErr}`);
  } catch (e) {
    ctx.update.err((e as Error).message);
    ctx.update.end(false);
    await terminate();
    throw e;
  }
}

/**
 * The save rule of a build's Runs on (builds.ts onSave): one of the two, a server that is there (Attach on it is the
 * resources' own rule), a machine that is there and that this build may use as the person saving it.
 */
export function checkRunsOn(next: Build['config'], prev: Build['config'] | undefined, admin: boolean) {
  if (next.server_id && next.build_machine) throw new HttpError(400, { code: 'err.buildMachines.oneOrTheOther' });
  if (!next.build_machine) return;
  const m = findBuildMachine(next.build_machine);
  if (!m) throw new HttpError(400, { code: 'err.buildMachines.noneNamed', params: { name: next.build_machine } });
  if (admin || m.machine.any_build || prev?.build_machine === next.build_machine) return;
  throw new HttpError(403, { code: 'err.buildMachines.adminsOnlyToPick', params: { machine: m.machine.name } });
}

// ------------------------------------------------------------------ the calls
/** A machine as the person may see it: everyone its name, kind and words (to pick one); admins everything. */
function shown(s: StoredBuildMachine, admin: boolean) {
  const builds = buildsOn(s.machine.name).length;
  const base = { name: s.machine.name, kind: s.machine.kind, description: s.machine.description, any_build: s.machine.any_build, builds };
  if (!admin) return base;
  const m = s.machine;
  const state =
    m.kind === 'aws'
      ? awsCredentialsFromEnv() && m.ami_id && !s.info.last_error
        ? 'Ok'
        : 'Unknown'
      : s.info.last_ok_at && !s.info.last_error
        ? 'Ok'
        : 'Unknown';
  return {
    ...base,
    ...m,
    ...s.info,
    state,
    created_by: s.created_by,
    created_at: s.created_at,
    updated_at: s.updated_at,
    ...(m.kind === 'aws' ? { aws_credentials: !!awsCredentialsFromEnv() } : {}),
  };
}

function parseMachine(raw: unknown, name: string, prev?: BuildMachine): BuildMachine {
  const given = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  // a change of kind starts that kind from its defaults; the same kind keeps what it is not given
  const base = prev && (given.kind === undefined || given.kind === prev.kind) ? prev : {};
  const r = BuildMachineSchema.safeParse({ ...base, ...given, name });
  if (!r.success) throw new HttpError(400, r.error.issues.map((i) => `${i.path.join('.') || 'machine'}: ${i.message}`).join('; '));
  const m = r.data;
  // one agent is one server or one machine, for everyone's saves: a machine never takes a key a server
  // (or another machine) holds
  const key = m.public_key.trim();
  if (key) {
    const other = serverWithKey(key, name);
    if (other) throw new HttpError(409, { code: 'err.agents.thatKeyIsTheAgentOf', params: { name: other.name } });
  }
  return m;
}

export function registerBuildMachines() {
  read('ListBuildMachines', (_p, ctx) => buildMachines().map((m) => shown(m, isAdmin(ctx.user))));
  write('CreateBuildMachine', (p: { name: string; machine?: Record<string, unknown> }, ctx) => {
    requireAdmin(ctx.user);
    const name = String(p.name ?? '').trim();
    if (findBuildMachine(name)) throw new HttpError(409, { code: 'err.buildMachines.nameTaken', params: { name } });
    const m = parseMachine({ kind: 'agent', ...(p.machine ?? {}) }, name);
    const { kind, name: _n, ...config } = m;
    const now = Date.now();
    core.db.run(
      'INSERT INTO build_machines (name, kind, config, info, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      name,
      kind,
      JSON.stringify(config),
      '{}',
      ctx.user.username,
      now,
      now,
    );
    recordWrite('CreateBuildMachine', { type: 'System', id: '' }, ctx.user, `Added the build machine ${name} (${kind})`);
    return shown(getBuildMachine(name), true);
  });
  write('UpdateBuildMachine', (p: { name: string; machine?: Record<string, unknown> }, ctx) => {
    requireAdmin(ctx.user);
    const cur = getBuildMachine(p.name);
    if (p.machine && 'name' in p.machine && p.machine.name !== cur.machine.name)
      throw new HttpError(400, { code: 'err.buildMachines.nameStays' });
    const m = parseMachine(p.machine ?? {}, cur.machine.name, cur.machine);
    saveMachine(m);
    // where it points changed: what it knew of the last contact is someone else's now
    if (m.kind !== cur.machine.kind || (m.kind === 'agent' && cur.machine.kind === 'agent' && m.address !== cur.machine.address))
      core.db.run("UPDATE build_machines SET info = '{}' WHERE name = ?", m.name);
    recordWrite('UpdateBuildMachine', { type: 'System', id: '' }, ctx.user, `Changed the build machine ${m.name}`);
    return shown(getBuildMachine(m.name), true);
  });
  write('DeleteBuildMachine', (p: { name: string }, ctx) => {
    requireAdmin(ctx.user);
    const cur = getBuildMachine(p.name);
    // a machine builds still run on is not removed from under them
    const users = buildsOn(cur.machine.name);
    if (users.length)
      throw new HttpError(409, {
        code: 'err.buildMachines.stillUsed',
        params: {
          name: cur.machine.name,
          names: users
            .slice(0, 5)
            .map((b) => b.name)
            .join(', '),
          n: users.length,
        },
      });
    core.db.run('DELETE FROM build_machines WHERE name = ?', cur.machine.name);
    recordWrite('DeleteBuildMachine', { type: 'System', id: '' }, ctx.user, `Removed the build machine ${cur.machine.name}`);
    return { name: cur.machine.name };
  });
  // try a machine without building: dial an agent machine (and pin its key), or ask EC2 whether it takes Core's keys
  write('TestBuildMachine', async (p: { name: string }, ctx) => {
    requireAdmin(ctx.user);
    const m = getBuildMachine(p.name).machine;
    if (m.kind === 'aws') {
      const creds = awsCredentialsFromEnv();
      if (!creds) return { ok: false, message: 'Core has no AWS credentials in its environment' };
      try {
        await ec2(m.region, creds, { Action: 'DescribeRegions', 'RegionName.1': m.region });
        return { ok: true, message: `EC2 in ${m.region} accepts Core's credentials` };
      } catch (e) {
        return { ok: false, message: (e as Error).message };
      }
    }
    try {
      const c = await dialAgent(m.address, { insecure_tls: m.insecure_tls, public_key: m.public_key, onKey: (pub) => pinKey(m.name, pub) });
      const v = await c.peer.call('agent.version', {}, { timeout: 10_000 });
      c.close();
      saveInfo(m.name, { last_ok_at: Date.now(), last_error: undefined });
      return { ok: true, message: `The agent answered (version ${v.version})` };
    } catch (e) {
      saveInfo(m.name, { last_error: (e as Error).message });
      return { ok: false, message: (e as Error).message };
    }
  });
}
