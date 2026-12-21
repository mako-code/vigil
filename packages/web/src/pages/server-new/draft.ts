/**
 * Connect a server's state (ServerNew.tsx): what its steps choose and where the connection stands, one object the
 * steps and "The new server" share (`Connect`). In the order a person goes:
 *   the name      as typed, and the name the agent connects as (letters, digits and dashes): every command carries it
 *   how           outbound, the agent dials Core directly or over Tailscale (an onboarding key, made once when the command first shows; only an
 *                 admin may make one), or inbound, Core dials the agent at its address; `?mode=inbound` starts there
 *   the commands  as the host runs them: the agent in Docker or as its one file (outbound), in Docker (inbound), with
 *                 Core's address as an agent dials it and Core's key pinned
 *   the stage     form → listening (outbound: the command is out) or dialling (inbound: the server is made) →
 *                 connected, which opens the new server's page; or failed (inbound: nothing answered; the server is
 *                 kept, Core dials it again by itself, and Try again saves the address as it is now)
 */
import { useEffect, useRef, useState } from 'react';
import { read, write } from '../../lib/api';
import { store, useList, useUser, type ListItem } from '../../lib/store';
import { useValue } from '../../lib/signal';
import { useQuery } from '../../lib/router';
import { useRead } from '../../lib/reads';
import { agentImage, tailnetAddress, outboundAgentCommand, shellWord, type CoreForAgent } from '../../lib/agent-command';
import { useFlowRun, type FlowPhase, type FlowRun, type Need } from '../../components/NewFlow';
import { t } from '../../i18n';

export type Mode = 'outbound' | 'inbound' | 'tailscale';
export type RunAs = 'docker' | 'native';
type StepId = 'name' | 'how' | 'run' | 'address';
const STEPS: Record<Mode, StepId[]> = {
  outbound: ['name', 'how', 'run'],
  tailscale: ['name', 'how', 'run'],
  inbound: ['name', 'how', 'run', 'address'],
};

/** Where the connection stands. */
type Stage =
  | { at: 'form' }
  /** outbound: the command is out (a name and a key); the page waits for the agent to dial in */
  | { at: 'listening' }
  /** inbound: the server is made; Core dials its address */
  | { at: 'dialling' }
  /** inbound: nothing answered; the server is kept and dialled again by Core */
  | { at: 'failed'; server: ListItem }
  | { at: 'connected'; server: ListItem };

/** how the header says it: the form, then under way, then how it ended */
const PHASE: Record<Stage['at'], FlowPhase> = {
  form: 'form',
  listening: 'running',
  dialling: 'running',
  failed: 'failed',
  connected: 'done',
};

/** a name as the agent connects as it: lower case, letters, digits and dashes */
const serverSlug = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-|-$/g, '');

const loopback = (u: string) => {
  try {
    const h = new URL(u).hostname;
    return h === 'localhost' || h.startsWith('127.') || h === '[::1]';
  } catch {
    return false;
  }
};

/** An outbound agent run as its one file on the host, without Docker. */
const nativeAgentCommand = (o: { core_address: string; key: string; name: string; public_key?: string }) => [
  `VIGIL_CORE_ADDRESS=${shellWord(o.core_address)} \\`,
  `VIGIL_ONBOARDING_KEY=${shellWord(o.key)} \\`,
  `VIGIL_CONNECT_AS=${shellWord(o.name)} \\`,
  `VIGIL_CORE_PUBLIC_KEYS=${shellWord(o.public_key ?? '')} \\`,
  'VIGIL_PORT=0 vigil-agent',
];

/** An inbound agent in Docker: it listens on 8461 for this Core only. */
const inboundAgentCommand = (o: { head: string; public_key?: string; image: string }) => [
  o.head,
  '  -v /var/run/docker.sock:/var/run/docker.sock \\',
  '  -v /proc:/host/proc:ro -v /etc/vigil:/etc/vigil \\',
  `  -e VIGIL_CORE_PUBLIC_KEYS=${shellWord(o.public_key ?? '')} \\`,
  '  -e VIGIL_PROC_DIR=/host/proc \\',
  `  ${o.image}`,
];

/** the next change of the lists, or `ms` without one */
const changeOr = (ms: number) =>
  new Promise<void>((done) => {
    const off = store.lists.subscribe(() => {
      off();
      clearTimeout(timer);
      done();
    });
    const timer = setTimeout(() => {
      off();
      done();
    }, ms);
  });

