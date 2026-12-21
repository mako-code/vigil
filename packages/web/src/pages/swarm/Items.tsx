/**
 * A swarm's configs and secrets (SwarmPage's "Configs and secrets" tab): two
 * lists, configs then secrets, each saying what the swarm keeps there and a row per item (what uses it, its labels,
 * when it changed) with Inspect, Rotate and Remove (unavailable while a service uses it, saying which; asks first). Both
 * share their steps: one New dialog (a name, the contents or the value, labels, templating) and one Rotate dialog (the
 * new data, then its four steps drawn as they land). A secret's value is never read back: only typed, here.
 */
import { useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { Label } from '@/etro/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { StatusMark, type MarkStatus } from '@/etro/ui/status-mark';
import { TagInput } from '@/etro/ui/tag-input';
import { Textarea } from '@/etro/ui/textarea';
import { FileTextIcon, KeyRoundIcon, PlusIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { execute, read, ApiError, type ReadResult } from '../../lib/api';
import { store, type UpdateItem } from '../../lib/store';
import { useRead } from '../../lib/reads';
import { useValue } from '../../lib/signal';
import { useLacksExecute } from '../../lib/access';
import { ago, dateTime, tick } from '../../lib/format';
import { Section } from '../../components/page';
import { FaultNotice } from '../../components/FaultNotice';
import { CodeEditor } from '../../components/CodeEditor';
import { TextField } from '../../components/ConfigForm';
import { Why } from '../../components/why';
import { useAsk } from '../../components/AskFirst';
import { waitForRun } from '../../components/run';
import { toast } from '@/etro/ui/toast';
import { SWARM_READ, runOn, type OnInspect } from './parts';
import { t } from '../../i18n';

type Kind = 'config' | 'secret';
const LIST = { config: 'ListSwarmConfigs', secret: 'ListSwarmSecrets' } as const;

type Item = ReadResult<(typeof LIST)[Kind]>[number];
type Rotation = { kind: Kind; item: Item };

export function Items(p: { swarm: { id: string }; tick: string; onInspect: OnInspect }) {
  const [creating, setCreating] = useState<Kind | null>(null);
  const [rotating, setRotating] = useState<Rotation | null>(null);
  // each list reads again when something is made, rotated or removed (the tick follows every run on the swarm too)
  const [again, setAgain] = useState(0);
  const lacks = useLacksExecute();
  const id = p.swarm.id;
  return (
    <div className="grid min-w-0 gap-5">
      {(['config', 'secret'] as const).map((kind) => (
        <ItemList
          key={kind}
          kind={kind}
          swarm={id}
          tick={`${p.tick}:${again}`}
          onInspect={p.onInspect}
          mayCreate={!lacks(kind === 'config' ? 'CreateSwarmConfig' : 'CreateSwarmSecret', { swarm: id, name: '', data: '' })}
          mayRotate={!lacks(kind === 'config' ? 'RotateSwarmConfig' : 'RotateSwarmSecret', { swarm: id, data: '' })}
          mayRemove={!lacks(kind === 'config' ? 'RemoveSwarmConfigs' : 'RemoveSwarmSecrets', { swarm: id })}
          onCreate={() => setCreating(kind)}
          onRotate={(item) => setRotating({ kind, item })}
          onRemoved={() => setAgain((n) => n + 1)}
        />
      ))}
      <CreateItem kind={creating} swarm={id} onClose={() => setCreating(null)} onDone={() => setAgain((n) => n + 1)} />
      <RotateItem target={rotating} swarm={id} onClose={() => setRotating(null)} onDone={() => setAgain((n) => n + 1)} />
    </div>
  );
}

function ItemList(p: {
  kind: Kind;
  swarm: string;
  tick: string;
  onInspect: OnInspect;
  mayCreate: boolean;
  mayRotate: boolean;
  mayRemove: boolean;
  onCreate: () => void;
  onRotate: (item: Item) => void;
  onRemoved: () => void;
}) {
  useValue(tick);
  const r = useRead(() => read(LIST[p.kind], { swarm: p.swarm }), [p.swarm, p.kind, p.tick], SWARM_READ);
  const items = r.value;
  const { ask, Asking } = useAsk();
  const inUse = (items ?? []).filter((c) => c.in_use_by?.length).length;
  const I = p.kind === 'config' ? FileTextIcon : KeyRoundIcon;
  const remove = async (c: Item) => {
    const ok = await ask({
      title: t('swarm.removeTheKindName', { kind: p.kind, name: c.name }),
      body: p.kind === 'secret' ? t('swarm.itGoesForGoodNobody') : t('swarm.itGoesForGood'),
      confirm: t('swarm.removeKind', { kind: p.kind }),
      danger: true,
    });
    if (!ok) return;
    const what = t('swarm.removeName', { name: c.name });
    const done = t('swarm.removedName', { name: c.name });
    await (p.kind === 'config'
      ? runOn('RemoveSwarmConfigs', { swarm: p.swarm, configs: [c.id] }, what, done)
      : runOn('RemoveSwarmSecrets', { swarm: p.swarm, secrets: [c.id] }, what, done));
    p.onRemoved();
  };
  return (
    <Section
      id={p.kind === 'config' ? 'configs' : 'secrets'}
      title={
        <span className="inline-flex items-baseline gap-2">
          {p.kind === 'config' ? t('swarm.configs') : t('swarm.secrets')}
          {items ? (
            <span className="text-ui font-normal text-muted-foreground">
              {t('swarm.pluralInuseInUse', {
                plural: t(p.kind === 'config' ? 'count.config' : 'count.secret', { n: items.length }),
                inUse,
              })}
            </span>
          ) : null}
        </span>
      }
      description={p.kind === 'config' ? t('swarm.filesServicesReadKeptBy') : t('swarm.keptEncryptedByTheSwarm')}
      actions={
        p.mayCreate ? (
          <Button variant="outline" size="sm" onClick={p.onCreate}>
            <PlusIcon aria-hidden="true" />
            {t('swarm.newWord', { word: p.kind })}
          </Button>
        ) : undefined
      }
      flush
    >
      {r.fault && !items?.length ? (
        <div className="p-3">
          <FaultNotice of={r} />
        </div>
      ) : !items ? (
        <p className="px-5 py-4 text-ui text-muted-foreground">{t('swarm.readingTheWordS', { word: p.kind })}</p>
      ) : !items.length ? (
        <p className="flex items-center gap-2 px-5 py-4 text-ui text-muted-foreground">
          <I aria-hidden="true" className="size-4 shrink-0" />
          {t('swarm.noWordSYetMake', { word: p.kind })}
        </p>
      ) : (
        <ul className="divide-y divide-border" aria-label={p.kind === 'config' ? t('swarm.configs') : t('swarm.secrets')}>
          {items.map((c) => {
            const used = c.in_use_by?.length ? (c.in_use_by as string[]) : [];
            return (
              <li key={c.id} data-item={c.name} className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2 px-5 py-3 text-ui">
                <span
                  className={cn(
                    'grid size-9 shrink-0 place-items-center rounded-md',
                    used.length ? 'bg-mark-wash text-mark' : 'bg-muted text-muted-foreground',
                  )}
                >
                  <I aria-hidden="true" className="size-4.5" />
                </span>
                <span className="grid min-w-[12rem] flex-1 gap-0.5">
                  <span className="truncate font-mono font-medium text-foreground">{c.name}</span>
                  <span className="truncate text-meta text-muted-foreground">
                    {used.length ? t('swarm.usedByJoin', { join: used.join(', ') }) : t('swarm.usedByNoService')}
                  </span>
                </span>
                <span className="flex max-w-[16rem] min-w-0 flex-wrap gap-1">
                  {Object.entries(c.labels ?? {}).length ? (
                    Object.entries(c.labels ?? {})
                      .slice(0, 2)
                      .map(([k, v]) => (
                        <span key={k} className="max-w-full truncate rounded-sm bg-muted px-1.5 font-mono text-meta">
                          {v ? `${k}=${v}` : k}
                        </span>
                      ))
                  ) : (
                    <span className="text-meta text-muted-foreground">{t('swarm.noLabels')}</span>
                  )}
                </span>
                <span
                  className="w-36 shrink-0 text-meta text-muted-foreground tabular-nums"
                  title={c.updated ? dateTime(c.updated) : undefined}
                >
                  {t('swarm.changedAgo', { ago: ago(c.updated) })}
                </span>
                <span className="ms-auto flex shrink-0 items-center gap-1">
                  {p.onInspect ? (
                    <Button variant="ghost" size="xs" onClick={() => p.onInspect!(p.kind, c)}>
                      {t('swarm.inspect')}
                    </Button>
                  ) : null}
                  {p.mayRotate ? (
                    <Button variant="ghost" size="xs" onClick={() => p.onRotate(c)}>
                      {t('swarm.rotate')}
                    </Button>
                  ) : null}
                  {p.mayRemove ? (
                    // in use, it cannot go (Docker refuses): it stays, unavailable, and says by what
                    <Why why={used.length ? t('swarm.inUseByJoin', { join: used.join(', ') }) : undefined}>
                      <Button variant="ghost" size="xs" onClick={() => void remove(c)}>
                        {t('swarm.remove')}
                      </Button>
                    </Why>
                  ) : null}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      <Asking />
    </Section>
  );
}

const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/;

/** New config or New secret: one dialog for both (a config's contents in the editor, a secret's value in a box). */
function CreateItem(p: { kind: Kind | null; swarm: string; onClose: () => void; onDone: () => void }) {
  const [kind, setKind] = useState<Kind>('config');
  const [name, setName] = useState('');
  const [data, setData] = useState('');
  const [labels, setLabels] = useState<string[]>([]);
  const [templating, setTemplating] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // each opening starts clean, for the kind it was opened for (kept while it closes)
  if (p.kind && p.kind !== kind) setKind(p.kind);
  const [was, setWas] = useState<Kind | null>(null);
  if (p.kind !== was) {
    setWas(p.kind);
    if (p.kind) {
      setName('');
      setData('');
      setLabels([]);
      setTemplating('');
      setErr('');
    }
  }
  const submit = async () => {
    setErr('');
    if (!NAME.test(name)) return setErr(t('swarm.aNameHasLettersDigits'));
    setBusy(true);
    const params = { swarm: p.swarm, name, data, labels, template_driver: templating || undefined };
    const what = t('swarm.createName', { name });
    const done = t('swarm.createdName', { name });
    const u = await (kind === 'config' ? runOn('CreateSwarmConfig', params, what, done) : runOn('CreateSwarmSecret', params, what, done));
    setBusy(false);
    if (u) {
      p.onClose();
      p.onDone();
    }
  };
  return (
    <Dialog open={!!p.kind} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('swarm.newWord', { word: kind })}</DialogTitle>
          <DialogDescription>
            {kind === 'config' ? t('swarm.filesServicesReadKeptBy') : t('swarm.keptEncryptedByTheSwarm')}
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="swarm-item-name">{t('swarm.name')}</Label>
            <TextField
              id="swarm-item-name"
              value={name}
              onInput={setName}
              placeholder={kind === 'config' ? 'nginx-conf' : 'db-password'}
              mono
              autoFocus
              invalid={!!err}
            />
          </div>
          {kind === 'config' ? (
            <div className="grid gap-1.5">
              <Label>{t('swarm.contents')}</Label>
              <CodeEditor
                label={t('swarm.contents')}
                value={data}
                onChange={setData}
                lang="text"
                minHeight={180}
                placeholder={t('swarm.whatServicesReadAtThe')}
              />
            </div>
          ) : (
            <div className="grid gap-1.5">
              <Label htmlFor="swarm-item-value">{t('swarm.value')}</Label>
              <Textarea
                id="swarm-item-value"
                value={data}
                onValueChange={(v) => setData(String(v))}
                placeholder={t('swarm.theSecretSValue')}
                minRows={3}
                spellCheck={false}
                autoComplete="off"
                className="font-mono"
              />
              <p className="text-meta text-muted-foreground">{t('swarm.shownHereOnlyWhileYou')}</p>
            </div>
          )}
          <div className="grid gap-1.5">
            <Label htmlFor="swarm-item-labels">{t('swarm.labels')}</Label>
            <TagInput
              id="swarm-item-labels"
              value={labels}
              onValueChange={setLabels}
              placeholder={t('swarm.keyValue')}
              aria-label={t('swarm.labels')}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="swarm-item-templating">{t('swarm.templating')}</Label>
            <Select<string>
              items={[
                { value: '', label: t('swarm.none') },
                { value: 'golang', label: t('swarm.goTemplates') },
              ]}
              value={templating}
              onValueChange={(v) => setTemplating(v ?? '')}
            >
              <SelectTrigger id="swarm-item-templating" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="">{t('swarm.none')}</SelectItem>
                <SelectItem value="golang">{t('swarm.goTemplates')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {err ? (
            <p role="alert" className="text-ui text-destructive-text">
              {err}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={p.onClose}>
            {t('swarm.cancel')}
          </Button>
          <Button data-dialog-main="" disabled={!name} working={busy} onClick={() => void submit()}>
            {busy ? t('swarm.creating') : t('swarm.createKind', { kind })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// the stage names Core gives the rotation's run (compared with its logs); shown in the person's language
const ROTATE_STEPS = ['Make a temporary copy', 'Move services to the copy', 'Recreate with the new data', 'Move services back']; // i18n-ignore
const rotateStep = (i: number) => [t('swarm.rotateStep1'), t('swarm.rotateStep2'), t('swarm.rotateStep3'), t('swarm.rotateStep4')][i] ?? '';
type Step = 'pending' | 'working' | 'done' | 'failed' | 'skipped';
const STEP_MARK: Record<Step, MarkStatus> = { pending: 'idle', working: 'running', done: 'success', failed: 'failed', skipped: 'canceled' };

/** Rotate: the new data, then the four steps drawn as they land. */
function RotateItem(p: { target: Rotation | null; swarm: string; onClose: () => void; onDone: () => void }) {
  const [data, setData] = useState('');
  const [runId, setRunId] = useState<string | null>(null);
  const [finished, setFinished] = useState<UpdateItem | null>(null);
  const [err, setErr] = useState('');
  // what it shows while it closes, and a clean start for each item it opens on
  const [shown, setShown] = useState<Rotation | null>(null);
  if (p.target && p.target !== shown) {
    setShown(p.target);
    setData('');
    setRunId(null);
    setFinished(null);
    setErr('');
  }
  const running = useValue(store.running);
  const updates = useValue(store.updates);
  const live = runId ? (finished ?? running[runId] ?? updates.find((u) => u.id === runId) ?? null) : null;
  const stepState = (i: number): Step => {
    const u = live;
    if (!u) return 'pending';
    const log = u.logs.find((l) => l.stage === ROTATE_STEPS[i]);
    if (log) {
      if (!log.success) return 'failed';
      if (log.end_ts || u.status === 'Complete') return 'done';
      return 'working';
    }
    if (u.status === 'Complete' || u.logs.some((l) => !l.success)) return 'skipped';
    const prev = i === 0 ? true : !!u.logs.find((l) => l.stage === ROTATE_STEPS[i - 1] && l.end_ts && l.success);
    return prev ? 'working' : 'pending';
  };
  const busy = !!runId && !finished;
  const kind = shown?.kind ?? 'config';
  const item = shown?.item;
  const start = async () => {
    if (!item) return;
    setErr('');
    let u: UpdateItem;
    try {
      u = await (kind === 'config'
        ? execute('RotateSwarmConfig', { swarm: p.swarm, config: item.name, data })
        : execute('RotateSwarmSecret', { swarm: p.swarm, secret: item.name, data }));
    } catch (e) {
      return setErr(e instanceof ApiError ? e.message : String(e));
    }
    setRunId(u.id);
    let ok = true;
    try {
      await waitForRun(u.id);
    } catch {
      ok = false;
    }
    // the store keeps finished runs without their output: read it whole for the steps' words
    setFinished(await read('GetRun', { id: u.id }).catch(() => store.updates().find((x) => x.id === u.id) ?? null));
    if (ok) toast.success(t('swarm.rotatedName', { name: item.name }));
    p.onDone();
  };
  return (
    <Dialog open={!!p.target} onOpenChange={(o) => !o && !busy && p.onClose()} disablePointerDismissal={busy}>
      <DialogContent className="max-w-2xl" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{t('swarm.rotateName', { name: item?.name ?? '' })}</DialogTitle>
          <DialogDescription>
            {t('swarm.aKindCannotChangeIn', {
              kind,
              join: item?.in_use_by?.length ? item.in_use_by.join(', ') : t('swarm.everyServiceThatUsesIt'),
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="grid min-w-0 gap-4">
          {!runId ? (
            kind === 'config' ? (
              <CodeEditor
                label={t('swarm.newContents')}
                value={data}
                onChange={setData}
                lang="text"
                minHeight={160}
                placeholder={t('swarm.theNewContents')}
              />
            ) : (
              <div className="grid gap-1.5">
                <Label htmlFor="swarm-rotate-value">{t('swarm.newValue')}</Label>
                <Textarea
                  id="swarm-rotate-value"
                  value={data}
                  onValueChange={(v) => setData(String(v))}
                  minRows={3}
                  spellCheck={false}
                  autoComplete="off"
                  className="font-mono"
                />
              </div>
            )
          ) : null}
          <ol className="grid gap-2" aria-live="polite">
            {ROTATE_STEPS.map((s, i) => {
              const st = stepState(i);
              const log = live?.logs.find((l) => l.stage === s);
              return (
                <li
                  key={s}
                  data-step={st}
                  className={cn(
                    'flex min-w-0 items-center gap-2 text-ui',
                    (st === 'pending' || st === 'skipped') && 'text-muted-foreground',
                  )}
                >
                  <StatusMark status={STEP_MARK[st]} showLabel={false} />
                  <span className="shrink-0">
                    {i + 1}. {rotateStep(i)}
                  </span>
                  {log ? (
                    <span className="min-w-0 truncate text-meta text-muted-foreground">{(log.stdout || log.stderr).trim()}</span>
                  ) : null}
                </li>
              );
            })}
          </ol>
          {err ? (
            <p role="alert" className="text-ui text-destructive-text">
              {err}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          {runId ? (
            <Button variant="outline" disabled={busy} working={busy} onClick={p.onClose}>
              {busy ? t('swarm.rotating') : t('swarm.close')}
            </Button>
          ) : (
            <>
              <Button variant="ghost" onClick={p.onClose}>
                {t('swarm.cancel')}
              </Button>
              <Button data-dialog-main="" disabled={!data} onClick={() => void start()}>
                {t('swarm.rotate')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
