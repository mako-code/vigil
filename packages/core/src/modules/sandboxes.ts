/**
 * Sandboxes: microsandbox microVMs on a server, each from an OCI image with its own kernel, made and run by the msb CLI
 * on the server's agent (there is no msb server). A Sandbox resource is one named sandbox: Deploy makes it (again)
 * from its config; Start, Stop, Restart and Destroy act on it; RunSandboxCommand runs a one-off command in it with
 * the output streamed into the run; its logs follow live; its metrics, inspect and a terminal (msb exec -t).
 *
 * State and list facts come from each server's listing (msb ls and ps), read on every monitor poll. A server's
 * listing also shows sandboxes made by hand with msb: ListServerSandboxes says which are Vigil's and which are not
 * (unmanaged). Where it lives is what its last deploy recorded (`info.deployed_name`, `deployed_server_id`), so a
 * rename or a new server in its settings takes effect at the next Deploy, which removes the old one first.
 *
 * Secrets: the environment, command, ports, mounts and labels are interpolated here (`${{ secrets.NAME }}`) and go to the agent,
 * which hands the environment to msb in a 0600 runtime file (never on a command line); what comes back (logs, inspect,
 * command output) is redacted. Stored and returned config is always the text as written. A one-off command
 * (RunSandboxCommand) is its executor's text and runs as written: nothing is filled into it.
 *
 * Permissions: as a deployment's: Operate on the sandbox runs it, Read reads it, and Terminal, Logs and Inspect come
 * from the sandbox or are inherited from the server it lives on (its last deploy's, while its settings may already
 * name another). A sandbox of the same name that Vigil did not make (or another
 * resource made) is only touched by someone who could act on it from the server anyway.
 *
 * Alerts: SandboxStopped when a running sandbox stops, crashes or goes away without Vigil asking (no execution on it,
 * none ended in the last 15 seconds; a plain stop is quiet when an idle or max-duration timeout may explain it).
 */
import type {
  LogLine,
  MsbCapability,
  MsbList,
  MsbSandbox,
  Resource,
  SandboxCreateSpec,
  SandboxInfo,
  SandboxState,
  User,
} from '@vigil/shared';
import {
  keyValues,
  mountLines,
  parsePublished,
  portLines,
  redact,
  SANDBOX_IMAGE,
  SANDBOX_LABEL,
  SANDBOX_NAME,
  sandboxStateOf,
  slugify,
  hasSecretRef,
  replaceSecretRefs,
} from '@vigil/shared';
import { busyFor, execute, read, type ExecuteContext } from '../api.ts';
import { agent, isConnected } from '../agents.ts';
import { bus } from '../bus.ts';
import { onPoll } from '../monitor.ts';
import { can, require_ } from '../permissions.ts';
import { refuseKeyShell } from '../key-scope.ts';
import {
  allResources,
  attachStillHolds,
  defineResourceType,
  findResource,
  getResource,
  onSave,
  runnerFor,
  savedLastByAdmin,
  stateOf,
  updateInfo,
} from '../resources.ts';
import { Interpolator, scopeOf, secretNamesIn, undefinedHere, undefinedVariables } from '../secrets.ts';
import { HttpError } from '../users.ts';
import { raiseAlert } from './alerts.ts';
import { redactDeep, searchRedacted } from '../secrets.ts';
import { log } from '../log.ts';

type Sandbox = Resource<'Sandbox'>;
const infoOf = (sb: Sandbox) => (sb.info ?? {}) as SandboxInfo;

// ------------------------------------------------------------------ what each server's msb says
/** per server: the last listing (kept while a listing fails, so a hiccup is not "every sandbox gone") */
const listings = new Map<string, MsbList>();
/** per server: msb's capability, read at most every few minutes */
const caps = new Map<string, MsbCapability>();
/** per server: when to ask again after msb was missing (servers without it are not asked every poll) */
const nextAsk = new Map<string, number>();
const CAP_TTL = 5 * 60_000;
const MISSING_BACKOFF = 60_000;
/** a stop Vigil asked for keeps the alert quiet while its execution runs (busy) and this long after it ends */
const EXPECTED_MS = 15_000;

/** The agent's reason codes (shared MsbReasonCode) as Core's messages, so the UI says them in the person's language. */
const WHY: Record<string, string> = {
  binNotExecutable: 'err.sandboxes.whyBinNotExecutable',
  notInstalled: 'err.sandboxes.whyNotInstalled',
  noAnswer: 'err.sandboxes.whyNoAnswer',
  kvmDenied: 'err.sandboxes.whyKvmDenied',
  noKvm: 'err.sandboxes.whyNoKvm',
  intelMac: 'err.sandboxes.whyIntelMac',
  macNoHypervisor: 'err.sandboxes.whyMacNoHypervisor',
  unsupportedPlatform: 'err.sandboxes.whyUnsupportedPlatform',
  doctorFailed: 'err.sandboxes.whyDoctorFailed',
  doctorCheckFailed: 'err.sandboxes.whyDoctorCheckFailed',
};
async function capabilityOf(server_id: string, fresh = false): Promise<MsbCapability> {
  const cur = caps.get(server_id);
  if (!fresh && cur && Date.now() - cur.checked_at < CAP_TTL) return cur;
  if (!isConnected(server_id)) {
    const off = {
      installed: false,
      available: false,
      hypervisor: { ok: false, kind: 'none' as const, detail: '' },
      reason: 'The server is not connected',
      reason_said: { code: 'err.sandboxes.theServerIsNotConnected' },
      platform: '',
      arch: '',
      checked_at: Date.now(),
    };
    return cur ?? off;
  }
  try {
    const got = await agent(server_id).call('msb.status', { fresh }, { timeout: 45_000 });
    // an agent that says why with a code: said in the reader's language (words without a code stay as the agent wrote them)
    const why = got.reason_code ? WHY[got.reason_code] : undefined;
    const c = why ? { ...got, reason_said: { code: why, params: got.reason_params } } : got;
    caps.set(server_id, c);
    return c;
  } catch (e) {
    const c = {
      installed: false,
      available: false,
      hypervisor: { ok: false, kind: 'none' as const, detail: '' },
      reason: `The agent did not say: ${(e as Error).message}`,
      reason_said: { code: 'err.sandboxes.theAgentDidNotSay', params: { err: (e as Error).message } },
      platform: '',
      arch: '',
      checked_at: Date.now(),
    };
    caps.set(server_id, c);
    return c;
  }
}

