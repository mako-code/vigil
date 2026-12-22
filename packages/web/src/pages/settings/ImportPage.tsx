/**
 * Settings › Import (admins): a setup brought over from another tool. The importer names the tools it imports from: a
 * person picks their source by name. Four steps on one page; a finished step folds into a line you can change, and the
 * next opens under it:
 *
 *   1. Where from: the tools, one card each (Komodo, compose folders, Portainer, Arcane).
 *   2. Connect: an API source's address and key (Komodo: and its secret; held by Core for this import only, never
 *      stored); a certificate that does not check is shown by its SHA-256 fingerprint, trusted only once the person
 *      confirms it; plain http to another host is sent only when they say so. Compose folders: a server Vigil reaches
 *      and a folder there (where the tools keep theirs, offered).
 *   3. Preview (nothing written yet): what was found and what it becomes, in groups, each row with its choice and its
 *      warnings; a password the tool never returns is asked under its row; where the values go; Import.
 *   4. Done: what came over, the hand-over, each server with the command that installs Vigil's agent there, what to do
 *      by hand, the setup as Vigil YAML (import-review.tsx).
 *
 * Leaving the page ends the session: Core forgets the key at once rather than after 30 minutes unused. So leaving
 * mid-import (something typed to reach the tool, or its preview read and not imported yet) asks first, as leaving a
 * draft does (lib/drafts).
 */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  IMPORT_FOLDER_SUGGESTIONS,
  IMPORT_KEY_PAIR,
  IMPORT_SOURCE_REACH,
  IMPORT_SOURCES,
  IMPORT_SOURCES_READY,
  type ImportedItem,
  type ImportSource,
} from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { CopyButton } from '@/etro/ui/copy-button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { ChevronRightIcon, CloseIcon, FolderOpenIcon, ArrowDownToLineIcon, LockIcon, UnlockIcon } from '@/etro/ui/icons';
import { DrawnCheck } from '@/etro/ui/roll';
import { cn } from '@/etro/lib/utils';
import { read, write, ApiError } from '../../lib/api';
import { faultOf, useRead, type Read, type ReadFault } from '../../lib/reads';
import { useList } from '../../lib/store';
import { useTrackDraft } from '../../lib/drafts';
import { useTurn } from '../../lib/turn';
import { Facts, Section } from '../../components/page';
import { FormRow, TextField } from '../../components/ConfigForm';
import { Notice } from '../../components/Notice';
import { FaultNotice } from '../../components/FaultNotice';
import { Why } from '../../components/why';
import { waitForRun } from '../../components/run';
import { AdminOnly, Chip, SettingsPage, Tile } from './kit';
import { DoneStep, PreviewStep } from './import-review';
import { toolName, warnedOf, type Preview } from './import-words';
import { fmt, t, tk } from '../../i18n';

export function ImportPage() {
  return (
    <AdminOnly title={t('importer.title')}>
      <Importer />
    </AdminOnly>
  );
}

type Step = 'pick' | 'connect' | 'preview' | 'done';
const ORDER: Step[] = ['pick', 'connect', 'preview', 'done'];
/** what is typed to reach the source (the key and secret are forgotten once Core holds them) */
interface Reach {
  address: string;
  key: string;
  secret: string;
  server: string;
  folder: string;
}
/** what Core asked before it would read the tool (a certificate to trust, plain http to allow), or why it would not */
type Asked =
  { kind: 'cert'; fingerprint: string; subject: string } | { kind: 'plain'; address: string } | { kind: 'refused'; message: string };