/**
 * How Core's first dial of a server went: its row once it is connected, once its dial reports an error other than
 * the one it had before (`before`: a retry's old error stays until the new address answers), or after `ms` (Core gives
 * a handshake 10 s). A new server is NotOk until its first dial lands, so NotOk alone says nothing yet.
 */
async function dialOutcome(id: string, before: string | undefined, alive: () => boolean, ms = 12_000) {
  const end = Date.now() + ms;
  for (;;) {
    await store.refreshType('Server');
    const s = store.find('Server', id);
    const error = s?.info.error;
    if (!alive() || s?.state === 'Ok' || (error && error !== before) || Date.now() > end) return s;
    await changeOr(1500);
  }
}

/** Core resolves an id before a name. Only an unbound server set up by an admin can accept this ordinary key. */
function useServerName(slug: string, admin: boolean, madeId?: string) {
  const servers = useList('Server');
  const loaded = useValue(store.loaded);
  const failed = useValue(store.listsFailed);
  const existing = !slug || madeId ? undefined : (servers.find((s) => s.id === slug) ?? servers.find((s) => s.name === slug));
  const candidate =
    admin &&
    existing?.name === slug &&
    !existing.template &&
    existing.state === 'NotOk' &&
    !existing.info.address &&
    !existing.info.local &&
    !existing.info.fingerprint
      ? existing
      : undefined;
  const details = useRead(() => read('GetServer', { server: candidate!.id }), candidate ? [candidate.id] : null, { keepPrevious: false });
  const record = candidate && details.value?.id === candidate.id ? details.value : undefined;
  const reuse =
    !!record &&
    record.name === slug &&
    record.info.created_by_admin === true &&
    record.config.enabled &&
    !record.config.local &&
    !record.config.public_key &&
    !record.config.address;
  const unavailable = !madeId && ((!loaded && failed) || !!(candidate && details.fault));
  const checking = !madeId && !unavailable && (!loaded || !!(candidate && !record));
  const problem = unavailable
    ? t('server.cannotCheckName')
    : checking
      ? undefined
      : slug.length > 100
        ? t('parts.keepTheNameUnder100')
        : existing && !reuse
          ? t('server.duplicateName', { name: slug })
          : undefined;
  return {
    servers,
    existing,
    reuse,
    problem,
    checking,
    retry: unavailable ? () => (candidate ? details.refetch() : void store.refreshAll()) : undefined,
  };
}

/** Correlate a live connection with this command's key. An unrelated server with the same name is not an arrival. */
function useArrival(servers: ListItem[], keyId: string | undefined, expected: { name: string; id?: string } | undefined) {
  const matching = expected && servers.find((s) => s.name === expected.name && (!expected.id || expected.id === s.id));
  const online = matching?.state === 'Ok' && matching.info.connection === 'outbound' ? matching : undefined;
  const receipt = useRead(() => read('ListOnboardingKeys'), keyId && online ? [keyId, online.id] : null, { keepPrevious: false });
  const arrived = online && receipt.value?.some((k) => k.id === keyId && k.onboarded.includes(online.id)) ? online : undefined;
  const [attempt, setAttempt] = useState(0);
  const [stalledFor, setStalledFor] = useState<string>();
  const waiting = expected && keyId && !arrived ? expected.name : undefined;
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setStalledFor(waiting), 45_000);
    return () => clearTimeout(timer);
  }, [waiting, attempt]);
  const retry = () => {
    setStalledFor(undefined);
    setAttempt((n) => n + 1);
    void store.refreshType('Server');
    if (online) receipt.refetch();
  };
  return {
    arrived,
    retry,
    stalled: !!waiting && (stalledFor === waiting || !!receipt.fault),
    checking: !!online && receipt.loading,
    other: online && receipt.value && !arrived ? online : undefined,
  };
}

