/**
 * Secrets › Syncs (admins): folders of the secret manager pushed to GitHub Actions
 * secrets through the GitHub App. The syncs as a table in a card; a sync opens under its row (`?item=`): what the app
 * still needs on GitHub, where from and where to, the last push, and every name with where it stands (what waits, what
 * drifted on GitHub), with Push, Ask GitHub, Change and Remove. Nothing is pushed by itself: Push pushes what waits, and
 * only what the open sync showed (its plan). New sync is the page header's (SecretsPage), its dialog this file's.
 */
import { useEffect, useId, useRef, useState } from 'react';
import type { SecretSync, SecretSyncItem } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Label } from '@/etro/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Switch } from '@/etro/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { toast } from '@/etro/ui/toast';
import { AlertCircleIcon, AlertIcon, PencilIcon, PlusIcon, RefreshIcon, SyncIcon, TrashIcon, UploadIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { ApiError, read, write } from '../../lib/api';
import { ago, num } from '../../lib/format';
import { useRead } from '../../lib/reads';
import { A } from '../../lib/router';
import { envHref, type SecretEnv } from '../../lib/secret-api';
import { useAsk } from '../../components/AskFirst';
import { FaultNotice } from '../../components/FaultNotice';
import { Notice } from '../../components/Notice';
import { Facts, Section } from '../../components/page';
import { Mono } from '../../components/app-parts';
import { TextField } from '../../components/ConfigForm';
import { Why } from '../../components/why';
import { useWork } from '../../components/use-work';
import { act, Chip, NameCell, Tile, useChoice } from '../settings/kit';
import { fmt, t, tk } from '../../i18n';

const destWords = (s: Pick<SecretSync, 'dest'>) =>
  s.dest.environment ? t('secsync.destEnv', { repository: s.dest.repository, environment: s.dest.environment }) : s.dest.repository;

/** a name's state: amber wants the person (missing, drifted), red GitHub refuses it, quiet nothing to do here */
const TONE: Record<SecretSyncItem['state'], 'info' | 'warn' | 'fail' | 'quiet' | undefined> = {
  new: 'info',
  changed: 'info',
  missing: 'warn',
  drifted: 'warn',
  in_sync: undefined,
  removed: 'quiet',
  unmanaged: 'quiet',
  unusable: 'fail',
  clash: 'fail',
  covered: 'quiet',
};
const split = (s: string) =>
  s
    .split(/[,\n]/)
    .map((x) => x.trim())
    .filter(Boolean);

export function Syncs({ envs, adding, onAdding }: { envs: SecretEnv[]; adding: boolean; onAdding: (on: boolean) => void }) {
  const list = useRead(() => read('ListSecretSyncs'), [], { fallback: [] });
  const all = list.value ?? [];
  const choice = useChoice();
  const [editing, setEditing] = useState<SecretSync | null>(null);
  const { ask, Asking } = useAsk();
  const envName = (slug: string) => envs.find((e) => e.slug === slug)?.name ?? slug;

  const remove = async (s: SecretSync) => {
    if (
      !(await ask({
        title: t('settings.removeName', { name: s.name }),
        body: t('secsync.removeLine'),
        confirm: t('secsync.removeSync'),
        danger: true,
      }))
    )
      return;
    choice.choose(null);
    const r = await act(() => write('DeleteSecretSync', { sync: s.id }), t('secsync.removed', { name: s.name }));
    // the last sync is gone: Vigil cannot give the app's permission back, only the person can, on GitHub
    if (r?.last && r.permissions_url) {
      const url = r.permissions_url;
      toast.warning(t('secsync.permissionStays'), {
        description: t('secsync.permissionStaysLine'),
        timeout: 20_000,
        action: { label: t('secsync.openAppPermissions'), onClick: () => void window.open(url, '_blank', 'noopener,noreferrer') },
      });
    }
    list.refetch();
  };

  const cols = [t('secsync.colSync'), t('secsync.colTo'), t('secsync.colWaiting'), t('secsync.colLastPush')];
  return (
    <>
      <Section title={t('secsync.syncs')} description={list.value && all.length ? t('secsync.count', { n: all.length }) : undefined} flush>
        {list.fault && !all.length ? (
          <div className="p-3">
            <FaultNotice of={list} />
          </div>
        ) : !all.length ? (
          <div className="grid gap-1 px-5 py-4 text-ui" data-syncs-empty="">
            {list.loading ? (
              <span className="text-muted-foreground">{t('secsync.reading')}</span>
            ) : (
              <>
                <span className="font-medium">{t('secsync.emptyTitle')}</span>
                <span className="text-muted-foreground">{t('secsync.emptyLine')}</span>
              </>
            )}
          </div>
        ) : (
          <Table caption={t('secsync.syncs')} containerClassName="rounded-none border-0 bg-transparent" data-syncs="">
            <TableHeader>
              <TableRow>
                {cols.map((c, i) => (
                  <TableHead key={i} className={cn(i >= 2 && 'max-sm:hidden', i === 2 && 'text-right')}>
                    {c}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody
              onClick={(e) => {
                const el = e.target as Element;
                if (el.closest('a, button, input, [data-under]')) return;
                const k = el.closest('[data-key]')?.getAttribute('data-key');
                if (k) choice.toggle(k);
              }}
            >
              {all.map((s) => {
                const open = choice.open === s.id;
                return (
                  <SyncRow
                    key={s.id}
                    s={s}
                    open={open}
                    onOpen={() => choice.toggle(s.id)}
                    envName={envName}
                    onChanged={list.refetch}
                    onEdit={() => setEditing(s)}
                    onRemove={() => void remove(s)}
                  />
                );
              })}
            </TableBody>
          </Table>
        )}
      </Section>
      <SyncDialog
        sync={editing}
        open={adding || !!editing}
        envs={envs}
        onClose={() => {
          onAdding(false);
          setEditing(null);
        }}
        onSaved={(id) => {
          onAdding(false);
          setEditing(null);
          list.refetch();
          choice.choose(id);
        }}
      />
      <Asking />
    </>
  );
}

function SyncRow({
  s,
  open,
  onOpen,
  envName,
  onChanged,
  onEdit,
  onRemove,
}: {
  s: SecretSync;
  open: boolean;
  onOpen: () => void;
  envName: (slug: string) => string;
  onChanged: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  return (
    <>
      <TableRow data-key={s.id} data-state={open ? 'selected' : undefined} className="cursor-pointer">
        <TableCell className="h-12 w-[45%] max-w-0 min-w-48">
          <NameCell
            lead={<Tile icon={SyncIcon} tone={s.drift || s.last_error ? 'warn' : s.enabled ? 'mark' : undefined} />}
            name={s.name}
            open={open}
            onOpen={onOpen}
            beside={
              s.drift ? (
                <Chip tone="warn">{t('secsync.driftN', { n: s.drift })}</Chip>
              ) : !s.enabled ? (
                <Chip tone="quiet">{t('secsync.off')}</Chip>
              ) : null
            }
            sub={`${s.source.environment}:${s.source.path}`}
            mono
          />
        </TableCell>
        <TableCell className="text-muted-foreground">{destWords(s)}</TableCell>
        <TableCell className="text-right text-muted-foreground tabular-nums max-sm:hidden">{num(s.pending)}</TableCell>
        <TableCell className="text-muted-foreground max-sm:hidden">{s.last_push_at ? ago(s.last_push_at) : t('settings.notYet')}</TableCell>
      </TableRow>
      {open ? (
        <TableRow data-under="" className="hover:bg-transparent">
          <TableCell colSpan={4} className="bg-muted/40 px-4 py-4">
            <Opened s={s} envName={envName} onChanged={onChanged} onEdit={onEdit} onRemove={onRemove} />
          </TableCell>
        </TableRow>
      ) : null}
    </>
  );
}

/** One sync, open under its row: what the app lacks, its facts, every name with where it stands, its actions. */
function Opened({
  s,
  envName,
  onChanged,
  onEdit,
  onRemove,
}: {
  s: SecretSync;
  envName: (slug: string) => string;
  onChanged: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const d = useRead(() => read('GetSecretSync', { sync: s.id }), [s.id]);
  const [error, setError] = useState('');
  const push = useWork();
  const check = useWork();
  const send = async (call: 'ApplySecretSync' | 'CheckSecretSync') => {
    setError('');
    const w = call === 'ApplySecretSync' ? push : check;
    const r = await w.run(() =>
      // a push carries the plan this sync shows: when what waits changed since, nothing is pushed
      write(call, { sync: s.id, ...(call === 'ApplySecretSync' && d.value?.plan ? { plan: d.value.plan } : {}) }),
    );
    if (r.ok) {
      d.mutate(r.value);
      onChanged();
      return;
    }
    setError(r.error instanceof ApiError ? r.error.message : String(r.error));
    // what it says is read again, so the next push is of what is shown then
    if (call === 'ApplySecretSync') d.refetch();
  };
  const items = d.value?.items ?? [];
  const waiting = d.value?.pending ?? s.pending;
  const access = d.value?.access;
  const failed = error || s.last_error || d.value?.check_error;
  return (
    <div role="region" aria-label={t('secsync.theSync', { name: s.name })} className="grid min-w-0 gap-4 sm:pl-11" data-sync-open="">
      {access && (!access.covered || access.missing.length) ? (
        <Notice icon={AlertIcon} tone="warn">
          {access.covered
            ? t('secsync.needsPermission', { permissions: access.missing.join(', '), repository: s.dest.repository })
            : t('secsync.notInstalled', { repository: s.dest.repository })}{' '}
          {access.covered && access.settings_url ? (
            <a href={access.settings_url} target="_blank" rel="noreferrer" className="text-mark underline underline-offset-4">
              {t('secsync.openAppPermissions')}
            </a>
          ) : (
            <A href="/settings/github" className="text-mark underline underline-offset-4">
              {t('secsync.openGithubApp')}
            </A>
          )}
        </Notice>
      ) : null}
      {failed ? (
        <Notice icon={AlertCircleIcon} tone="fail">
          {failed}
        </Notice>
      ) : null}
      {d.fault ? <FaultNotice of={d} /> : null}
      <Facts
        className="sm:grid-cols-[minmax(9rem,auto)_minmax(0,1fr)]"
        rows={[
          [
            t('secsync.from'),
            <>
              <A href={envHref(s.source.environment)}>{envName(s.source.environment)}</A> <Mono>{s.source.path}</Mono>
              {s.source.recursive ? ` · ${t('secsync.withSubfolders')}` : ''}
              {s.source_protected ? ` · ${t('secsync.protectedEnv')}` : ''}
            </>,
          ],
          [
            t('secsync.to'),
            <>
              {destWords(s)} <span className="text-muted-foreground">{t('secsync.whoReads')}</span>
            </>,
          ],
          [
            t('secsync.lastPush'),
            s.last_push_at ? (
              <>
                {ago(s.last_push_at)}
                {s.last_push_by ? ` · ${s.last_push_by}` : ''}
                {s.last_run ? (
                  <>
                    {' · '}
                    <A href={`/activity/${s.last_run}`} className="text-mark underline underline-offset-4">
                      {t('secsync.itsRun')}
                    </A>
                  </>
                ) : null}
              </>
            ) : (
              t('settings.notYet')
            ),
          ],
          [t('secsync.githubAsked'), d.value?.checked_at ? ago(d.value.checked_at) : t('settings.notYet')],
          [t('secsync.prune'), s.prune ? t('secsync.pruneOn') : t('secsync.pruneOff')],
        ]}
      />
      <div role="table" aria-label={t('secsync.names')} className="grid min-w-0 gap-0.5" data-sync-items="">
        {items.length ? (
          items.map((i) => (
            <div
              key={`${i.name}|${i.source}`}
              role="row"
              data-state={i.state}
              className="grid min-w-0 grid-cols-1 items-baseline gap-x-3 gap-y-0.5 py-1 text-ui sm:grid-cols-[minmax(10rem,14rem)_auto_minmax(0,1fr)]"
            >
              <span role="cell" className="min-w-0 truncate">
                <Mono>{i.name}</Mono>
              </span>
              <span role="cell">
                <Chip tone={TONE[i.state]}>
                  {/* i18n-dynamic: secsync.state. */}
                  {tk(`secsync.state.${i.state}`)}
                </Chip>
              </span>
              <span role="cell" className="min-w-0 text-muted-foreground">
                {/* i18n-dynamic: secsync.why. */}
                {tk(`secsync.why.${i.state}`, {
                  source: i.source,
                  when: i.pushed_at ? ago(i.pushed_at) : '',
                  others: fmt().list(i.clashes_with ?? []),
                })}
                {i.replaces ? ` ${t('secsync.replaces')}` : null}
              </span>
            </div>
          ))
        ) : (
          <p className="text-ui text-muted-foreground">{d.loading ? t('secsync.reading') : t('secsync.noNames')}</p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Why why={!s.enabled ? t('secsync.isOff') : !waiting ? t('secsync.apply', { n: 0 }) : undefined}>
          <Button size="sm" working={push.working} seal={push.seal} onClick={() => void send('ApplySecretSync')} data-sync-apply="">
            <UploadIcon aria-hidden="true" />
            {push.status === 'working'
              ? t('secsync.pushing')
              : push.status === 'done'
                ? t('secsync.pushed')
                : push.status === 'failed'
                  ? t('secsync.notPushed')
                  : t('secsync.apply', { n: waiting })}
          </Button>
        </Why>
        <Button
          variant="outline"
          size="sm"
          working={check.working}
          seal={check.seal}
          onClick={() => void send('CheckSecretSync')}
          data-sync-check=""
        >
          <RefreshIcon aria-hidden="true" />
          {check.status === 'working'
            ? t('secsync.checking')
            : check.status === 'done'
              ? t('secsync.checked')
              : check.status === 'failed'
                ? t('secsync.notChecked')
                : t('secsync.check')}
        </Button>
        <Button variant="ghost" size="sm" onClick={onEdit} data-sync-edit="">
          <PencilIcon aria-hidden="true" />
          {t('secsync.change')}
        </Button>
        <Button variant="ghost" size="sm" onClick={onRemove} data-sync-remove="">
          <TrashIcon aria-hidden="true" />
          {t('settings.remove')}
        </Button>
      </div>
    </div>
  );
}

/* ---------------------------------------------------------------- new and change */

interface Form {
  name: string;
  environment: string;
  path: string;
  recursive: boolean;
  repository: string;
  gh_environment: string;
  prefix: string;
  rename: string;
  exclude: string;
  prune: boolean;
  enabled: boolean;
  description: string;
}
const formOf = (s: SecretSync | null, envs: SecretEnv[]): Form =>
  s
    ? {
        name: s.name,
        environment: s.source.environment,
        path: s.source.path,
        recursive: s.source.recursive,
        repository: s.dest.repository,
        gh_environment: s.dest.environment,
        prefix: s.prefix,
        rename: Object.entries(s.rename)
          .map(([k, v]) => `${k}=${v}`)
          .join(', '),
        exclude: s.exclude.join(', '),
        prune: s.prune,
        enabled: s.enabled,
        description: s.description,
      }
    : {
        name: '',
        environment: envs[0]?.slug ?? '',
        path: '/',
        recursive: false,
        repository: '',
        gh_environment: '',
        prefix: '',
        rename: '',
        exclude: '',
        prune: false,
        enabled: true,
        description: '',
      };

function SyncDialog({
  sync,
  open,
  envs,
  onClose,
  onSaved,
}: {
  sync: SecretSync | null;
  open: boolean;
  envs: SecretEnv[];
  onClose: () => void;
  onSaved: (id: string) => void;
}) {
  const ids = useId();
  const [f, setF] = useState<Form>(() => formOf(sync, envs));
  const [error, setError] = useState('');
  const save = useWork();
  // a fresh form each time it opens
  const was = useRef(false);
  useEffect(() => {
    if (open && !was.current) {
      setF(formOf(sync, envs));
      setError('');
    }
    was.current = open;
    // envs only fill a new sync's first choice
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sync]);
  const set = <K extends keyof Form>(k: K, v: Form[K]) => {
    setF((x) => ({ ...x, [k]: v }));
    setError('');
  };
  const why = !f.name.trim()
    ? t('parts.aNameIsNeeded')
    : !f.environment.trim()
      ? t('secsync.pickEnvironment')
      : !/^[\w.-]+\/[\w.-]+$/.test(f.repository.trim())
        ? t('secsync.repositoryRule')
        : undefined;
  // a sync's environment that is gone stays its choice, by its slug
  const choices =
    envs.some((e) => e.slug === f.environment) || !f.environment ? envs : [...envs, { slug: f.environment, name: f.environment }];
  const submit = async () => {
    if (why || save.working) return;
    const config = {
      description: f.description,
      enabled: f.enabled,
      source: { environment: f.environment.trim(), path: f.path.trim() || '/', recursive: f.recursive },
      dest: { repository: f.repository.trim(), environment: f.gh_environment.trim() },
      prefix: f.prefix.trim(),
      rename: Object.fromEntries(
        split(f.rename)
          .map((x) => x.split('=').map((y) => y.trim()))
          .filter((x) => x.length === 2 && x[0] && x[1]),
      ),
      exclude: split(f.exclude),
      prune: f.prune,
    };
    const r = await save.run(() =>
      sync
        ? write('UpdateSecretSync', { sync: sync.id, name: f.name.trim(), config })
        : write('CreateSecretSync', { name: f.name.trim(), config }),
    );
    if (r.ok) onSaved(r.value.id);
    else setError(r.error instanceof ApiError ? r.error.message : String(r.error));
  };
  const text = (
    k: 'name' | 'path' | 'repository' | 'gh_environment' | 'prefix' | 'rename' | 'exclude',
    label: string,
    o: { placeholder?: string; hint?: string } = {},
  ) => (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={`${ids}-${k}`}>{label}</Label>
      <TextField
        id={`${ids}-${k}`}
        value={f[k]}
        onInput={(v) => set(k, v)}
        onEnter={() => void submit()}
        mono
        placeholder={o.placeholder}
      />
      {o.hint ? <span className="text-meta text-muted-foreground">{o.hint}</span> : null}
    </div>
  );
  const toggle = (k: 'recursive' | 'prune' | 'enabled', label: string, hint?: string) => (
    <div className="flex items-start gap-3">
      <Switch id={`${ids}-${k}`} checked={f[k]} onCheckedChange={(v) => set(k, v)} className="mt-0.5" />
      <div className="grid gap-0.5">
        <Label htmlFor={`${ids}-${k}`}>{label}</Label>
        {hint ? <span className="text-meta text-muted-foreground">{hint}</span> : null}
      </div>
    </div>
  );
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-xl" data-sync-dialog="">
        <DialogHeader>
          <DialogTitle>{sync ? t('secsync.changeName', { name: sync.name }) : t('secsync.newSync')}</DialogTitle>
          <DialogDescription>{t('secsync.dialogLine')}</DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-4">
          {text('name', t('secsync.syncName'), { placeholder: 'shop-production' })}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor={`${ids}-environment`}>{t('secsync.environment')}</Label>
              <Select<string>
                items={choices.map((e) => ({ value: e.slug, label: e.name }))}
                value={f.environment || null}
                onValueChange={(v) => v !== null && set('environment', v)}
              >
                <SelectTrigger id={`${ids}-environment`} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {choices.map((e) => (
                    <SelectItem key={e.slug} value={e.slug}>
                      {e.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {text('path', t('secsync.folder'))}
          </div>
          {toggle('recursive', t('secsync.recursive'))}
          <div className="grid gap-3 sm:grid-cols-2">
            {text('repository', t('secsync.repository'), { placeholder: 'acme/shop' })}
            {text('gh_environment', t('secsync.githubEnvironment'), { placeholder: t('secsync.repoSecrets') })}
          </div>
          <p className="text-meta text-muted-foreground">{t('secsync.permissionLine')}</p>
          {text('prefix', t('secsync.prefix'), { placeholder: 'PROD_' })}
          {text('rename', t('secsync.rename'), { hint: t('secsync.renameLine') })}
          {text('exclude', t('secsync.exclude'))}
          {toggle('prune', t('secsync.pruneSwitch'), t('secsync.pruneLine'))}
          {toggle('enabled', t('secsync.enabled'))}
          {error ? (
            <p role="alert" className="text-ui text-destructive-text">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t('settings.cancel')}
          </Button>
          <Why why={why}>
            <Button working={save.working} seal={save.seal} onClick={() => void submit()} data-sync-save="">
              {sync ? null : <PlusIcon aria-hidden="true" />}
              {save.status === 'working'
                ? t('work.saving')
                : save.status === 'done'
                  ? t('settings.saved')
                  : save.status === 'failed'
                    ? t('settings.notSaved')
                    : sync
                      ? t('secsync.saveSync')
                      : t('secsync.addSync')}
            </Button>
          </Why>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