function Importer() {
  const [step, setStep] = useState<Step>('pick');
  const [source, setSource] = useState<ImportSource>('komodo');
  const [reach, setReach] = useState<Reach>({ address: '', key: '', secret: '', server: '', folder: '' });
  const [preview, setPreview] = useState<Preview | null>(null);
  /** the import's run, once started */
  const [runId, setRunId] = useState('');
  /** a run of this session (the import, a hand-over) is under way */
  const [busy, setBusy] = useState(false);
  /** reading the session again after a run failed */
  const [fault, setFault] = useState<ReadFault>();
  const past = useRead(() => read('ListImportedItems'), [], { fallback: [] });

  // leaving the page ends the session: Core forgets the key now (a run under way keeps it until it ends)
  const live = useRef({ session: '', busy: false });
  live.current = { session: preview?.session ?? '', busy };
  useEffect(() => {
    return () => {
      const s = live.current;
      if (s.session && !s.busy) void write('EndImport', { session: s.session }).catch(() => undefined);
    };
  }, []);
  // so leaving mid-import asks first: what was typed to reach the tool, or a preview not imported yet, would be lost
  // (a run under way goes on without the page, and once imported there is nothing to lose)
  const typed = !!(reach.address || reach.key || reach.secret || reach.folder);
  useTrackDraft(!busy && ((step === 'connect' && typed) || (step === 'preview' && !!preview)));

  /** forget the session (Core too), then open a step again; what came over is "Imported before" now */
  const endTo = async (to: Step) => {
    if (preview) await write('EndImport', { session: preview.session }).catch(() => undefined);
    past.refetch();
    setPreview(null);
    setRunId('');
    setFault(undefined);
    setStep(to);
  };
  /** what the session did, read again after a run */
  const refresh = async (session: string) => {
    try {
      const next: Preview = await read('GetImportPreview', { session });
      setPreview(next);
      setFault(undefined);
    } catch (e) {
      setFault(faultOf(e));
    }
  };
  /** a run of the session started: follow it to its end, then read what it did */
  const follow = async (session: string, id: string) => {
    setBusy(true);
    await waitForRun(id).catch(() => undefined);
    await refresh(session);
    setBusy(false);
  };

  const at = ORDER.indexOf(step);
  const state = (s: Step) => (ORDER.indexOf(s) < at ? 'done' : s === step ? 'now' : 'next');
  const byFolder = IMPORT_SOURCE_REACH[source] === 'folder';
  // a step folded under one that is open: its Change opens it again (the session ends first); not once imported
  const change = (to: Step) => (step === 'done' || busy ? undefined : () => void (preview ? endTo(to) : setStep(to)));

  return (
    <SettingsPage
      title={t('importer.title')}
      description={t('importer.sub')}
      chips={preview ? <Chip>{toolName(preview.source)}</Chip> : undefined}
      actions={
        step !== 'pick' ? (
          <Why why={busy ? t('importer.runUnderWay') : undefined}>
            <Button variant="ghost" data-act="end" onClick={() => !busy && void endTo('pick')}>
              <CloseIcon aria-hidden="true" />
              {step === 'done' ? t('importer.finish') : t('importer.startOver')}
            </Button>
          </Why>
        ) : undefined
      }
    >
      <ol aria-label={t('importer.title')} className="grid min-w-0 gap-2">
        <StepItem n={1} title={t('importer.whereFrom')} state={state('pick')} summary={toolName(source)} onChange={change('pick')}>
          <PickStep
            past={past}
            onPick={(s) => {
              setSource(s);
              setStep('connect');
            }}
          />
        </StepItem>
        <StepItem
          n={2}
          title={
            at < 1
              ? t('importer.stepConnect')
              : byFolder
                ? t('importer.connectFolder')
                : t('importer.connectTo', { tool: toolName(source) })
          }
          line={byFolder ? t('importer.connectFolderLine') : t('importer.connectLine', { tool: toolName(source) })}
          state={state('connect')}
          summary={<span className="font-mono">{preview?.address}</span>}
          onChange={change('connect')}
        >
          <ConnectStep
            key={source}
            source={source}
            reach={reach}
            setReach={setReach}
            onBack={() => setStep('pick')}
            onConnected={(p) => {
              setPreview(p);
              // the key is Core's now, for this import: the page forgets it
              setReach((r) => ({ ...r, key: '', secret: '' }));
              setStep('preview');
            }}
          />
        </StepItem>
        <StepItem
          n={3}
          title={
            !preview
              ? t('importer.stepPreview')
              : preview.hand_over === 'checklist'
                ? t('importer.foundFolder')
                : t('importer.found', { tool: toolName(preview.source) })
          }
          beside={preview?.version ? t('importer.version', { version: preview.version }) : undefined}
          line={preview ? t('importer.foundLine', { n: preview.rows.length, warned: warnedOf(preview) }) : undefined}
          state={state('preview')}
          summary={
            preview
              ? t('importer.groupFacts', {
                  n: preview.rows.length,
                  chosen: (preview.outcomes ?? []).filter((o) => o.status !== 'skipped').length,
                })
              : undefined
          }
        >
          {preview ? (
            <PreviewStep
              key={preview.session}
              p={preview}
              running={busy}
              onStarted={(id) => {
                setRunId(id);
                void follow(preview.session, id).then(() => setStep('done'));
              }}
            />
          ) : null}
        </StepItem>
        <StepItem
          n={4}
          title={step === 'done' ? t('importer.doneTitle') : t('importer.title')}
          state={state('done')}
          line={
            step === 'done' && preview
              ? (preview.outcomes ?? []).some((o) => o.status === 'failed')
                ? t('importer.doneLineFailed', { n: (preview.outcomes ?? []).filter((o) => o.status === 'failed').length })
                : t('importer.doneLine')
              : undefined
          }
        >
          {preview ? (
            <DoneStep
              p={preview}
              runId={runId}
              busy={busy}
              fault={fault}
              retry={() => void refresh(preview.session)}
              onHandOver={(id) => void follow(preview.session, id)}
            />
          ) : null}
        </StepItem>
      </ol>
    </SettingsPage>
  );
}

