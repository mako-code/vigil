/**
 * A secret environment's page (`/secrets/e/<slug>`). Its header (the environment's row or column grows into it): its
 * name, protected or not, the changes that wait, its facts; Take a snapshot for whoever may write in it, then More: a new
 * data key (admins), delete the environment (admins and a role that manages secret environments; the base environment
 * is never deleted).
 *
 *   Overview   how many secrets have a value here, what waits, its snapshots; the changes that wait (Approve and
 *              Reject for whoever may decide, Withdraw for whoever asked) and its latest changes; its details.
 *   Changes    what waits, then every change made, newest first: a change's names and digests open under it, Revert.
 *   Snapshots  named moments: label, when, who; Restore shows what going back would set and remove first.
 *   Access     admins: who may View, Use, Manage and Reveal here (env-access.tsx).
 *   Settings   its name, protected, its place in the order, who approves its changes (admins and a role that manages
 *              secret environments, as Core lets them; others read them).
 */
import { useState, type ReactNode } from 'react';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Field, FieldLabel } from '@/etro/ui/field';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BookmarkIcon,
  ChevronDownIcon,
  HistoryIcon,
  HourglassIcon,
  LayersIcon,
  RotateLockIcon,
  ShieldCheckIcon,
  TrashIcon,
  UndoIcon,
} from '@/etro/ui/icons';
import { Stat, StatLabel, StatValue } from '@/etro/ui/stat';
import { toast } from '@/etro/ui/toast';
import { cn } from '@/etro/lib/utils';
import { ReadOnly, useCanChange } from '../../lib/access';
import { unlockSecrets } from '../../lib/secrets';
import {
  BASE,
  createSnapshot,
  deleteEnvironment,
  envHref,
  deleteSnapshot,
  holds,
  listChanges,
  listEnvironments,
  listSnapshots,
  revertChange,
  rotateEnvironmentKey,
  secretsTouched,
  updateEnvironment,
  type Change,
  type SecretEnv,
  type Snapshot,
} from '../../lib/secret-api';
import { useRead } from '../../lib/reads';
import { go, setQuery, useTab } from '../../lib/router';
import { useValue } from '../../lib/signal';
import { useUser } from '../../lib/store';
import { ago, dateTime, tick } from '../../lib/format';
import { usePageCommands } from '../../shell/page-commands';
import { Protection } from '../../components/Approvals';
import { useAsk } from '../../components/AskFirst';
import { BoolRow, FormRow, FormSection, SaveBar, TextField, TextRow, useDraft } from '../../components/ConfigForm';
import { FaultNotice } from '../../components/FaultNotice';
import { MoreButton, type MenuItem } from '../../components/ResourceMenu';
import { SecretsUnlock } from '../../components/SecretsLock';
import { Columns, Facts, Page, ResourceHeader, Section, TabBody } from '../../components/page';
import { Why } from '../../components/why';
import { locale, t, tk } from '../../i18n';
import { act, ChangeLines, changeTitle, pendingToast } from './kit';
import { Restore } from './secret-dialogs';
import { ChangeState, Waiting } from './secret-waiting';
import { Access } from './env-access';

const said = (title: string, timeout = 1800) => toast.success(title, { timeout });

