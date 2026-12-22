/**
 * The compose flow's draft (AppNew.tsx): what its steps choose and what follows from it, one object the steps and the
 * summary share (`AppDraft`). In the order it is made:
 *   the source and the step   where the compose file comes from; the step open and the furthest one reached
 *   a repository              GitHub or any git address, read for its branches and compose files (useRepoChoice)
 *   a folder on the server    (useFolderChoice)
 *   a template                Vigil's, yours or a source's, whose text is read before it deploys (useTemplateChoice)
 *   written here              the editor's text
 *   where, and its name       a server or a swarm (usePlaceChoice), and the name the app takes (the kit's useName)
 *   the variables             the ones its compose file reads, the host ports they publish checked against the server
 *   the holds                 what each step still needs, as a sentence (its `why`) and in a few words (a Need)
 *   making it                 the flow's run: CreateApp, then DeployApp when it deploys now
 * Deep links: ?from=git|url|host|template|ui (the source chosen: the next step opens), ?repo=&provider=, ?template=,
 * ?server=, ?swarm=.
 */
import { useEffect, useMemo, useState } from 'react';
import { hostPortVariables, looksLikeGitAddress, readCompose, slugify, type ComposeSummary } from '@vigil/shared';
import { toast } from '@/etro/ui/toast';
import { type ReadResult, read, write } from '../../lib/api';
import { useList, useUser } from '../../lib/store';
import { go, useQuery } from '../../lib/router';
import { hostOfAddress } from '../../lib/paths';
import { attachNowhere } from '../../lib/attach';
import { useDeployNow } from '../../lib/attach';
import { appServer, appSwarm, isAppHostOffline } from '../../lib/destinations';
import { useRead } from '../../lib/reads';
import { managerOf } from '../../components/AppFields';
import { kvId, type KVPair } from '../../components/KeyValueEditor';
import { parseRepoAddress, useFlowRun, useName, type Need, type RepoHit } from '../../components/NewFlow';
import { useAppEnvironment } from './Environment';
import { t, fmt, locale } from '../../i18n';

export type Source = 'git' | 'url' | 'host' | 'template' | 'ui';
export type SourceChoice = Source | 'image' | 'import';
const SOURCES: readonly Source[] = ['git', 'url', 'host', 'template', 'ui'];
export const STEPS = ['source', 'what', 'where', 'env', 'review'] as const;
export type StepId = (typeof STEPS)[number];

type ListedTemplate = ReadResult<'ListAppTemplates'>[number];
export type Template =
  Exclude<ListedTemplate, { source: 'yours' }> | Omit<Extract<ListedTemplate, { source: 'yours' }>, 'compose' | 'category'>;

const envDefaults = (env?: string) =>
  new Map(
    (env ?? '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && l.includes('='))
      .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1)] as const),
  );

const SAMPLE = `services:
  web:
    image: traefik/whoami:v1.11
    restart: unless-stopped
    ports:
      - "\${PORT:-8000}:80"
`;

const secretish = (k: string) => /(pass(word)?|secret|token|key|salt|private)/i.test(k);
/** each source in a word: the summary's "From", the source step's folded line */
export const sourceWord = (s: Source): string =>
  s === 'git'
    ? 'GitHub'
    : s === 'url'
      ? t('apps.aGitAddress')
      : s === 'host'
        ? t('apps.aFolderOnTheServer')
        : s === 'template'
          ? t('apps.aTemplate')
          : t('apps.writtenHere');
/** "web, db and 2 more" */
export const names = (xs: string[], n = 3) =>
  xs.length <= n ? fmt().list(xs) : t('apps.joinAndNMore', { join: xs.slice(0, n).join(', '), n: xs.length - n });

/** a value that settles a moment after it stops changing (a search as it is typed) */
function useSettled<T>(v: T, ms: number): T {
  const [settled, setSettled] = useState(v);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(v), ms);
    return () => clearTimeout(timer);
  }, [v, ms]);
  return settled;
}