// ---------------------------------------------------------------- the steps

/**
 * One step: open, its number and title with a line under it, then its parts; done, one line with what it settled and
 * Change; still to come, its number and title, quiet.
 */
function StepItem({
  n,
  title,
  beside,
  line,
  state,
  summary,
  onChange,
  children,
}: {
  n: number;
  title: string;
  beside?: string;
  line?: string;
  state: 'done' | 'now' | 'next';
  summary?: ReactNode;
  onChange?: () => void;
  children?: ReactNode;
}) {
  const titleId = useId();
  const head = (
    <>
      <span
        aria-hidden="true"
        className={cn(
          'grid size-6 shrink-0 place-items-center rounded-full border text-meta font-medium tabular-nums',
          state === 'done'
            ? 'border-mark-line bg-mark-wash text-mark'
            : state === 'now'
              ? 'border-mark text-foreground'
              : 'border-border text-muted-foreground',
        )}
      >
        {state === 'done' ? <DrawnCheck className="size-3.5" /> : n}
      </span>
      <span className="sr-only">{t('importer.stepOf', { n, total: ORDER.length })}. </span>
    </>
  );
  if (state !== 'now')
    return (
      <li data-step={n} data-state={state} className="flex min-h-10 min-w-0 items-center gap-3 px-1">
        {head}
        <span id={titleId} className={cn('shrink-0 text-ui font-medium', state === 'next' && 'text-muted-foreground')}>
          {title}
        </span>
        {state === 'done' ? (
          <>
            <span className="min-w-0 flex-1 truncate text-ui text-muted-foreground">{summary}</span>
            {onChange ? (
              <Button variant="ghost" size="xs" aria-describedby={titleId} onClick={onChange}>
                {t('parts.change')}
              </Button>
            ) : null}
          </>
        ) : null}
      </li>
    );
  return (
    <li data-step={n} data-state="now" aria-current="step" aria-labelledby={titleId} className="grid min-w-0 gap-3 pt-2 pb-3">
      <div className="flex min-w-0 items-start gap-3 px-1">
        <span className="mt-0.5 flex">{head}</span>
        <div className="grid min-w-0 gap-0.5">
          <h2 id={titleId} className="flex flex-wrap items-baseline gap-x-2 text-title">
            {title}
            {beside ? <span className="text-ui font-normal text-muted-foreground">{beside}</span> : null}
          </h2>
          {line ? <p className="max-w-[80ch] text-ui text-muted-foreground">{line}</p> : null}
        </div>
      </div>
      <div className="grid min-w-0 gap-4">{children}</div>
    </li>
  );
}

// ---------------------------------------------------------------- 1. where from