export function EnvironmentPage({ slug }: { slug: string }) {
  useValue(tick);
  const touched = useValue(secretsTouched);
  const user = useUser();
  const admin = !!(user?.admin || user?.super_admin);
  // renaming, protecting, ordering, deleting and its approval policy: Core lets a role that manages secret environments
  // do them too (secrets-api.ts requireEnvironmentManager, approvals.ts requirePolicyAdmin); its key and its grants stay
  // the admins'
  const manager = admin || !!user?.capabilities?.includes('secrets.environments.manage');
  const [deleting, setDeleting] = useState(false);
  const deps = deleting ? null : [slug, touched];
  const envData = useRead(() => listEnvironments(), deleting ? null : [touched]);
  const env = envData.value?.environments.find((e) => e.slug === slug);
  const changes = useRead(() => listChanges({ env: slug, limit: 100 }), deps, { fallback: [] as Change[] });
  const snaps = useRead(() => listSnapshots(slug), deps, { fallback: [] as Snapshot[] });
  const all = changes.value ?? [];
  const pending = all.filter((c) => c.status === 'pending');
  const done = all.filter((c) => c.status !== 'pending');
  const snapshots = snaps.value ?? [];
  const mayWrite = holds(env?.may, 'Manage');
  const tabs = admin
    ? (['overview', 'changes', 'snapshots', 'access', 'settings'] as const)
    : (['overview', 'changes', 'snapshots', 'settings'] as const);
  const tab = useTab<string>(tabs);
  const pick = (it: string) => setQuery({ tab: it === 'overview' ? null : it });
  const reload = () => {
    changes.refetch();
    envData.refetch();
    snaps.refetch();
  };
  const { ask, Asking } = useAsk();
  const [snapping, setSnapping] = useState(false);
  const [dropping, setDropping] = useState(false);

  const rotateKey = async (el?: HTMLElement) => {
    if (!env) return;
    const ok = await ask({
      title: t('secrets.rotateDataKeyTitle', { env: env.name }),
      body: t('secrets.rotateDataKeyLine', { n: env.secrets }),
      confirm: t('secrets.rotateDataKey'),
    });
    if (!ok || !(await unlockSecrets(el ? () => el : undefined))) return;
    const r = await act(() => rotateEnvironmentKey(slug));
    if (r) said(t('secrets.keyRotated', { n: r.resealed }), 2200);
    envData.refetch();
  };

  const more: MenuItem[] = env
    ? [
        ...(admin ? [{ label: t('secrets.rotateDataKeyEllipsis'), icon: RotateLockIcon, onSelect: () => void rotateKey() }] : []),
        ...(manager && slug !== BASE
          ? [
              { separator: true, label: '' },
              { label: t('secrets.deleteEnvEllipsis'), icon: TrashIcon, danger: true, onSelect: () => setDropping(true) },
            ]
          : []),
      ]
    : [];

  usePageCommands(
    !env
      ? []
      : [
          ...(mayWrite
            ? [
                {
                  id: 'snapshot',
                  label: t('secrets.takeSnapshot'),
                  icon: <BookmarkIcon aria-hidden="true" />,
                  run: () => setSnapping(true),
                },
              ]
            : []),
          ...(admin
            ? [
                {
                  id: 'rotate-key',
                  label: t('secrets.rotateDataKeyEllipsis'),
                  icon: <RotateLockIcon aria-hidden="true" />,
                  run: () => void rotateKey(),
                },
              ]
            : []),
          ...(manager && slug !== BASE
            ? [
                {
                  id: 'delete',
                  label: t('secrets.deleteEnvEllipsis'),
                  icon: <TrashIcon aria-hidden="true" />,
                  run: () => setDropping(true),
                },
              ]
            : []),
        ],
  );

  const Mark = env?.protected ? ShieldCheckIcon : LayersIcon;
  const name = env?.name ?? slug;
  const facts = env ? (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
      <span className="text-muted-foreground">{slug === BASE ? t('secrets.baseEyebrow') : t('secrets.envEyebrow')}</span>
      <span>{t('secrets.countSecret', { n: env.secrets })}</span>
      <span>{t('secrets.countSnapshot', { n: snapshots.length })}</span>
      {done[0] ? <span title={dateTime(done[0].ts)}>{t('secrets.lastChangeAgo', { ago: ago(done[0].ts), by: done[0].by })}</span> : null}
    </span>
  ) : undefined;
  const chips =
    env && (env.protected || pending.length) ? (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        {env.protected ? (
          <Badge variant="outline">
            <ShieldCheckIcon aria-hidden="true" />
            {t('secrets.protected')}
          </Badge>
        ) : null}
        {pending.length ? (
          <Badge variant="warning">
            <HourglassIcon aria-hidden="true" />
            {t('secrets.countWaiting', { n: pending.length })}
          </Badge>
        ) : null}
      </span>
    ) : undefined;
  const actions =
    env && (mayWrite || admin || (manager && slug !== BASE)) ? (
      <span role="group" aria-label={t('secrets.envActions')} className="inline-flex flex-wrap items-center gap-2">
        {mayWrite ? (
          <Button variant="outline" data-snapshot="" onClick={() => setSnapping(true)}>
            <BookmarkIcon aria-hidden="true" />
            {t('secrets.takeSnapshot')}
          </Button>
        ) : null}
        <MoreButton size="icon" items={more} label={t('secrets.moreActions')} />
      </span>
    ) : undefined;

  let body: ReactNode = null;
  if (!env)
    body = envData.fault ? (
      <FaultNotice of={envData} />
    ) : envData.value ? (
      // read, and not there (or not this person's to see)
      <p className="text-ui text-muted-foreground">{t('secrets.noEnvHere', { slug })}</p>
    ) : null;
  else if (tab === 'overview')
    body = (
      <div className="grid min-w-0 gap-5">
        <section aria-label={t('secrets.environment')} className="grid gap-3 sm:grid-cols-3">
          <Figure
            label={t('secrets.secrets')}
            value={env.secrets}
            line={slug === BASE ? t('secrets.baseLine') : t('secrets.fallsBackLine')}
          />
          <Figure
            label={t('secrets.waitingChanges')}
            value={pending.length}
            warn={pending.length > 0}
            line={env.protected ? t('secrets.protectedShort') : t('secrets.applyAtOnce')}
          />
          <Figure
            label={t('secrets.snapshots')}
            value={snapshots.length}
            line={snapshots[0] ? t('secrets.latestAgo', { ago: ago(snapshots[0].ts) }) : t('secrets.noSnapshotYet')}
          />
        </section>
        <Columns
          main={
            <>
              <Waiting changes={pending} onDone={reload} env={slug} />
              <Section
                title={t('secrets.latestChanges')}
                description={t('secrets.countChange', { n: done.length })}
                actions={
                  <Button variant="ghost" size="xs" onClick={() => pick('changes')}>
                    {t('secrets.allChanges')}
                  </Button>
                }
                flush
              >
                <FaultNotice of={changes} />
                <ChangeRows changes={done.slice(0, 5)} env={env} onDone={reload} />
              </Section>
            </>
          }
          side={
            <>
              <Section title={t('secrets.details')}>
                <Facts
                  rows={[
                    [t('secrets.slug'), <code className="font-mono text-meta">{env.slug}</code>],
                    [
                      t('secrets.protected'),
                      env.protected
                        ? t('secrets.protectedYes')
                        : slug === BASE
                          ? t('secrets.baseNeverProtected')
                          : t('secrets.protectedNo'),
                    ],
                    ...(env.data_key_id
                      ? ([[t('secrets.dataKey'), <code className="font-mono text-meta">{env.data_key_id}</code>]] as [
                          ReactNode,
                          ReactNode,
                        ][])
                      : []),
                    [t('secrets.made'), dateTime(env.created_at)],
                    [t('secrets.inTheOrder'), slug === BASE ? t('secrets.alwaysFirst') : String(env.position)],
                  ]}
                />
              </Section>
              <Section title={t('secrets.howItIsUsed')}>
                <p className="text-ui text-muted-foreground">{t('secrets.envUseLine', { env: env.name })}</p>
              </Section>
            </>
          }
        />
      </div>
    );
  else if (tab === 'changes')
    body = (
      <div className="grid min-w-0 gap-5">
        <Waiting
          changes={pending}
          onDone={reload}
          env={slug}
          empty={
            <p className="text-ui text-muted-foreground" data-nothing-waits="">
              {env.protected ? t('secrets.nothingWaitsProtected') : t('secrets.nothingWaits')}
            </p>
          }
        />
        <Section
          title={t('secrets.everyChange')}
          actions={<span className="text-meta text-muted-foreground tabular-nums">{t('secrets.countChange', { n: done.length })}</span>}
          flush
        >
          <FaultNotice of={changes} />
          {changes.loading && !done.length ? (
            <p className="px-5 py-4 text-ui text-muted-foreground">{t('secrets.reading')}</p>
          ) : (
            <ChangeRows changes={done} env={env} onDone={reload} />
          )}
        </Section>
      </div>
    );
  else if (tab === 'snapshots') body = <Snapshots env={env} snaps={snapshots} fault={snaps} may={mayWrite} onDone={reload} />;
  else if (tab === 'access' && admin) body = <Access env={env} />;
  else if (tab === 'settings') body = <Settings env={env} all={envData.value?.environments ?? []} manager={manager} onSaved={reload} />;

  return (
    <Page kind="resource">
      {/* the header is drawn at once and never replaced: a row or column flying into it needs it to stay */}
      <ResourceHeader
        morphKey={`env:${slug}`}
        title={
          <span className="inline-flex max-w-full min-w-0 items-center gap-2.5">
            <Mark aria-hidden="true" className="size-6 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate">{name}</span>
          </span>
        }
        titleText={name}
        chips={chips}
        facts={facts}
        actions={actions}
        tabs={
          env
            ? [
                { id: 'overview', label: t('secrets.overview') },
                { id: 'changes', label: t('secrets.changes'), count: pending.length || undefined },
                { id: 'snapshots', label: t('secrets.snapshots'), count: snapshots.length || undefined },
                ...(admin ? [{ id: 'access', label: t('secrets.access') }] : []),
                { id: 'settings', label: t('secrets.settings') },
              ]
            : undefined
        }
        tab={tab}
        onTabChange={pick}
      />
      <TabBody tab={tab}>{body}</TabBody>
      <SecretsUnlock />
      <TakeSnapshot
        open={snapping}
        env={env}
        onClose={() => setSnapping(false)}
        onDone={() => {
          setSnapping(false);
          reload();
        }}
      />
      <DeleteEnvironment open={dropping} env={env} busy={deleting} onBusy={setDeleting} onClose={() => setDropping(false)} />
      <Asking />
    </Page>
  );
}

