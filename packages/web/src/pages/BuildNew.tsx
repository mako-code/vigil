/**
 * New build (`/builds/new`), on one page of folding steps (the creation flows' kit, components/NewFlow.tsx):
 *
 *   Repository  the repository (the GitHub App's, an account's, or any address) and its branch; the Dockerfile, chosen
 *               from the ones on that branch (or its path written); the name, filled from the repository; the build
 *               context (the folder sent to Docker), folded
 *   Runs on     a connected server, a build machine of Settings › Build machines (an admin's, or one any build may use),
 *               or Core's own host (admins, when its server is not a choice already)
 *   Image       its name (from the build's), the registry it is pushed to with its account and organization (folded),
 *               where the version count starts, whether it counts up and which tags each build gets (folded); whether
 *               it builds as it is made
 *
 * "The new build" stands beside the steps: each choice (each opens its step), what is still needed, and the docker
 * build command it comes to. The last button names the outcome ("Create and build", or "Create without building" with
 * Build it now off): CreateBuild with the whole config, then RunBuild, followed in place of the steps; when it is
 * done the summary's head grows into the build's page. Deep links: ?repo=<address> (&provider=, &branch=).
 */
import { useState, type ReactNode } from 'react';
import { Checkbox } from '@/etro/ui/checkbox';
import { Switch } from '@/etro/ui/switch';
import { Field, FieldDescription, FieldError, FieldLabel } from '@/etro/ui/field';
import { Input } from '@/etro/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Button } from '@/etro/ui/button';
import { FileTextIcon, RefreshIcon } from '@/etro/ui/icons';
import { read, write } from '../lib/api';
import { useRead } from '../lib/reads';
import { useList, useUser } from '../lib/store';
import { A } from '../lib/router';
import { TYPE_ICON } from '../lib/icons';
import {
  Choice,
  Choices,
  FlowMore,
  FlowGate,
  FlowPage,
  FlowSteps,
  GitSourceView,
  NameField,
  Part,
  RunView,
  Summary,
  useFlowRun,
  useGitSource,
  useName,
  nameFrom,
  type FlowStep,
  type Need,
  type SummaryRow,
} from '../components/NewFlow';
import { machineKindWords, useBuildMachines } from '../components/RunsOn';
import { Msg, t } from '../i18n';

const IMAGE_NAME = /^[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:[._]|__|-+)[a-z0-9]+)*)*$/;
const VERSION = /^\d+\.\d+\.\d+$/;
/** Runs on: Core's own host, with no server set */
const CORE = 'core';
const STEPS = ['source', 'where', 'image'] as const;

/** `a/b` relative to the context folder `a` → `b`; outside it → null */
function underContext(path: string, context: string): string | null {
  const c = context.replace(/^\.\/?/, '').replace(/\/+$/, '');
  if (!c) return path;
  return path.startsWith(`${c}/`) ? path.slice(c.length + 1) : null;
}

/** a labelled check box or switch: its control, its words, a quiet line */
function Toggle({ control, label, line }: { control: ReactNode; label: string; line?: ReactNode }) {
  return (
    <label className="flex items-start gap-3">
      <span className="mt-0.5 flex">{control}</span>
      <span className="grid gap-0.5">
        <span className="text-ui font-medium text-foreground">{label}</span>
        {line ? <span className="text-meta text-muted-foreground">{line}</span> : null}
      </span>
    </label>
  );
}

