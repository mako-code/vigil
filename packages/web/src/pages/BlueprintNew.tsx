/**
 * A new blueprint: where its files live (a repository from the GitHub App, an account or an address, with its branch
 * and the files or folders to read; or YAML written here), what it manages and whether it deletes what the files leave
 * out, its name, and Create. A first look follows at once: what it would create, update and delete, before anything is
 * applied. Apply it there, or open the blueprint. `?source=ui|git` chooses where the files live;
 * `?repo=` and `?provider=` a repository.
 */
import { useEffect, useMemo, useState } from 'react';
import { looksLikeGitAddress, RESOURCE_TYPES, slugify } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { MultiSelect, MultiSelectContent, MultiSelectItem, MultiSelectList } from '@/etro/ui/multi-select';
import { SelectionInput } from '@/components/SelectionInput';
import { SearchInput } from '@/etro/ui/search-input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Spinner } from '@/etro/ui/spinner';
import {
  AlertCircleIcon,
  BranchIcon,
  CheckboxCheckedIcon,
  CheckboxIcon,
  EyeIcon,
  FileTextIcon,
  FolderIcon,
  PencilIcon,
  RefreshIcon,
  SlidersIcon,
  TemplateIcon,
  TrashIcon,
} from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read, write, ApiError } from '../lib/api';
import { store, useUser } from '../lib/store';
import { useValue } from '../lib/signal';
import { useRead } from '../lib/reads';
import { go, useQuery } from '../lib/router';
import { kindCount } from '../lib/kinds';
import { hostOfAddress } from '../lib/paths';
import { list } from '../lib/format';
import { ExecButton, waitForRun } from '../components/run';
import { CodeEditor } from '../components/CodeEditor';
import { TextField } from '../components/ConfigForm';
import {
  FlowMore,
  FlowGate,
  FlowPage,
  FlowResult,
  FlowSteps,
  NameField,
  RepoRow,
  Summary,
  Tiles,
  useFlowRun,
  useName,
  type Need,
  type SummaryRow,
  SwitchRow,
} from '../components/NewFlow';
import { Pending, unmanagedWords } from './blueprint/Plan';
import type { Plan } from './blueprint/model';
import { Msg, t } from '../i18n';

type Source = 'git' | 'ui';
interface Inspection {
  provider: string;
  repo: string;
  description?: string;
  branch: string;
  branches: string[];
  https?: boolean;
  sync_files?: { path: string; declares: Record<string, number> }[];
}

// a workflow a new blueprint applies as it is: script steps and calls on Vigil's own host are off until an admin turns
// them on in its settings
const SAMPLE = `# One document per resource, as its page's Export shows it; --- between them.
kind: Workflow
name: hello-blueprint
description: Declared in a blueprint; change its steps in the file
config:
  steps:
    - { name: Wait, call: Sleep, params: { duration_ms: 1000 } }
`;

const KINDS_DECLARED = new Set<string>([...RESOURCE_TYPES, 'Secret', 'UserGroup', 'Role']);
/** { App: 2, Workflow: 1 } → "2 apps · 1 workflow", in the person's language */
const sayDeclares = (d: Record<string, number>) =>
  Object.entries(d)
    .map(([k, n]) =>
      (RESOURCE_TYPES as readonly string[]).includes(k)
        ? kindCount(k, n)
        : k === 'Secret'
          ? t('count.secret', { n })
          : k === 'Role'
            ? t('count.role', { n })
            : t('blueprint.userGroupCount', { n }),
    )
    .join(' · ');
/** what written YAML declares (a `kind:` line at the top of a document), counted the way Core counts it */
const declaresOf = (text: string) => {
  const out: Record<string, number> = {};
  for (const m of text.matchAll(/^kind:[ \t]*(\w+)[ \t]*$/gm)) if (KINDS_DECLARED.has(m[1]!)) out[m[1]!] = (out[m[1]!] ?? 0) + 1;
  return out;
};
const sumDeclares = (xs: Record<string, number>[]) =>
  xs.reduce<Record<string, number>>((a, d) => {
    for (const [k, n] of Object.entries(d)) a[k] = (a[k] ?? 0) + n;
    return a;
  }, {});