/** a repository: GitHub's (searched, or through Vigil's GitHub App) or any git address, read for its compose files */
function useRepoChoice(source: Source, onChooser: boolean, initial: { repo: string; provider: string; address: string }) {
  const admin = !!useUser()?.admin;
  const showGithub = onChooser || source === 'git';
  const accounts = useRead(() => read('ListGitAccounts'), showGithub || source === 'url' ? [] : null, { fallback: [] });
  // Vigil's GitHub App (admins): with an installation, its repositories are listed with no account chosen
  const ghApp = useRead(() => read('GetGithubApp', { ask_github: false }), admin && showGithub ? [] : null);
  const appOn = !!ghApp.value?.configured && (ghApp.value?.installations ?? 0) > 0;
  const all = accounts.value ?? [];
  const githubAccounts = all.filter((a) => a.domain === 'github.com');
  const otherAccounts = all.filter((a) => a.domain !== 'github.com');
  const [account, setAccount] = useState('');
  const acct = all.find((a) => a.id === account);
  const [q, setQ] = useState('');
  const settledQ = useSettled(q, 280);
  const repoAsk = source === 'git' ? { account: acct?.username ?? '', query: settledQ, app: appOn } : null;
  const repos = useRead(
    () => {
      const p = repoAsk!;
      return looksLikeGitAddress(p.query)
        ? Promise.resolve([] as RepoHit[])
        : p.account || p.app || p.query.trim().length > 1
          ? read('ListGitRepos', { provider: 'github.com', account: p.account || undefined, query: p.query || undefined })
          : Promise.resolve([] as RepoHit[]);
    },
    repoAsk ? [repoAsk] : null,
    { fallback: [] },
  );
  // the repository chosen, as one value: an address sets its name, host and scheme at once, so it is read once (with
  // its own host: an address that is not GitHub's is never asked of GitHub). Settings › GitHub links a repository here.
  const [chosen, setChosen] = useState<{ repo: string; provider: string; https?: boolean }>({
    repo: initial.repo,
    provider: initial.provider,
  });
  const { repo, provider, https } = chosen;
  // the branch the person chose ('' is the repository's default, which the reading names)
  const [branch, setBranch] = useState('');
  const [file, setFile] = useState('');
  const pick = (r: string, host = '', secure?: boolean) => {
    setChosen({ repo: r, provider: host, https: secure });
    setBranch('');
    setFile('');
  };
  /** what was pasted or typed: an address chooses its own host and scheme; owner/name is GitHub's */
  const pickText = (v: string) => {
    const a = parseRepoAddress(v, hostOfAddress(v));
    if (a) pick(a.repo, a.provider === 'github.com' ? '' : a.provider, a.https);
    else pick(v.trim());
  };
  const inspectAsk =
    (source === 'git' || source === 'url') && repo ? { repo, account: acct?.username ?? '', branch, provider, https } : null;
  const inspection = useRead(
    () => {
      const p = inspectAsk!;
      return read('InspectGitRepo', {
        repo: p.repo,
        provider: p.provider || undefined,
        https: p.https,
        account: p.account || undefined,
        branch: p.branch || undefined,
      });
    },
    inspectAsk ? [inspectAsk] : null,
    { keepPrevious: false },
  );
  const inspected = inspection.fault ? undefined : inspection.value;
  // the compose file chosen: the person's, while the repository has it, else its first
  const chosenFile = inspected?.compose_files.some((f) => f.path === file) ? file : (inspected?.compose_files[0]?.path ?? '');
  const composeFile = inspected?.compose_files.find((f) => f.path === chosenFile);
  // a repository with many compose files gets a filter (the chosen one always stays in view)
  const [fileQ, setFileQ] = useState('');
  const f = fileQ.trim().toLowerCase();
  const shownFiles = (inspected?.compose_files ?? []).filter((x) => !f || x.path.toLowerCase().includes(f) || x.path === chosenFile);
  // what an address typed or pasted would choose
  const [address, setAddress] = useState(initial.address);
  const parsed = parseRepoAddress(address, acct?.domain ?? hostOfAddress(address) ?? 'github.com', acct ? !!acct.https : undefined);
  const gitWhere = `${provider && provider !== 'github.com' ? `${provider}/` : ''}${inspected?.repo ?? repo}`;
  return {
    admin,
    accounts,
    ghApp,
    appOn,
    githubAccounts,
    otherAccounts,
    account,
    setAccount,
    acct,
    q,
    setQ,
    repos,
    repo,
    provider,
    https,
    branch,
    setBranch,
    pick,
    pickText,
    inspection,
    inspected,
    file: chosenFile,
    composeFile,
    setFile,
    fileQ,
    setFileQ,
    shownFiles,
    address,
    setAddress,
    parsed,
    gitWhere,
  };
}