/** Read a server's sandboxes again now; returns whether its listing changed. */
async function refreshSandboxes(server_id: string): Promise<boolean> {
  if (!isConnected(server_id)) return false;
  let next: MsbList;
  try {
    next = await agent(server_id).call('msb.list', {}, { timeout: 20_000 });
  } catch {
    return false;
  }
  const prev = listings.get(server_id);
  // a failed listing keeps what was last seen (with the error said), never "nothing is there"
  if (next.error && next.available && prev) next = { ...prev, error: next.error, at: next.at };
  if (!next.available) nextAsk.set(server_id, Date.now() + MISSING_BACKOFF);
  else nextAsk.delete(server_id);
  listings.set(server_id, next);
  const changed = JSON.stringify(prev?.sandboxes ?? null) !== JSON.stringify(next.sandboxes) || !!prev?.error !== !!next.error;
  if (changed) onListing(server_id, prev, next);
  return changed;
}

// ------------------------------------------------------------------ where it is, what it is
/** The name msb gets: the one set, else the resource's name made into one msb takes ("My box" → my-box). */
function desiredName(sb: Sandbox): string {
  const n = sb.config.sandbox_name.trim();
  return n || slugify(sb.name).replace(/^[^a-z0-9]+/, '') || `sandbox-${sb.id.slice(0, 8)}`;
}
/** Where it lives now: what its last deploy recorded, else what its config says (not deployed yet). */
export function whereOf(sb: Sandbox): { server_id: string; name: string } {
  const i = infoOf(sb);
  return i.deployed_name && i.deployed_server_id
    ? { server_id: i.deployed_server_id, name: i.deployed_name }
    : { server_id: sb.config.server_id, name: desiredName(sb) };
}
function listedOf(sb: Sandbox): MsbSandbox | undefined {
  const w = whereOf(sb);
  return w.server_id ? listings.get(w.server_id)?.sandboxes.find((x) => x.name === w.name) : undefined;
}
/** this resource made the sandbox now listed under its name (Core's record of its last deploy) */
const madeHere = (sb: Sandbox) => {
  const i = infoOf(sb);
  return !!i.deployed_name && !!i.deployed_server_id;
};

const BUSY_STATE: [string, SandboxState][] = [
  ['deploying', 'Deploying'],
  ['destroying', 'Removing'],
  ['stopping', 'Stopping'],
  ['restarting', 'Restarting'],
  ['starting', 'Starting'],
];

function sandboxState(sb: Sandbox): SandboxState {
  const busy = busyFor({ type: 'Sandbox', id: sb.id });
  for (const [k, s] of BUSY_STATE) if (busy[k]) return s;
  const w = whereOf(sb);
  if (!w.server_id) return 'Unknown';
  const server = findResource('Server', w.server_id);
  if (!server || !server.config.enabled || !isConnected(server.id)) return 'Unknown';
  const l = listings.get(w.server_id);
  if (!l || !l.available) return 'Unknown';
  return sandboxStateOf(l.sandboxes.find((x) => x.name === w.name)?.status);
}

/**
 * The grant that let it point at its server must still hold when it runs, and a sandbox of its name that this
 * resource did not make is only touched by someone who could act on it from the server anyway.
 */
export function guard(
  sb: Sandbox,
  user: User | undefined,
  o: { level?: 'Operate' | 'View'; specific?: 'Logs' | 'Inspect' | 'Terminal' } = {},
) {
  if (!user || user.id === 'System') return;
  const level = o.level ?? 'Operate';
  const w = whereOf(sb);
  const server = w.server_id ? findResource('Server', w.server_id) : undefined;
  if (!server) return;
  if (level === 'Operate') attachStillHolds(sb, { type: 'Server', id: server.id }, server.name);
  const listed = listedOf(sb);
  // a name listed only in another case is someone else's sandbox (msb's folders follow the
  // filesystem's case rules): it fails closed, never "not there"
  const folded = listed ? undefined : listings.get(w.server_id)?.sandboxes.find((x) => x.name.toLowerCase() === w.name.toLowerCase());
  if (!listed && !folded) return;
  if (listed && madeHere(sb)) return;
  if (!can(user, { type: 'Server', id: server.id }, level, o.specific)) {
    throw new HttpError(403, {
      code: 'err.sandboxes.theSandboxNameOnName2Was',
      params: { name: w.name, name2: server.name, name3: sb.name, level, specific: o.specific ?? 'none' },
    });
  }
}