/** an address as the blueprint keeps it, when the repository could not be read: host, owner/name, http or https */
function parseAddress(s: string): { provider: string; repo: string; https: boolean } {
  const it = s
    .trim()
    .replace(/\.git$/, '')
    .replace(/\/+$/, '');
  const url = it.match(/^(https?):\/\/([^/]+)\/(.+)$/i);
  if (url) return { provider: url[2]!, repo: url[3]!, https: url[1]!.toLowerCase() === 'https' };
  const ssh = it.match(/^git@([^:]+):(.+)$/);
  if (ssh) return { provider: ssh[1]!, repo: ssh[2]!, https: true };
  return { provider: 'github.com', repo: it, https: true };
}

/** the folders that hold more than one declaring file: one choice reads them all */
function folderChoices(paths: string[]): string[] {
  const count = new Map<string, number>();
  for (const p of paths) {
    const parts = p.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) {
      const d = parts.slice(0, i).join('/');
      count.set(d, (count.get(d) ?? 0) + 1);
    }
  }
  return [...count.entries()].filter(([, c]) => c > 1).map(([d]) => d);
}

const STEPS = ['source', 'files', 'manages', 'name'] as const;

/** A switch with its words: what it turns on, and a line under it. */

/** A file or a folder to read, chosen or not. */
function FileChoice(p: {
  path: string;
  folder?: boolean;
  on: boolean;
  via?: boolean;
  line: string;
  empty?: boolean;
  onToggle: () => void;
}) {
  const Mark = p.on || p.via ? CheckboxCheckedIcon : p.folder ? FolderIcon : CheckboxIcon;
  return (
    <button
      type="button"
      aria-pressed={p.on || p.via}
      disabled={p.via}
      onClick={p.onToggle}
      className={cn(
        'flex min-w-0 items-center gap-3 rounded-md border px-3 py-2 text-left text-ui outline-none hover:bg-accent focus-visible:focus-ring disabled:cursor-default disabled:hover:bg-transparent',
        p.on ? 'border-mark-line bg-selected' : 'border-border',
        p.empty && !p.on && 'opacity-60',
      )}
    >
      <Mark aria-hidden="true" className={cn('size-4 shrink-0', p.on || p.via ? 'text-mark' : 'text-muted-foreground')} />
      <span className="min-w-0 truncate font-mono">{p.folder ? `${p.path}/` : p.path}</span>
      <span className="ms-auto shrink-0 text-meta text-muted-foreground">{p.line}</span>
    </button>
  );
}

export function BlueprintNew() {
  return (
    <FlowGate type="Blueprint" page={{ title: t('blueprint.newSync'), sub: t('blueprint.serversAppsProceduresAndMore') }}>
      <BlueprintFlow />
    </FlowGate>
  );
}