/** compose files already in a folder on the server */
function useFolderChoice() {
  const [folder, setFolder] = useState('');
  const [hostFiles, setHostFiles] = useState('compose.yaml');
  const folderIssue = !folder.trim() ? t('apps.nameTheFolderOnThe') : !folder.trim().startsWith('/') ? t('apps.aFolderOnTheServer2') : '';
  const hostFileList = hostFiles
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean);
  return { folder, setFolder, hostFiles, setHostFiles, folderIssue, hostFileList };
}

/** a template: Vigil's, yours, or a template source's (read when chosen, and read by the person before it deploys) */
function useTemplateChoice(source: Source, initial: string) {
  const active = source === 'template';
  const templates = useRead(() => read('ListAppTemplates', { sources: ['library', 'remote'] }), active ? [] : null);
  const apps = useList('App');
  const language = locale();
  const choices = useMemo<Template[]>(() => {
    if (!active) return [];
    const catalogue = (templates.value ?? [])
      .filter((it) => it.source !== 'yours')
      .map((it) => (language === 'de' && it.source === 'library' ? { ...it, ...it.de } : it));
    const saved = apps
      .filter((app) => app.template)
      .map(({ id, name, description }) => ({ id, name, description, source: 'yours' as const }));
    return [...catalogue, ...saved];
  }, [active, templates.value, apps, language]);
  const [template, setTemplate] = useState(initial);
  const chosenTemplate = choices.find((it) => it.id === template);
  const remote = chosenTemplate?.source === 'remote' ? chosenTemplate : undefined;
  const needsText = chosenTemplate && chosenTemplate.source !== 'library';
  const full = useRead(() => read('GetAppTemplate', { id: template }), needsText ? [template] : null, { keepPrevious: false });
  const selected =
    chosenTemplate?.source === 'library'
      ? chosenTemplate
      : full.value?.id === template && full.value.source === chosenTemplate?.source
        ? full.value
        : undefined;
  const original = selected?.compose ?? '';
  const [edits, setEdits] = useState(() => new Map<string, { original: string; text: string }>());
  const edit = edits.get(template);
  const edited = edit?.original === original;
  const templateCompose = edited ? edit.text : original;
  const templateEnv = selected?.source === 'yours' ? undefined : selected?.env;
  const sourceDefaults = useMemo(() => (remote ? [...envDefaults(templateEnv)] : []), [remote, templateEnv]);
  const [reviewedSource, setReviewedSource] = useState<typeof selected>();
  const reviewed = !!selected && reviewedSource === selected;
  const setReviewed = (ok: boolean) => setReviewedSource(ok ? selected : undefined);
  const setReview = (text: string) => {
    setReviewed(false);
    setEdits((saved) => {
      const next = new Map(saved);
      if (text === original) next.delete(template);
      else next.set(template, { original, text });
      return next;
    });
  };
  return {
    templates,
    choices,
    template,
    setTemplate,
    chosenTemplate,
    remote,
    full,
    edited,
    setReview,
    reset: () => setReview(original),
    reviewed,
    setReviewed,
    templateCompose,
    templateEnv,
    sourceDefaults,
  };
}

