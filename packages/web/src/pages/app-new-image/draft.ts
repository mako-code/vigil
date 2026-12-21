/**
 * The image flow's draft (AppNewImage.tsx): what its steps choose and what follows from it, one object the steps and
 * the summary share (`ImageDraft`). In the order it is made:
 *   what it runs     an image (a popular pick, or typed with its tag and a registry account) or a build at a version
 *                    (useImageChoice)
 *   where            the server, what it already publishes, its networks and registry accounts (useServerChoice)
 *   the name         filled in from the image or the build until the person writes one (the kit's useName)
 *   the container    ports, variables, volumes, restart, network and command, each checked (useContainerChoice)
 *   a pick           a popular image fills the container in; a deep link (?pick=, ?image=) picks one
 *   what is needed   by step, for the summary and each step's `why`
 *   making it        CreateApp with the whole config (a secret typed here kept as a Vigil secret), then DeployApp
 * Deep links: ?image=nginx:alpine, ?pick=postgres, ?build=<id>, ?version=1.2.3.
 */
import { useState } from 'react';
import { slugify, type Version, imageRefAsWritten, imageRegistry } from '@vigil/shared';
import { type ReadResult, read, write } from '../../lib/api';
import { useAppEnvironment } from '../app-new/Environment';
import { useList, useUser } from '../../lib/store';
import { useQuery } from '../../lib/router';
import { useRead } from '../../lib/reads';
import { kvId, type KVPair } from '../../components/KeyValueEditor';
import { useDeployNow } from '../../lib/attach';
import { appServer, isAppHostOffline } from '../../lib/destinations';
import { nameFrom, useFlowRun, useName, type Need } from '../../components/NewFlow';
import { t, locale } from '../../i18n';

export type Popular = ReadResult<'ListPopularImages'>[number];
type PortUse = ReadResult<'ListPorts'>[number];
export interface PortRow {
  id: string;
  host: string;
  container: string;
  protocol: 'tcp' | 'udp';
  /** the host address it is published on: 127.0.0.1 keeps it on the server; empty is every address (public) */
  bind?: string;
}
export interface VolRow {
  id: string;
  source: string;
  /** made from the app's name (`<name>-data`) until the person writes their own */
  auto?: string;
  target: string;
  ro: boolean;
}
export type Restart = 'unless-stopped' | 'always' | 'on-failure' | 'no';
export const RESTARTS: readonly Restart[] = ['unless-stopped', 'always', 'on-failure', 'no'];
export const restartWord = (r: string): string =>
  r === 'unless-stopped'
    ? t('apps.unlessStopped')
    : r === 'always'
      ? t('apps.always')
      : r === 'on-failure'
        ? t('apps.onFailure')
        : r === 'no'
          ? t('apps.never')
          : r;
/** what a port's problem is about: the field it is drawn on */
type PortIssue = { text: string; field: 'host' | 'container'; suggest?: number };

/** an image reference without its tag: lowercase path parts, an optional registry host first */
const IMAGE =
  /^(?:(?:[a-zA-Z0-9-]+\.)+[a-zA-Z0-9-]+(?::\d+)?\/|localhost(?::\d+)?\/|[a-zA-Z0-9-]+:\d+\/)?[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)*$/;
const TAG = /^[\w][\w.-]{0,127}$/;
const VOLUME_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]+$/;
export const LATEST = '0.0.0';
/** the tag an image is pulled at when none is named: a code, the same in every language */
const LATEST_TAG = 'latest';

/** `nginx:1.29` → ['nginx', '1.29']; `localhost:5000/app` keeps its port; a digest stays in the name (shared's reading) */
function splitRef(ref: string): [string, string] {
  const p = imageRefAsWritten(ref.trim());
  return p.digest || !p.repository || p.tag === undefined ? [ref.trim(), ''] : [p.repository, p.tag];
}
const parseVersion = (s: string): Version => {
  const [major = 0, minor = 0, patch = 0] = s.split('.').map((n) => Number(n) || 0);
  return { major, minor, patch };
};

