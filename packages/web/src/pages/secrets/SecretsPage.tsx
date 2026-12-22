/**
 * Security › Secrets (`/secrets`): Vigil's own secret manager, and for admins its Syncs tab (`?tab=syncs`,
 * pages/secrets/Syncs.tsx).
 *
 * The Secrets tab is the matrix in a card: its bar holds the folder you are in as a trail (each folder above it one
 * press away; `?path=`), a search, and the environments to show as toggles (`?env=` slugs, else all). A row per name in
 * the folder, its subfolders first (a folder row goes in); a column per environment in their order, then the servers and
 * swarms with a value of their own. A cell says whether the name has a value there of its own (a secret masked, with its
 * eye where the person may reveal it: the kit's Value, after the secrets password when one is set), takes the base
 * value, or has none; whether its value changed since an app was deployed with it, and whether a change to it waits. A
 * row opens the secret's page, growing into its header; chosen rows get Move, Export and Delete (Delete asks first).
 * With nothing in a folder: what a secret is for, with a real example, and New secret and Import.
 *
 * Under the matrix: the changes that wait and the environments (each opens its page) beside the secrets password and
 * the vault key (admins), the share links not yet opened (Take back) and Core's own secrets (names only).
 *
 * Who may act: New secret and Import for whoever may Manage some environment; Move and Delete only when every chosen
 * name may be changed in every environment it has a value in; New environment for admins and holders of
 * `secrets.environments.manage`; the Syncs tab for admins. Everything reads again when a change to secrets lands
 * (`secretsTouched`).
 */
import { focusWhenScrollable } from '../../lib/scroll-focus';
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { secretRef } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { Checkbox } from '@/etro/ui/checkbox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/etro/ui/dropdown-menu';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/etro/ui/breadcrumb';
import {
  EmptyState,
  EmptyStateActions,
  EmptyStateDescription,
  EmptyStateHeader,
  EmptyStateMedia,
  EmptyStateTitle,
} from '@/etro/ui/empty-state';
import { Badge } from '@/etro/ui/badge';
import { SearchInput } from '@/etro/ui/search-input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { Toggle } from '@/etro/ui/toggle';
import {
  BracesIcon,
  CornerDownRightIcon,
  DownloadIcon,
  FolderIcon,
  FolderOpenIcon,
  HourglassIcon,
  LayersIcon,
  LinkIcon,
  LockIcon,
  MoreIcon,
  MoveToIcon,
  PlusIcon,
  ServerIcon,
  ShieldIcon,
  TrashIcon,
  UnlinkIcon,
  UploadIcon,
} from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { read } from '../../lib/api';
import { ago, short } from '../../lib/format';
import { useRead, type Read } from '../../lib/reads';
import { A, go, setQuery, useQuery, useTab } from '../../lib/router';
import { useValue } from '../../lib/signal';
import { useUser } from '../../lib/store';
import {
  BASE,
  deleteSecret,
  envHref,
  folderName,
  folderTrail,
  getPolicy,
  holds,
  listChanges,
  listEnvironments,
  listSecrets,
  listShares,
  listUses,
  remember,
  revokeShare,
  secretHref,
  secretsTouched,
  type SecretEnv,
  type StoredSecret,
} from '../../lib/secret-api';
import { useAsk } from '../../components/AskFirst';
import { BulkBar, useSelection, type BulkAction } from '../../components/BulkBar';
import { FaultNotice } from '../../components/FaultNotice';
import { Columns, ListHeader, Page, Section, TabBody } from '../../components/page';
import { SecretsPassword, SecretsUnlock } from '../../components/SecretsLock';
import { Tile } from '../settings/kit';
import { act, changeTitle, Dash, EnvName, envNameOf, Move, Value } from './kit';
import { Export, Import, NewEnvironment, NewSecret } from './dialogs';
import { Share } from './secret-dialogs';
import { Syncs } from './Syncs';
import { t } from '../../i18n';
import { Scene } from '../../components/Scene';

const TABS = ['secrets', 'syncs'] as const;