function PickStep({ past, onPick }: { past: Read<ImportedItem[]>; onPick: (s: ImportSource) => void }) {
  const items = past.value ?? [];
  return (
    <>
      <div role="list" aria-label={t('importer.whereFromFacts')} className="grid gap-3 sm:grid-cols-2">
        {IMPORT_SOURCES.map((s) => {
          const ready = IMPORT_SOURCES_READY.includes(s);
          const inner = (
            <>
              <Tile icon={s === 'folders' ? FolderOpenIcon : ArrowDownToLineIcon} tone={ready ? 'mark' : undefined} />
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="flex flex-wrap items-center gap-2 font-medium text-foreground">
                  {toolName(s)}
                  {ready ? null : <Chip tone="quiet">{t('importer.coming')}</Chip>}
                </span>
                <span className="text-ui text-muted-foreground">{tk(`importer.source.${s}`)}</span>
              </span>
              {ready ? <ChevronRightIcon aria-hidden="true" className="mt-2 size-4 shrink-0 text-muted-foreground" /> : null}
            </>
          );
          const box = cn('flex min-w-0 items-start gap-3 rounded-xl border border-border bg-card p-4 text-left');
          return (
            <div role="listitem" key={s} className="min-w-0">
              {ready ? (
                <button
                  type="button"
                  data-source={s}
                  onClick={() => onPick(s)}
                  className={cn(box, 'w-full transition-colors hover:border-mark-edge hover:bg-accent/40 focus-visible:focus-ring')}
                >
                  {inner}
                </button>
              ) : (
                <div className={cn(box, 'opacity-70')}>{inner}</div>
              )}
            </div>
          );
        })}
      </div>
      {past.fault ? (
        <Section id="import-before" title={t('importer.before')}>
          <FaultNotice of={past} />
        </Section>
      ) : items.length ? (
        <Section
          id="import-before"
          title={t('importer.before')}
          description={t('importer.beforeLine', { n: items.length, present: items.filter((x) => x.present).length })}
        >
          <Facts
            className="max-sm:grid-cols-1 max-sm:gap-y-0.5"
            rows={[
              [
                t('importer.lastImport'),
                <span key="last" className="grid gap-0.5">
                  <span className="tabular-nums">{fmt().dateTime(Math.max(...items.map((x) => x.imported_at)))}</span>
                  <span className="text-muted-foreground">{t('importer.lastImportHelp')}</span>
                </span>,
              ],
            ]}
          />
        </Section>
      ) : null}
    </>
  );
}

// ---------------------------------------------------------------- 2. connect

/** where each tool is usually reached (an example address, not a word) */
const ADDRESS_EXAMPLE: Record<string, string> = {
  komodo: 'https://komodo.example.net',
  portainer: 'https://portainer.example.net:9443',
  arcane: 'http://arcane.example.net:3552',
};