/** where it runs: a server, or a swarm through its manager */
function usePlaceChoice(initial: { server: string; swarm: string }) {
  const [serverPick, setServer] = useState(initial.server);
  const [swarmPick, setSwarm] = useState(initial.swarm);
  const [choice, setTarget] = useState<'server' | 'swarm' | undefined>(initial.swarm ? 'swarm' : initial.server ? 'server' : undefined);
  const host = appServer(useList('Server'), serverPick);
  const { available: swarms, swarm: cluster } = appSwarm(useList('Swarm'), swarmPick);
  const server = host?.id ?? '';
  const swarm = cluster?.id ?? '';
  const target = choice ?? (!serverPick && !server && swarm ? 'swarm' : 'server');
  const onSwarm = target === 'swarm';
  const placeName = (onSwarm ? cluster : host)?.name ?? '';
  const placement = (): Record<string, string> => (onSwarm ? { server_id: managerOf(swarm), swarm_id: swarm } : { server_id: server });
  const placed = target === 'swarm' ? !!swarm && !!managerOf(swarm) : !!server;
  const offline = !onSwarm && isAppHostOffline(host) ? host : undefined;
  return { offline, server, setServer, swarms, target, setTarget, swarm, setSwarm, placeName, placement, placed };
}

export type AppDraft = ReturnType<typeof useAppDraft>;

