/**
 * A secret's page (`/secrets/s/<id>`). Its header (the row it was opened from grows into it: drawn at once from that
 * row, never replaced when GetSecret answers): the name, plain or secret, where it lives, the changes that wait, the
 * apps deployed with an older value, its rotation; its facts; Share (a one-view link) and Rotate now (the one filled
 * button: a new value from its generator where its rotation says; it asks first, and waits where an environment is
 * protected), then More (copy the reference, move, delete; delete asks first).
 *
 *   Overview   the changes that wait for it; its value in each environment (masked, with the eye for who may reveal
 *              it), Change and Remove where the person may write; its own values on servers and swarms, with Add; the
 *              apps deployed with it (marked when its value changed since); its details and references.
 *   History    its versions in one environment: compare two (by digest), roll one back (secret-history.tsx).
 *   Runs       every change, read and share of it this person may see.
 *   Settings   what it is for, secret or plain, how a value is generated, when it rotates.
 */
import { useRef, useState, type ReactNode } from 'react';
import { SECRET_GENERATORS, type SecretGeneratorKind, secretRef } from '@vigil/shared';
import { Badge } from '@/etro/ui/badge';
import { Button } from '@/etro/ui/button';
import {
  BracesIcon,
  CopyIcon,
  CornerDownRightIcon,
  HourglassIcon,
  LockIcon,
  MinusIcon,
  MoveToIcon,
  PencilIcon,
  PlusIcon,
  RefreshIcon,
  ShareIcon,
  TrashIcon,
} from '@/etro/ui/icons';
import { MultiSelect, MultiSelectContent, MultiSelectItem, MultiSelectList } from '@/etro/ui/multi-select';
import { SelectionInput } from '@/components/SelectionInput';
import { Textarea } from '@/etro/ui/textarea';
import { toast } from '@/etro/ui/toast';
import { cn } from '@/etro/lib/utils';
import { read } from '../../lib/api';
import { ReadOnly, useCanChange } from '../../lib/access';
import { useMediaQuery } from '../../lib/media';
import {
  BASE,
  deleteSecret,
  envHref,
  getPolicy,
  getSecret,
  holds,
  known,
  listEnvironments,
  rotateNow,
  secretsTouched,
  setValue,
  updateSettings,
  type Rotation,
  type SecretEnv,
  type SecretFull,
  type StoredSecret,
} from '../../lib/secret-api';
import { useRead } from '../../lib/reads';
import { A, go, setQuery, useTab } from '../../lib/router';
import { useValue } from '../../lib/signal';
import type { UpdateItem } from '../../lib/store';
import { ago, dateTime, list, tick } from '../../lib/format';
import { hrefOf } from '../../lib/paths';
import { TYPE_ICON } from '../../lib/icons';
import { usePageCommands } from '../../shell/page-commands';
import { useAsk } from '../../components/AskFirst';
import { RunsView } from '../../components/AutomateKit';
import { FaultNotice } from '../../components/FaultNotice';
import { FormRow, FormSection, NumberRow, SaveBar, SelectRow, TextRow, useDraft } from '../../components/ConfigForm';
import { MoreButton, type MenuItem } from '../../components/ResourceMenu';
import { SecretsUnlock } from '../../components/SecretsLock';
import { Columns, Facts, Page, ResourceHeader, Section, TabBody } from '../../components/page';
import { act, Dash, EnvName, genWords, Move, pendingToast, Reference, Value } from './kit';
import { AddOverride, SetValue, Share, type NamedTarget } from './secret-dialogs';
import { History } from './secret-history';
import { Waiting } from './secret-waiting';
import { t, tk } from '../../i18n';

const TABS = ['overview', 'history', 'runs', 'settings'] as const;

/** what Change opens: one value in one environment, or a server's or swarm's own */
type Editing = { env: SecretEnv; target?: NamedTarget };

/** how a secret is written in an app: `${{ secrets.NAME }}` at the root, `${{ secrets['/a/NAME'] }}` in a folder */
const refOf = (s: Pick<StoredSecret, 'path' | 'name' | 'key'>) => secretRef(s.path === '/' ? s.name : s.key);