function BlueprintFlow() {
  const qp = useQuery();
  const user = useUser();
  const admin = !!user?.admin;
  const tagList = useValue(store.tags);
  // where the files live, as the empty list's start said (?source=)
  const hinted = qp.get('source');
  const [source, setSource] = useState<Source>(hinted === 'ui' || hinted === 'git' ? hinted : 'git');

  // the repository: the GitHub App's, an account's, or an address
  const accounts = useRead(() => read('ListGitAccounts'), [], { fallback: [] });
  const ghApp = useRead(() => read('GetGithubApp'), admin ? [] : null);
  const appOn = !!ghApp.value?.configured && (ghApp.value?.installations ?? 0) > 0;
  const [account, setAccount] = useState('');
  const [q, setQ] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(q), 280);
    return () => clearTimeout(timer);
  }, [q]);
  const searching = source === 'git' && !looksLikeGitAddress(debounced) && (!!account || appOn || debounced.trim().length > 1);
  const repos = useRead(
    () => read('ListGitRepos', { provider: 'github.com', account: account || undefined, query: debounced || undefined }),
    searching ? [account, debounced, appOn] : null,
    { fallback: [] },
  );
  const [repo, setRepo] = useState(qp.get('repo') ?? '');
  const [provider, setProvider] = useState(qp.get('provider') ?? '');
  const [branch, setBranch] = useState('');
  const [paths, setPaths] = useState<string[]>([]);
  const [manualBranch, setManualBranch] = useState('main');
  const [manualPath, setManualPath] = useState('');
  const pick = (r: string, host = '') => {
    setRepo(r);
    setProvider(host);
    setBranch('');
    setPaths([]);
    setManualPath('');
  };
  const inspection = useRead(
    () =>
      read('InspectGitRepo', {
        repo,
        provider: provider || undefined,
        account: account || undefined,
        branch: branch || undefined,
        sync_files: true,
      } as never),
    repo ? [repo, account, branch, provider] : null,
  );
  const inspectError = inspection.fault ? inspection.fault.message : undefined;
  const ins = inspection.fault ? undefined : inspection.value;
  const files = useMemo(
    () =>
      (ins?.sync_files ?? [])
        .slice()
        .sort((a, b) => Object.keys(b.declares).length - Object.keys(a.declares).length || a.path.localeCompare(b.path)),
    [ins],
  );
  const declaring = files.filter((f) => Object.keys(f.declares).length);
  // the files or folders it reads, once the repository is read: the folder that holds every declaring file, else them
  const [readFor, setReadFor] = useState<Inspection>();
  if (ins && ins !== readFor) {
    setReadFor(ins);
    if (!branch) setBranch(ins.branch);
    const d = declaring.map((f) => f.path);
    const dirs = [...new Set(d.map((p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')))];
    setPaths(dirs.length === 1 && dirs[0] && d.length > 1 ? [dirs[0]] : d);
  }
  const togglePath = (p: string) => setPaths((xs) => (xs.includes(p) ? xs.filter((x) => x !== p) : [...xs, p]));
  const resourcePaths = inspectError
    ? manualPath
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    : paths;
  const chosenDeclares = sumDeclares(
    files.filter((f) => paths.some((p) => f.path === p || f.path.startsWith(`${p}/`))).map((f) => f.declares),
  );

  // written here
  const [text, setText] = useState(SAMPLE);
  const written = declaresOf(text);

  const sourceProblem = (() => {
    if (source === 'ui') return Object.keys(written).length ? undefined : t('blueprint.declareAtLeastOneResource');
    if (!repo) return t('blueprint.chooseARepositoryOrPaste');
    if (inspection.loading) return t('blueprint.readingTheRepository');
    if (inspectError) return manualBranch.trim() ? undefined : t('blueprint.nameTheBranch');
    if (!files.length) return t('blueprint.thereAreNoSyncFiles', { branch: branch || ins?.branch });
    if (!paths.length) return t('blueprint.chooseTheFilesOrFolders');
    return undefined;
  })();
  // the same in a few words (the summary's "Still needed")
  const sourceNeed =
    source === 'ui'
      ? t('blueprint.aResourceInItsFiles')
      : !repo
        ? t('parts.needARepository')
        : inspectError
          ? t('blueprint.needABranch')
          : !files.length
            ? t('blueprint.aBranchWithSyncFiles')
            : t('blueprint.theFilesOrFoldersIt');

  // what it manages
  const [resources, setResources] = useState(true);
  const [variables, setVariables] = useState(false);
  const [groups, setGroups] = useState(false);
  const [tags, setTags] = useState<string[]>([]);
  const [deleteMode, setDeleteMode] = useState(false);
  const [managed, setManaged] = useState(false);
  const [onPush, setOnPush] = useState(true);
  const manages = [
    resources ? t('blueprint.manResources') : '',
    variables ? t('blueprint.manVariables') : '',
    groups ? t('blueprint.manUserGroups') : '',
  ].filter(Boolean);
  const declared = source === 'ui' ? written : chosenDeclares;
  // what the chosen files declare of kinds it would not manage: said before it is made, with a way to turn each on
  const resCount = Object.entries(declared)
    .filter(([k]) => k !== 'Secret' && k !== 'UserGroup' && k !== 'Role')
    .reduce((n, [, x]) => n + x, 0);
  const left = {
    resources: resources ? 0 : resCount,
    secrets: variables ? 0 : (declared.Secret ?? 0),
    user_groups: groups ? 0 : (declared.UserGroup ?? 0) + (declared.Role ?? 0),
  };
  const lists = useValue(store.lists);
  // what delete mode would reach: every resource it manages that the files leave out (only those with its tags)
  const outside = (Object.keys(lists) as (keyof typeof lists)[]).reduce(
    (n, it) => n + lists[it].filter((r) => !r.template && (!tags.length || tags.every((id) => (r.tags ?? []).includes(id)))).length,
    0,
  );

  const repoBase =
    (ins?.repo ?? repo)
      .split('/')
      .pop()
      ?.replace(/\.git$/, '') ?? '';
  const n = useName('Blueprint', source === 'ui' ? 'my-resources' : repoBase ? slugify(repoBase) : '');
  const run = useFlowRun('Blueprint');
  const [plan, setPlan] = useState<{ config?: Record<string, unknown>; info?: Plan }>();
  const [reading, setReading] = useState(false);
  const [step, setStep] = useState(0);
  const goStep = (id: string) => setStep(Math.max(0, STEPS.indexOf(id as (typeof STEPS)[number])));
  const pendingCount =
    (plan?.info?.resource_changes?.length ?? 0) + (plan?.info?.secret_changes?.length ?? 0) + (plan?.info?.group_changes?.length ?? 0);

  const create = async () => {
    const git =
      source === 'ui'
        ? { file_contents: text }
        : inspectError || !ins
          ? (() => {
              const a = parseAddress(repo);
              return { git_provider: a.provider, git_https: a.https, git_account: account, repo: a.repo, branch: manualBranch.trim() };
            })()
          : {
              git_provider: ins.provider,
              git_https: ins.https !== false,
              git_account: account,
              repo: ins.repo,
              branch: branch || ins.branch,
            };
    const s = await write('CreateBlueprint', {
      name: n.final,
      description: source === 'git' ? (ins?.description ?? '') : '',
      config: {
        ...git,
        paths: source === 'git' ? resourcePaths : [],
        manage_resources: resources,
        include_secrets: variables,
        manage_user_groups: groups,
        only_tags: tags,
        delete: deleteMode,
        managed,
        webhook_enabled: source === 'git' && onPush,
      },
    } as never);
    n.setMade(s.id);
    await store.refreshType('Blueprint');
    return { id: s.id, name: s.name ?? n.final };
  };
  // made, then its first look: what it would change, read before anything is applied
  const finish = async () => {
    const made = await run.work(create);
    setReading(true);
    try {
      await write('RefreshBlueprintPlan', { blueprint: made.id });
      setPlan(await read('GetBlueprint', { blueprint: made.id }));
    } catch (e) {
      setPlan({ info: { plan_error: e instanceof ApiError ? e.message : String(e) } as Plan });
    } finally {
      setReading(false);
    }
  };

  const githubAccounts = (accounts.value ?? []).filter((a) => a.domain === 'github.com');
  const where =
    source === 'ui'
      ? t('blueprint.writtenInVigil')
      : repo
        ? `${ins?.repo ?? repo}${branch || manualBranch ? ` @ ${branch || (inspectError ? manualBranch : (ins?.branch ?? ''))}` : ''}`
        : t('blueprint.aRepositoryNotChosenYet');
  const needs: Need[] = [
    ...(sourceProblem && !(source === 'git' && repo && inspection.loading) ? [{ key: 'files', what: sourceNeed, step: 'files' }] : []),
    ...(!manages.length ? [{ key: 'manages', what: t('parts.needWhatItManages'), step: 'manages' }] : []),
    ...(n.problem ? [{ key: 'name', what: n.need, step: 'name' }] : []),
  ];
  const sentence = (xs: string[]) => {
    const it = xs.length > 1 ? t('blueprint.joinAndXs', { join: xs.slice(0, -1).join(', '), xs: xs[xs.length - 1] }) : (xs[0] ?? '');
    return it.charAt(0).toUpperCase() + it.slice(1);
  };
  const rows: SummaryRow[] = [
    {
      key: 'source',
      label: t('blueprint.filesFrom'),
      value: where,
      step: source === 'git' && repo ? 'files' : 'source',
      icon: source === 'ui' ? PencilIcon : BranchIcon,
      later: source === 'git' && !repo ? t('blueprint.step2') : undefined,
    },
    ...(source === 'git' && repo
      ? [
          {
            key: 'paths',
            label: t('blueprint.reads'),
            value: resourcePaths.length
              ? resourcePaths.map((p) => (/\.(ya?ml|json)$/i.test(p) ? p : `${p}/`)).join(', ')
              : t('blueprint.theWholeRepository'),
            step: 'files',
            icon: FileTextIcon,
          },
        ]
      : []),
    {
      key: 'declares',
      label: t('blueprint.declares'),
      value: sayDeclares(declared) || (source === 'git' && inspectError ? t('blueprint.readWhenItIsMade') : t('blueprint.nothingYet')),
      step: 'files',
      icon: TemplateIcon,
    },
    {
      key: 'manages',
      label: t('blueprint.manages'),
      value: manages.length
        ? `${sentence(manages)}${tags.length ? t('blueprint.withV', { v: tags.length === 1 ? t('blueprint.oneTag') : t('blueprint.tagscountTags', { tagsCount: tags.length }) }) : ''}`
        : t('blueprint.manageNothing'),
      step: 'manages',
      icon: SlidersIcon,
      warn: !manages.length,
    },
    {
      key: 'delete',
      label: t('blueprint.whatItsFilesLeaveOut'),
      value: deleteMode ? t('blueprint.deletedWhenItRuns') : t('blueprint.leftAlone'),
      step: 'manages',
      icon: TrashIcon,
      warn: deleteMode,
    },
    { key: 'shown', label: t('blueprint.onceItIsMade'), value: t('blueprint.showsWhatItWouldCreate'), step: 'name', icon: EyeIcon },
  ];
  const side = (
    <Summary
      type="Blueprint"
      name={n.final}
      sub={source === 'ui' ? t('blueprint.syncYamlWrittenInVigil') : t('blueprint.syncYamlInAGit')}
      flow={run}
      rows={rows}
      needs={needs}
      goStep={goStep}
      file={
        source === 'ui' && STEPS[step] !== 'files'
          ? { label: t('blueprint.itsYaml'), text, lines: 14, facts: sayDeclares(written) || undefined }
          : undefined
      }
    />
  );

  const madeId = run.made?.id;
  const resultLine = !plan
    ? reading
      ? t('blueprint.readingTheFilesAndComparing')
      : t('blueprint.creatingTheSync')
    : plan.info?.plan_error
      ? t('blueprint.theFilesCouldNotBe')
      : pendingCount
        ? t('blueprint.pendingcountVToMakeNothing', {
            pendingCount,
            v: pendingCount === 1 ? t('blueprint.change') : t('blueprint.changes'),
          })
        : unmanagedWords(plan.info?.unmanaged)
          ? t('blueprint.itDeclaresUnmanagedwordsThatThis', { unmanagedWords: unmanagedWords(plan.info?.unmanaged) })
          : t('blueprint.everythingItDeclaresAlreadyMatches');

  const filesStep =
    source === 'git' ? (
      <div className="grid gap-4">
        {repo ? null : (
          <div className="flex flex-wrap items-center gap-2">
            <Select<string>
              items={[
                { value: '', label: appOn ? t('blueprint.githubApp') : t('blueprint.publicRepositories') },
                ...githubAccounts.map((a) => ({ value: a.username, label: t('blueprint.usernameOnGithub', { username: a.username }) })),
              ]}
              value={account}
              onValueChange={(v) => v !== null && setAccount(v)}
            >
              <SelectTrigger aria-label={t('blueprint.account')} className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="">{appOn ? t('blueprint.githubApp') : t('blueprint.publicRepositories')}</SelectItem>
                {githubAccounts.map((a) => (
                  <SelectItem key={a.username} value={a.username}>
                    {t('blueprint.usernameOnGithub', { username: a.username })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <SearchInput
              size="sm"
              shortcut={null}
              className="min-w-64 flex-1"
              aria-label={t('blueprint.repository')}
              placeholder={account || appOn ? t('blueprint.filterYourRepositoriesOrPaste') : t('blueprint.searchGithubOrPasteAn')}
              value={q}
              onValueChange={setQ}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && /[/:]/.test(q)) pick(q.trim());
              }}
            />
            {repos.loading ? <Spinner aria-hidden="true" /> : null}
          </div>
        )}
        {!repo && /[/:]/.test(q) && !(repos.value ?? []).some((r) => r.repo === q.trim()) ? (
          <Button variant="outline" size="sm" className="w-fit" onClick={() => pick(q.trim())}>
            <BranchIcon aria-hidden="true" />
            <Msg k="blueprint.useQ" values={{ q: q.trim(), b: (inner) => <b>{inner}</b> }} />
          </Button>
        ) : null}
        {!repo && (repos.value ?? []).length ? (
          <div role="list" aria-label={t('blueprint.repositories')} className="grid divide-y divide-border rounded-lg border border-border">
            {(repos.value ?? []).slice(0, 10).map((r) => (
              <RepoRow key={r.repo} r={r} onChoose={() => pick(r.repo, r.provider)} />
            ))}
          </div>
        ) : null}
        {repo ? (
          <div className="grid gap-3 rounded-lg border border-border p-3">
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-md bg-mark-wash text-mark">
                <BranchIcon className="size-4" />
              </span>
              <span className="grid min-w-0 flex-1">
                <b className="truncate text-ui">{ins?.repo ?? repo}</b>
                <span className="truncate text-meta text-muted-foreground">
                  {ins?.provider ?? (provider || hostOfAddress(repo))}
                  {files.length ? ` · ${t('count.syncFile', { n: files.length })}` : ''}
                </span>
              </span>
              {inspection.loading ? <Spinner aria-hidden="true" /> : null}
              <Button variant="ghost" size="sm" onClick={inspection.refetch}>
                <RefreshIcon aria-hidden="true" />
                {t('blueprint.readAgain')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  pick('');
                  setQ('');
                }}
              >
                {t('blueprint.chooseAnother')}
              </Button>
            </div>
            {/* the branch under the repository it belongs to */}
            {!inspectError && ins?.branches.length ? (
              <Select<string>
                items={ins.branches.map((b) => ({ value: b, label: b }))}
                value={branch || ins.branch}
                onValueChange={(b) => b !== null && setBranch(b)}
              >
                <SelectTrigger aria-label={t('blueprint.branch')} className="w-56">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ins.branches.map((b) => (
                    <SelectItem key={b} value={b}>
                      {b}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
          </div>
        ) : null}
        {repo && inspectError ? (
          <div className="grid gap-3">
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/8 p-3 text-ui">
              <AlertCircleIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-destructive-text" />
              <span className="grid min-w-0 gap-1">
                <b>{t('blueprint.theRepositoryCouldNotBe')}</b>
                <pre className="font-mono text-meta break-words whitespace-pre-wrap">{inspectError}</pre>
              </span>
            </div>
            <p className="text-ui text-muted-foreground">{t('blueprint.sayWhereTheFilesAre')}</p>
            <label className="grid gap-1.5">
              <span className="text-ui font-medium">{t('blueprint.branch')}</span>
              <TextField value={manualBranch} onInput={setManualBranch} mono />
            </label>
            <label className="grid gap-1.5">
              <span className="text-ui font-medium">{t('blueprint.filesOrFolders')}</span>
              <TextField value={manualPath} onInput={setManualPath} placeholder={t('blueprint.emptyReadsTheWholeRepository')} mono />
              <span className="text-meta text-muted-foreground">{t('blueprint.separateThemWithCommasResources')}</span>
            </label>
          </div>
        ) : null}
        {repo && ins && !inspection.loading ? (
          files.length ? (
            <div role="group" aria-label={t('blueprint.syncFiles')} className="grid gap-1.5">
              {folderChoices(declaring.map((f) => f.path)).map((dir) => (
                <FileChoice
                  key={`d:${dir}`}
                  path={dir}
                  folder
                  on={paths.includes(dir)}
                  line={sayDeclares(sumDeclares(files.filter((f) => f.path.startsWith(`${dir}/`)).map((f) => f.declares)))}
                  onToggle={() => togglePath(dir)}
                />
              ))}
              {files.map((f) => {
                // a chosen folder reads this file too: it shows as read, and is not chosen again
                const via = paths.find((p) => f.path.startsWith(`${p}/`));
                return (
                  <FileChoice
                    key={f.path}
                    path={f.path}
                    on={paths.includes(f.path)}
                    via={!!via}
                    empty={!Object.keys(f.declares).length}
                    line={
                      via
                        ? t('blueprint.saydeclaresReadWithVia', { sayDeclares: sayDeclares(f.declares) || t('blueprint.nothing'), via })
                        : sayDeclares(f.declares) || t('blueprint.declaresNothingVigilReads')
                    }
                    onToggle={() => togglePath(f.path)}
                  />
                );
              })}
            </div>
          ) : (
            <p className="text-ui text-muted-foreground">{t('blueprint.noSyncFilesOnBranch', { branch: branch || ins.branch })}</p>
          )
        ) : null}
      </div>
    ) : (
      // what it declares is counted beside the flow, in "The new blueprint"
      <CodeEditor label={t('blueprint.resourcesAsYaml')} lang="yaml" value={text} onChange={setText} minHeight={300} />
    );

  const tagName = (id: unknown) => tagList.find((x) => x.id === id)?.name ?? String(id);
  const managesStep = (
    <div className="grid gap-4">
      <SwitchRow
        label={t('blueprint.resources')}
        line={t('blueprint.serversAppsDeploymentsBuildsProcedures')}
        checked={resources}
        onChange={setResources}
      />
      <SwitchRow
        label={t('blueprint.variables')}
        line={t('blueprint.variablesAndSecretsDeclaredAs')}
        checked={variables}
        onChange={setVariables}
      />
      {admin ? (
        <SwitchRow label={t('blueprint.userGroups')} line={t('blueprint.userGroupsAndWhatThey')} checked={groups} onChange={setGroups} />
      ) : null}
      {unmanagedWords(left) ? (
        <div className="grid gap-2 rounded-lg border border-warning/40 bg-warning/8 p-3 text-ui">
          <span>{t('blueprint.filesDeclareUnmanaged', { what: unmanagedWords(left) })}</span>
          <span className="flex flex-wrap gap-2">
            {left.resources ? (
              <Button variant="outline" size="xs" onClick={() => setResources(true)}>
                {t('blueprint.manageResourcesToo')}
              </Button>
            ) : null}
            {left.secrets ? (
              <Button variant="outline" size="xs" onClick={() => setVariables(true)}>
                {t('blueprint.manageVariablesToo')}
              </Button>
            ) : null}
            {left.user_groups && admin ? (
              <Button variant="outline" size="xs" onClick={() => setGroups(true)}>
                {t('blueprint.manageUserGroupsToo')}
              </Button>
            ) : null}
          </span>
        </div>
      ) : null}
      {/* which ones, what it deletes and what a push does: a default that works, one press away */}
      <FlowMore
        title={source === 'git' ? t('blueprint.tagsDeletionsAndPushes') : t('blueprint.tagsAndDeletions')}
        line={[
          tags.length ? t('blueprint.onlyT', { t: t('count.tag', { n: tags.length }) }) : t('blueprint.everyResource'),
          deleteMode ? t('blueprint.deletesWhatTheFilesLeave') : t('blueprint.keepsWhatTheFilesLeave'),
          ...(source === 'git'
            ? [managed ? t('blueprint.commitsChangesMadeHere') : '', onPush ? t('blueprint.listensForPushes') : '']
            : []),
        ]
          .filter(Boolean)
          .join(' · ')}
        defaultOpen={tags.length > 0 || deleteMode}
      >
        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <span className="text-ui font-medium">{t('blueprint.onlyWithTags')}</span>
            <MultiSelect<string> items={tagList.map((x) => x.id)} value={tags} onValueChange={setTags} itemToStringLabel={tagName}>
              <SelectionInput
                getChipLabel={tagName}
                label={t('blueprint.onlyResourcesWithTheseTags')}
                placeholder={t('blueprint.everyResourceWhateverItsTags')}
              />
              <MultiSelectContent>
                <MultiSelectList>
                  {(id: string) => (
                    <MultiSelectItem key={id} value={id}>
                      {tagName(id)}
                    </MultiSelectItem>
                  )}
                </MultiSelectList>
              </MultiSelectContent>
            </MultiSelect>
            <span className="text-meta text-muted-foreground">{t('blueprint.onlyResourcesCarryingEveryOne')}</span>
          </div>
          <SwitchRow
            label={t('blueprint.deleteWhatTheFilesLeave')}
            line={
              deleteMode
                ? t('blueprint.whenItRunsItDeletes', {
                    t: t('count.resource', { n: outside }),
                    v: tags.length ? ` ${t('blueprint.withTheseTags')}` : '',
                  })
                : t('blueprint.offWhatTheFilesLeave')
            }
            checked={deleteMode}
            onChange={setDeleteMode}
          />
          {source === 'git' ? (
            <>
              <SwitchRow
                label={t('blueprint.commitChangesMadeHere')}
                line={t('blueprint.changesMadeInVigilTo')}
                checked={managed}
                onChange={setManaged}
              />
              <SwitchRow
                label={t('blueprint.listenForPushes')}
                line={t('blueprint.aPushWebhookCanCheck')}
                checked={onPush}
                onChange={setOnPush}
              />
            </>
          ) : null}
        </div>
      </FlowMore>
    </div>
  );

  return (
    <FlowPage
      type="Blueprint"
      title={t('blueprint.newSync')}
      sub={t('blueprint.serversAppsProceduresAndMore')}
      phase={run.made ? run.phase : 'form'}
      dirty={!!repo || text !== SAMPLE || !!n.name}
      side={side}
    >
      {!madeId ? (
        <FlowSteps
          label={t('blueprint.newSync')}
          step={step}
          onStep={setStep}
          finish={t('blueprint.createAndShowTheChanges')}
          onFinish={finish}
          steps={[
            {
              id: 'source',
              title: t('blueprint.source'),
              ask: t('blueprint.whereItsFilesLive'),
              done: source === 'git' ? t('blueprint.aGitRepository') : t('blueprint.writtenInVigil'),
              body: (
                <Tiles
                  label={t('blueprint.source')}
                  value={source}
                  onChange={setSource}
                  min={260}
                  options={[
                    { value: 'git', title: t('blueprint.aGitRepository'), line: t('blueprint.githubOrAnyGitHost'), icon: BranchIcon },
                    { value: 'ui', title: t('blueprint.writtenInVigil'), line: t('blueprint.yamlKeptInVigilAnd'), icon: PencilIcon },
                  ]}
                />
              ),
            },
            {
              id: 'files',
              title: source === 'git' ? t('blueprint.repository') : t('blueprint.resourcesAsYaml'),
              ask: source === 'git' ? t('blueprint.searchYourRepositoriesOrPaste') : t('blueprint.declareWhatItKeepsEach'),
              done:
                source === 'git'
                  ? `${ins?.repo ?? repo} · ${resourcePaths.join(', ') || t('blueprint.theWholeRepository2')}`
                  : sayDeclares(written),
              why: sourceProblem,
              body: filesStep,
            },
            {
              id: 'manages',
              title: t('blueprint.whatItManages'),
              ask: t('blueprint.whatItKeepsInStep'),
              done: `${list(manages)}${deleteMode ? t('blueprint.deletesWhatIsLeftOut') : ''}`,
              why: manages.length ? undefined : t('blueprint.chooseAtLeastOneResources'),
              body: managesStep,
            },
            {
              id: 'name',
              title: t('blueprint.name'),
              ask: t('blueprint.whatVigilCallsItNothing'),
              done: n.final,
              why: n.problem,
              whyShown: !!n.name.trim(),
              body: <NameField n={n} alone />,
            },
          ]}
        />
      ) : (
        <FlowResult
          type="Blueprint"
          id={madeId}
          head={run.head}
          title={n.final}
          state={plan ? (plan.info?.plan_error ? 'failed' : 'done') : 'working'}
          line={resultLine}
          actions={
            plan ? (
              <>
                <Button variant="outline" onClick={() => go(`/blueprints/${madeId}`, { from: run.head.current })}>
                  {t('blueprint.openTheSync')}
                </Button>
                {pendingCount && !plan.info?.plan_error ? (
                  <ExecButton
                    name="ApplyBlueprint"
                    params={{ blueprint: madeId }}
                    label={t('blueprint.applyPendingcountV', {
                      pendingCount,
                      v: pendingCount === 1 ? t('blueprint.change') : t('blueprint.changes'),
                    })}
                    variant="default"
                    onStarted={(u) =>
                      void waitForRun(u.id)
                        .then(() => go(`/blueprints/${madeId}?tab=runs`, { from: run.head.current }))
                        .catch(() => {})
                    }
                  />
                ) : null}
              </>
            ) : undefined
          }
        >
          {plan ? <Pending sync={plan} onEdit={() => go(`/blueprints/${madeId}?tab=files`, { from: run.head.current })} /> : null}
        </FlowResult>
      )}
    </FlowPage>
  );
}