// ------------------------------------------------------------------ the spec
const interpolator = (sb: Sandbox) =>
  new Interpolator(sb.config.skip_secret_interp, scopeOf({ server_id: sb.config.server_id }), { runner: runnerFor(sb) });

/** Every secret its config can resolve to, to hide in what comes back. */
function secretsOf(sb: Sandbox): string[] {
  const ip = interpolator(sb);
  const c = sb.config;
  for (const t of [c.environment, c.command, c.labels, c.ports, c.mounts, c.workdir, c.image, ...c.network.allow, ...c.network.deny])
    ip.text(t);
  return ip.redactList();
}

/**
 * The fields msb takes on its command line (the process list, readable by every user of the host). A
 * secret goes in the environment (a 0600 file) or the command (a 0600 script), never in these: refused when saved, and
 * at deploy for a variable made secret since.
 */
const ON_ARGV = ['labels', 'ports', 'mounts', 'workdir', 'image'] as const;
function refuseSecretsOnArgv(c: Sandbox['config']) {
  const scope = scopeOf({ server_id: c.server_id });
  const fields: [string, string][] = [
    ...ON_ARGV.map((k) => [String(c[k] ?? ''), k] as [string, string]),
    [[...(c.network?.allow ?? []), ...(c.network?.deny ?? [])].join('\n'), 'network'],
  ];
  for (const [text, what] of fields) {
    const names = secretNamesIn(text, scope);
    if (names.length) throw new HttpError(400, { code: 'err.sandboxes.secretOnArgv', params: { field: what, names: names.join(', ') } });
  }
}

function specOf(sb: Sandbox, ip: Interpolator, name: string, replace: boolean): SandboxCreateSpec {
  const c = sb.config;
  const image = ip.text(c.image).trim();
  if (!image) throw new HttpError(400, { code: 'err.sandboxes.nameHasNoImage', params: { name: sb.name } });
  if (!SANDBOX_IMAGE.test(image))
    throw new HttpError(400, { code: 'err.sandboxes.redactIsNotAnImageReference', params: { redact: redact(image, ip.redactList()) } });
  const ports = portLines(ip.text(c.ports));
  const mounts = mountLines(ip.text(c.mounts));
  const errors = [...ports.errors, ...mounts.errors];
  if (errors.length) throw new HttpError(400, errors.join('; '));
  // the command's secrets are variables it reads, never its text
  const command = ip.forCommand(c.command, true);
  return {
    name,
    image,
    cpus: c.cpus,
    memory_mib: c.memory_mib,
    root_disk_mib: c.root_disk_mib,
    env: keyValues(ip.text(c.environment)),
    ports: ports.ports,
    mounts: mounts.mounts,
    network: {
      enabled: c.network.enabled,
      allow: c.network.allow.map((x) => ip.text(x).trim()).filter(Boolean),
      deny: c.network.deny.map((x) => ip.text(x).trim()).filter(Boolean),
    },
    workdir: ip.text(c.workdir).trim(),
    command: command.command,
    command_env: command.env,
    command_own_env: command.own_env,
    idle_timeout_minutes: c.idle_timeout_minutes,
    max_duration_minutes: c.max_duration_minutes,
    // its own id goes with it, so the sandbox says which resource made it
    labels: { ...keyValues(ip.text(c.labels)), [SANDBOX_LABEL]: sb.id },
    replace,
    redact: ip.redactList(),
    skip_secret_interp: c.skip_secret_interp || undefined,
    // meta, link-local and host in the allow-list are an admin's to give
    admin_groups: savedLastByAdmin(sb).ok || undefined,
  };
}

// ------------------------------------------------------------------ the type
const emitState = (id: string) => {
  const sb = findResource('Sandbox', id);
  if (sb) bus.emit({ type: 'resource', target: { type: 'Sandbox', id }, state: stateOf(sb), info: listFacts(sb) });
};

function listFacts(sb: Sandbox) {
  const l = listedOf(sb);
  const w = whereOf(sb);
  const i = infoOf(sb);
  const hidden = hasSecretRef(sb.config.ports) ? secretsOf(sb) : [];
  return {
    server_id: sb.config.server_id,
    server_name: sb.config.server_id ? findResource('Server', sb.config.server_id)?.name : undefined,
    // where it runs now, when a deploy moved it and the settings say elsewhere
    deployed_server_id: i.deployed_server_id,
    sandbox_name: w.name,
    image: sb.config.image,
    status: l?.status,
    cpus: l?.cpus ?? sb.config.cpus,
    memory_mib: l?.memory_mib ?? sb.config.memory_mib,
    root_disk_mib: sb.config.root_disk_mib,
    ports: (l?.ports ?? []).map((p) => redact(p, hidden)),
    has_command: !!sb.config.command.trim(),
    network: sb.config.network.enabled
      ? sb.config.network.deny.length
        ? 'limited'
        : 'on'
      : sb.config.network.allow.length
        ? 'allowlist'
        : 'off',
    last_deployed_at: i.last_deployed_at,
    deployed_image: i.deployed_image,
  };
}