/** what it runs: an image from a registry (a popular one picked, or typed with its tag) or one of your builds */
function useImageChoice(query: URLSearchParams) {
  const [src, setSrc] = useState<'image' | 'build'>(query.get('build') ? 'build' : 'image');
  const popular = useRead(() => read('ListPopularImages'), [], { fallback: [] });
  const [picked, setPicked] = useState('');
  const [image, setImage] = useState('');
  const [tag, setTag] = useState(LATEST_TAG);
  const [regAccount, setRegAccount] = useState('');
  const builds = useList('Build').filter((b) => !b.template);
  const [build, setBuild] = useState(query.get('build') ?? '');
  const buildItem = builds.find((b) => b.id === build || b.name === build);
  // a build's Versions tab hands over the version too (?build=…&version=1.2.3)
  const [version, setVersion] = useState(/^\d+\.\d+\.\d+$/.test(query.get('version') ?? '') ? query.get('version')! : LATEST);
  const versions = useRead(
    () => read('ListBuildVersions', { build: buildItem!.id, limit: 25 }),
    src === 'build' && buildItem ? [buildItem.id] : null,
    { fallback: [] },
  );
  const imageRef =
    src === 'build'
      ? `${buildItem?.info.image ?? buildItem?.name ?? 'build'}:${version === LATEST ? LATEST_TAG : version}`
      : `${image.trim()}${tag.trim() ? `:${tag.trim()}` : ''}`;
  const i = image.trim();
  const imageProblem = !i
    ? ''
    : /\s/.test(i)
      ? t('apps.anImageNameHasNo')
      : !i.includes('@') && !IMAGE.test(i)
        ? t('apps.imageNamesAreLowercaseLetters')
        : '';
  const tagProblem = tag.trim() && !image.includes('@') && !TAG.test(tag.trim()) ? t('apps.aTagIsLettersDigits') : '';
  // a tag typed into the image field moves to the tag field once the field is left
  const settleRef = () => {
    const [n, it] = splitRef(image);
    if (it && TAG.test(it)) {
      setImage(n);
      setTag(it);
    }
  };
  return {
    src,
    setSrc,
    popular,
    picked,
    setPicked,
    image,
    setImage,
    tag,
    setTag,
    regAccount,
    setRegAccount,
    builds,
    setBuild,
    buildItem,
    version,
    setVersion,
    versions,
    imageRef,
    imageProblem,
    tagProblem,
    settleRef,
  };
}

/** where it runs: the server, what it already publishes, its networks, and the registry accounts it can pull with */
function useServerChoice(image: string, initialServer: string) {
  const [serverPick, setServer] = useState(initialServer);
  const serverItem = appServer(useList('Server'), serverPick);
  const server = serverItem?.id ?? '';
  const serverName = serverItem?.name ?? t('apps.theServer');
  const taken = useRead(() => read('ListPorts', { servers: [server] }), serverItem?.state === 'Ok' ? [server] : null, { fallback: [] });
  const networks = useRead(() => read('ListNetworks', { server }), serverItem?.state === 'Ok' ? [server] : null, { fallback: [] });
  const registries = useRead(
    () => read('ListRegistryAccountsFromConfig', server ? { target: { type: 'Server', id: server } } : {}),
    [server],
    { fallback: [] },
  );
  const domain = imageRegistry(image);
  const regAccounts =
    (registries.value ?? []).find((r) => r.domain === domain || (domain === 'docker.io' && r.domain === 'registry-1.docker.io'))
      ?.accounts ?? [];
  return { server, setServer, serverItem, serverName, taken, networks, domain, regAccounts };
}