export function SecretPage({ id }: { id: string }) {
  useValue(tick);
  const touched = useValue(secretsTouched);
  // deleted here: it is not read again while the page leaves
  const [gone, setGone] = useState(false);
  const full = useRead(() => getSecret(id), gone ? null : [id, touched]);
  const envData = useRead(() => listEnvironments(), [touched]);
  const policy = useRead(() => getPolicy(), [touched]);
  // what was shown stays while the page leaves (deleted here, or elsewhere while it was open)
  const last = useRef<SecretFull | undefined>(undefined);
  if (full.value) last.current = full.value;
  const record = full.value ?? last.current;
  /** what the header shows at once: the row it was opened from, then the record */
  const s: StoredSecret | undefined = record ?? known.get(id);
  const envs = envData.value?.environments ?? [];
  const tab = useTab(TABS);
  const pick = (it: string) => setQuery({ tab: it === 'overview' ? null : it });
  const { ask, Asking } = useAsk();
  const [open, setOpen] = useState<{ share?: boolean; move?: boolean }>({});
  // on a phone the quieter action folds into More, with its words: the header keeps Rotate now and More
  const narrow = useMediaQuery('(max-width: 39.99rem)');

  const writeIn = (env: string) => holds(s?.access[env], 'Manage');
  /** move, delete, settings: Manage wherever it has a value, and somewhere at all */
  const mayChange = !!s && Object.keys(s.values).every(writeIn) && Object.values(s.access).some((a) => holds(a, 'Manage'));
  const rotateEnvs = !s ? [] : s.rotation.envs?.length ? s.rotation.envs : Object.keys(s.values);
  const mayRotate = rotateEnvs.length > 0 && rotateEnvs.every(writeIn);
  const mayShare =
    policy.value?.sharing.enabled &&
    !!s &&
    Object.keys(s.values).some((e) => (s.is_secret ? s.access[e]?.reveal : holds(s.access[e], 'View')));
  const held = envs.filter((e) => s?.values[e.slug]).length;
  const readable = envs.filter((e) => s?.access[e.slug]).length;
  const changedUses = (record?.used_by ?? []).filter((u) => u.changed);
  const pending = record?.pending ?? [];
  const latest = Object.values(s?.values ?? {}).reduce<StoredSecret['values'][string] | undefined>(
    (a, b) => (!a || b.updated_at > a.updated_at ? b : a),
    undefined,
  );
  const envName = (slug: string) => envs.find((e) => e.slug === slug)?.name ?? slug;
  const reload = () => full.refetch();

  // the runs: Core records every change, read and share of a secret as a run that names it
  const runs = useRead(() => read('ListActivity', { mentions: s!.key, limit: 100 }), tab === 'runs' && s ? [s.key, touched] : null, {
    fallback: [] as UpdateItem[],
  });

  const rotate = async () => {
    if (!s) return;
    const ok = await ask({
      title: t('secrets.rotateName', { name: s.name }),
      body: t('secrets.rotateLine', { envs: list(rotateEnvs.map(envName)), what: genWords(s.generator) }),
      confirm: t('secrets.rotateNow'),
    });
    if (!ok) return;
    const r = await act(() => rotateNow(id));
    if (!r) return;
    const waits = r.environments.filter((e) => e.status === 'pending');
    for (const w of waits) pendingToast(envName(w.env));
    if (r.environments.length > waits.length)
      toast.success(t('secrets.rotatedIn', { n: r.environments.length - waits.length }), { timeout: 1800 });
    reload();
  };
  const drop = async () => {
    if (!s) return;
    const ok = await ask({
      title: t('secrets.deleteName', { name: s.name }),
      body: record?.used_by.length
        ? t('secrets.deleteUsedLine', { names: list(record.used_by.map((u) => u.name)) })
        : t('secrets.deleteOneLine'),
      confirm: t('secrets.delete'),
      danger: true,
    });
    if (!ok) return;
    setGone(true);
    if (await act(() => deleteSecret(id), t('secrets.deletedName', { name: s.name })))
      go('/secrets' + (s.path !== '/' ? `?path=${encodeURIComponent(s.path)}` : ''));
    else setGone(false);
  };
  const copyRef = () => {
    if (!s) return;
    void navigator.clipboard?.writeText(refOf(s)).then(
      () => toast.success(t('secrets.copied'), { timeout: 1400 }),
      () => {},
    );
  };

  const more: MenuItem[] = s
    ? [
        ...(narrow && mayShare ? [{ label: t('secrets.share'), icon: ShareIcon, onSelect: () => setOpen({ share: true }) }] : []),
        { label: t('secrets.copyRef', { ref: refOf(s) }), icon: CopyIcon, onSelect: copyRef },
        ...(mayChange
          ? [
              { label: t('secrets.moveEllipsis'), icon: MoveToIcon, onSelect: () => setOpen({ move: true }) },
              { separator: true, label: '' },
              { label: t('secrets.deleteEllipsis'), icon: TrashIcon, danger: true, onSelect: () => void drop() },
            ]
          : []),
      ]
    : [];

  usePageCommands(
    !s
      ? []
      : [
          ...(mayRotate
            ? [{ id: 'rotate', label: t('secrets.rotateNow'), icon: <RefreshIcon aria-hidden="true" />, run: () => void rotate() }]
            : []),
          ...(mayShare
            ? [{ id: 'share', label: t('secrets.share'), icon: <ShareIcon aria-hidden="true" />, run: () => setOpen({ share: true }) }]
            : []),
          { id: 'copy-ref', label: t('secrets.copyRef', { ref: refOf(s) }), icon: <CopyIcon aria-hidden="true" />, run: copyRef },
          ...(mayChange
            ? [
                {
                  id: 'move',
                  label: t('secrets.moveEllipsis'),
                  icon: <MoveToIcon aria-hidden="true" />,
                  run: () => setOpen({ move: true }),
                },
                { id: 'delete', label: t('secrets.deleteEllipsis'), icon: <TrashIcon aria-hidden="true" />, run: () => void drop() },
              ]
            : []),
        ],
  );

  const Mark = s?.is_secret === false ? BracesIcon : LockIcon;
  const title = s?.name ?? '';
  const facts = s ? (
    <span className="flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-1">
      <span className="text-muted-foreground">
        {s.is_secret ? t('secrets.secretIn', { folder: s.path }) : t('secrets.plainIn', { folder: s.path })}
      </span>
      <span>{t('secrets.inNofM', { n: held, m: readable })}</span>
      <span>{t('secrets.usedByN', { n: record?.used_by.length ?? s.uses })}</span>
      {latest ? (
        <span title={dateTime(latest.updated_at)}>{t('secrets.changedAgoBy', { ago: ago(latest.updated_at), by: latest.updated_by })}</span>
      ) : null}
    </span>
  ) : undefined;
  // no chips, no span: an empty one would still take the header's gap before the facts
  const chips =
    s && (pending.length || changedUses.length || s.rotation?.schedule) ? (
      <span className="inline-flex flex-wrap items-center gap-1.5">
        {pending.length ? (
          <Badge variant="warning">
            <HourglassIcon aria-hidden="true" />
            {t('secrets.countWaiting', { n: pending.length })}
          </Badge>
        ) : null}
        {changedUses.length ? (
          <Badge variant="warning" title={list(changedUses.map((u) => u.name))}>
            {t('secrets.changedSinceDeploy')}
          </Badge>
        ) : null}
        {s.rotation?.schedule ? (
          <Badge variant="outline">
            <RefreshIcon aria-hidden="true" />
            {t('secrets.rotatesSchedule', { schedule: s.rotation.schedule })}
          </Badge>
        ) : null}
      </span>
    ) : undefined;
  const actions = s ? (
    <span role="group" aria-label={t('secrets.secretActions')} className="inline-flex flex-wrap items-center gap-2">
      {mayShare && !narrow ? (
        <Button variant="outline" data-share-secret="" onClick={() => setOpen({ share: true })}>
          <ShareIcon aria-hidden="true" />
          {t('secrets.share')}
        </Button>
      ) : null}
      {mayRotate ? (
        <Button data-rotate="" onClick={() => void rotate()}>
          <RefreshIcon aria-hidden="true" />
          {t('secrets.rotateNow')}
        </Button>
      ) : null}
      <MoreButton size="icon" items={more} label={t('secrets.moreActions')} />
    </span>
  ) : undefined;

  let body: ReactNode = null;
  if (!s) body = full.fault ? <FaultNotice of={full} /> : null;
  else if (tab === 'overview') body = <Overview s={s} full={record} envs={envs} onChanged={reload} />;
  else if (tab === 'history') body = <History s={s} envs={envs} onChanged={reload} />;
  else if (tab === 'runs')
    body = (
      <div className="grid gap-5">
        <FaultNotice of={runs} />
        <RunsView
          runs={[...(runs.value ?? [])].sort((a, b) => b.start_ts - a.start_ts)}
          label={t('secrets.runsOf', { name: s.name })}
          empty={t('secrets.noRunsYet')}
        />
      </div>
    );
  else if (tab === 'settings') body = <Settings s={s} envs={envs} may={mayChange} onSaved={reload} />;

  return (
    <Page kind="resource">
      {/* the header is drawn at once from the list's row and never replaced: a row flying into it needs it to stay */}
      <ResourceHeader
        morphKey={id}
        title={
          <span className="inline-flex max-w-full min-w-0 items-center gap-2.5">
            <Mark aria-hidden="true" className="size-6 shrink-0 text-muted-foreground" />
            <span className="min-w-0 truncate font-mono" translate="no">
              {title}
            </span>
          </span>
        }
        titleText={title || t('secrets.secret')}
        chips={chips}
        facts={facts}
        actions={actions}
        tabs={
          s
            ? [
                { id: 'overview', label: t('secrets.overview') },
                { id: 'history', label: t('secrets.history') },
                { id: 'runs', label: t('secrets.runs') },
                { id: 'settings', label: t('secrets.settings') },
              ]
            : undefined
        }
        tab={tab}
        onTabChange={pick}
      />
      {s && full.fault ? (
        <div className="grid gap-2 px-5 pt-4">
          <FaultNotice of={full} />
        </div>
      ) : null}
      <TabBody tab={tab}>{body}</TabBody>
      <SecretsUnlock />
      {open.share && s ? <Share saved={{ secret: s, envs }} onClose={() => setOpen({})} /> : null}
      <Move
        open={!!open.move}
        items={s ? [s] : []}
        onClose={() => setOpen({})}
        onDone={() => {
          setOpen({});
          reload();
        }}
      />
      <Asking />
    </Page>
  );
}