function ConnectStep({
  source,
  reach,
  setReach,
  onBack,
  onConnected,
}: {
  source: ImportSource;
  reach: Reach;
  setReach: (f: (r: Reach) => Reach) => void;
  onBack: () => void;
  onConnected: (p: Preview) => void;
}) {
  const pair = IMPORT_KEY_PAIR.includes(source);
  const byFolder = IMPORT_SOURCE_REACH[source] === 'folder';
  const [asked, setAsked] = useState<Asked | null>(null);
  const [reading, setReading] = useState(false);
  /** Read was pressed: what is still missing says so under its field */
  const [tried, setTried] = useState(false);
  // connected ones first: the folder is read through the server's agent
  const servers = useList('Server')
    .filter((x) => x.state !== 'Disabled')
    .sort((a, b) => Number(b.state === 'Ok') - Number(a.state === 'Ok'))
    .map((x) => ({ value: x.id, label: x.name }));
  /** the server chosen, else the first (a person with one server picks nothing) */
  const server = reach.server || servers[0]?.value || '';
  const missing = {
    address: !byFolder && !reach.address.trim(),
    key: !byFolder && !reach.key.trim(),
    secret: !byFolder && pair && !reach.secret.trim(),
    server: byFolder && !server,
    folder: byFolder && !reach.folder.trim().startsWith('/'),
  };
  const lacks = (k: keyof typeof missing) => tried && missing[k];
  const edit = (k: keyof Reach) => (v: string) => {
    setReach((r) => ({ ...r, [k]: v }));
    setReading(false);
    // a new address or server asks its own questions; a refusal goes with what it refused
    if (k === 'address' || k === 'server' || asked?.kind === 'refused') setAsked(null);
  };

  // an answer for what was typed before, or for a tool no longer chosen, opens nothing here (its session ends on Core)
  const turn = useTurn(reach);
  const connect = async (o: { fingerprint?: string; plain?: boolean } = {}) => {
    if (reading) return;
    setTried(true);
    if (Object.values(missing).some(Boolean)) return;
    const mine = turn();
    setReading(true);
    try {
      const p: Preview = await write(
        'ConnectImportSource',
        byFolder
          ? { source, server, folder: reach.folder.trim() }
          : {
              source,
              address: reach.address.trim(),
              key: reach.key.trim(),
              ...(pair ? { secret: reach.secret.trim() } : {}),
              ...(o.fingerprint ? { fingerprint: o.fingerprint } : {}),
              ...(o.plain ? { plain_http: true } : {}),
            },
      );
      if (!mine()) return void write('EndImport', { session: p.session }).catch(() => undefined);
      setAsked(null);
      onConnected(p);
    } catch (e) {
      if (!mine()) return;
      if (e instanceof ApiError && e.code === 'err.import.certificate' && e.params)
        setAsked({ kind: 'cert', fingerprint: String(e.params.fingerprint), subject: String(e.params.subject ?? '') });
      else if (e instanceof ApiError && e.code === 'err.import.plainHttp')
        setAsked({ kind: 'plain', address: String(e.params?.address ?? reach.address.trim()) });
      else setAsked({ kind: 'refused', message: e instanceof ApiError ? e.message : String(e) });
    } finally {
      if (mine()) setReading(false);
    }
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void connect();
  };

  return (
    <Section flush>
      <form
        onSubmit={submit}
        noValidate
        aria-label={byFolder ? t('importer.connectFolder') : t('importer.connectTo', { tool: toolName(source) })}
      >
        <div className="@container grid divide-y divide-border">
          {byFolder ? (
            <>
              <FormRow
                label={t('importer.server')}
                description={
                  <span className={cn(lacks('server') && 'text-destructive-text')}>
                    {servers.length ? t('importer.serverHelp') : t('importer.noServers')}
                  </span>
                }
              >
                <Select<string> items={servers} value={server || null} onValueChange={(v) => v !== null && edit('server')(v)}>
                  <SelectTrigger aria-label={t('importer.server')} aria-invalid={lacks('server') || undefined} className="w-full min-w-48">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {servers.map((o) => (
                      <SelectItem key={o.value} value={o.value}>
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormRow>
              <FormRow label={t('importer.folder')} description={t('importer.folderHelp')}>
                <div className="grid w-full gap-2">
                  <TextField
                    value={reach.folder}
                    onInput={edit('folder')}
                    placeholder={IMPORT_FOLDER_SUGGESTIONS[0]!.folder}
                    mono
                    invalid={lacks('folder')}
                  />
                  <Missing show={lacks('folder')}>{t('importer.missFolder')}</Missing>
                  <div role="group" aria-label={t('importer.suggest')} className="flex flex-wrap items-center gap-1.5">
                    <span className="text-meta text-muted-foreground">{t('importer.suggest')}</span>
                    {IMPORT_FOLDER_SUGGESTIONS.map((x) => (
                      <Button
                        key={x.tool}
                        variant="outline"
                        size="xs"
                        aria-pressed={reach.folder === x.folder}
                        title={x.folder}
                        className="aria-pressed:border-mark aria-pressed:bg-mark-wash"
                        onClick={() => edit('folder')(x.folder)}
                      >
                        {tk(`importer.tool.${x.tool}`)}
                      </Button>
                    ))}
                  </div>
                </div>
              </FormRow>
            </>
          ) : (
            <>
              <FormRow label={t('importer.address')} description={tk(`importer.addressHelp.${source}`)}>
                <div className="grid w-full gap-1">
                  <TextField
                    value={reach.address}
                    onInput={edit('address')}
                    placeholder={ADDRESS_EXAMPLE[source]}
                    mono
                    type="url"
                    autoComplete="url"
                    invalid={lacks('address')}
                  />
                  <Missing show={lacks('address')}>{t('importer.missAddress')}</Missing>
                </div>
              </FormRow>
              <FormRow label={t('importer.apiKey')} description={tk(`importer.keyHelp.${source}`)}>
                <div className="grid w-full gap-1">
                  <TextField
                    value={reach.key}
                    onInput={edit('key')}
                    mono
                    type={pair ? 'text' : 'password'}
                    autoComplete="off"
                    invalid={lacks('key')}
                  />
                  <Missing show={lacks('key')}>{t('importer.missKey')}</Missing>
                </div>
              </FormRow>
              {pair ? (
                <FormRow label={t('importer.apiSecret')}>
                  <div className="grid w-full gap-1">
                    <TextField
                      value={reach.secret}
                      onInput={edit('secret')}
                      mono
                      type="password"
                      autoComplete="off"
                      invalid={lacks('secret')}
                    />
                    <Missing show={lacks('secret')}>{t('importer.missSecret')}</Missing>
                  </div>
                </FormRow>
              ) : null}
            </>
          )}
        </div>
        <div className="grid gap-3 border-t border-border px-5 py-4">
          <p className="flex items-start gap-2 text-ui text-muted-foreground">
            <LockIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            {byFolder ? t('importer.folderPromise') : t('importer.keyPromise')}
          </p>
          {asked?.kind === 'cert' ? (
            <Notice
              tone="warn"
              icon={LockIcon}
              action={
                <Button
                  variant="outline"
                  size="sm"
                  data-act="trust"
                  working={reading}
                  onClick={() => void connect({ fingerprint: asked.fingerprint })}
                >
                  {t('importer.trustIt')}
                </Button>
              }
            >
              <span className="grid gap-2">
                <span>{t('importer.certNotice')}</span>
                <Facts
                  // on a phone each fact under its label: the fingerprint keeps the width
                  className="max-sm:grid-cols-1 max-sm:gap-y-0.5"
                  rows={[
                    [t('importer.certSubject'), asked.subject && asked.subject !== '-' ? asked.subject : '—'],
                    [
                      t('importer.certFingerprint'),
                      <span key="fp" className="flex min-w-0 items-start gap-1">
                        <code className="min-w-0 font-mono text-meta break-all">{asked.fingerprint}</code>
                        <CopyButton
                          value={asked.fingerprint}
                          size="icon-sm"
                          aria-label={t('importer.copyFingerprint')}
                          copiedLabel={t('parts.copied')}
                          failedLabel={t('login.copyFailed')}
                        />
                      </span>,
                    ],
                  ]}
                />
              </span>
            </Notice>
          ) : asked?.kind === 'plain' ? (
            <Notice
              tone="warn"
              icon={UnlockIcon}
              action={
                <Button variant="outline" size="sm" data-act="plain-http" working={reading} onClick={() => void connect({ plain: true })}>
                  {t('importer.sendOverHttp')}
                </Button>
              }
            >
              {t('importer.plainNotice', { address: asked.address })}
            </Notice>
          ) : asked?.kind === 'refused' ? (
            <Notice tone="fail">{asked.message}</Notice>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" variant="default" size="sm" working={reading} aria-busy={reading || undefined}>
              {byFolder ? <FolderOpenIcon aria-hidden="true" /> : <ArrowDownToLineIcon aria-hidden="true" />}
              {byFolder
                ? reading
                  ? t('importer.readingFolder')
                  : t('importer.readFolder')
                : reading
                  ? t('importer.reading', { tool: toolName(source) })
                  : t('importer.read', { tool: toolName(source) })}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => !reading && onBack()}>
              {t('importer.back')}
            </Button>
          </div>
        </div>
      </form>
    </Section>
  );
}

/** what a field still lacks, under it, once Read was pressed */
function Missing({ show, children }: { show: boolean; children: ReactNode }) {
  return show ? (
    <span role="alert" className="text-meta text-destructive-text">
      {children}
    </span>
  ) : null;
}