defineResourceType('Sandbox', {
  state: sandboxState,
  listInfo: listFacts,
  normalize: (c: Resource<'Sandbox'>['config']) => {
    if (c.sandbox_name && !SANDBOX_NAME.test(c.sandbox_name)) {
      throw new Error(
        `"${c.sandbox_name}" is not a sandbox name msb takes: lower-case letters, digits, dots, dashes and underscores, starting with a letter or digit${SANDBOX_NAME.test(c.sandbox_name.toLowerCase()) ? ` (${c.sandbox_name.toLowerCase()})` : ''}`,
      );
    }
    const errors = [...portLines(c.ports).errors, ...mountLines(c.mounts).errors];
    if (errors.length) throw new Error(errors.join('; '));
    // a reference's own spaces are not the entry's (it is checked once filled in)
    const bad = [...c.network.allow, ...c.network.deny].filter((d) => /[\s,@]/.test(replaceSecretRefs(d.trim(), () => 'x')) || !d.trim());
    if (bad.length) throw new Error(`Not a network destination: ${bad.join(', ')}. Use a domain, *.domain, an IP or a CIDR, one an entry.`);
    // an image is an OCI reference (a secret reference in it is checked once filled in, at deploy)
    if (c.image.trim() && !hasSecretRef(c.image) && !SANDBOX_IMAGE.test(c.image.trim()))
      throw new Error(
        `"${c.image.trim()}" is not an image reference: a registry path such as alpine, alpine:3.20 or ghcr.io/owner/name:tag`,
      );
    return c;
  },
  deleting: async (sb) => {
    // deleting a sandbox resource takes its microVM with it (only one it made)
    const w = whereOf(sb);
    if (!madeHere(sb) || !w.server_id || !isConnected(w.server_id)) return;
    try {
      await agent(w.server_id).call('msb.remove', { name: w.name }, { timeout: 120_000 });
      await refreshSandboxes(w.server_id);
    } catch (e) {
      log.error(`Could not remove the sandbox ${w.name} with ${sb.name}`, e);
    }
  },
});

// ------------------------------------------------------------------ executions
const sandboxParam = (p: { sandbox?: string }) => getResource('Sandbox', String(p.sandbox ?? ''));
const note = (stage: string, text: string, success = true) => ({
  stage,
  command: '',
  stdout: success ? text : '',
  stderr: success ? '' : text,
  success,
  start_ts: Date.now(),
  end_ts: Date.now(),
});

/** The server it runs on, connected and able to run sandboxes, or why not. */
async function readyServer(server_id: string, what: string): Promise<Resource<'Server'>> {
  if (!server_id) throw new HttpError(400, { code: 'err.sandboxes.whatHasNoServerPickOne', params: { what } });
  const server = getResource('Server', server_id);
  if (!server.config.enabled) throw new HttpError(409, { code: 'err.agents.nameIsDisabled', params: { name: server.name } });
  if (!isConnected(server.id)) throw new HttpError(503, { code: 'err.upgrades.nameIsNotConnected', params: { name: server.name } });
  let cap = await capabilityOf(server.id);
  // asked again before it is refused: what is kept may be from before msb was installed, or one answer that did not come
  if (!cap.installed || !cap.available) cap = await capabilityOf(server.id, true);
  if (!cap.installed || !cap.available)
    throw new HttpError(409, {
      code: 'err.sandboxes.nameCannotRunSandboxesReason',
      params: { name: server.name, reason: cap.reason ?? 'none' },
    });
  return server;
}

const expectStop = (sb: Sandbox) => updateInfo('Sandbox', sb.id, { stop_expected_at: Date.now() });

/** After an execution: the listing read again (the state is right when the run ends), and for one that stops or
 *  replaces it, the quiet window starts again from now. */
async function settle(sb: Sandbox, server_id: string, stopped = false) {
  await refreshSandboxes(server_id);
  if (stopped && findResource('Sandbox', sb.id)) expectStop(getResource('Sandbox', sb.id));
  emitState(sb.id);
}