/** the container: its ports (checked against what the server publishes), variables, volumes and how it runs */
function useContainerChoice(taken: PortUse[], serverName: string, name: string) {
  const [ports, setPorts] = useState<PortRow[]>([]);
  const [env, setEnv] = useState<KVPair[]>([]);
  const [required, setRequired] = useState<string[]>([]);
  const [volumes, setVolumes] = useState<VolRow[]>([]);
  const [restart, setRestart] = useState<Restart>('unless-stopped');
  // bridge: Docker's default bridge (as docker run joins it); '': the app's own network (compose makes it); host, none
  // or a network made outside it
  const [network, setNetwork] = useState('bridge');
  const [command, setCommand] = useState('');

  const usedOn = (port: number, proto: string) => taken.find((it) => it.host_port === port && it.protocol === proto);
  /** the first host port from `from` that nothing on the server or in the form uses */
  const freePort = (from: number, proto = 'tcp', skip?: string) => {
    for (let p = from; p < Math.min(65536, from + 200); p++)
      if (!usedOn(p, proto) && !ports.some((r) => r.id !== skip && Number(r.host) === p && r.protocol === proto)) return p;
    return from;
  };
  const portIssue = (r: PortRow, i: number): PortIssue | null => {
    const hp = r.host.trim();
    const cp = r.container.trim();
    if (!cp) return { text: t('apps.whichPortDoesTheContainer'), field: 'container' };
    if (!/^\d+$/.test(cp) || +cp < 1 || +cp > 65535) return { text: t('apps.aContainerPortIsA'), field: 'container' };
    if (hp && (!/^\d+$/.test(hp) || +hp < 1 || +hp > 65535)) return { text: t('apps.aHostPortIsA'), field: 'host' };
    if (hp && ports.some((o, j) => j < i && o.host.trim() === hp && o.protocol === r.protocol))
      return { text: t('apps.hpIsMappedTwice', { hp }), field: 'host', suggest: freePort(+hp, r.protocol, r.id) };
    const use = hp ? usedOn(+hp, r.protocol) : undefined;
    if (use)
      return {
        text: t('apps.hpIsTakenOnServername', { hp, serverName, name: use.owner?.name ?? use.container ?? t('apps.anotherContainer') }),
        field: 'host',
        suggest: freePort(+hp + 1, r.protocol, r.id),
      };
    return null;
  };
  const filled = ports.filter((r) => r.container.trim());
  const portLines = filled.map(
    (r) =>
      `${r.bind ? `${r.bind}:${r.host.trim()}:` : r.host.trim() ? `${r.host.trim()}:` : ''}${r.container.trim()}${r.protocol === 'udp' ? '/udp' : ''}`,
  );
  const portWords = filled.map(
    (r) =>
      `${r.bind ? `${r.bind}:` : ''}${r.host.trim() || t('apps.anyPort')} → ${r.container.trim()}${r.protocol === 'udp' ? '/udp' : ''}`,
  );
  // Docker publishes on every address of the server, past its firewall
  const publicPorts = network === 'host' ? [] : filled.filter((r) => !r.bind);
  const volSource = (v: VolRow) => (v.auto ? `${name || 'app'}-${v.auto}` : v.source.trim());
  const volIssue = (v: VolRow) => {
    const s = volSource(v);
    if (!s) return t('apps.nameAVolumeOrA');
    if (!s.startsWith('/') && !VOLUME_NAME.test(s)) return t('apps.aVolumeNameIsLetters');
    if (!v.target.trim().startsWith('/')) return t('apps.thePathInTheContainer');
    return '';
  };
  const volLines = volumes
    .filter((v) => volSource(v) && v.target.trim())
    .map((v) => `${volSource(v)}:${v.target.trim()}${v.ro ? ':ro' : ''}`);
  const missing = required.filter((k) => !env.find((p) => p.key.trim() === k)?.value.trim());
  return {
    ports,
    setPorts,
    env,
    setEnv,
    required,
    setRequired,
    volumes,
    setVolumes,
    restart,
    setRestart,
    network,
    setNetwork,
    command,
    setCommand,
    usedOn,
    portIssue,
    portLines,
    portWords,
    publicPorts,
    volSource,
    volIssue,
    volLines,
    missing,
  };
}

const IMAGE_STEPS = ['source', 'server', 'container'] as const;
export type ImageStepId = (typeof IMAGE_STEPS)[number];
export type ImageDraft = ReturnType<typeof useImageDraft>;