export function useConnect() {
  const user = useUser();
  const admin = !!(user?.admin || user?.super_admin);
  const q = useQuery();
  // where to start: the list's empty state names a way; only an admin may make the onboarding key outbound needs
  const [mode, setMode] = useState<Mode>(() => (q.get('mode') === 'inbound' || !admin ? 'inbound' : 'outbound'));
  const [name, setName] = useState('');
  const [address, setAddress] = useState('');
  const [runAs, setRunAs] = useState<RunAs>('docker');
  const [step, setStepRaw] = useState(0);
  const slug = serverSlug(name);
  const core = useRead<CoreForAgent>(() => read('GetCoreInfo'), []);
  const flow = useFlowRun('Server');

  // ---------------------------------------------------------------- Core as an agent dials it
  // its public URL, unless that is this machine's own name (localhost, Core's default) while this page was opened at a
  // real address, which another host can reach
  const pub = core.value?.public_url;
  const origin = window.location.origin;
  const coreBase = pub && !(loopback(pub) && !loopback(origin)) ? pub : origin;
  const tailnet = tailnetAddress(core.value);
  const coreAddress = mode === 'tailscale' ? (tailnet ?? '') : coreBase.replace(/^http/, 'ws');
  /** the only address known is this machine's own: an agent on another host cannot dial it */
  const localOnly = mode === 'outbound' && loopback(coreBase);

  // ---------------------------------------------------------------- the onboarding key: one for the page
  const [key, setKey] = useState<{ id: string; key: string } | null>(null);
  const [keyError, setKeyError] = useState('');
  const making = useRef<Promise<void> | null>(null);
  const slugNow = useRef(slug);
  slugNow.current = slug;
  const makeKey = () =>
    (making.current ??= (async () => {
      setKeyError('');
      try {
        const k = await write('CreateOnboardingKey', {
          name: t('server.connectSlug', { slug: slugNow.current || t('server.aServer') }),
          expires: Date.now() + 24 * 3600_000,
        });
        setKey({ id: k.id, key: k.key });
      } catch (e) {
        setKeyError(e instanceof Error ? e.message : String(e));
        making.current = null;
      }
    })());

  const ids = STEPS[mode];
  const madeId = flow.made?.id;
  const nameCheck = useServerName(slug, admin, madeId);
  const [expected, setExpected] = useState<{ name: string; id?: string }>();
  const issued = mode !== 'inbound' && expected?.name === slug && step >= ids.indexOf('run') ? expected : undefined;
  const arrival = useArrival(nameCheck.servers, key?.id, issued);
  const nameWhy = !slug ? (mode !== 'inbound' ? t('server.nameTheServerFirstThe') : t('server.nameTheServerFirst')) : nameCheck.problem;
  const howWhy =
    mode === 'inbound' && nameCheck.reuse
      ? t('server.mustDialCore')
      : mode !== 'inbound' && (!coreAddress || !core.value?.public_key)
        ? t('server.waitForCore')
        : undefined;
  /** Summary shortcuts and Continue go through the same checks before a key or command is issued. */
  const setStep = (n: number) => {
    if (n > 0 && (nameWhy || nameCheck.checking)) return setStepRaw(0);
    if (n >= ids.indexOf('run') && howWhy) return setStepRaw(1);
    setStepRaw(n);
    if (mode !== 'inbound' && n >= ids.indexOf('run')) {
      setExpected({ name: slug, id: nameCheck.existing?.id });
      void makeKey();
    }
  };
  const goStep = (id: string) => setStep(Math.max(0, ids.indexOf(id as StepId)));

  // ---------------------------------------------------------------- the commands
  const placeholder = t('server.makingAKey');
  const image = agentImage(core.value);
  const commands = {
    docker: outboundAgentCommand({
      head: t('server.dockerRunDNameVigil'),
      core_address: coreAddress,
      key: key?.key ?? placeholder,
      name: slug,
      public_key: core.value?.public_key,
      image,
    }).split('\n'),
    native: nativeAgentCommand({ core_address: coreAddress, key: key?.key ?? placeholder, name: slug, public_key: core.value?.public_key }),
    inbound: inboundAgentCommand({ head: t('server.dockerRunDNameVigil2'), public_key: core.value?.public_key, image }),
  };

  // ---------------------------------------------------------------- where it stands
  const arrived = madeId ? nameCheck.servers.find((s) => s.id === madeId) : arrival.arrived;
  const [failed, setFailed] = useState(false);
  const [dialled, setDialled] = useState('');
  const stage: Stage =
    arrived?.state === 'Ok'
      ? { at: 'connected', server: arrived }
      : madeId && failed && arrived
        ? { at: 'failed', server: arrived }
        : madeId
          ? { at: 'dialling' }
          : issued && key
            ? { at: 'listening' }
            : { at: 'form' };

  // connected: every step folds, then the summary's head grows into the new server's page
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const latest = useRef({ flow, key, steps: ids.length });
  latest.current = { flow, key, steps: ids.length };
  const connectedId = stage.at === 'connected' ? stage.server.id : '';
  const connectedName = stage.at === 'connected' ? stage.server.name : '';
  useEffect(() => {
    if (!connectedId) return;
    const { flow: f, key: k, steps } = latest.current;
    // connected inbound: the onboarding key made for the other way was never used, and goes
    if (k && f.made?.id === connectedId) {
      setKey(null);
      void write('DeleteOnboardingKey', { id: k.id }).catch(() => {});
    }
    setStepRaw(steps);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone = false;
    void f
      .work(() => Promise.resolve({ id: connectedId, name: connectedName }))
      .then(() => {
        if (!gone) timer = setTimeout(() => latest.current.flow.open(), 900);
      })
      .catch(() => {});
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [connectedId]);

  // ---------------------------------------------------------------- the last step's button
  /** inbound: make the server (or save the address as it is now, once made), then follow Core's first dial */
  const connect = async () => {
    const addr = address.trim();
    setFailed(false);
    const was = flow.made ? store.find('Server', flow.made.id)?.info.error : undefined;
    if (flow.made) await write('UpdateServer', { server: flow.made.id, config: { address: addr } });
    const m = await flow.work(async () => {
      const s = await write('CreateServer', { name: slug, config: { address: addr } });
      return { id: s.id as string, name: slug };
    });
    setDialled(addr);
    const s = await dialOutcome(m.id, was, () => alive.current);
    if (s?.state === 'Ok' || !alive.current) return;
    setFailed(true);
    throw new Error(t('server.nothingAnsweredAtDialled', { dialled: addr }));
  };
  /** outbound: open the server its agent connected as (the page does by itself a beat after it arrives) */
  const open = async () => {
    if (stage.at !== 'connected') return;
    await flow.work(() => Promise.resolve({ id: stage.server.id, name: stage.server.name }));
    flow.open();
  };
  const finish = mode === 'inbound' ? connect : open;
  const finishLabel =
    mode !== 'inbound'
      ? slug
        ? t('server.openName', { name: slug })
        : t('server.connectAServer')
      : stage.at === 'failed'
        ? t('server.tryAgain')
        : slug
          ? t('server.connectSlug', { slug })
          : t('server.connect');

  // ---------------------------------------------------------------- what each step still needs
  const whys: Partial<Record<StepId, string>> = {
    name: nameWhy,
    how: howWhy,
    run: mode !== 'inbound' && stage.at !== 'connected' ? keyError || undefined : undefined,
    address: mode === 'inbound' && !address.trim() ? t('server.giveTheAgentSAddress') : undefined,
  };
  /** outbound, the command shown: the step waits for the agent (said calmly; nothing is wrong yet) */
  const waitingRun =
    mode !== 'inbound' && stage.at !== 'connected' && !keyError ? t('server.waitingForSlugThisChanges', { slug }) : undefined;
  const needs: Need[] = [];
  if (nameWhy && !issued) needs.push({ key: 'name', what: slug ? nameWhy : t('parts.needAName'), step: 'name' });
  if (mode === 'inbound' && !address.trim()) needs.push({ key: 'address', what: t('server.needItsAddress'), step: 'address' });

  /** the summary's head carries the server once it is there: made here (inbound) or arrived (outbound) */
  const shown: FlowRun =
    stage.at === 'connected' && !flow.made ? { ...flow, made: { id: stage.server.id, name: stage.server.name } } : flow;

  return {
    admin,
    nameCheck,
    arrival,
    mode,
    setMode,
    name,
    setName,
    slug,
    address,
    setAddress,
    runAs,
    setRunAs,
    step,
    setStep,
    goStep,
    ids,
    core,
    tailnet,
    coreAddress,
    localOnly,
    key,
    keyError,
    retryKey: () => void makeKey(),
    commands,
    stage,
    phase: PHASE[stage.at],
    dialled: dialled || address.trim(),
    dirty: (!!name.trim() || !!address.trim()) && !flow.made && stage.at !== 'connected',
    flow: shown,
    finish,
    finishLabel,
    whys,
    waitingRun,
    needs,
  };
}

export type Connect = ReturnType<typeof useConnect>;