export function useAppDraft() {
  const query = useQuery();
  // what the address hands over is read once, as the page opens
  const [initial] = useState(() => {
    const from = query.get('from') as Source | null;
    const given = !!from && SOURCES.includes(from);
    return {
      source: given ? from! : ('git' as Source),
      given,
      repo: query.get('repo') ?? '',
      provider: query.get('provider') ?? '',
      address: from === 'url' ? (query.get('repo') ?? '') : '',
      template: query.get('template') ?? 'whoami',
      server: query.get('server') ?? '',
      swarm: query.get('swarm') ?? '',
    };
  });
  const [source, setSourceTo] = useState<Source>(initial.source);
  // Moving across the radio group must not reset accounts, variables or a draft. Commit on Continue.
  const [choice, setChoice] = useState<SourceChoice>(initial.source);
  // a source handed over in the address is chosen: its step folds and the next one opens
  const [step, setStepTo] = useState(initial.given ? 1 : 0);
  const [reached, setReached] = useState(initial.given ? 1 : 0);
  const setStep = (n: number) => {
    // Once confirmed, keep this server even if another becomes the first connected one.
    if (n > STEPS.indexOf('where') && place.target === 'server' && place.server) place.setServer(place.server);
    setStepTo(n);
    setReached((r) => Math.max(r, Math.min(n, STEPS.length - 1)));
  };
  const git = useRepoChoice(source, step === 0, initial);
  const { acct, repo, provider, inspection, inspected, composeFile, file } = git;
  const host = useFolderChoice();
  const { folder, folderIssue, hostFileList } = host;
  const tpl = useTemplateChoice(source, initial.template);
  const { chosenTemplate, remote, reviewed, templateCompose, templateEnv } = tpl;

  const [text, setText] = useState(SAMPLE);

  const summary = useMemo<ComposeSummary | undefined>(() => {
    if (source === 'template') return readCompose(templateCompose);
    if (source === 'ui') return readCompose(text);
    if (source === 'git' || source === 'url') return composeFile?.summary;
    return undefined;
  }, [source, templateCompose, text, composeFile]);
  const composeOk = !!summary && !summary.error;
  const services = summary?.services ?? [];

  const place = usePlaceChoice(initial);
  const { server, target, placement, placed, placeName } = place;

  const suggested = (() => {
    if (source === 'git' || source === 'url') {
      if (!repo) return '';
      const base =
        repo
          .split('/')
          .pop()
          ?.replace(/\.git$/, '') ?? 'app';
      return slugify(composeFile?.dir ? `${base}-${composeFile.dir.split('/').pop()}` : base);
    }
    if (source === 'template') return slugify(chosenTemplate?.name ?? 'app');
    if (source === 'host') {
      // named from the folder once there is one (slugify of nothing is a placeholder word, not a name)
      const last = folder.split('/').filter(Boolean).pop();
      return last ? slugify(last) : '';
    }
    return 'my-app';
  })();
  const name = useName('App', suggested);
  const finalName = name.final;

  // ---------------------------------------------------------------- the variables it asks for
  const vars = summary?.variables ?? [];
  const [env, setEnv] = useState<KVPair[]>([]);
  // Keep edits and manually added rows (including invalid rows) when an edit to the compose file changes
  // its list of variables. Only an untouched default can disappear with its variable.
  const varsKey = vars.map((v) => v.name).join(',');
  const [envFor, setEnvFor] = useState<{ key: string; defaults: Set<KVPair> }>();
  const [edits, setEdits] = useState<Partial<Record<Source, KVPair[]>>>({});
  const advance = (n: number) => {
    if (step === 0 && n === 1 && choice !== source) {
      if (choice === 'image') return go('/apps/new?from=image');
      if (choice === 'import') return go('/settings/import');
      // Remember edits in this wizard without silently passing values to a different source.
      const saved = { ...edits, [source]: env.filter((p) => !envFor?.defaults.has(p)) };
      setEnv(saved[choice] ?? []);
      delete saved[choice];
      setEdits(saved);
      setEnvFor(undefined);
      git.setAccount('');
      setSourceTo(choice);
    }
    setStep(n);
  };
  if (envFor?.key !== varsKey) {
    const given = source === 'template' ? envDefaults(templateEnv) : new Map<string, string>();
    const defaults = new Set<KVPair>();
    const names = new Set(vars.map((v) => v.name));
    const kept = env.filter((p) => {
      if (!envFor?.defaults.has(p)) return true;
      if (!names.has(p.key.trim())) return false;
      defaults.add(p);
      return true;
    });
    const present = new Set(kept.map((p) => p.key.trim()));
    for (const v of vars) {
      if (present.has(v.name)) continue;
      const row = {
        id: kvId(),
        key: v.name,
        value: given.get(v.name) ?? v.default ?? '',
        // A default supplied by a remote source was already shown in the clear.
        secret: secretish(v.name) && !(remote && given.has(v.name)),
      };
      defaults.add(row);
      kept.push(row);
    }
    setEnvFor({ key: varsKey, defaults });
    setEnv(kept);
  }
  const environment = useAppEnvironment(finalName, env, setEnv, reached >= 3, target === 'swarm');
  const missing = vars.filter((v) => v.required && !env.find((p) => p.key.trim() === v.name)?.value);
  // variables that publish a host port ("${PORT:-8000}:80"), checked against what the server publishes now: a taken
  // one says by what, with the next free port to use instead
  const published = useRead(
    () => read('ListPorts', { servers: [server] }),
    target === 'server' && server && !place.offline ? [server] : null,
    {
      fallback: [],
    },
  );
  const portVars = hostPortVariables(services);
  const valueOf = (k: string, fallback?: string) => (env.find((p) => p.key.trim() === k)?.value ?? fallback ?? '').trim();
  const usedOn = (port: number, proto: string) => (published.value ?? []).find((it) => it.host_port === port && it.protocol === proto);
  const freeFrom = (from: number, proto: string, self: string) => {
    for (let n = from; n < Math.min(65536, from + 200); n++)
      if (!usedOn(n, proto) && !portVars.some((o) => o.name !== self && valueOf(o.name, o.default) === String(n))) return n;
    return from;
  };
  const portIssues =
    target === 'server' && !place.offline
      ? portVars.flatMap((v) => {
          const val = valueOf(v.name, v.default);
          const use = /^\d+$/.test(val) ? usedOn(Number(val), v.protocol) : undefined;
          return use
            ? [
                {
                  name: v.name,
                  port: Number(val),
                  by: use.owner?.name ?? use.container ?? t('apps.anotherContainer'),
                  suggest: freeFrom(Number(val) + 1, v.protocol, v.name),
                },
              ]
            : [];
        })
      : [];
  const takeFree = (k: string, n: number) =>
    setEnv(
      env.some((p) => p.key.trim() === k)
        ? env.map((p) => (p.key.trim() === k ? { ...p, value: String(n) } : p))
        : [...env, { id: kvId(), key: k, value: String(n) }],
    );
  const { deployNow, setDeployNow } = useDeployNow(!!place.offline, STEPS[step] === 'review');

  // ---------------------------------------------------------------- what each step still needs, in a sentence
  // what the step only waits for (a read on its way): the person has nothing to give for it, so it is never a why
  const whatWait = ((): string | undefined => {
    if ((source === 'git' || source === 'url') && repo && inspection.loading) return t('apps.readingTheRepository');
    if (source !== 'template') return undefined;
    if (!chosenTemplate && tpl.templates.loading) return t('apps.readingTheTemplates');
    if (chosenTemplate?.source === 'yours' && tpl.full.loading) return t('apps.readingTheTemplates');
    if (remote && tpl.full.loading) return t('apps.readingTheTemplateFromSource', { source_host: remote.source_host });
    return undefined;
  })();
  const whatWhy = ((): string | undefined => {
    const s = source;
    if (whatWait) return undefined;
    if (s === 'git' || s === 'url') {
      if (!repo) return s === 'url' ? t('apps.pasteTheRepositorySAddress') : t('apps.chooseARepository');
      if (inspection.fault) return t('apps.theRepositoryCouldNotBe');
      if (!file) return t('apps.thisRepositoryHasNoCompose');
      return summary?.error;
    }
    if (s === 'host') return folderIssue || (hostFileList.length ? undefined : t('apps.nameTheComposeFileIn'));
    if (s === 'template') {
      if (!chosenTemplate) return t('apps.chooseATemplate');
      return summary?.error ?? (remote && !reviewed ? t('apps.readTheComposeFileFrom', { source_host: remote.source_host }) : undefined);
    }
    return summary?.error;
  })();
  const whatOk = !whatWhy && (source === 'host' || composeOk);
  const privateOnSwarm =
    target === 'swarm' &&
    source === 'ui' &&
    text.includes('tailscale-serve') &&
    services.some((s) => s.name === 'tailscale' && s.image?.includes('tailscale/tailscale:'));
  const whereWhy = privateOnSwarm
    ? t('apppage.tailnetSwarm')
    : !placed
      ? attachNowhere()
        ? t('apps.youMayNotPutA')
        : target === 'swarm'
          ? t('apps.chooseASwarmWithA')
          : t('apps.chooseAServer')
      : name.problem || undefined;
  const envWhy =
    environment.why ??
    (missing.length
      ? t('apps.requiredJoin', { join: missing.map((v) => v.name).join(', ') })
      : portIssues.length
        ? t('apps.portIsTakenOnPlacename', { port: portIssues[0]!.port, placeName })
        : undefined);
  // the same, in a few words (the summary's "Still needed"; the sentences are the steps')
  const whatNeed = (): string => {
    const s = source;
    if ((s === 'git' || s === 'url') && !repo) return t('parts.needARepository');
    if ((s === 'git' || s === 'url') && inspection.loading) return t('apps.theRepositoryBeingRead');
    if (s === 'host') return folderIssue ? t('apps.aFolderOnTheServer3') : t('apps.aComposeFileInThat');
    if (s === 'template' && !summary?.error && remote && !reviewed) return t('apps.aReadOfItsCompose');
    return summary?.error ? t('apps.aComposeFileThatReads') : t('apps.aComposeFile');
  };
  const whereNeed = privateOnSwarm
    ? t('apps.needAServer')
    : !placed
      ? target === 'swarm'
        ? t('apps.needASwarm')
        : t('apps.needAServer')
      : name.need;
  const whys: Record<StepId, string | undefined> = {
    source: undefined,
    what: whatOk || whatWait ? undefined : (whatWhy ?? t('apps.chooseWhatItRuns')),
    where: whereWhy,
    env: envWhy,
    review: undefined,
  };
  const waits: Partial<Record<StepId, string>> = { what: whatWait };
  /** open a step: the first one before it that still wants something (or still waits), else it */
  const goStep = (id: string) => {
    const i = STEPS.indexOf(id as StepId);
    if (i < 0) return;
    const first = STEPS.findIndex((s, j) => j < i && (whys[s] || waits[s]));
    setStep(first >= 0 ? first : i);
  };

  const fileArg =
    (source === 'host' ? hostFileList[0] : source === 'git' || source === 'url' ? composeFile?.file : 'compose.yaml') ?? 'compose.yaml';
  const preview =
    target === 'swarm'
      ? t('apps.dockerAppDeployCFilearg', { fileArg, slugify: slugify(finalName) })
      : t('apps.dockerComposePSlugifyF', { slugify: slugify(finalName), fileArg });

  // The GitHub App's deliveries are independent of the initial DeployApp call.
  const [deployOnPush, setDeployOnPush] = useState(true);
  const pushBranch = (source === 'git' || source === 'url') && inspected?.via === 'app' ? git.branch || inspected.branch || 'main' : '';
  const onCreation = deployNow
    ? t('apps.deploysToPlacename', { placeName: place.placeName || t('apps.itsServer') })
    : pushBranch
      ? t('apps.noInitialDeploy')
      : t('apps.waitsForYouToDeploy');
  const pushSummary = pushBranch
    ? deployOnPush
      ? t('apps.pushEnabled', { branch: pushBranch })
      : t('apps.pushDisabled', { branch: pushBranch })
    : '';

  // ---------------------------------------------------------------- making it
  const flow = useFlowRun('App');
  const create = async () => {
    const values = await environment.save();
    const i = inspected;
    const f = composeFile;
    const s = source;
    const config: Record<string, unknown> =
      s === 'git' || s === 'url'
        ? {
            ...placement(),
            source: 'git',
            git_provider: i?.provider ?? (provider || 'github.com'),
            git_https: i?.https !== false,
            git_account: acct?.username ?? '',
            repo: i?.repo ?? repo,
            branch: git.branch || i?.branch,
            directory: f?.dir ?? '',
            files: f ? [f.file] : [],
            environment: values,
          }
        : s === 'host'
          ? { ...placement(), source: 'host', directory: folder.trim(), files: hostFileList, environment: values }
          : { ...placement(), source: 'vigil', compose: s === 'template' ? templateCompose : text, environment: values };
    // a new app goes back to its last good release when a deploy does not come up
    config.rollback_on_failure = true;
    if (pushBranch) config.deploy_on = { github_app: deployOnPush };
    const made = await write('CreateApp', {
      name: finalName,
      config,
      description: s === 'git' || s === 'url' ? (i?.description ?? '') : s === 'template' ? (chosenTemplate?.description ?? '') : '',
    });
    name.setMade(made.id);
    // compose text that does not read is saved (a draft may be half done), and said now rather than first at its deploy
    if (made.warnings?.length) toast.warning(t('apps.finalnameWasMadeButIts', { finalName }), { description: made.warnings.join(' ') });
    return { id: made.id, name: finalName };
  };
  const finish = () => flow.begin(create, deployNow ? (id) => ({ name: 'DeployApp', params: { app: id } }) : undefined);

  // what is still needed, each opening its step
  const needs: Need[] = [];
  if (!whatOk) needs.push({ key: 'what', what: whatNeed(), step: 'what' });
  if (whereWhy) needs.push({ key: 'where', what: whereNeed, step: 'where' });
  if (environment.why) needs.push({ key: 'env', what: environment.why, step: 'env' });
  else if (missing.length)
    needs.push({ key: 'env', what: t('apps.vForJoin', { n: missing.length, join: fmt().list(missing.map((v) => v.name)) }), step: 'env' });
  else if (portIssues.length) needs.push({ key: 'env', what: t('apps.aFreePortForPort', { port: portIssues[0]!.port }), step: 'env' });

  // something was entered: leaving asks first
  const dirty =
    reached > (initial.given ? 1 : 0) ||
    !!name.name ||
    text !== SAMPLE ||
    !!git.q ||
    !!git.address.trim() ||
    (!!repo && repo !== initial.repo) ||
    !!folder.trim() ||
    tpl.edited ||
    source !== initial.source;

  return {
    source,
    choice,
    setChoice,
    step,
    setStep: advance,
    reached,
    goStep,
    whys,
    waits,
    git,
    host,
    tpl,
    text,
    setText,
    summary,
    composeOk,
    services,
    place,
    server,
    name,
    finalName,
    environment,
    missing,
    portIssues,
    valueOf,
    takeFree,
    pushBranch,
    deployOnPush,
    setDeployOnPush,
    pushSummary,
    onCreation,
    deployNow,
    setDeployNow,
    preview,
    flow,
    finish,
    needs,
    dirty,
  };
}