export function useImageDraft() {
  const admin = !!useUser()?.admin;
  const query = useQuery();
  const [initial] = useState(() => ({ pick: query.get('pick') ?? '', image: query.get('image') ?? '' }));
  const flow = useFlowRun('App');
  const what = useImageChoice(query);
  const {
    src,
    setSrc,
    popular,
    picked,
    setPicked,
    image,
    setImage,
    setTag,
    regAccount,
    builds,
    buildItem,
    version,
    imageRef,
    imageProblem,
    tagProblem,
  } = what;
  const where = useServerChoice(image, query.get('server') ?? '');
  const { server, serverItem, serverName, taken } = where;
  const [step, setStepTo] = useState(0);
  const setStep = (n: number) => {
    if (n > IMAGE_STEPS.indexOf('server') && server) where.setServer(server);
    setStepTo(n);
  };
  const offline = isAppHostOffline(serverItem) ? serverItem : undefined;
  const { deployNow, setDeployNow } = useDeployNow(!!offline, IMAGE_STEPS[step] === 'container');

  // ---------------------------------------------------------------- the name
  const suggested =
    src === 'build' ? (buildItem ? nameFrom('App', buildItem.name, 'app') : '') : image.trim() ? nameFrom('App', image, 'app') : '';
  const name = useName('App', suggested);
  const box = useContainerChoice(offline ? [] : (taken.value ?? []), serverName, name.final);
  const { ports, setPorts, env, setEnv, setRequired, setVolumes, setCommand, usedOn, portIssue, portLines, volIssue, volLines, missing } =
    box;

  const applyPick = (x: Popular) => {
    setSrc('image');
    setPicked(x.id);
    setImage(x.image);
    setTag(x.tag);
    const rows: PortRow[] = [];
    for (const p of x.ports) {
      const proto = p.protocol ?? 'tcp';
      let h = p.host;
      while (usedOn(h, proto) || rows.some((r) => +r.host === h && r.protocol === proto)) h++;
      rows.push({ id: kvId(), host: String(h), container: String(p.container), protocol: proto, bind: p.bind });
    }
    setPorts(rows);
    setCommand(x.command ?? '');
    setEnv(x.env.map((e) => ({ id: kvId(), key: e.key, value: e.value ?? '', secret: e.secret, store: admin && e.secret })));
    setRequired(x.env.filter((e) => e.required).map((e) => e.key));
    setVolumes(x.volumes.map((v) => ({ id: kvId(), source: '', auto: v.name, target: v.target, ro: false })));
  };
  // a deep link, once the popular images are known: ?pick=postgres or ?image=nginx:alpine
  const [linked, setLinked] = useState(false);
  if (!linked && popular.value && !popular.loading) {
    setLinked(true);
    const x = initial.pick ? popular.value.find((p) => p.id === initial.pick) : undefined;
    if (x) applyPick(x);
    else if (initial.image && !image) {
      const [n, it] = splitRef(initial.image);
      setImage(n);
      setTag(it || LATEST_TAG);
    }
  }
  const environment = useAppEnvironment(name.final, env, setEnv, step === 2);

  // ---------------------------------------------------------------- what is still needed, by step
  // each in a few words (a Need, for the summary) and the first of each step as its sentence (the step's `why`)
  const needs: (Need & { why: string })[] = [];
  const need = (key: string, step: ImageStepId, what: string, why: string) => needs.push({ key, step, what, why });
  if (!flow.made) {
    if (src === 'image') {
      if (!image.trim()) need('image', 'source', t('parts.needAnImage'), t('apps.nameAnImageOrPick'));
      else if (imageProblem) need('image', 'source', t('parts.needAValidImageName'), imageProblem);
      if (tagProblem) need('tag', 'source', t('parts.needAValidTag'), tagProblem);
    } else if (!buildItem)
      need(
        'build',
        'source',
        builds.length ? t('apps.oneOfYourBuilds2') : t('apps.aBuildMakeOneFirst'),
        builds.length ? t('apps.chooseABuild') : t('apps.noBuildsYetABuild'),
      );
    if (name.problem && (image.trim() || buildItem || name.name)) need('name', 'source', name.need, name.problem);
    if (!serverItem) need('server', 'server', t('parts.needAServer'), t('apps.chooseAServer'));
    ports.forEach((r, i) => {
      const issue = portIssue(r, i);
      if (issue) need(`port-${r.id}`, 'container', t('apps.aFixForPortHost', { host: r.host || r.container || i + 1 }), issue.text);
    });
    if (environment.why) need('env', 'container', environment.why, environment.why);
    for (const k of missing) need(`req-${k}`, 'container', t('apps.aValueForK', { k }), t('apps.aValueForK', { k }));
    box.volumes.forEach((v, i) => {
      const issue = volIssue(v);
      if (issue) need(`vol-${v.id}`, 'container', t('apps.aFixForVolumeN', { n: i + 1 }), issue);
    });
  }
  const whys: Record<ImageStepId, string | undefined> = {
    source: needs.find((n) => n.step === 'source')?.why,
    server: needs.find((n) => n.step === 'server')?.why,
    container: needs.find((n) => n.step === 'container')?.why,
  };
  /** open a step: the first one before it that still wants something, else it */
  const goStep = (id: string) => {
    const i = IMAGE_STEPS.indexOf(id as ImageStepId);
    if (i < 0) return;
    const first = IMAGE_STEPS.findIndex((s, j) => j < i && whys[s]);
    setStep(first >= 0 ? first : i);
  };

  // the app's one service, as compose runs it (Vigil writes the file from this form)
  const serviceName = slugify(name.final || 'app').replace(/^[^a-z0-9]+/, '') || 'app';
  const create = async () => {
    const config = {
      source: 'image' as const,
      server_id: server,
      registry_account: src === 'image' ? regAccount : '',
      service: {
        name: serviceName,
        ...(src === 'image'
          ? { image: imageRef }
          : { build_id: buildItem!.id, build_version: parseVersion(version), redeploy_after_build: version === LATEST }),
        networks: box.network,
        restart: box.restart,
        command: box.command.trim(),
        ports: portLines.join('\n'),
        volumes: volLines.join('\n'),
      },
      environment: await environment.save(),
      rollback_on_failure: true,
    };
    const pick = popular.value?.find((p) => p.id === picked);
    const made = await write('CreateApp', {
      name: name.final.trim(),
      config,
      description: pick && image === pick.image ? (locale() === 'de' && pick.de ? pick.de.description : pick.description) : '',
    });
    name.setMade(made.id);
    return { id: made.id, name: made.name };
  };
  const finish = () => flow.begin(create, deployNow ? (id) => ({ name: 'DeployApp', params: { app: id } }) : undefined);

  // something was entered (what a deep link filled in is not): leaving asks first
  const [touched, setTouched] = useState(false);
  const touching =
    <A extends unknown[]>(f: (...a: A) => void) =>
    (...a: A) => {
      setTouched(true);
      f(...a);
    };
  const dirty = touched || step > 0 || !!name.name;

  return {
    flow,
    ...what,
    setSrc: touching(what.setSrc),
    setPicked: touching(what.setPicked),
    setImage: touching(what.setImage),
    setTag: touching(what.setTag),
    setRegAccount: touching(what.setRegAccount),
    setBuild: touching(what.setBuild),
    setVersion: touching(what.setVersion),
    ...where,
    setServer: touching(where.setServer),
    name,
    ...box,
    setPorts: touching(box.setPorts),
    setVolumes: touching(box.setVolumes),
    setRestart: touching(box.setRestart),
    setNetwork: touching(box.setNetwork),
    setCommand: touching(box.setCommand),
    applyPick: touching(applyPick),
    needs,
    whys,
    step,
    setStep,
    goStep,
    offline,
    deployNow,
    setDeployNow,
    environment,
    finish,
    dirty,
  };
}