async function deploy(sb: Sandbox, ctx: ExecuteContext) {
  const server = await readyServer(sb.config.server_id, sb.name);
  const name = desiredName(sb);
  if (!SANDBOX_NAME.test(name)) throw new HttpError(400, { code: 'err.sandboxes.nameIsNotANameMsb', params: { name } });
  await refreshSandboxes(server.id);
  const prev = whereOf(sb);
  const i = infoOf(sb);
  // moved (another server, or another name): the sandbox it made before goes first
  if (madeHere(sb) && (prev.server_id !== server.id || prev.name !== name)) {
    if (isConnected(prev.server_id)) {
      await refreshSandboxes(prev.server_id);
      if (listings.get(prev.server_id)?.sandboxes.some((x) => x.name === prev.name)) {
        guard(sb, ctx.user);
        expectStop(sb);
        const old = await agent(prev.server_id).call(
          'msb.remove',
          { name: prev.name },
          { timeout: 0, signal: ctx.signal, onEvent: ctx.update.onStream },
        );
        ctx.update.push({ ...old, stage: `Remove ${prev.name} from ${findResource('Server', prev.server_id)?.name ?? 'its old server'}` });
        await refreshSandboxes(prev.server_id);
      }
    } else
      ctx.update.push(
        note(
          'Old sandbox',
          `${prev.name} stays on ${findResource('Server', prev.server_id)?.name ?? 'its old server'}, which is not connected: remove it there when it is back.`,
        ),
      );
  }
  // one of this name already there: replaced, if it is this resource's (its record, or the label msb keeps)
  const existing = listings.get(server.id)?.sandboxes.find((x) => x.name === name);
  if (existing) {
    let ours = i.deployed_name === name && i.deployed_server_id === server.id;
    if (!ours) {
      // no such sandbox: not ours to take over
      const insp = (await agent(server.id)
        .call('msb.inspect', { name }, { timeout: 20_000 })
        .catch(() => null)) as { config?: { labels?: Record<string, string> } } | null;
      ours = insp?.config?.labels?.[SANDBOX_LABEL] === sb.id;
    }
    if (!ours && ctx.user.id !== 'System' && !can(ctx.user, { type: 'Server', id: server.id }, 'Operate')) {
      throw new HttpError(403, {
        code: 'err.sandboxes.aSandboxNamedNameAlreadyRuns',
        params: { name, name2: server.name, name3: sb.name },
      });
    }
    if (!ours) ctx.update.push(note('Replace', `${name} on ${server.name} was not made by ${sb.name}: it is replaced.`));
  }
  if (ctx.user.id !== 'System') attachStillHolds(sb, { type: 'Server', id: server.id }, server.name);
  refuseSecretsOnArgv(sb.config);
  const ip = interpolator(sb);
  const spec = specOf(sb, ip, name, !!existing);
  // names the server's agent holds as its own secrets are filled in there: only the rest are undefined
  const undefinedNames = ip.missing.size ? await undefinedHere(ip.missing, server.id) : [];
  if (undefinedNames.length) {
    ctx.update.push(note('Secrets', undefinedVariables(undefinedNames), false));
    return;
  }
  expectStop(sb);
  emitState(sb.id);
  const mark = ctx.update.mark();
  const logs = await agent(server.id).call('msb.create', spec, { timeout: 0, signal: ctx.signal, onEvent: ctx.update.onStream });
  ctx.update.settle(mark, logs);
  if (logs.length && logs.every((l) => l.success)) {
    // what is stored is never interpolated text
    updateInfo('Sandbox', sb.id, {
      deployed_name: name,
      deployed_server_id: server.id,
      deployed_image: redact(spec.image, ip.redactList()),
      last_deployed_at: Date.now(),
    } satisfies SandboxInfo);
  }
  await settle(getResource('Sandbox', sb.id), server.id, true);
}

/** Start, stop or restart where it lives; it has to be there. */
async function lifecycle(sb: Sandbox, ctx: ExecuteContext, action: 'start' | 'stop' | 'restart') {
  const w = whereOf(sb);
  const server = await readyServer(w.server_id, sb.name);
  await refreshSandboxes(server.id);
  if (!listedOf(sb))
    throw new HttpError(409, { code: 'err.sandboxes.nameHasNoSandboxOnName2', params: { name: sb.name, name2: server.name } });
  guard(sb, ctx.user);
  if (action !== 'start') expectStop(sb);
  emitState(sb.id);
  const ip = interpolator(sb);
  const cmd = ip.forCommand(sb.config.command, true);
  const command = cmd.command.trim() || undefined;
  const workdir = ip.text(sb.config.workdir).trim() || undefined;
  const call = { timeout: 0, signal: ctx.signal, onEvent: ctx.update.onStream };
  const mark = ctx.update.mark();
  if (action === 'stop') ctx.update.settle(mark, [await agent(server.id).call('msb.stop', { name: w.name }, call)]);
  else
    ctx.update.settle(
      mark,
      await agent(server.id).call(
        action === 'start' ? 'msb.start' : 'msb.restart',
        { name: w.name, command, command_env: cmd.env, command_own_env: cmd.own_env, workdir, redact: ip.redactList() },
        call,
      ),
    );
  await settle(sb, server.id, action !== 'start');
}

async function destroy(sb: Sandbox, ctx: ExecuteContext) {
  const w = whereOf(sb);
  if (!w.server_id) throw new HttpError(400, { code: 'err.apps.nameHasNoServer', params: { name: sb.name } });
  const server = getResource('Server', w.server_id);
  if (!isConnected(server.id)) throw new HttpError(503, { code: 'err.upgrades.nameIsNotConnected', params: { name: server.name } });
  await refreshSandboxes(server.id);
  if (!listedOf(sb)) {
    ctx.update.push(note('Destroy', `${w.name} is already gone.`));
  } else {
    guard(sb, ctx.user);
    expectStop(sb);
    emitState(sb.id);
    const mark = ctx.update.mark();
    ctx.update.settle(mark, [
      await agent(server.id).call('msb.remove', { name: w.name }, { timeout: 0, signal: ctx.signal, onEvent: ctx.update.onStream }),
    ]);
  }
  if (ctx.update.update.logs.every((l) => l.success))
    updateInfo('Sandbox', sb.id, {
      deployed_name: undefined,
      deployed_server_id: undefined,
      last_deployed_at: undefined,
      deployed_image: undefined,
    });
  await settle(getResource('Sandbox', sb.id), server.id, true);
}