/** one figure of the environment: its count, and a line on what it means */
function Figure(p: { label: string; value: number; line: string; warn?: boolean }) {
  return (
    <Stat className="h-full p-4">
      <StatLabel>{p.label}</StatLabel>
      <StatValue value={p.value} locale={locale()} className={cn('text-2xl', p.warn && 'text-warning-text')} />
      <p className="text-meta text-muted-foreground">{p.line}</p>
    </Stat>
  );
}

/* ---------------------------------------------------------------- changes */

/** i18n-dynamic: secrets.source. */
const sourceWord = (source: string) => tk(`secrets.source.${source}`, undefined, source);

function ChangeRows(p: { changes: Change[]; env: SecretEnv; onDone: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const { ask, Asking } = useAsk();
  const may = holds(p.env.may, 'Manage');
  const revert = async (c: Change) => {
    const ok = await ask({
      title: t('secrets.revertTitle'),
      body: p.env.protected ? t('secrets.revertProtectedLine', { n: c.items.length }) : t('secrets.revertLine', { n: c.items.length }),
      confirm: t('secrets.revert'),
    });
    if (!ok) return;
    const r = await act(() => revertChange(c.id));
    if (!r) return;
    if (r.status === 'pending') pendingToast(p.env.name);
    else said(t('secrets.reverted'));
    p.onDone();
  };
  if (!p.changes.length) return <p className="px-5 py-4 text-ui text-muted-foreground">{t('secrets.noChangesYet')}</p>;
  return (
    <>
      <ul role="list" aria-label={t('secrets.changes')} className="grid divide-y divide-border" data-changes="">
        {p.changes.map((c) => {
          const shown = open === c.id;
          return (
            <li key={c.id} data-key={c.id} data-status={c.status} className="grid min-w-0 gap-2 px-5 py-2.5">
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
                <button
                  type="button"
                  aria-expanded={shown}
                  onClick={() => setOpen(shown ? null : c.id)}
                  className="inline-flex min-w-0 items-center gap-1.5 rounded-sm text-ui font-medium text-foreground outline-none hover:underline focus-visible:focus-ring"
                >
                  <ChevronDownIcon
                    size={16}
                    aria-hidden="true"
                    className={cn('shrink-0 text-muted-foreground transition-transform duration-(--etro-dur-fast)', shown && 'rotate-180')}
                  />
                  <span className="min-w-0 truncate" translate="no">
                    {changeTitle(c)}
                  </span>
                </button>
                <ChangeState status={c.status} />
                <span className="min-w-48 flex-1 text-meta text-muted-foreground" title={dateTime(c.ts)}>
                  {t('secrets.byAgoSource', { by: c.by, ago: ago(c.ts), source: sourceWord(c.source) })}
                </span>
                {c.status === 'applied' && c.items.length && may ? (
                  // data-card-actions: the quiet button's padding hangs outside the row's text edges, as a card head's
                  // does: its word ends at the row's edge beside the line, and starts at it when it wraps under
                  <span data-card-actions="" className="flex">
                    <Button variant="ghost" size="xs" data-revert={c.id} onClick={() => void revert(c)}>
                      <UndoIcon aria-hidden="true" />
                      {t('secrets.revert')}
                    </Button>
                  </span>
                ) : null}
              </div>
              {shown ? (
                <div className="ps-6">
                  <ChangeLines items={c.items} />
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      <Asking />
    </>
  );
}

/* ---------------------------------------------------------------- snapshots */

function Snapshots(p: {
  env: SecretEnv;
  snaps: Snapshot[];
  fault: Parameters<typeof FaultNotice>[0]['of'];
  may: boolean;
  onDone: () => void;
}) {
  const [restoring, setRestoring] = useState<{ snapshot: string; label: string } | null>(null);
  const { ask, Asking } = useAsk();
  const drop = async (s: Snapshot) => {
    const ok = await ask({
      title: t('secrets.removeLabel', { label: s.label }),
      body: t('secrets.removeLabelLine'),
      confirm: t('secrets.remove'),
    });
    if (ok && (await act(() => deleteSnapshot(s.id), t('secrets.labelRemoved')))) p.onDone();
  };
  return (
    <>
      <Section
        title={t('secrets.snapshots')}
        description={t('secrets.countSnapshot', { n: p.snaps.length })}
        // taking one is the header's action, on every tab: not said again here
        flush
      >
        <FaultNotice of={p.fault} />
        {!p.snaps.length ? (
          <p className="px-5 py-4 text-ui text-muted-foreground">{t('secrets.snapshotsLine')}</p>
        ) : (
          <ul role="list" aria-label={t('secrets.snapshots')} className="grid divide-y divide-border" data-snapshots="">
            {p.snaps.map((s) => (
              <li key={s.id} data-key={s.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-5 py-2.5">
                <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                  <BookmarkIcon size={16} aria-hidden="true" />
                </span>
                <span className="grid min-w-0 flex-1">
                  <span className="truncate text-ui font-medium" translate="no">
                    {s.label}
                  </span>
                  <span className="text-meta text-muted-foreground">{t('secrets.snapFacts', { when: dateTime(s.ts), by: s.made_by })}</span>
                </span>
                {p.may ? (
                  <span className="flex items-center gap-1">
                    <Button
                      variant="outline"
                      size="sm"
                      data-restore={s.id}
                      onClick={() => setRestoring({ snapshot: s.id, label: s.label })}
                    >
                      <HistoryIcon aria-hidden="true" />
                      {t('secrets.restoreEllipsis')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={t('secrets.removeLabel', { label: s.label })}
                      title={t('secrets.removeLabel', { label: s.label })}
                      data-drop-snapshot={s.id}
                      onClick={() => void drop(s)}
                    >
                      <TrashIcon aria-hidden="true" />
                    </Button>
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Restore
        open={!!restoring}
        env={p.env}
        at={restoring}
        onClose={() => setRestoring(null)}
        onDone={() => {
          setRestoring(null);
          p.onDone();
        }}
      />
      <Asking />
    </>
  );
}

function TakeSnapshot(p: { open: boolean; env: SecretEnv | undefined; onClose: () => void; onDone: () => void }) {
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const [was, setWas] = useState(p.open);
  if (p.open !== was) {
    setWas(p.open);
    if (p.open) setLabel('');
  }
  const take = async () => {
    const l = label.trim();
    if (!p.env || !l || busy) return;
    setBusy(true);
    const r = await act(() => createSnapshot(p.env!.slug, l), t('secrets.snapshotTaken', { label: l }));
    setBusy(false);
    if (r) p.onDone();
  };
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('secrets.snapshotOf', { env: p.env?.name ?? '' })}</DialogTitle>
          <DialogDescription>{t('secrets.snapshotLine')}</DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel>{t('secrets.label')}</FieldLabel>
          <TextField value={label} onInput={setLabel} placeholder={t('secrets.labelExample')} onEnter={() => void take()} autoFocus />
        </Field>
        <DialogFooter>
          <Button variant="ghost" onClick={p.onClose}>
            {t('secrets.cancel')}
          </Button>
          <Why why={label.trim() ? undefined : t('secrets.labelFirst')}>
            <Button working={busy} data-take-snapshot="" onClick={() => void take()}>
              {t('secrets.takeSnapshot')}
            </Button>
          </Why>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Deleting an environment takes its values with it: its slug is typed to confirm. */
function DeleteEnvironment(p: {
  open: boolean;
  env: SecretEnv | undefined;
  busy: boolean;
  onBusy: (busy: boolean) => void;
  onClose: () => void;
}) {
  const [typed, setTyped] = useState('');
  const [was, setWas] = useState(p.open);
  if (p.open !== was) {
    setWas(p.open);
    if (p.open) setTyped('');
  }
  const matches = !!p.env && typed === p.env.slug;
  const drop = async () => {
    const e = p.env;
    if (!e || !matches || p.busy) return;
    p.onBusy(true);
    const r = await act(() => deleteEnvironment(e.slug));
    if (!r) {
      p.onBusy(false);
      return;
    }
    said(t('secrets.envDeleted', { name: e.name, n: r.versions }), 2600);
    if (location.pathname === envHref(e.slug)) go('/secrets');
  };
  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('secrets.deleteEnvTitle', { name: p.env?.name ?? '' })}</DialogTitle>
          <DialogDescription className="text-destructive-text">{t('secrets.deleteEnvLine', { n: p.env?.secrets ?? 0 })}</DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel>{t('secrets.typeSlug', { slug: p.env?.slug ?? '' })}</FieldLabel>
          <TextField value={typed} onInput={setTyped} mono autoComplete="off" onEnter={() => void drop()} />
        </Field>
        <DialogFooter>
          <Button variant="ghost" onClick={p.onClose}>
            {t('secrets.cancel')}
          </Button>
          <Why why={matches ? undefined : t('secrets.typeSlug', { slug: p.env?.slug ?? '' })}>
            <Button variant="destructive" working={p.busy} data-delete-env="" onClick={() => void drop()}>
              {t('secrets.deleteForGood')}
            </Button>
          </Why>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- settings */

function Settings(p: { env: SecretEnv; all: SecretEnv[]; manager: boolean; onSaved: () => void }) {
  const { env } = p;
  const d = useDraft<{ name: string; protected: boolean }>({ name: env.name, protected: env.protected });
  const save = async () => {
    await updateEnvironment(env.slug, d.changes);
    p.onSaved();
  };
  return (
    <ReadOnly when={!p.manager}>
      {/* the room between the form's save bar and the protection (gap-10) is well over the bar's own margin above it: the bar
          belongs to the form, and the protection below is a card of its own, which saves itself */}
      <div className="grid min-w-0 gap-10" data-env-settings="">
        {/* the form and its save bar together */}
        <div className="grid min-w-0">
          <FormSection title={t('secrets.environment')}>
            <TextRow d={d} k="name" label={t('secrets.name')} line={t('secrets.slugStays', { slug: env.slug })} />
            {env.slug !== BASE ? (
              <>
                <BoolRow
                  d={d}
                  k="protected"
                  label={t('secrets.protected')}
                  line={env.protected ? `${t('secrets.protectedLine')} ${t('secrets.unprotectWaitsLine')}` : t('secrets.protectedLine')}
                />
                <Order env={env} all={p.all} onMoved={p.onSaved} />
              </>
            ) : null}
          </FormSection>
          <SaveBar dirty={d.dirty} count={Object.keys(d.changes).length} onSave={save} onReset={d.reset} conflict={d.conflictBar} />
        </div>
        {/* who approves its changes while it is protected (the base environment is never protected) */}
        {env.slug !== BASE ? <Protection type="SecretEnvironment" id={env.id} name={env.name} /> : null}
      </div>
    </ReadOnly>
  );
}

/** the environment's place among the others (the base environment is always first): Earlier and Later move it */
function Order(p: { env: SecretEnv; all: SecretEnv[]; onMoved: () => void }) {
  const canChange = useCanChange();
  const [busy, setBusy] = useState(false);
  const others = p.all.filter((e) => e.slug !== BASE);
  const at = others.findIndex((e) => e.slug === p.env.slug);
  const step = async (by: -1 | 1) => {
    const j = at + by;
    if (busy || at < 0 || j < 0 || j >= others.length) return;
    const list = [...others];
    [list[at], list[j]] = [list[j]!, list[at]!];
    setBusy(true);
    for (const [k, x] of list.entries()) if (x.position !== k + 1) await act(() => updateEnvironment(x.slug, { position: k + 1 }));
    setBusy(false);
    p.onMoved();
  };
  return (
    <FormRow label={t('secrets.inTheOrder')} description={t('secrets.orderLine', { n: at + 2, m: p.all.length })}>
      {canChange ? (
        <span role="group" aria-label={t('secrets.inTheOrder')} className="inline-flex items-center gap-1.5">
          <Why why={at <= 0 ? t('secrets.alreadyFirst') : undefined}>
            <Button variant="outline" size="sm" working={busy} data-order="earlier" onClick={() => void step(-1)}>
              <ArrowUpIcon aria-hidden="true" />
              {t('secrets.earlier')}
            </Button>
          </Why>
          <Why why={at >= others.length - 1 ? t('secrets.alreadyLast') : undefined}>
            <Button variant="outline" size="sm" working={busy} data-order="later" onClick={() => void step(1)}>
              <ArrowDownIcon aria-hidden="true" />
              {t('secrets.later')}
            </Button>
          </Why>
        </span>
      ) : (
        <span className="py-1.5 text-ui tabular-nums">{at + 2}</span>
      )}
    </FormRow>
  );
}