/** an Etro select of plain values */
function Pick({
  label,
  value,
  items,
  onChange,
}: {
  label: string;
  value: string;
  items: { value: string; label: string }[];
  onChange: (v: string) => void;
}) {
  return (
    <Select<string> items={items} value={value} onValueChange={(v) => v !== null && onChange(v)}>
      <SelectTrigger aria-label={label} className="w-full max-w-md">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {items.map((o) => (
          <SelectItem key={o.value || '-'} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function useBuildDraft() {
  const user = useUser();
  const admin = !!(user?.admin || user?.super_admin);
  const flow = useFlowRun('Build');
  const [step, setStep] = useState(0);

  // ---------------------------------------------------------------- the repository
  const git = useGitSource();
  const found = git.inspection?.dockerfiles ?? [];
  const [dockerfileChosen, setDockerfile] = useState('');
  // the first Dockerfile on the branch, unless one was chosen that is still there
  const dockerfile = found.length ? (found.includes(dockerfileChosen) ? dockerfileChosen : found[0]!) : dockerfileChosen;
  const [contextText, setContext] = useState('.');
  const context = contextText.trim() || '.';
  const rel = underContext(dockerfile.trim(), context);
  const contextIssue = context.startsWith('/') || context.split('/').includes('..') ? t('build.theContextIsAFolder') : '';
  const dockerfileIssue = !git.inspection
    ? ''
    : !dockerfile.trim()
      ? found.length
        ? t('build.chooseADockerfile')
        : t('build.writeTheDockerfileSPath')
      : rel === null
        ? t('build.theDockerfileIsOutsideThe', { context })
        : '';
  const name = useName('Build', git.pick ? nameFrom('Build', git.pick.repo, 'app') : '');
  const branch = git.branch || git.inspection?.branch || '';

  // ---------------------------------------------------------------- where it runs
  const servers = useList('Server');
  const coreHost = servers.find((s) => s.info.connection === 'local');
  const connected = servers.filter((s) => s.state === 'Ok' && !s.template);
  const machines = useBuildMachines().filter((m) => admin || m.any_build);
  const coreAlone = admin && !!coreHost && !connected.some((x) => x.id === coreHost.id);
  const [whereChosen, setWhere] = useState('');
  const fallback = connected.length
    ? `server:${(coreHost && connected.includes(coreHost) ? coreHost : connected[0])!.id}`
    : machines.length
      ? `machine:${machines[0]!.name}`
      : coreAlone
        ? CORE
        : '';
  const where = whereChosen || fallback;
  const places = connected.length + machines.length + (coreAlone ? 1 : 0);
  const whereName =
    where === CORE
      ? t('build.coresOwnHost')
      : where.startsWith('server:')
        ? (servers.find((s) => s.id === where.slice(7))?.name ?? '')
        : where.slice(8);

  // ---------------------------------------------------------------- the image and its versions
  const [imageText, setImageText] = useState<string | null>(null);
  const imageName =
    imageText ??
    name.final
      .toLowerCase()
      .replace(/[^a-z0-9._/-]+/g, '-')
      .replace(/^[-.]+|[-.]+$/g, '');
  const imageIssue = imageName && !IMAGE_NAME.test(imageName) ? t('build.anImageNameIsLowercase') : '';
  const registries = useRead(() => read('ListRegistryAccountsFromConfig'), [], {
    fallback: [],
  });
  const domains = [...new Set([...(registries.value ?? []).map((r) => r.domain), 'docker.io', 'ghcr.io'])];
  const [registry, setRegistry] = useState('');
  const regAccounts = (registries.value ?? []).find((r) => r.domain === registry)?.accounts ?? [];
  const [accountFor, setAccountFor] = useState<Record<string, string>>({});
  const account = accountFor[registry] ?? regAccounts[0]?.username ?? '';
  const [org, setOrg] = useState('');
  const [version, setVersion] = useState('0.0.0');
  const [auto, setAuto] = useState(true);
  const [latestTag, setLatestTag] = useState(true);
  const [versionTags, setVersionTags] = useState(true);
  const [commitTag, setCommitTag] = useState(true);
  const [buildNow, setBuildNow] = useState(true);
  const versionIssue = VERSION.test(version.trim()) ? '' : t('build.aVersionIsThreeNumbers');
  const firstVersion = (() => {
    if (versionIssue) return '';
    const [a, b, c] = version.trim().split('.').map(Number) as [number, number, number];
    return auto ? `${a}.${b}.${c + 1}` : `${a}.${b}.${c}`;
  })();
  const fullName = registry && account ? `${registry}/${org.trim() || account}/${imageName || 'image'}` : imageName || 'image';
  const fallbackTag = !latestTag && !versionTags && !commitTag;
  const tags = (() => {
    const out: string[] = [];
    if (latestTag) out.push('latest');
    if (versionTags && firstVersion) out.push(firstVersion, firstVersion.split('.').slice(0, 2).join('.'), firstVersion.split('.')[0]!);
    if (commitTag) out.push(git.inspection?.head?.slice(0, 7) || '<commit>');
    return fallbackTag ? ['latest'] : [...new Set(out)];
  })();

  // ---------------------------------------------------------------- what each step still needs
  const sourceWhy = git.why || dockerfileIssue || contextIssue || (git.pick ? name.problem : undefined) || undefined;
  const whereWhy = where ? undefined : places ? t('build.chooseWhereItBuildsDot') : t('build.noServerIsConnectedTo');
  const imageWhy =
    (!imageName ? t('build.giveTheImageAName') : imageIssue) ||
    (registry && !account ? t('build.chooseAnAccountForRegistry', { registry }) : '') ||
    versionIssue ||
    undefined;
  const whys = { source: sourceWhy, where: whereWhy, image: imageWhy };
  const needs: Need[] = [];
  if (!flow.made) {
    if (git.why) needs.push({ key: 'repo', what: git.need, step: 'source' });
    else if (dockerfileIssue) needs.push({ key: 'dockerfile', what: t('build.aDockerfilePathThatWorks'), step: 'source' });
    if (contextIssue) needs.push({ key: 'context', what: t('build.aBuildContextThatWorks'), step: 'source' });
    if (git.pick && name.problem) needs.push({ key: 'name', what: name.need, step: 'source' });
    if (!where) needs.push({ key: 'where', what: t('build.whereItBuilds'), step: 'where' });
    if (!imageName) needs.push({ key: 'image', what: t('build.aNameForTheImage'), step: 'image' });
    else if (imageIssue) needs.push({ key: 'image', what: t('parts.needAValidImageName'), step: 'image' });
    if (registry && !account) needs.push({ key: 'account', what: t('build.anAccountForRegistry', { registry }), step: 'image' });
    if (versionIssue) needs.push({ key: 'version', what: t('parts.needAValidVersion'), step: 'image' });
  }
  /** open a step: the first one before it that still wants something, else it */
  const goStep = (id: string) => {
    const i = STEPS.indexOf(id as (typeof STEPS)[number]);
    if (i < 0) return;
    const first = STEPS.findIndex((s, j) => j < i && whys[s]);
    setStep(first >= 0 ? first : i);
  };

  // ---------------------------------------------------------------- making it
  const create = async () => {
    const [major, minor, patch] = version.trim().split('.').map(Number) as [number, number, number];
    const config = {
      ...git.git(),
      dockerfile_path: rel ?? dockerfile.trim(),
      build_path: context,
      server_id: where.startsWith('server:') ? where.slice(7) : '',
      build_machine: where.startsWith('machine:') ? where.slice(8) : '',
      image_name: imageName,
      registries: registry ? [{ domain: registry, account, organization: org.trim() }] : [],
      version: { major, minor, patch },
      bump_version: auto,
      tag_latest: latestTag,
      tag_version: versionTags,
      tag_commit: commitTag,
    };
    const b = await write('CreateBuild', {
      name: name.final,
      config,
      description: git.inspection?.description ?? '',
    });
    name.setMade(b.id);
    return { id: b.id, name: b.name };
  };
  const finish = () => flow.begin(create, buildNow ? (id) => ({ name: 'RunBuild', params: { build: id } }) : undefined);

  // something was entered: leaving asks first
  const dirty =
    step > 0 ||
    !!git.pick ||
    !!name.name ||
    imageText !== null ||
    !!registry ||
    version !== '0.0.0' ||
    !!whereChosen ||
    contextText !== '.';

  return {
    admin,
    flow,
    step,
    setStep,
    goStep,
    whys,
    git,
    found,
    dockerfile,
    setDockerfile,
    dockerfileIssue,
    contextText,
    setContext,
    context,
    contextIssue,
    rel,
    name,
    branch,
    connected,
    coreHost,
    coreAlone,
    machines,
    where,
    setWhere,
    places,
    whereName,
    imageName,
    imageText,
    setImageText,
    imageIssue,
    domains,
    registry,
    setRegistry,
    regAccounts,
    account,
    setAccount: (a: string) => setAccountFor((m) => ({ ...m, [registry]: a })),
    org,
    setOrg,
    version,
    setVersion,
    versionIssue,
    auto,
    setAuto,
    latestTag,
    setLatestTag,
    versionTags,
    setVersionTags,
    commitTag,
    setCommitTag,
    buildNow,
    setBuildNow,
    firstVersion,
    fullName,
    fallbackTag,
    tags,
    imageRefs: tags.map((tag) => `${fullName}:${tag}`),
    needs,
    finish,
    dirty,
  };
}
type BuildDraft = ReturnType<typeof useBuildDraft>;

// ---------------------------------------------------------------- the steps

function sourceStep(d: BuildDraft): FlowStep {
  const { git, found } = d;
  return {
    id: 'source',
    title: t('build.repository'),
    ask: t('build.whereTheDockerfileIsA'),
    done: git.pick ? t('build.sourceDone', { repo: git.where, branch: d.branch, dockerfile: d.dockerfile }) : undefined,
    why: d.whys.source,
    body: (
      <div className="grid min-w-0 gap-5">
        <GitSourceView g={git} />
        {git.inspection ? (
          <>
            <Part
              title={t('build.dockerfile')}
              line={
                found.length
                  ? t('build.foundcountOnBranch', { foundCount: found.length, branch: d.branch })
                  : t('build.noneFoundOnBranch', { branch: d.branch })
              }
            >
              {found.length ? (
                <Choices label={t('build.dockerfile')} value={d.dockerfile} onChange={d.setDockerfile} min={240}>
                  {found.slice(0, 12).map((f) => (
                    <Choice
                      key={f}
                      value={f}
                      icon={FileTextIcon}
                      label={f}
                      title={<span className="font-mono">{f}</span>}
                      line={f.includes('/') ? t('build.inSlice', { slice: f.slice(0, f.lastIndexOf('/')) }) : t('build.atTheTopLevel')}
                    />
                  ))}
                </Choices>
              ) : (
                <Field invalid={!!d.dockerfileIssue} className="max-w-md">
                  <FieldLabel>{t('build.dockerfilePath')}</FieldLabel>
                  <Input
                    value={d.dockerfile}
                    onValueChange={(v) => d.setDockerfile(String(v))}
                    placeholder={t('build.dockerfile')}
                    className="font-mono"
                    spellCheck={false}
                  />
                  {d.dockerfileIssue ? (
                    <FieldError match>{d.dockerfileIssue}</FieldError>
                  ) : (
                    <FieldDescription>{t('build.itsPathInTheRepository')}</FieldDescription>
                  )}
                </Field>
              )}
            </Part>
            <NameField n={d.name} description={d.name.name ? t('build.whatVigilCallsTheBuild') : t('build.fromTheRepositoryChangeIt')} />
            {/* the folder sent to Docker: the repository's top unless said otherwise, one press away */}
            <FlowMore
              title={t('build.buildContext')}
              line={<span className="font-mono">{d.context}</span>}
              defaultOpen={!!d.contextIssue || (!!d.dockerfile && d.rel === null)}
            >
              <Field invalid={!!d.contextIssue || (!!d.dockerfile && d.rel === null)} className="max-w-md">
                <FieldLabel>{t('build.buildContext')}</FieldLabel>
                <Input
                  value={d.contextText}
                  onValueChange={(v) => d.setContext(String(v))}
                  placeholder="."
                  className="font-mono"
                  spellCheck={false}
                />
                {d.contextIssue ? (
                  <FieldError match>{d.contextIssue}</FieldError>
                ) : (
                  <FieldDescription>{t('build.theFolderSentToDocker')}</FieldDescription>
                )}
              </Field>
            </FlowMore>
          </>
        ) : null}
      </div>
    ),
  };
}

function whereStep(d: BuildDraft): FlowStep {
  const ServerIcon = TYPE_ICON.Server;
  return {
    id: 'where',
    title: t('build.runsOn'),
    ask: d.places ? t('build.whereTheImageIsBuilt') : t('build.noServerIsConnectedTo'),
    done: d.whereName,
    why: d.whys.where,
    body: (
      <div className="grid min-w-0 gap-4">
        {d.places ? (
          <Choices label={t('build.runsOn')} value={d.where} onChange={d.setWhere} min={260}>
            {d.connected.map((s) => (
              <Choice
                key={s.id}
                value={`server:${s.id}`}
                icon={ServerIcon}
                title={s.name}
                line={s.info.connection === 'local' ? t('build.coresOwnServer') : t('build.oneOfYourServers')}
              />
            ))}
            {d.machines.map((m) => (
              <Choice
                key={m.name}
                value={`machine:${m.name}`}
                icon={TYPE_ICON.Build}
                title={m.name}
                line={m.description || machineKindWords(m.kind)}
              />
            ))}
            {/* Core's own host by itself only when its server is not a choice above (not connected yet) */}
            {d.coreAlone && d.coreHost ? (
              <Choice
                value={CORE}
                icon={ServerIcon}
                title={t('build.coresOwnHost')}
                line={t('build.onNameWithNothingSet', { name: d.coreHost.name })}
              />
            ) : null}
          </Choices>
        ) : null}
        {d.admin ? (
          <p className="text-ui text-pretty text-muted-foreground">
            <Msg
              k="build.machinesAreInSettings"
              values={{
                link: (x) => (
                  <A href="/settings/builds" className="text-foreground underline underline-offset-4 hover:text-mark">
                    {x}
                  </A>
                ),
              }}
            />
          </p>
        ) : null}
      </div>
    ),
  };
}

function imageStep(d: BuildDraft): FlowStep {
  return {
    id: 'image',
    title: t('build.image'),
    ask: t('build.whatTheImageIsCalled'),
    done: d.imageRefs.join(', ') || d.fullName,
    why: d.whys.image,
    body: (
      <div className="grid min-w-0 gap-4">
        <Field invalid={!!d.imageIssue} className="max-w-md">
          <FieldLabel>{t('build.imageName')}</FieldLabel>
          <Input
            value={d.imageName}
            onValueChange={(v) => d.setImageText(String(v))}
            placeholder={t('build.app')}
            className="font-mono"
            spellCheck={false}
            autoComplete="off"
          />
          {d.imageIssue ? (
            <FieldError match>{d.imageIssue}</FieldError>
          ) : (
            <FieldDescription>
              {d.imageText !== null && d.imageRefs.length
                ? t('build.taggedImages', { images: d.imageRefs.join(', ') })
                : t('build.fromTheNameChangeIt')}
            </FieldDescription>
          )}
        </Field>
        <FlowMore
          title={t('build.registry')}
          line={
            d.registry
              ? d.account
                ? t('build.pushedToRegistryAsAccount', { registry: d.registry, account: d.account })
                : t('build.pushedToRegistry', { registry: d.registry })
              : t('build.keptWhereItBuilt')
          }
          defaultOpen={!!d.registry && !d.account}
        >
          <div className="grid min-w-0 gap-4">
            <p className="text-ui text-pretty text-muted-foreground">{t('build.pushedAfterEachBuildSo')}</p>
            <Field className="max-w-md">
              <FieldLabel>{t('build.registry')}</FieldLabel>
              <Pick
                label={t('build.registry')}
                value={d.registry}
                onChange={d.setRegistry}
                items={[{ value: '', label: t('build.noneKeepItOnThe') }, ...d.domains.map((x) => ({ value: x, label: x }))]}
              />
            </Field>
            {d.registry ? (
              <>
                <Field invalid={!d.account} className="max-w-md">
                  <FieldLabel>{t('build.account')}</FieldLabel>
                  {d.regAccounts.length ? (
                    <Pick
                      label={t('build.account')}
                      value={d.account}
                      onChange={d.setAccount}
                      items={d.regAccounts.map((a) => ({ value: a.username, label: a.username }))}
                    />
                  ) : null}
                  <FieldDescription>
                    {d.regAccounts.length ? t('build.pushesWithItsToken') : t('build.noAccountForRegistryYet', { registry: d.registry })}
                  </FieldDescription>
                </Field>
                <Field className="max-w-md">
                  <FieldLabel>{t('build.organization')}</FieldLabel>
                  <Input
                    value={d.org}
                    onValueChange={(v) => d.setOrg(String(v))}
                    placeholder={d.account || t('build.theAccountSOwn')}
                    className="font-mono"
                    spellCheck={false}
                  />
                  <FieldDescription>{t('build.optionalPushesUnderItInstead')}</FieldDescription>
                </Field>
              </>
            ) : null}
          </div>
        </FlowMore>
        <FlowMore
          title={t('build.versions')}
          line={
            d.firstVersion
              ? t('build.theFirstBuildIsFirstversion', {
                  firstVersion: d.firstVersion,
                  v: d.auto ? t('build.thenOneMoreEachBuild') : '',
                  join: d.tags.join(', '),
                })
              : t('build.aVersionIsThreeNumbers2')
          }
          defaultOpen={!!d.versionIssue}
        >
          <div className="grid min-w-0 gap-4">
            <Field invalid={!!d.versionIssue} className="max-w-48">
              <FieldLabel>{t('build.version')}</FieldLabel>
              <Input
                value={d.version}
                onValueChange={(v) => d.setVersion(String(v))}
                placeholder="0.0.0"
                className="font-mono"
                spellCheck={false}
              />
              {d.versionIssue ? (
                <FieldError match>{d.versionIssue}</FieldError>
              ) : (
                <FieldDescription>{t('build.whereTheCountStarts')}</FieldDescription>
              )}
            </Field>
            <Toggle
              control={<Switch checked={d.auto} onCheckedChange={d.setAuto} />}
              label={t('build.countUpEachBuild')}
              line={t('build.eachBuildAddsOneTo')}
            />
            <Toggle
              control={<Checkbox checked={d.latestTag} onCheckedChange={(v) => d.setLatestTag(!!v)} />}
              label={t('build.latestTag')}
              line={t('build.latest')}
            />
            <Toggle
              control={<Checkbox checked={d.versionTags} onCheckedChange={(v) => d.setVersionTags(!!v)} />}
              label={t('build.versionTags')}
              line={
                d.firstVersion
                  ? t('build.firstversionJoinAndSplit', {
                      firstVersion: d.firstVersion,
                      join: d.firstVersion.split('.').slice(0, 2).join('.'),
                      split: d.firstVersion.split('.')[0],
                    })
                  : t('build.theVersion')
              }
            />
            <Toggle
              control={<Checkbox checked={d.commitTag} onCheckedChange={(v) => d.setCommitTag(!!v)} />}
              label={t('build.commitTag')}
              line={t('build.theCommitSShortHash')}
            />
            {d.fallbackTag ? <p className="text-ui text-warning-text">{t('build.latestFallback')}</p> : null}
          </div>
        </FlowMore>
        <Toggle
          control={<Switch checked={d.buildNow} onCheckedChange={d.setBuildNow} />}
          label={t('build.buildNow')}
          line={t('build.buildNowLine', { button: t('build.build') })}
        />
      </div>
    ),
  };
}

// ---------------------------------------------------------------- "The new build"

function BuildSummary({ d }: { d: BuildDraft }) {
  const rows: SummaryRow[] = [];
  if (d.git.pick) rows.push({ key: 'repo', label: t('build.repository'), step: 'source', value: d.git.where });
  if (d.git.inspection) rows.push({ key: 'branch', label: t('build.branch'), step: 'source', value: d.branch });
  if (d.dockerfile)
    rows.push({
      key: 'dockerfile',
      label: t('build.dockerfile'),
      step: 'source',
      value: <span className="font-mono">{d.dockerfile}</span>,
    });
  // the context only when it is not the default (the repository's top)
  if (d.context !== '.')
    rows.push({ key: 'context', label: t('build.context'), step: 'source', value: <span className="font-mono">{d.context}</span> });
  if (d.where) rows.push({ key: 'builder', label: t('build.runsOn'), step: 'where', value: d.whereName });
  rows.push({
    key: 'image',
    label: t('build.image'),
    step: 'image',
    value: d.imageName ? <span className="font-mono">{d.fullName}</span> : t('build.namedAfterTheBuild'),
  });
  rows.push({
    key: 'push',
    label: t('build.pushedTo'),
    step: 'image',
    value: d.registry
      ? d.account
        ? t('build.registryAsAccount', { registry: d.registry, account: d.account })
        : d.registry
      : t('build.nowhereKeptWhereItBuilt'),
  });
  if (d.firstVersion)
    rows.push({
      key: 'version',
      label: t('build.firstBuild'),
      step: 'image',
      value: (
        <span className="tabular-nums">
          {d.firstVersion}
          {d.auto ? t('build.thenOneMoreEachBuild') : ''}
        </span>
      ),
    });
  rows.push({
    key: 'tags',
    label: t('build.tags'),
    step: 'image',
    value: d.fallbackTag ? t('build.latestFallback') : d.tags.join(', ') || '…',
  });
  const preview =
    d.git.pick && !d.versionIssue
      ? t('build.dockerBuildFReldockerfileT', {
          relDockerfile: d.rel ?? (d.dockerfile || t('build.dockerfile')),
          tagArgs: d.imageRefs.map((image) => `-t ${image}`).join(' '),
          context: d.context,
        })
      : undefined;
  return (
    <Summary
      type="Build"
      flow={d.flow}
      name={d.git.pick ? d.name.final : ''}
      sub={d.whereName ? t('build.buildsOnBuildername', { place: d.whereName }) : t('build.chooseWhereItBuilds')}
      rows={rows}
      needs={d.needs}
      preview={preview}
      previewLabel={t('build.buildsAs')}
      goStep={d.goStep}
    />
  );
}

export function BuildNew() {
  return (
    <FlowGate type="Build" page={{ title: t('build.newBuild'), sub: t('build.anImageBuiltFromA') }}>
      <BuildFlow />
    </FlowGate>
  );
}

function BuildFlow() {
  const d = useBuildDraft();
  const { flow } = d;
  return (
    <FlowPage
      type="Build"
      title={t('build.newBuild')}
      sub={t('build.anImageBuiltFromA')}
      phase={flow.phase}
      dirty={d.dirty && !flow.made}
      side={<BuildSummary d={d} />}
    >
      {flow.phase === 'form' ? (
        <FlowSteps
          label={t('build.newBuild')}
          steps={[sourceStep(d), whereStep(d), imageStep(d)]}
          step={d.step}
          onStep={d.setStep}
          finish={d.buildNow ? t('build.createAndBuild') : t('build.createWithoutBuilding')}
          onFinish={d.finish}
        />
      ) : (
        <RunView
          run={flow}
          type="Build"
          doing={flow.phase === 'creating' ? t('work.creating') : t('build.buildingOnBuildername', { place: d.whereName })}
          done={flow.update ? t('build.builtOpeningIt') : t('build.created')}
          failed={t('build.theBuildFailedNameWas', { name: flow.made?.name ?? '' })}
          actions={
            flow.phase === 'failed' && flow.made ? (
              <>
                <Button variant="outline" onClick={() => void d.finish()}>
                  <RefreshIcon aria-hidden="true" />
                  {t('build.buildAgain')}
                </Button>
                <Button variant="ghost" onClick={flow.open}>
                  {t('build.openName', { name: flow.made.name })}
                </Button>
              </>
            ) : undefined
          }
        />
      )}
    </FlowPage>
  );
}