async function runCommand(sb: Sandbox, p: { command?: string; workdir?: string; timeout_s?: number }, ctx: ExecuteContext) {
  // a command inside it is a shell's worth of access: Terminal, on it or from its server
  if (ctx.user.id !== 'System') require_(ctx.user, { type: 'Sandbox', id: sb.id }, 'Operate', 'Terminal');
  const command = String(p.command ?? '');
  if (!command.trim()) throw new HttpError(400, { code: 'err.sandboxes.giveACommand' });
  const w = whereOf(sb);
  const server = await readyServer(w.server_id, sb.name);
  await refreshSandboxes(server.id);
  if (!listedOf(sb))
    throw new HttpError(409, { code: 'err.sandboxes.nameHasNoSandboxOnName2', params: { name: sb.name, name2: server.name } });
  guard(sb, ctx.user);
  // the executor's own text runs as written, as ExecuteSandboxExec and RunAppService do: nothing is
  // filled in here, and the agent is told to fill in none of its own secrets either. Its config's workdir (the saver's
  // text) is the default.
  const secrets = secretsOf(sb);
  const workdir = p.workdir?.trim() ? p.workdir.trim() : interpolator(sb).text(sb.config.workdir).trim() || undefined;
  const timeout_s = p.timeout_s && p.timeout_s > 0 ? Math.min(Math.floor(p.timeout_s), 86_400) : undefined;
  const mark = ctx.update.mark();
  const r = await agent(server.id).call(
    'msb.exec',
    { name: w.name, command, workdir, timeout_s, redact: secrets, skip_secret_interp: true },
    { timeout: 0, signal: ctx.signal, onEvent: ctx.update.onStream },
  );
  const { exit_code, ...log } = r;
  ctx.update.settle(mark, [{ ...log, stage: `Run (exit ${exit_code})` }]);
}

// ------------------------------------------------------------------ the live state and the alert
/** A running sandbox stopped, crashed or went away and Vigil did not ask: SandboxStopped. */
function onListing(server_id: string, prev: MsbList | undefined, next: MsbList) {
  for (const sb of allResources('Sandbox')) {
    const w = whereOf(sb);
    if (w.server_id !== server_id) continue;
    const before = prev?.sandboxes.find((x) => x.name === w.name);
    const after = next.sandboxes.find((x) => x.name === w.name);
    if (JSON.stringify(before ?? null) !== JSON.stringify(after ?? null)) emitState(sb.id);
    if (!prev || next.error || !before || sandboxStateOf(before.status) !== 'Running') continue;
    const now = after ? sandboxStateOf(after.status) : 'Gone';
    if (now === 'Running' || now === 'Paused' || now === 'Draining' || now === 'Starting') continue;
    if (!madeHere(sb) || !sb.config.alerts_on) continue;
    const busy = busyFor({ type: 'Sandbox', id: sb.id });
    if (Object.keys(busy).length) continue;
    if (Date.now() - (infoOf(sb).stop_expected_at ?? 0) < EXPECTED_MS) continue;
    // a plain stop its own timeout may have made is no surprise
    if (now === 'Stopped' && (sb.config.idle_timeout_minutes > 0 || sb.config.max_duration_minutes > 0)) continue;
    const server = findResource('Server', server_id);
    raiseAlert({ type: 'Sandbox', id: sb.id }, 'SandboxStopped', now === 'Stopped' ? 'Warning' : 'Critical', {
      id: sb.id,
      name: sb.name,
      sandbox: w.name,
      server_id,
      server_name: server?.name,
      from: 'Running',
      to: now,
    });
  }
}

/**
 * Msb logs every terminal session in a sandbox (`msb exec -t`: typed input and output) beside its own
 * output. Those transcripts are for holders of Terminal (who could open the shell themselves); Logs alone reads the
 * sandbox's own output.
 */
const sessionsFor = (user: User, sb: Sandbox) => can(user, { type: 'Sandbox', id: sb.id }, 'View', 'Terminal');

// ------------------------------------------------------------------ streams the browser opens (ws.ts)
/** Logs followed live (sandbox_logs) or a shell in it (sandbox_exec), after checking the person may. */
export function authorizeSandboxStream(user: User, kind: 'sandbox_logs' | 'sandbox_exec', p: Record<string, unknown>) {
  const sb = findResource('Sandbox', String(p.sandbox ?? ''));
  if (!sb)
    throw new HttpError(404, { code: 'err.sandboxes.noSandboxNamedSandbox', params: { sandbox: String(p.sandbox ?? '(none given)') } });
  const specific = kind === 'sandbox_logs' ? 'Logs' : 'Terminal';
  if (!can(user, { type: 'Sandbox', id: sb.id }, 'View', specific))
    throw new HttpError(403, { code: 'err.sandboxes.youNeedReadAndSpecificOn', params: { specific, name: sb.name } });
  guard(sb, user, { level: 'View', specific });
  const w = whereOf(sb);
  if (!w.server_id) throw new HttpError(409, { code: 'err.apps.nameHasNoServer', params: { name: sb.name } });
  if (kind === 'sandbox_logs')
    return {
      server: w.server_id,
      method: 'msb.logs.follow',
      params: { name: w.name, tail: Math.min(Number(p.tail ?? 200) || 200, 20_000), sessions: sessionsFor(user, sb) },
      redact: secretsOf(sb),
    };
  return {
    server: w.server_id,
    method: 'msb.shell',
    params: { name: w.name, shell: typeof p.shell === 'string' && p.shell.trim() ? p.shell.trim() : 'auto', cols: p.cols, rows: p.rows },
    redact: [] as string[],
  };
}