/* ---------------------------------------------------------------- overview */

function Overview(p: { s: StoredSecret; full: SecretFull | undefined; envs: SecretEnv[]; onChanged: () => void }) {
  const { s } = p;
  const { ask, Asking } = useAsk();
  const [edit, setEdit] = useState<Editing | null>(null);
  const [add, setAdd] = useState(false);
  const changed = (env: string) => (p.full?.used_by ?? []).some((u) => u.changed && u.env === env);
  const waitsIn = (env: string) => (p.full?.pending ?? []).some((c) => c.env === env);
  const base = p.envs.find((e) => e.slug === BASE);
  const mayBase = holds(s.access[BASE], 'Manage');

  const remove = async (env: SecretEnv, target?: NamedTarget) => {
    const ok = await ask({
      title: target
        ? t('secrets.removeOnTarget', { name: s.name, target: target.name })
        : t('secrets.removeIn', { name: s.name, env: env.name }),
      body: env.slug === BASE && !target ? t('secrets.removeBaseLine') : t('secrets.removeLine'),
      confirm: t('secrets.remove'),
      danger: true,
    });
    if (!ok) return;
    const r = await act(() =>
      setValue({
        env: env.slug,
        path: s.path,
        name: s.name,
        remove: true,
        ...(target ? { target: { type: target.type, id: target.id } } : {}),
      }),
    );
    if (r?.status === 'pending') pendingToast(env.name);
    p.onChanged();
  };

  // the masked value is short (its dots and the eye): the line of facts beside it gets the room, so it fits on one line
  // in a wide card and, when it wraps, never leaves one word alone
  const rowClass =
    'grid min-w-0 grid-cols-[minmax(6rem,10rem)_minmax(0,1fr)] items-center gap-x-3 gap-y-1 px-5 py-2.5 min-[900px]:grid-cols-[minmax(6rem,10rem)_minmax(7rem,0.7fr)_minmax(0,1.5fr)_auto]';
  const metaClass = 'col-span-2 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-meta text-muted-foreground min-[900px]:col-span-1';
  const actClass = 'col-span-2 flex flex-wrap items-center gap-1 min-[900px]:col-span-1 min-[900px]:justify-end';

  const values = (
    <Section
      title={t('secrets.values')}
      description={t('secrets.nOfMEnvs', {
        n: p.envs.filter((e) => s.values[e.slug]).length,
        m: p.envs.filter((e) => s.access[e.slug]).length,
      })}
      flush
    >
      <ul role="list" aria-label={t('secrets.values')} className="grid divide-y divide-border" data-values="">
        {p.envs.map((e) => {
          const a = s.access[e.slug];
          const v = s.values[e.slug];
          return (
            <li key={e.slug} data-key={e.slug} className={rowClass}>
              <A
                href={envHref(e.slug)}
                data-morph-key={`env:${e.slug}`}
                className="block min-w-0 text-ui font-medium text-foreground hover:underline"
              >
                <EnvName env={e} />
              </A>
              <span className="flex min-w-0 items-center">
                {!a ? (
                  <Dash label={t('secrets.noAccessHere')} />
                ) : v ? (
                  <Value id={s.id} env={e.slug} name={s.name} is_secret={s.is_secret} plain={v.value} reveal={s.is_secret && a.reveal} />
                ) : e.slug !== BASE && s.values[BASE] ? (
                  <span className="inline-flex items-center gap-1 text-ui text-muted-foreground">
                    <CornerDownRightIcon size={14} aria-hidden="true" />
                    {t('secrets.fromBase')}
                  </span>
                ) : (
                  <span className="text-ui text-muted-foreground italic">{t('secrets.notSet')}</span>
                )}
              </span>
              <span className={metaClass}>
                {v ? (
                  <span title={dateTime(v.updated_at)} className="text-pretty">
                    {t('secrets.versionBy', { v: v.version, by: v.updated_by, ago: ago(v.updated_at) })}
                  </span>
                ) : null}
                {waitsIn(e.slug) ? (
                  <Badge variant="warning">
                    <HourglassIcon aria-hidden="true" />
                    {t('secrets.waiting')}
                  </Badge>
                ) : null}
                {changed(e.slug) ? (
                  <Badge variant="warning" title={t('secrets.changedSinceDeployLine')}>
                    {t('secrets.changedSinceDeploy')}
                  </Badge>
                ) : null}
              </span>
              {/* data-card-actions: a quiet button's padding hangs outside the row's text edges, as a card head's does */}
              <span className={actClass} data-card-actions="">
                {holds(a, 'Manage') ? (
                  <>
                    <Button variant="ghost" size="xs" data-change={e.slug} onClick={() => setEdit({ env: e })}>
                      <PencilIcon aria-hidden="true" />
                      {v ? t('secrets.change') : t('secrets.setValue')}
                    </Button>
                    {v ? (
                      <Button variant="ghost" size="xs" data-remove={e.slug} onClick={() => void remove(e)}>
                        <MinusIcon aria-hidden="true" />
                        {t('secrets.remove')}
                      </Button>
                    ) : null}
                  </>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
    </Section>
  );

  const overrides = s.access[BASE] ? (
    <Section
      title={t('secrets.onServersAndSwarms')}
      description={s.overrides.length ? t('secrets.countOverride', { n: s.overrides.length }) : t('secrets.overridesNone')}
      actions={
        mayBase && base ? (
          <Button variant="ghost" size="xs" data-add-override="" onClick={() => setAdd(true)}>
            <PlusIcon aria-hidden="true" />
            {t('secrets.addOverride')}
          </Button>
        ) : null
      }
      flush
    >
      {s.overrides.length ? (
        <ul role="list" aria-label={t('secrets.onServersAndSwarms')} className="grid divide-y divide-border" data-overrides="">
          {s.overrides.map((o) => {
            const Icon = TYPE_ICON[o.target.type];
            const target = { ...o.target, name: o.target_name };
            return (
              <li key={`${o.target.type}:${o.target.id}`} data-key={`${o.target.type}:${o.target.id}`} className={rowClass}>
                <A
                  href={hrefOf(o.target.type, o.target.id)}
                  data-morph-key={o.target.id}
                  className="inline-flex min-w-0 items-center gap-1.5 text-ui font-medium text-foreground hover:underline"
                >
                  <Icon size={16} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                  <span className="truncate">{o.target_name}</span>
                </A>
                <span className="flex min-w-0 items-center">
                  <Value
                    id={s.id}
                    env={BASE}
                    name={s.name}
                    is_secret={s.is_secret}
                    plain={o.value}
                    reveal={s.is_secret && !!s.access[BASE]?.reveal}
                    target={o.target}
                  />
                </span>
                <span className={metaClass} title={dateTime(o.updated_at)}>
                  {t('secrets.versionAgo', { v: o.version, ago: ago(o.updated_at) })}
                </span>
                <span className={actClass}>
                  {mayBase && base ? (
                    <>
                      <Button variant="ghost" size="xs" onClick={() => setEdit({ env: base, target })}>
                        <PencilIcon aria-hidden="true" />
                        {t('secrets.change')}
                      </Button>
                      <Button variant="ghost" size="xs" onClick={() => void remove(base, target)}>
                        <MinusIcon aria-hidden="true" />
                        {t('secrets.remove')}
                      </Button>
                    </>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </Section>
  ) : null;

  const uses = (
    <Section title={t('secrets.usedBy')} description={p.full ? t('secrets.countUse', { n: p.full.used_by.length }) : undefined}>
      {!p.full ? (
        <p className="text-ui text-muted-foreground">{t('secrets.reading')}</p>
      ) : !p.full.used_by.length ? (
        <p className="text-ui wrap-anywhere text-muted-foreground">{t('secrets.usedByNone', { ref: refOf(s) })}</p>
      ) : (
        <ul role="list" className="flex flex-wrap gap-1.5" data-uses="">
          {p.full.used_by.map((u) => {
            const Icon = TYPE_ICON[u.target.type];
            return (
              <li key={`${u.target.id}:${u.env}`}>
                <A
                  href={hrefOf(u.target.type, u.target.id)}
                  data-morph-key={u.target.id}
                  data-changed={u.changed ? '' : undefined}
                  title={u.changed ? t('secrets.changedSinceDeployLine') : t('secrets.deployedAgo', { ago: ago(u.deployed_at) })}
                  className={cn(
                    'inline-flex h-7 max-w-full items-center gap-1.5 rounded-md border px-2 text-ui outline-none hover:bg-accent focus-visible:focus-ring',
                    u.changed ? 'border-warning/60 bg-warning/10' : 'border-border',
                  )}
                >
                  <Icon size={14} aria-hidden="true" className="shrink-0 text-muted-foreground" />
                  <span className="truncate">{u.name}</span>
                  {u.changed ? <span className="sr-only">{t('secrets.changedSinceDeploy')}</span> : null}
                </A>
              </li>
            );
          })}
        </ul>
      )}
    </Section>
  );

  const details = (
    <Section title={t('secrets.details')}>
      <Facts
        rows={[
          [
            t('secrets.reference'),
            <span className="grid min-w-0 gap-1">
              {s.path === '/' ? <Reference text={secretRef(s.name)} /> : null}
              <Reference text={secretRef(s.key)} />
            </span>,
          ],
          [t('secrets.folder'), <code className="font-mono text-meta">{s.path}</code>],
          [t('secrets.kind'), s.is_secret ? t('secrets.secretKindLine') : t('secrets.plainKindLine')],
          [t('secrets.whatItIsFor'), s.description || <span className="text-muted-foreground">{t('secrets.noDescription')}</span>],
          [t('secrets.generator'), genWords(s.generator)],
          [
            t('secrets.rotation'),
            s.rotation?.schedule
              ? p.full?.next_rotation
                ? t('secrets.rotationNext', { schedule: s.rotation.schedule, next: dateTime(p.full.next_rotation) })
                : s.rotation.schedule
              : t('secrets.rotationNever'),
          ],
          [t('secrets.made'), dateTime(s.created_at)],
        ]}
      />
    </Section>
  );

  return (
    <>
      <Columns
        main={
          <>
            <Waiting changes={p.full?.pending ?? []} onDone={p.onChanged} />
            {values}
            {overrides}
          </>
        }
        side={
          <>
            {uses}
            {details}
          </>
        }
      />
      <SetValue
        open={!!edit}
        secret={s}
        env={edit?.env}
        target={edit?.target}
        onClose={() => setEdit(null)}
        onDone={() => {
          setEdit(null);
          p.onChanged();
        }}
      />
      <AddOverride
        open={add}
        secret={s}
        onClose={() => setAdd(false)}
        onDone={() => {
          setAdd(false);
          p.onChanged();
        }}
      />
      <Asking />
    </>
  );
}

/* ---------------------------------------------------------------- settings */

/** i18n-dynamic: secrets.genKind. */

/** the settings as the form edits them, one field per row */
interface SettingsDraft extends Record<string, unknown> {
  description: string;
  kind: 'secret' | 'plain';
  gen_kind: SecretGeneratorKind;
  gen_length: number;
  schedule: string;
  rotate_envs: string[];
  then: Rotation['then'];
}

function Settings(p: { s: StoredSecret; envs: SecretEnv[]; may: boolean; onSaved: () => void }) {
  const { s } = p;
  const saved: SettingsDraft = {
    description: s.description,
    kind: s.is_secret ? 'secret' : 'plain',
    gen_kind: s.generator?.kind ?? 'password',
    gen_length: s.generator?.length ?? 32,
    schedule: s.rotation?.schedule ?? '',
    rotate_envs: s.rotation?.envs ?? [],
    then: s.rotation?.then ?? 'notice',
  };
  const d = useDraft<SettingsDraft>(saved);
  const x = d.draft;
  const words = x.gen_kind === 'words';
  const save = async () => {
    const c = d.changes;
    await updateSettings(s.id, {
      ...('description' in c ? { description: x.description } : {}),
      ...('kind' in c ? { is_secret: x.kind === 'secret' } : {}),
      ...('gen_kind' in c || 'gen_length' in c ? { generator: { kind: x.gen_kind, length: x.gen_length } } : {}),
      ...('schedule' in c || 'rotate_envs' in c || 'then' in c
        ? { rotation: { schedule: x.schedule, envs: x.rotate_envs, then: x.then } }
        : {}),
    });
    p.onSaved();
  };
  return (
    <ReadOnly when={!p.may}>
      <div className="grid min-w-0 gap-5" data-secret-settings="">
        <FormSection title={t('secrets.aboutIt')}>
          <AboutRow value={x.description} onChange={(v) => d.set('description', v)} />
          <SelectRow
            d={d}
            k="kind"
            label={t('secrets.kind')}
            line={
              <>
                {x.kind === 'secret' ? t('secrets.secretLine') : t('secrets.plainLine')}
                {s.is_secret && x.kind === 'plain' ? (
                  <span className="mt-1 block text-warning-text">{t('secrets.makePlainWarn')}</span>
                ) : null}
              </>
            }
            options={[
              { value: 'secret', label: t('secrets.secret') },
              { value: 'plain', label: t('secrets.plain') },
            ]}
          />
        </FormSection>
        <FormSection title={t('secrets.generator')}>
          <SelectRow
            d={d}
            k="gen_kind"
            label={t('secrets.generatorKind')}
            line={t('secrets.generatorLine')}
            options={SECRET_GENERATORS.map((k) => ({ value: k, label: tk(`secrets.genKind.${k}`) }))}
          />
          {x.gen_kind !== 'uuid' ? (
            <NumberRow
              key={words ? 'words' : 'chars'}
              d={d}
              k="gen_length"
              label={words ? t('secrets.lengthWords') : t('secrets.lengthChars')}
              min={words ? 3 : 8}
              max={words ? 24 : 256}
            />
          ) : null}
        </FormSection>
        <FormSection title={t('secrets.rotation')}>
          <TextRow
            d={d}
            k="schedule"
            label={t('secrets.schedule')}
            line={t('secrets.scheduleLine')}
            placeholder={t('secrets.schedulePlaceholder')}
            mono
          />
          <RotateIn
            value={x.rotate_envs}
            onChange={(v) => d.set('rotate_envs', v)}
            options={p.envs.filter((e) => holds(s.access[e.slug], 'Manage')).map((e) => ({ value: e.slug, label: e.name }))}
            all={p.envs}
          />
          <SelectRow
            d={d}
            k="then"
            label={t('secrets.thenWhat')}
            line={x.then === 'redeploy' ? t('secrets.thenRedeployLine') : t('secrets.thenNoticeLine')}
            options={[
              { value: 'notice', label: t('secrets.tellMe') },
              { value: 'redeploy', label: t('secrets.redeploy') },
            ]}
          />
        </FormSection>
        <SaveBar dirty={d.dirty} count={Object.keys(d.changes).length} onSave={save} onReset={d.reset} conflict={d.conflictBar} />
      </div>
    </ReadOnly>
  );
}

/** what it is for, in the person's own words (prose: not a code field) */
function AboutRow(p: { value: string; onChange: (v: string) => void }) {
  const canChange = useCanChange();
  return (
    <FormRow label={t('secrets.whatItIsFor')}>
      {canChange ? (
        <Textarea
          value={p.value}
          onValueChange={(v) => p.onChange(String(v))}
          placeholder={t('secrets.descriptionExample')}
          aria-label={t('secrets.whatItIsFor')}
          minRows={2}
          maxRows={6}
        />
      ) : (
        <span className="py-1.5 text-ui break-words whitespace-pre-wrap">{p.value || t('secrets.noDescription')}</span>
      )}
    </FormRow>
  );
}

type Option = { value: string; label: string };

/** the environments a rotation renews (none chosen: every environment it has a value in) */
function RotateIn(p: { value: string[]; onChange: (v: string[]) => void; options: Option[]; all: SecretEnv[] }) {
  const canChange = useCanChange();
  const chosen = p.options.filter((o) => p.value.includes(o.value));
  const names = p.value.map((slug) => p.all.find((e) => e.slug === slug)?.name ?? slug);
  return (
    <FormRow label={t('secrets.rotateIn')} description={t('secrets.rotateInLine')}>
      {canChange ? (
        <div className="w-full">
          <MultiSelect<Option>
            items={p.options}
            value={chosen}
            onValueChange={(v) => p.onChange(v.map((o) => o.value))}
            itemToStringLabel={(o: Option) => o.label}
            isItemEqualToValue={(a: Option, b: Option) => a.value === b.value}
          >
            <SelectionInput label={t('secrets.rotateIn')} placeholder={t('secrets.everyEnvWithAValue')} />
            <MultiSelectContent>
              <MultiSelectList>
                {(o: Option) => (
                  <MultiSelectItem key={o.value} value={o}>
                    {o.label}
                  </MultiSelectItem>
                )}
              </MultiSelectList>
            </MultiSelectContent>
          </MultiSelect>
        </div>
      ) : (
        <span className="py-1.5 text-ui">{names.length ? list(names) : t('secrets.everyEnvWithAValue')}</span>
      )}
    </FormRow>
  );
}