export function SecretsPage() {
  const user = useUser();
  const admin = !!(user?.admin || user?.super_admin);
  const tab = useTab(admin ? TABS : (['secrets'] as const));
  const touched = useValue(secretsTouched);
  const envData = useRead(() => listEnvironments(), [touched]);
  const envs = envData.value?.environments ?? [];
  const policy = useRead(() => getPolicy(), [touched]);
  const [sharing, setSharing] = useState(false);
  const [making, setMaking] = useState(false);
  const [importing, setImporting] = useState(false);
  const [newEnv, setNewEnv] = useState(false);
  const [addingSync, setAddingSync] = useState(false);
  const mayWrite = envs.some((e) => holds(e.may, 'Manage'));
  // Core lets admins and holders of the capability make environments
  const mayMakeEnv = admin || !!user?.capabilities?.includes('secrets.environments.manage');
  const q = useQuery();
  const folder = q.get('path') || '/';
  const list = useRead(() => listSecrets({ path: folder }), [folder, touched]);
  useEffect(() => {
    if (list.value) remember(list.value.secrets);
  }, [list.value]);
  const empty = !!list.value && !list.value.secrets.length && !list.value.folders.length;

  return (
    <Page kind="list">
      <ListHeader
        title={t('secrets.secrets')}
        description={
          tab === 'syncs'
            ? t('secsync.sub')
            : // an empty folder's card says what there is and how to start: the header does not say it again
              !list.value
              ? t('secrets.reading')
              : empty
                ? undefined
                : // every secret under this folder, its subfolders' too (as each folder row counts them)
                  t('secrets.folderFacts', {
                    n: list.value.secrets.length + list.value.folders.reduce((sum, f) => sum + f.secrets, 0),
                    f: list.value.folders.length,
                  })
        }
        actions={
          tab === 'syncs' ? (
            <Button variant="outline" onClick={() => setAddingSync(true)} data-new-sync="">
              <PlusIcon aria-hidden="true" />
              {t('secsync.newSync')}
            </Button>
          ) : (
            <span className="flex min-w-0 flex-wrap items-center justify-end gap-2">
              {policy.value?.sharing.enabled ? (
                <Button variant="outline" onClick={() => setSharing(true)} data-share-once="">
                  <LinkIcon aria-hidden="true" />
                  {t('secrets.shareOnce')}
                </Button>
              ) : null}
              {mayWrite && !empty ? (
                <>
                  <Button variant="outline" onClick={() => setImporting(true)} data-import="">
                    <UploadIcon aria-hidden="true" />
                    {t('secrets.import')}
                  </Button>
                  <Button onClick={() => setMaking(true)} data-new-secret="">
                    <PlusIcon aria-hidden="true" />
                    {t('secrets.newSecret')}
                  </Button>
                </>
              ) : null}
              {mayMakeEnv ? (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={<Button variant="ghost" size="icon" aria-label={t('secrets.moreActions')} title={t('secrets.moreActions')} />}
                  >
                    <MoreIcon aria-hidden="true" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => setNewEnv(true)}>
                      <LayersIcon aria-hidden="true" />
                      {t('secrets.newEnvironmentEllipsis')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
            </span>
          )
        }
        tabs={
          admin
            ? [
                { id: 'secrets', label: t('secrets.secrets') },
                { id: 'syncs', label: t('secsync.syncs') },
              ]
            : undefined
        }
        tab={admin ? tab : undefined}
        onTabChange={(x) => setQuery({ tab: x === 'secrets' ? null : x, item: null })}
      />
      <TabBody tab={tab}>
        {tab === 'syncs' ? (
          <Syncs envs={envs} adding={addingSync} onAdding={setAddingSync} />
        ) : (
          <SecretsTab
            folder={folder}
            list={list}
            envs={envs}
            envsFault={envData}
            touched={touched}
            mayWrite={mayWrite}
            mayMakeEnv={mayMakeEnv}
            onNew={() => setMaking(true)}
            onImport={() => setImporting(true)}
            onNewEnv={() => setNewEnv(true)}
          />
        )}
      </TabBody>
      <SecretsUnlock />
      {sharing ? <Share onClose={() => setSharing(false)} /> : null}
      <NewSecret
        open={making}
        folder={folder}
        envs={envs}
        onClose={() => setMaking(false)}
        onMade={(id) => {
          setMaking(false);
          list.refetch();
          envData.refetch();
          if (id) go(secretHref(id));
        }}
      />
      <Import
        open={importing}
        folder={folder}
        envs={envs}
        onClose={() => setImporting(false)}
        onDone={() => {
          setImporting(false);
          list.refetch();
          envData.refetch();
        }}
      />
      <NewEnvironment
        open={newEnv}
        suggested={envData.value?.suggested ?? []}
        onClose={() => setNewEnv(false)}
        onMade={() => {
          setNewEnv(false);
          envData.refetch();
        }}
      />
    </Page>
  );
}

type ListRead = Read<Awaited<ReturnType<typeof listSecrets>>>;

function SecretsTab({
  folder,
  list,
  envs,
  envsFault,
  touched,
  mayWrite,
  mayMakeEnv,
  onNew,
  onImport,
  onNewEnv,
}: {
  folder: string;
  list: ListRead;
  envs: SecretEnv[];
  envsFault: Pick<ListRead, 'fault' | 'refetch'>;
  touched: number;
  mayWrite: boolean;
  mayMakeEnv: boolean;
  onNew: () => void;
  onImport: () => void;
  onNewEnv: () => void;
}) {
  const uses = useRead(() => listUses({ path: folder }), [folder, touched], { fallback: [] });
  const waiting = useRead(() => listChanges({ status: 'pending' }), [touched], { fallback: [] });
  const shares = useRead(() => listShares(), [touched], { fallback: [] });
  // Recipients open links outside Vigil. The sender gets no Activity update when a link is used.
  const haveShares = !!shares.value?.length;
  useEffect(() => {
    if (!haveShares) return;
    const refresh = () => {
      if (!document.hidden) shares.refetch();
    };
    document.addEventListener('visibilitychange', refresh);
    const timer = setInterval(refresh, 30_000);
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      clearInterval(timer);
    };
  }, [haveShares, shares.refetch]);
  const own = useRead(() => read('ListSecrets'), [], { fallback: [] });
  const empty = !!list.value && !list.value.secrets.length && !list.value.folders.length;

  return (
    <div className="grid min-w-0 gap-5">
      {envsFault.fault ? <FaultNotice of={envsFault} /> : null}
      {list.fault && !list.value ? (
        <FaultNotice of={list} />
      ) : empty ? (
        <Teach folder={folder} canMake={mayWrite} onNew={onNew} onImport={onImport} />
      ) : (
        <Matrix folder={folder} list={list} envs={envs} uses={uses.value ?? []} waiting={waiting.value ?? []} />
      )}
      <Columns
        main={
          <>
            {waiting.value?.length ? (
              <Section
                title={t('secrets.waitingChanges')}
                actions={
                  <span className="text-meta text-muted-foreground tabular-nums">
                    {t('secrets.countChange', { n: waiting.value.length })}
                  </span>
                }
                flush
              >
                <ul className="grid gap-0.5 p-2" data-waiting="">
                  {waiting.value.map((c) => (
                    <Line
                      key={c.id}
                      href={`${envHref(c.env)}?tab=changes`}
                      tile={<Tile icon={HourglassIcon} tone="warn" />}
                      // a change's comment is the person's own words; its names are names
                      title={<span translate="no">{changeTitle(c)}</span>}
                      sub={t('secrets.askedBy', { by: c.by, env: envNameOf(c), ago: ago(c.ts) })}
                    />
                  ))}
                </ul>
              </Section>
            ) : null}
            <Environments envs={envs} mayMake={mayMakeEnv} onNew={onNewEnv} />
          </>
        }
        side={
          <>
            <SecretsPassword />
            {shares.value?.length ? (
              <Section
                title={t('secrets.shareLinks')}
                actions={
                  <span className="text-meta text-muted-foreground tabular-nums">
                    {t('secrets.shareLinksFacts', { n: shares.value.length })}
                  </span>
                }
                flush
              >
                <ul className="grid gap-0.5 p-2" data-shares="">
                  {shares.value.map((s) => (
                    <Line
                      key={s.id}
                      tile={<Tile icon={s.ended_at ? UnlinkIcon : LinkIcon} />}
                      title={
                        <>
                          <code className="font-mono text-meta text-muted-foreground" translate="no">
                            {short(s.id)}
                          </code>{' '}
                          {s.source || t('secrets.aTypedValue')}
                        </>
                      }
                      sub={
                        s.ended_at ? (
                          // the saved secret it was made from changed or is gone, so Core took the link back: said
                          // whole (it wraps), until the link would have expired
                          <span className="whitespace-normal" data-share-ended={s.ended_reason}>
                            {t('secrets.shareEndedFacts', { by: s.created_by, ago: ago(s.ended_at), reason: s.ended_reason ?? 'other' })}
                          </span>
                        ) : (
                          t('secrets.shareFacts', { by: s.created_by, left: ago(s.expires_at) })
                        )
                      }
                      end={
                        s.ended_at ? (
                          <Badge variant="outline" className="font-normal text-muted-foreground">
                            {t('secrets.shareTakenBack')}
                          </Badge>
                        ) : (
                          <Button
                            variant="ghost"
                            size="xs"
                            data-take-back=""
                            onClick={() => void act(() => revokeShare(s.id), t('secrets.linkTakenBack')).then(shares.refetch)}
                          >
                            {t('secrets.takeBack')}
                          </Button>
                        )
                      }
                    />
                  ))}
                </ul>
              </Section>
            ) : null}
            {own.value?.length ? (
              <Section
                title={t('secrets.coresOwn')}
                actions={<span className="text-meta text-muted-foreground">{t('secrets.coresOwnFacts', { n: own.value.length })}</span>}
                flush
              >
                <ul className="grid gap-0.5 p-2" data-cores-own="">
                  {own.value.map((name) => (
                    <Line
                      key={name}
                      tile={<Tile icon={LockIcon} size="sm" />}
                      title={<code className="font-mono text-meta">{secretRef(name)}</code>}
                    />
                  ))}
                </ul>
              </Section>
            ) : null}
          </>
        }
      />
    </div>
  );
}

/* ---------------------------------------------------------------- the matrix */

type Uses = Awaited<ReturnType<typeof listUses>>;
type Changes = Awaited<ReturnType<typeof listChanges>>;

function Matrix({
  folder,
  list,
  envs,
  uses,
  waiting,
}: {
  folder: string;
  list: ListRead;
  envs: SecretEnv[];
  uses: Uses;
  waiting: Changes;
}) {
  const query = useQuery();
  const [q, setQ] = useState('');
  const n = q.trim().toLowerCase();
  const secrets = list.value?.secrets;
  const folders = list.value?.folders;
  const shown = useMemo(
    () =>
      (secrets ?? [])
        .filter((s) => !n || s.name.toLowerCase().includes(n) || s.description.toLowerCase().includes(n))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [secrets, n],
  );
  const shownFolders = useMemo(() => (folders ?? []).filter((f) => !n || f.name.toLowerCase().includes(n)), [folders, n]);

  /* which environments are shown: the address's `env` (slugs), else all */
  const chosen = (query.get('env') ?? '').split(',').filter(Boolean);
  const shownEnvs = chosen.length ? envs.filter((e) => chosen.includes(e.slug)) : envs;
  const toggleEnv = (slug: string) => {
    const next = chosen.includes(slug) ? chosen.filter((s) => s !== slug) : [...chosen, slug];
    setQuery({ env: next.length && next.length < envs.length ? next.join(',') : null });
  };

  /** a secret's value changed since something was deployed with it, by environment */
  const changed = useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const u of uses) if (u.changed) (m.get(u.id) ?? m.set(u.id, new Set()).get(u.id)!).add(u.env);
    return m;
  }, [uses]);
  /** a change waits for this name in this environment */
  const pendingAt = useMemo(() => {
    const m = new Set<string>();
    for (const c of waiting) for (const i of c.items) m.add(`${i.key}|${c.env}`);
    return m;
  }, [waiting]);

  const keys = useMemo(() => shown.map((s) => s.id), [shown]);
  const sel = useSelection(keys);
  // another folder's rows are other rows: what was chosen goes
  const was = useRef(folder);
  useEffect(() => {
    if (was.current !== folder) sel.clear();
    was.current = folder;
    // sel.clear is a fresh function each render; the folder is what matters
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [folder]);
  const picked = shown.filter((s) => sel.has(s.id));

  const [moving, setMoving] = useState<StoredSecret[] | null>(null);
  const [exporting, setExporting] = useState<StoredSecret[] | null>(null);
  const { ask, Asking } = useAsk();
  // a delete lands on Core as Activity, which reads the list again; once more after the last
  const again = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(again.current), []);
  const readSoon = () => {
    clearTimeout(again.current);
    again.current = setTimeout(list.refetch, 600);
  };
  const bulk = useMemo<BulkAction<StoredSecret>[]>(() => {
    const all = picked.length > 0 && picked.every(mayChange);
    return [
      ...(all
        ? [
            {
              label: t('secrets.moveEllipsis'),
              icon: <MoveToIcon aria-hidden="true" />,
              open: async (xs: StoredSecret[]) => {
                setMoving(xs);
                return null;
              },
            },
          ]
        : []),
      {
        label: t('secrets.exportEllipsis'),
        icon: <DownloadIcon aria-hidden="true" />,
        open: async (xs: StoredSecret[]) => {
          setExporting(xs);
          return null;
        },
      },
      ...(all
        ? [
            {
              label: t('secrets.delete'),
              icon: <TrashIcon aria-hidden="true" />,
              destructive: true,
              open: async (xs: StoredSecret[]) =>
                (await ask({
                  title: t('secrets.deleteN', { n: xs.length }),
                  body: t('secrets.deleteLine', { names: xs.map((s) => s.key).join(', ') }),
                  confirm: t('secrets.delete'),
                  danger: true,
                }))
                  ? {
                      one: async (x: StoredSecret) => {
                        await deleteSecret(x.id);
                        readSoon();
                      },
                      working: t('secrets.deleting'),
                    }
                  : null,
            },
          ]
        : []),
    ];
    // the actions' words follow the language; what is picked decides which there are
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picked.map((s) => s.id).join(','), t('secrets.delete')]);

  const nothing = !!list.value && !shown.length && !shownFolders.length;
  const rest = list.value ? t('secrets.matrixFacts', { n: shown.length, e: shownEnvs.length }) : t('secrets.reading');
  // the held headings stay over the ones that scroll under them: Etro gives every heading cell a layer of its own
  // (`thead th`), so a held one names a higher layer with a selector that outweighs that one (`&&`: the class twice)
  const head = 'sticky left-0 [&&]:z-[11] bg-card';
  const lead = cn(
    'sticky left-0 z-[1] bg-card transition-colors duration-(--etro-dur-fast) ease-out',
    'group-hover/row:bg-accent group-data-[state=selected]/row:bg-selected',
  );
  return (
    <Section flush className="overflow-hidden">
      <div className="grid gap-3 border-b border-border px-4 py-3" data-filter-bar="">
        <FolderTrail folder={folder} />
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput
            size="sm"
            shortcut={null}
            className="w-full max-w-64"
            aria-label={t('secrets.findAName')}
            placeholder={t('secrets.findAName')}
            value={q}
            onValueChange={(v) => setQ(String(v))}
          />
          {q ? (
            <span className="text-ui text-muted-foreground tabular-nums" role="status">
              {t('secrets.countName', { n: shown.length + shownFolders.length })}
            </span>
          ) : null}
          {envs.length > 1 ? (
            <span role="group" aria-label={t('secrets.environments')} className="flex flex-wrap items-center gap-1.5" data-env-filter="">
              {envs.map((e) => (
                <Toggle
                  key={e.slug}
                  variant="outline"
                  size="sm"
                  pressed={chosen.includes(e.slug)}
                  onPressedChange={() => toggleEnv(e.slug)}
                  title={e.protected ? t('secrets.protectedLine') : undefined}
                  data-env={e.slug}
                >
                  <EnvName env={e} />
                </Toggle>
              ))}
            </span>
          ) : null}
        </div>
      </div>
      <Table caption={t('secrets.matrixLabel')} containerClassName="rounded-none border-0 bg-transparent" data-matrix="">
        <TableHeader>
          <TableRow>
            <TableHead className={head}>
              <Checkbox
                aria-label={t('secrets.chooseAll')}
                checked={sel.all}
                indeterminate={sel.some}
                disabled={!shown.length}
                onCheckedChange={(v) => sel.setAll(!!v)}
              />
            </TableHead>
            <TableHead className={cn(head, 'left-(--matrix-selection) min-w-56')}>{t('secrets.name')}</TableHead>
            {shownEnvs.map((e) => (
              <TableHead key={e.slug} className="min-w-44">
                <A
                  href={envHref(e.slug)}
                  data-morph-key={`env:${e.slug}`}
                  className="inline-flex rounded-sm outline-none hover:text-foreground focus-visible:focus-ring"
                >
                  <EnvName env={e} />
                </A>
              </TableHead>
            ))}
            <TableHead title={t('secrets.overridesLine')}>{t('secrets.serverOverrides')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody
          onClick={(e) => {
            const el = e.target as HTMLElement;
            if (e.button !== 0 || el.closest('a, button, input, label, [role="checkbox"]')) return;
            if (window.getSelection()?.toString()) return;
            const tr = el.closest<HTMLElement>('tr[data-row]');
            if (!tr) return;
            if (tr.dataset.folder) return openFolder(tr.dataset.folder);
            const id = tr.dataset.morphKey;
            if (!id) return;
            if (e.metaKey || e.ctrlKey) return void window.open(secretHref(id), '_blank', 'noopener');
            go(secretHref(id), { from: tr });
          }}
        >
          {shownFolders.map((f) => (
            <TableRow key={`folder:${f.path}`} data-row="" data-folder={f.path} className="group/row cursor-pointer">
              <TableCell className={lead} />
              <TableCell className={cn(lead, 'left-(--matrix-selection)')}>
                <span className="flex min-w-0 items-center gap-3">
                  <Tile icon={FolderIcon} />
                  <span className="grid min-w-0">
                    <button
                      type="button"
                      onClick={() => openFolder(f.path)}
                      aria-label={t('secrets.openFolder', { name: f.name })}
                      className="min-w-0 truncate rounded-sm text-left font-medium text-foreground outline-none hover:underline focus-visible:focus-ring"
                    >
                      {f.name}
                    </button>
                    <span className="truncate text-meta text-muted-foreground">{t('secrets.countSecret', { n: f.secrets })}</span>
                  </span>
                </span>
              </TableCell>
              {shownEnvs.map((e) => (
                <TableCell key={e.slug} />
              ))}
              <TableCell />
            </TableRow>
          ))}
          {shown.map((s) => (
            <TableRow
              key={s.id}
              data-row=""
              data-morph-key={s.id}
              data-state={sel.has(s.id) ? 'selected' : undefined}
              className="group/row cursor-pointer"
            >
              <TableCell className={lead}>
                <Checkbox
                  aria-label={t('secrets.chooseName', { name: s.name })}
                  checked={sel.has(s.id)}
                  onCheckedChange={(v) => sel.toggle(s.id, !!v)}
                />
              </TableCell>
              <TableCell className={cn(lead, 'left-(--matrix-selection) max-w-72')}>
                <span className="flex min-w-0 items-center gap-3">
                  <Tile icon={s.is_secret ? LockIcon : BracesIcon} tone={s.is_secret ? 'mark' : undefined} />
                  <span className="grid min-w-0">
                    <A
                      href={secretHref(s.id)}
                      className="min-w-0 truncate rounded-sm font-medium text-foreground outline-none hover:underline focus-visible:focus-ring max-sm:whitespace-normal max-sm:wrap-anywhere"
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                        e.preventDefault();
                        go(secretHref(s.id), { from: e.currentTarget.closest('tr') });
                      }}
                    >
                      {s.name}
                    </A>
                    <span
                      className="truncate text-meta text-muted-foreground"
                      title={s.description || undefined}
                      translate={s.description ? 'no' : undefined}
                    >
                      {s.description || (s.is_secret ? t('secrets.secret') : t('secrets.plain'))}
                    </span>
                  </span>
                </span>
              </TableCell>
              {shownEnvs.map((e) => (
                <TableCell key={e.slug} data-env={e.slug}>
                  <A
                    href={envHref(e.slug)}
                    className="block min-w-0 text-meta text-muted-foreground hover:underline focus-visible:focus-ring sm:hidden"
                  >
                    <EnvName env={e} />
                  </A>
                  <Cell s={s} e={e} moved={!!changed.get(s.id)?.has(e.slug)} waits={pendingAt.has(`${s.key}|${e.slug}`)} />
                </TableCell>
              ))}
              <TableCell data-no-overrides={!s.overrides.length || undefined}>
                <span className="text-meta text-muted-foreground sm:hidden">{t('secrets.serverOverrides')}</span>
                {s.overrides.length ? (
                  <span
                    className="inline-flex items-center gap-1 text-muted-foreground tabular-nums"
                    title={`${t('secrets.countOverride', { n: s.overrides.length })}: ${s.overrides.map((o) => o.target_name).join(', ')}`}
                    aria-label={t('secrets.countOverride', { n: s.overrides.length })}
                  >
                    <ServerIcon aria-hidden="true" className="size-3.5" />
                    {s.overrides.length}
                  </span>
                ) : (
                  <Dash label={t('secrets.noOverride')} />
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {!list.value && list.loading ? <p className="px-4 py-3 text-ui text-muted-foreground">{t('secrets.reading')}</p> : null}
      {nothing ? (
        <p className="flex flex-wrap items-center gap-2 px-4 py-3 text-ui text-muted-foreground" role="status">
          {t('secrets.noNameHas', { q })}
          {q ? (
            <Button variant="ghost" size="xs" onClick={() => setQ('')}>
              {t('secrets.clearSearch')}
            </Button>
          ) : null}
        </p>
      ) : null}
      <BulkBar
        sel={sel}
        items={picked}
        idOf={(s) => s.id}
        nameOf={(s) => s.key}
        actions={bulk}
        noun={[t('secrets.nameNoun'), t('secrets.namesNoun')]}
        rest={rest}
      />
      <Asking />
      <Move
        open={!!moving}
        items={moving ?? []}
        onClose={() => setMoving(null)}
        onDone={() => {
          setMoving(null);
          sel.clear();
          list.refetch();
        }}
      />
      <Export open={!!exporting} items={exporting ?? []} envs={envs} onClose={() => setExporting(null)} />
    </Section>
  );
}

/** the person may change a name in every environment it has a value in */
const mayChange = (s: StoredSecret) =>
  Object.keys(s.values).every((e) => holds(s.access[e], 'Manage')) && Object.values(s.access).some((a) => holds(a, 'Manage'));

/** one name in one environment: its own value (masked, with its eye), the base's, or none; changed since deploy; waiting */
function Cell({ s, e, moved, waits }: { s: StoredSecret; e: SecretEnv; moved: boolean; waits: boolean }) {
  const access = s.access[e.slug];
  const own = s.values[e.slug];
  const base = s.values[BASE];
  if (!access) return <Dash label={t('secrets.noAccessHere')} />;
  return (
    <span className="grid min-w-0 gap-1" data-state={own ? 'set' : base && e.slug !== BASE ? 'inherited' : 'missing'}>
      {own ? (
        <span className="flex min-w-0 items-center gap-1.5">
          <Value id={s.id} env={e.slug} name={s.name} is_secret={s.is_secret} plain={own.value} reveal={s.is_secret && access.reveal} />
          <span
            className="shrink-0 text-meta text-muted-foreground tabular-nums"
            title={t('secrets.versionBy', { v: own.version, by: own.updated_by, ago: ago(own.updated_at) })}
          >
            v{own.version}
          </span>
        </span>
      ) : base && e.slug !== BASE ? (
        <span className="inline-flex items-center gap-1 text-muted-foreground" title={t('secrets.inheritedLine', { env: e.name })}>
          <CornerDownRightIcon aria-hidden="true" className="size-3.5" />
          {t('secrets.fromBase')}
        </span>
      ) : (
        <span className="text-muted-foreground">{t('secrets.notSet')}</span>
      )}
      {moved ? (
        <span className="inline-flex items-center gap-1.5 text-meta text-warning-text" title={t('secrets.changedSinceDeployLine')}>
          <span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />
          {t('secrets.changedSinceDeploy')}
        </span>
      ) : null}
      {waits ? (
        <span className="inline-flex items-center gap-1 text-meta text-warning-text">
          <HourglassIcon aria-hidden="true" className="size-3.5" />
          {t('secrets.waiting')}
        </span>
      ) : null}
    </span>
  );
}

/** into a folder, or up the trail: a step of its own, so the browser's Back returns to the folder before */
const openFolder = (path: string) => setQuery({ path: path === '/' ? null : path }, false);

/** The folder you are in, each folder above it one press away. */
function FolderTrail({ folder }: { folder: string }) {
  const trail = folderTrail(folder);
  return (
    <Breadcrumb aria-label={t('secrets.folders')} data-folders="">
      <BreadcrumbList>
        {trail.map((f, i) => {
          const words =
            f === '/' ? (
              <>
                {f === folder ? <FolderOpenIcon aria-hidden="true" /> : <FolderIcon aria-hidden="true" />}
                {t('secrets.root')}
              </>
            ) : (
              folderName(f)
            );
          return (
            <Fragment key={f}>
              {i > 0 ? <BreadcrumbSeparator /> : null}
              <BreadcrumbItem>
                {f === folder ? (
                  <BreadcrumbPage>{words}</BreadcrumbPage>
                ) : (
                  <BreadcrumbLink render={<button type="button" onClick={() => openFolder(f)} />}>{words}</BreadcrumbLink>
                )}
              </BreadcrumbItem>
            </Fragment>
          );
        })}
      </BreadcrumbList>
    </Breadcrumb>
  );
}

/** the example's code (not language) */
const CODE = { a: 'POSTGRES_PASSWORD=', b: '${{ secrets.DB_PASSWORD }}', c: 'STRIPE_KEY=' }; // i18n-ignore: code

/** With nothing in a folder: what a secret is for and how to write one, with a real example. */
function Teach({ folder, canMake, onNew, onImport }: { folder: string; canMake: boolean; onNew: () => void; onImport: () => void }) {
  const at = folder === '/' ? '/shop/payments' : folder;
  return (
    <Section flush>
      {folder !== '/' ? (
        <div className="border-b border-border px-4 py-3">
          <FolderTrail folder={folder} />
        </div>
      ) : null}
      <EmptyState className="p-6 md:p-10" data-teach="">
        <EmptyStateHeader>
          <EmptyStateMedia>
            <Scene name="secrets" />
          </EmptyStateMedia>
          <EmptyStateTitle className="text-title">
            {folder === '/' ? t('secrets.noSecretsYet') : t('secrets.nothingInFolder', { folder })}
          </EmptyStateTitle>
          <EmptyStateDescription>{t('secrets.teachLine')}</EmptyStateDescription>
        </EmptyStateHeader>
        <pre
          ref={focusWhenScrollable}
          aria-label={t('secrets.example')}
          className="focus-visible:focus-ring-inset max-w-full overflow-x-auto rounded-lg border border-border bg-muted/50 px-4 py-3 text-left font-mono text-meta"
        >
          <span className="text-muted-foreground"># {t('secrets.teachComment')}</span>
          {'\n'}
          {CODE.a}
          <b className="text-mark">{CODE.b}</b>
          {'\n'}
          {CODE.c}
          <b className="text-mark">{secretRef(`${at}/STRIPE_KEY`)}</b>
        </pre>
        {canMake ? (
          <EmptyStateActions>
            <Button onClick={onNew} data-new-secret="">
              <PlusIcon aria-hidden="true" />
              {t('secrets.newSecret')}
            </Button>
            <Button variant="outline" onClick={onImport} data-import="">
              <UploadIcon aria-hidden="true" />
              {t('secrets.importEnvFile')}
            </Button>
          </EmptyStateActions>
        ) : null}
      </EmptyState>
    </Section>
  );
}

/** The environments, in their order: each opens its page (its Settings reorder it); who may, makes new ones. */
function Environments({ envs, mayMake, onNew }: { envs: SecretEnv[]; mayMake: boolean; onNew: () => void }) {
  return (
    <Section
      title={t('secrets.environments')}
      description={t('secrets.envFacts', { n: envs.length })}
      actions={
        mayMake ? (
          <Button variant="ghost" size="xs" onClick={onNew} data-new-env="">
            <PlusIcon aria-hidden="true" />
            {t('secrets.newEnvironment')}
          </Button>
        ) : undefined
      }
      flush
    >
      <ul className="grid gap-0.5 p-2" data-envs="">
        {envs.map((e) => (
          <Line
            key={e.slug}
            href={envHref(e.slug)}
            morphKey={`env:${e.slug}`}
            tile={<Tile icon={e.protected ? ShieldIcon : LayersIcon} tone={e.protected ? 'warn' : e.slug === BASE ? undefined : 'mark'} />}
            title={<EnvName env={e} />}
            sub={[
              e.slug === BASE ? t('secrets.baseLine') : t('secrets.countSecret', { n: e.secrets }),
              e.protected ? t('secrets.protected') : '',
              e.pending ? t('secrets.countWaiting', { n: e.pending }) : '',
            ]
              .filter(Boolean)
              .join(' · ')}
          />
        ))}
      </ul>
    </Section>
  );
}

/** A row of a section: its tile, its name and line, and its one action; a link when it opens something. */
function Line({
  tile,
  title,
  sub,
  end,
  href,
  morphKey,
}: {
  tile: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  end?: ReactNode;
  href?: string;
  morphKey?: string;
}) {
  const body = (
    <>
      {tile}
      <span className="grid min-w-0 flex-1">
        <span className="truncate text-ui font-medium text-foreground">{title}</span>
        {sub ? <span className="truncate text-meta text-muted-foreground">{sub}</span> : null}
      </span>
    </>
  );
  const row = 'flex min-w-0 items-center gap-3 rounded-md px-2 py-2';
  return (
    <li className="flex min-w-0 items-center gap-2">
      {href ? (
        <A href={href} data-morph-key={morphKey} className={cn(row, 'flex-1 outline-none hover:bg-accent focus-visible:focus-ring')}>
          {body}
        </A>
      ) : (
        <span className={cn(row, 'flex-1')}>{body}</span>
      )}
      {end ? <span className="shrink-0 pe-2">{end}</span> : null}
    </li>
  );
}