// ------------------------------------------------------------------ register
export function registerSandboxes() {
  onSave('Sandbox', (next) => refuseSecretsOnArgv(next.config));
  // two sandboxes whose names make the same msb name on one server would share one microVM (the second's deploy
  // would replace the first's). Refuse the second; a clash already saved is left alone.
  onSave('Sandbox', (next, prev) => {
    const mine = { ...(prev ?? { id: '', info: {} }), name: next.name, config: next.config } as Sandbox;
    const at = mine.config.server_id;
    if (!at) return;
    const wanted = desiredName(mine);
    const names = (o: Sandbox) =>
      new Set([whereOf(o), { server_id: o.config.server_id, name: desiredName(o) }].filter((w) => w.server_id === at).map((w) => w.name));
    for (const o of allResources('Sandbox')) {
      if (prev && o.id === prev.id) continue;
      if (!names(o).has(wanted)) continue;
      if (prev && prev.config.server_id === at && names(o).has(desiredName(prev))) continue;
      throw new HttpError(409, { code: 'err.sandboxes.theSandboxNameOnThisServer', params: { name: o.name, wanted, name2: next.name } });
    }
  });
  // msb's groups that reach the host itself or cloud metadata are an admin's to allow
  onSave('Sandbox', (next, _prev, user) => {
    const held = (next.config.network?.allow ?? []).filter((d) => ['meta', 'link-local', 'host'].includes(d.trim().toLowerCase()));
    if (held.length && !(user.admin || user.super_admin || user.id === 'System'))
      throw new HttpError(403, { code: 'err.sandboxes.heldInTheAllowListReach', params: { held: held.join(', ') } });
  });
  execute('DeploySandbox', (p: { sandbox: string }, ctx) => deploy(sandboxParam(p), ctx));
  execute('StartSandbox', (p: { sandbox: string }, ctx) => lifecycle(sandboxParam(p), ctx, 'start'));
  execute('StopSandbox', (p: { sandbox: string }, ctx) => lifecycle(sandboxParam(p), ctx, 'stop'));
  execute('RestartSandbox', (p: { sandbox: string }, ctx) => lifecycle(sandboxParam(p), ctx, 'restart'));
  execute('DestroySandbox', (p: { sandbox: string }, ctx) => destroy(sandboxParam(p), ctx));
  execute(
    'RunSandboxCommand',
    (p: { sandbox: string; command: string; workdir?: string; timeout_s?: number }, ctx) => runCommand(sandboxParam(p), p, ctx),
    {
      // refused before the run starts (no failed run is recorded): a key below Manage, then Terminal
      check: (p: { sandbox: string }, ctx) => {
        if (ctx.user.id === 'System') return;
        refuseKeyShell(ctx.user, "a shell is a Manage key's only");
        require_(ctx.user, { type: 'Sandbox', id: sandboxParam(p).id }, 'Operate', 'Terminal');
      },
    },
  );

  // ---------------------------------------------------------------- reads
  const readable = (p: { sandbox?: string; id?: string }, user: User, specific?: 'Logs' | 'Inspect') => {
    const sb = sandboxParam(p);
    require_(user, { type: 'Sandbox', id: sb.id }, 'View', specific);
    guard(sb, user, { level: 'View', specific });
    return sb;
  };
  /** where it lives, connected */
  const live = (sb: Sandbox) => {
    const w = whereOf(sb);
    if (!w.server_id) throw new HttpError(409, { code: 'err.apps.nameHasNoServer', params: { name: sb.name } });
    if (!isConnected(w.server_id))
      throw new HttpError(503, {
        code: 'err.upgrades.nameIsNotConnected',
        params: { name: findResource('Server', w.server_id)?.name ?? 'none' },
      });
    return w;
  };
  read('GetSandboxStatus', async (p: { sandbox: string }, ctx) => {
    const sb = readable(p, ctx.user);
    const w = whereOf(sb);
    const server = w.server_id ? findResource('Server', w.server_id) : undefined;
    const found = listedOf(sb);
    const host = server?.config.public_address || undefined;
    // what msb lists under its name is this sandbox's only when this resource made it. One another
    // resource made (or one made by hand) shows its command only to holders of Inspect on the server, as
    // ListServerSandboxes does, redacted with the secrets of the resource that made it.
    const owner =
      found && !madeHere(sb)
        ? allResources('Sandbox').find(
            (r) => r.id !== sb.id && madeHere(r) && whereOf(r).server_id === w.server_id && whereOf(r).name === found.name,
          )
        : undefined;
    const secrets = owner ? [...new Set([...secretsOf(owner), ...secretsOf(sb)])] : secretsOf(sb);
    const inspect = !!server && can(ctx.user, { type: 'Server', id: server.id }, 'View', 'Inspect');
    const listed = found && !madeHere(sb) && !inspect ? { ...found, command: undefined } : found;
    return {
      state: sandboxState(sb),
      name: w.name,
      server: server ? { id: server.id, name: server.name, connected: isConnected(server.id), public_address: host } : null,
      // what msb lists for it (its command and ports redacted)
      listed: listed ? redactDeep(listed, secrets) : null,
      ports: (listed?.ports ?? []).map((x) => parsePublished(redact(x, secrets))).filter((x) => x !== null),
      listing_error: w.server_id ? listings.get(w.server_id)?.error : undefined,
      capability: w.server_id && isConnected(w.server_id) ? await capabilityOf(w.server_id) : null,
      // a deploy elsewhere waits: the settings name another server or name than the one it runs as
      pending_move:
        madeHere(sb) && (sb.config.server_id !== w.server_id || desiredName(sb) !== w.name)
          ? { server_id: sb.config.server_id, name: desiredName(sb) }
          : null,
    };
  });
  read('GetSandboxLog', async (p: { sandbox: string; tail?: number; source?: 'app' | 'system' | 'all' }, ctx) => {
    const sb = readable(p, ctx.user, 'Logs');
    const w = live(sb);
    const out: LogLine[] = await agent(w.server_id).call(
      'msb.logs',
      { name: w.name, tail: Math.min(p.tail ?? 300, 20_000), source: p.source, sessions: sessionsFor(ctx.user, sb) },
      { timeout: 60_000 },
    );
    return redactDeep(out, secretsOf(sb));
  });
  read('SearchSandboxLog', async (p: { sandbox: string; terms: string[]; combinator?: 'And' | 'Or'; invert?: boolean }, ctx) => {
    const sb = readable(p, ctx.user, 'Logs');
    const w = live(sb);
    const all: LogLine[] = await agent(w.server_id).call(
      'msb.logs',
      { name: w.name, tail: 20_000, sessions: sessionsFor(ctx.user, sb) },
      { timeout: 120_000 },
    );
    // matched on what the person may see (a secret's value is not searchable through Vigil)
    return searchRedacted(all, secretsOf(sb), p.terms, p.combinator, p.invert);
  });
  read('GetSandboxStats', async (p: { sandbox: string }, ctx) => {
    const sb = readable(p, ctx.user);
    const w = live(sb);
    if (!listedOf(sb)) throw new HttpError(404, { code: 'err.sandboxes.nameHasNoSandbox', params: { name: sb.name } });
    return agent(w.server_id).call('msb.metrics', { name: w.name }, { timeout: 30_000 });
  });
  read('InspectSandbox', async (p: { sandbox: string }, ctx) => {
    const sb = readable(p, ctx.user, 'Inspect');
    const w = live(sb);
    return redactDeep(await agent(w.server_id).call('msb.inspect', { name: w.name }, { timeout: 30_000 }), secretsOf(sb));
  });
  /** a server and microsandbox: msb's version, the hypervisor, the doctor, or why not */
  read('GetServerMicrosandbox', async (p: { server: string; fresh?: boolean }, ctx) => {
    const s = getResource('Server', String(p.server ?? ''));
    require_(ctx.user, { type: 'Server', id: s.id }, 'View');
    if (!isConnected(s.id)) return { connected: false, capability: caps.get(s.id) ?? null };
    return { connected: true, capability: await capabilityOf(s.id, !!p.fresh) };
  });
  /** every sandbox on a server, Vigil's and the ones made by hand (unmanaged); commands only with Inspect on it */
  read('ListServerSandboxes', async (p: { server: string }, ctx) => {
    const s = getResource('Server', String(p.server ?? ''));
    require_(ctx.user, { type: 'Server', id: s.id }, 'View');
    if (isConnected(s.id) && Date.now() - (listings.get(s.id)?.at ?? 0) > 1000) await refreshSandboxes(s.id);
    const l = listings.get(s.id);
    const inspect = can(ctx.user, { type: 'Server', id: s.id }, 'View', 'Inspect');
    const mine = allResources('Sandbox').filter((sb) => whereOf(sb).server_id === s.id);
    return {
      available: !!l?.available,
      error: l?.error,
      at: l?.at,
      sandboxes: (l?.sandboxes ?? []).map((x) => {
        const sb = mine.find((r) => whereOf(r).name === x.name);
        const visible = sb && can(ctx.user, { type: 'Sandbox', id: sb.id }, 'View');
        const row = {
          ...x,
          command: inspect ? x.command : undefined,
          managed: !!sb,
          sandbox_id: visible ? sb!.id : undefined,
          sandbox: visible ? sb!.name : undefined,
          state: sandboxStateOf(x.status),
        };
        return sb ? redactDeep(row, secretsOf(sb)) : row;
      }),
    };
  });
  /** where a new sandbox can go: every server this person may put one on, and whether it can run them */
  read('ListMicrosandboxServers', async (_p, ctx) => {
    const servers = allResources('Server').filter((s) => can(ctx.user, { type: 'Server', id: s.id }, 'View', 'Attach'));
    return Promise.all(
      servers.map(async (s) => {
        const connected = s.config.enabled && isConnected(s.id);
        // a server that cannot be asked has no sandbox runtime to offer
        const cap = connected ? await capabilityOf(s.id).catch(() => null) : null;
        return {
          id: s.id,
          name: s.name,
          connected,
          available: !!cap?.available,
          version: cap?.version,
          reason: connected ? cap?.reason : 'Not connected',
          reason_said: connected ? cap?.reason_said : { code: 'err.sandboxes.notConnected' },
          platform: cap?.platform,
          arch: cap?.arch,
          sandboxes: listings.get(s.id)?.sandboxes.length ?? 0,
        };
      }),
    );
  });

  // ---------------------------------------------------------------- polling
  onPoll(async (server) => {
    if ((nextAsk.get(server.id) ?? 0) > Date.now()) return;
    await refreshSandboxes(server.id);
    // the capability is read now and then (and at once for a server new to Core)
    if (!caps.has(server.id) || Date.now() - caps.get(server.id)!.checked_at > CAP_TTL) void capabilityOf(server.id).catch(() => {});
  });
}
