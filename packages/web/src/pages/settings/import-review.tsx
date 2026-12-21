/**
 * Settings › Import's last two steps (ImportPage.tsx has the page and the first two):
 *
 *   PreviewStep   what was found and what it becomes, in groups; each row with its choice (import, skip, merge into
 *                 what Vigil has) and its warnings; a password the tool never returns asked under its row; where the
 *                 values go; Import (RunImport). Nothing is written before it.
 *   DoneStep      what came over (counts), the hand-over (HandOverImport; a folder: a checklist), each server with the
 *                 command that installs Vigil's agent there (an onboarding key made when asked for), what to do by
 *                 hand, the setup as Vigil YAML (ExportResources).
 */
import { useId, useMemo, useState } from 'react';
import { IMPORT_GROUPS, type ImportChoice, type ImportRow, type ImportWarning } from '@vigil/shared';
import { Button, buttonVariants } from '@/etro/ui/button';
import { CopyButton } from '@/etro/ui/copy-button';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Stat, StatLabel, StatValue } from '@/etro/ui/stat';
import { Switch } from '@/etro/ui/switch';
import { toast } from '@/etro/ui/toast';
import { AlertIcon, CheckCircleIcon, DownloadIcon, InfoIcon, ArrowDownToLineIcon, SwapHorizontalIcon, TerminalIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { execute, read, write, ApiError, ApprovalWaits } from '../../lib/api';
import { useRead, type ReadFault } from '../../lib/reads';
import { useList } from '../../lib/store';
import { A } from '../../lib/router';
import { agentImage, outboundAgentCommand } from '../../lib/agent-command';
import { Columns, Section } from '../../components/page';
import { FormRow, FormSection, TextField } from '../../components/ConfigForm';
import { Notice } from '../../components/Notice';
import { FaultNotice } from '../../components/FaultNotice';
import { ExecButton } from '../../components/run';
import { Why } from '../../components/why';
import { Chip, CodeBlock } from './kit';
import {
  QUIET,
  TARGET_ICON,
  detailWords,
  handable,
  hrefFor,
  kindWords,
  toolName,
  warnWords,
  type ImportServer,
  type Preview,
} from './import-words';
import { locale, t, tk } from '../../i18n';

// ---------------------------------------------------------------- 3. the preview

type Picked = Record<string, { choice: ImportChoice; into?: string }>;

export function PreviewStep({ p, running, onStarted }: { p: Preview; running: boolean; onStarted: (run: string) => void }) {
  const [picked, setPicked] = useState<Picked>({});
  /** passwords the tool never returns, by row: sent with the import, then forgotten */
  const [tokens, setTokens] = useState<Record<string, string>>({});
  const [env, setEnv] = useState(p.environments[0]?.slug ?? 'base');
  const [starting, setStarting] = useState(false);
  const choiceOf = (r: ImportRow) => picked[r.id]?.choice ?? r.choice;
  const chosen = p.rows.filter((r) => !r.done && choiceOf(r) !== 'skip').length;
  const groups = IMPORT_GROUPS.map((g) => ({ g, rows: p.rows.filter((r) => r.group === g) })).filter((x) => x.rows.length);
  const envs = p.environments.map((e) => ({ value: e.slug, label: e.protected ? t('importer.envProtected', { name: e.name }) : e.name }));
  const working = starting || running;

  const start = async () => {
    if (working || !chosen) return;
    setStarting(true);
    try {
      const given = Object.fromEntries(
        Object.entries(tokens).filter(([id, v]) => {
          const r = p.rows.find((x) => x.id === id);
          return v && r && choiceOf(r) !== 'skip';
        }),
      );
      const u = await execute('RunImport', { session: p.session, environment: env, choices: picked, tokens: given });
      // Core holds them for the run: the page forgets them
      setTokens({});
      onStarted(u.id);
    } catch (e) {
      if (!(e instanceof ApprovalWaits))
        toast.error(t('importer.notStarted'), { description: e instanceof ApiError ? e.message : String(e) });
    } finally {
      setStarting(false);
    }
  };

  return (
    <>
      <Section flush>
        <div className="@container grid divide-y divide-border">
          <FormRow label={t('importer.from')}>
            <code className="min-w-0 py-1.5 font-mono text-ui break-all">{p.address}</code>
          </FormRow>
          <FormRow label={t('importer.valuesGo')} description={t('importer.valuesGoHelp')}>
            <Select<string> items={envs} value={env} onValueChange={(v) => v !== null && setEnv(v)}>
              <SelectTrigger aria-label={t('importer.valuesGo')} className="w-full max-w-[560px] min-w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {envs.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </FormRow>
        </div>
        {p.notes.length ? (
          <div className="grid gap-2 border-t border-border px-5 py-4">
            {p.notes.map((n, i) => (
              <Notice key={i} tone="warn" icon={AlertIcon}>
                {warnWords(n)}
              </Notice>
            ))}
          </div>
        ) : null}
      </Section>

      {groups.map(({ g, rows }) => (
        <Section
          key={g}
          title={tk(`importer.group.${g}`)}
          description={t('importer.groupFacts', { n: rows.length, chosen: rows.filter((r) => !r.done && choiceOf(r) !== 'skip').length })}
          flush
        >
          <div role="table" aria-label={tk(`importer.group.${g}`)} className="grid">
            <div
              role="row"
              className="hidden gap-x-6 border-b border-border px-5 py-2 text-meta font-medium text-muted-foreground md:grid md:grid-cols-[minmax(9rem,14rem)_minmax(0,1fr)_minmax(14rem,auto)]"
            >
              <span role="columnheader">{t('importer.colFound')}</span>
              <span role="columnheader">{t('importer.colBecomes')}</span>
              <span role="columnheader">{t('importer.colChoice')}</span>
            </div>
            {rows.map((r) => (
              <PreviewRow
                key={r.id}
                r={r}
                tool={toolName(p.source)}
                choice={choiceOf(r)}
                into={picked[r.id]?.into ?? r.merge_options?.[0]?.id}
                set={(c) => setPicked((x) => ({ ...x, [r.id]: c }))}
                token={tokens[r.id] ?? ''}
                setToken={(v) => setTokens((x) => ({ ...x, [r.id]: v }))}
              />
            ))}
          </div>
        </Section>
      ))}

      <div className="sticky bottom-3 z-10 flex flex-wrap items-center gap-3 rounded-xl border border-border bg-card px-5 py-3 shadow-float">
        <p className="min-w-0 flex-1 basis-80 text-ui text-muted-foreground">{t('importer.nothingYet', { n: chosen })}</p>
        <Why why={!chosen && !working ? t('importer.chooseSomething') : undefined}>
          <Button
            variant="default"
            size="sm"
            data-act="import"
            working={working}
            aria-busy={working || undefined}
            onClick={() => void start()}
          >
            <ArrowDownToLineIcon aria-hidden="true" />
            {working ? t('importer.importing') : t('importer.importN', { n: chosen })}
          </Button>
        </Why>
      </div>
    </>
  );
}

function PreviewRow({
  r,
  tool,
  choice,
  into,
  set,
  token,
  setToken,
}: {
  r: ImportRow;
  tool: string;
  choice: ImportChoice;
  into?: string;
  set: (c: { choice: ImportChoice; into?: string }) => void;
  token: string;
  setToken: (v: string) => void;
}) {
  const tokenId = useId();
  const skipped = choice === 'skip' && !r.done;
  const asks = !!r.ask_token && !r.done && choice !== 'skip';
  /** its warnings; the one asking for a password goes once its field is there */
  const shown = r.warnings.filter((w) => !(w.code === 'tokenAsked' && asks));
  const Glyph = TARGET_ICON[r.target] ?? TARGET_ICON.none!;
  const intoOptions = (r.merge_options ?? []).map((o) => ({ value: o.id, label: o.name }));
  return (
    <div
      role="row"
      data-row={r.id}
      data-choice={r.done ? 'done' : choice}
      className="grid gap-x-6 gap-y-2 border-b border-border px-5 py-3 last:border-b-0 md:grid-cols-[minmax(9rem,14rem)_minmax(0,1fr)_minmax(14rem,auto)]"
    >
      <span role="cell" className={cn('grid min-w-0 content-start gap-0.5', skipped && 'opacity-60')}>
        <span className="text-meta text-muted-foreground">{kindWords(r.kind)}</span>
        <span className="font-medium break-words text-foreground">{r.name}</span>
      </span>
      <span role="cell" className={cn('flex min-w-0 items-start gap-2', skipped && 'opacity-60')}>
        <Glyph aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        <span className="grid min-w-0 gap-1">
          <span className="text-ui text-foreground">
            {r.target === 'none' ? t('importer.target.none') : tk(`importer.target.${r.target}`)}
            {r.target_name ? (
              <>
                {' '}
                <b className="font-medium break-words">{r.target_name}</b>
              </>
            ) : null}
          </span>
          {r.detail ? <span className="text-ui text-muted-foreground">{detailWords(r)}</span> : null}
          {shown.length ? (
            <ul className="grid gap-1">
              {shown.map((w, i) => (
                <WarnLine key={i} w={w} />
              ))}
            </ul>
          ) : null}
          {asks ? (
            <span className="mt-1 grid max-w-[28rem] gap-1">
              <label htmlFor={tokenId} className="text-ui font-medium text-foreground">
                {t('importer.tokenFor', { name: r.name })}
              </label>
              <TextField id={tokenId} value={token} onInput={setToken} type="password" mono autoComplete="off" />
              <span className="text-meta text-muted-foreground">{t('importer.tokenHelp', { tool })}</span>
            </span>
          ) : null}
        </span>
      </span>
      <span role="cell" className="flex min-w-0 flex-col items-start gap-2 md:items-end">
        {r.done ? (
          <A href={hrefFor(r.done)} morph={false} className={buttonVariants({ variant: 'outline', size: 'xs' })}>
            {t('importer.openIt')}
          </A>
        ) : r.choices.length > 1 ? (
          <SegmentedControl<ImportChoice>
            size="sm"
            aria-label={t('importer.choiceFor', { name: r.name })}
            value={choice}
            onValueChange={(c) => set({ choice: c, into })}
          >
            {r.choices.map((c) => (
              <SegmentedControlItem key={c} value={c}>
                {tk(`importer.choice.${c}`)}
              </SegmentedControlItem>
            ))}
          </SegmentedControl>
        ) : (
          <span className="py-1 text-ui text-muted-foreground">{tk(`importer.choice.${r.choice}`)}</span>
        )}
        {!r.done && choice === 'merge' && intoOptions.length > 1 ? (
          <Select<string> items={intoOptions} value={into ?? null} onValueChange={(v) => v !== null && set({ choice: 'merge', into: v })}>
            <SelectTrigger size="sm" aria-label={t('importer.mergeInto')} className="w-full min-w-40 md:w-auto">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {intoOptions.map((o) => (
                <SelectItem key={o.value} value={o.value}>
                  {o.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : null}
      </span>
    </div>
  );
}

/** a warning beside its row: quiet when it only says something, amber when it wants the person */
function WarnLine({ w }: { w: ImportWarning }) {
  const quiet = QUIET.has(w.code);
  const I = w.code === 'alreadyImported' ? CheckCircleIcon : quiet ? InfoIcon : AlertIcon;
  return (
    <li data-tone={quiet ? 'quiet' : 'warn'} className="flex items-start gap-1.5 text-ui">
      <I aria-hidden="true" className={cn('mt-0.5 size-3.5 shrink-0', quiet ? 'text-muted-foreground' : 'text-warning-text')} />
      <span className={quiet ? 'text-muted-foreground' : 'text-foreground'}>{warnWords(w)}</span>
    </li>
  );
}

// ---------------------------------------------------------------- 4. done

const STATUSES = ['imported', 'merged', 'already', 'skipped', 'failed'] as const;
/** what the YAML holds: the resources a blueprint can declare */
const DECLARED = new Set(['App', 'Build', 'Workflow', 'Blueprint', 'NotificationChannel', 'Server']);

export function DoneStep({
  p,
  runId,
  busy,
  fault,
  retry,
  onHandOver,
}: {
  p: Preview;
  runId: string;
  /** a hand-over runs */
  busy: boolean;
  /** reading what the run did failed */
  fault: ReadFault | undefined;
  retry: () => void;
  onHandOver: (run: string) => void;
}) {
  const outcomes = p.outcomes ?? [];
  const n = (st: string) => outcomes.filter((o) => o.status === st).length;
  const rowOf = (id: string) => p.rows.find((r) => r.id === id);

  // what to do by hand: the warnings of what came over, once each, with the names they are about
  const todo = useMemo(() => {
    const seen = new Map<string, { w: ImportWarning; names: string[] }>();
    for (const o of outcomes) {
      if (o.status !== 'imported' && o.status !== 'merged') continue;
      const r = rowOf(o.row);
      for (const w of r?.warnings ?? []) {
        if (w.code === 'nameTaken' || QUIET.has(w.code)) continue;
        const k = `${w.code}:${JSON.stringify(w.params ?? {})}`;
        const e = seen.get(k) ?? { w, names: [] };
        e.names.push(o.target?.name ?? r!.name);
        seen.set(k, e);
      }
    }
    for (const note of p.notes) seen.set(note.code, { w: note, names: [] });
    return [...seen.values()];
  }, [p]);

  return (
    <>
      {fault ? <FaultNotice of={{ fault, refetch: retry }} /> : null}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5" role="list" aria-label={t('importer.doneTitle')}>
        {STATUSES.map((st) => (
          <Stat key={st} role="listitem" data-status={st} className="p-4">
            <StatValue value={n(st)} locale={locale()} className={cn('text-2xl', st === 'failed' && n(st) && 'text-destructive-text')} />
            <StatLabel>{tk(`importer.status.${st}`)}</StatLabel>
          </Stat>
        ))}
      </div>
      {outcomes
        .filter((o) => o.status === 'failed')
        .map((o) => (
          <Notice key={o.row} tone="fail">
            {t('importer.failedRow', { name: rowOf(o.row)?.name ?? o.row, why: o.error ?? '' })}
          </Notice>
        ))}
      <div>
        <A href={runId ? `/activity/${runId}` : '/activity'} morph={false} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
          {t('importer.theRun')}
        </A>
      </div>
      <Columns
        main={
          <>
            {p.hand_over === 'checklist' ? <Checklist p={p} /> : null}
            {p.hand_over === 'api' && handable(p).length ? <HandOver p={p} busy={busy} onHandOver={onHandOver} /> : null}
            {(p.servers ?? []).length ? <Servers p={p} /> : null}
          </>
        }
        side={
          <>
            {todo.length ? (
              <Section id="import-by-hand" title={t('importer.byHand')} description={t('importer.byHandLine')}>
                <ul className="grid gap-2">
                  {todo.map((x, i) => (
                    <li key={i} className="flex items-start gap-2 text-ui">
                      <AlertIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-warning-text" />
                      <span className="min-w-0">
                        {warnWords(x.w)}
                        {x.names.length ? (
                          <span className="text-muted-foreground">
                            {' '}
                            {t('importer.forNames', {
                              names: [...new Set(x.names)].slice(0, 8).join(', '),
                              more: Math.max(0, new Set(x.names).size - 8),
                            })}
                          </span>
                        ) : null}
                      </span>
                    </li>
                  ))}
                </ul>
              </Section>
            ) : null}
            <AsYaml p={p} />
          </>
        }
      />
    </>
  );
}

/** compose folders: nothing to call, so what a person does before deploying from Vigil */
function Checklist({ p }: { p: Preview }) {
  return (
    <Section id="import-checklist" title={t('importer.checklist')} description={t('importer.checklistLine')}>
      <ul className="grid gap-2">
        {(['files', 'noDeploy', 'noDelete', 'stopTool'] as const).map((c) => (
          <li key={c} className="flex items-start gap-2 text-ui">
            <CheckCircleIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            <span>{tk(`importer.check.${c}`, { folder: p.folder?.path ?? '' })}</span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

/** the old tool stops managing what came over: per row, on by default */
function HandOver({ p, busy, onHandOver }: { p: Preview; busy: boolean; onHandOver: (run: string) => void }) {
  const rows = handable(p);
  const handed = new Set(p.handed ?? []);
  const [on, setOn] = useState<Record<string, boolean>>(() => Object.fromEntries(rows.map((o) => [o.row, true])));
  const chosen = rows.filter((o) => on[o.row] && !handed.has(o.row)).map((o) => o.row);
  return (
    <FormSection
      id="import-hand-over"
      title={t('importer.handOver')}
      description={t('importer.handOverLine', { tool: toolName(p.source) })}
      actions={
        // every one handed over: nothing is left to do here
        busy || rows.some((o) => !handed.has(o.row)) ? (
          <ExecButton
            name="HandOverImport"
            params={{ session: p.session, rows: chosen }}
            variant="default"
            icon={<SwapHorizontalIcon aria-hidden="true" />}
            label={busy ? t('importer.handingOver') : t('importer.handOverN', { n: chosen.length })}
            disabled={!chosen.length && !busy}
            why={t('importer.chooseToHandOver')}
            busy={busy}
            onStarted={(u) => onHandOver(u.id)}
          />
        ) : undefined
      }
    >
      {rows.map((o) => {
        const r = p.rows.find((x) => x.id === o.row)!;
        const done = handed.has(o.row);
        return (
          <div key={o.row} data-row={o.row} className="flex min-w-0 items-center gap-3 px-5 py-3">
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">{r.name}</span>
                <Chip tone="quiet">{kindWords(r.kind)}</Chip>
              </span>
              <span className="text-ui text-muted-foreground">{done ? t('importer.handedOver') : t('importer.handOverHelp')}</span>
            </span>
            {done ? (
              <CheckCircleIcon aria-label={t('importer.handedOver')} className="size-4 shrink-0 text-success-text" />
            ) : (
              <Switch
                aria-label={t('importer.stopManaging', { name: r.name })}
                checked={!!on[o.row]}
                onCheckedChange={(v) => setOn((x) => ({ ...x, [o.row]: v }))}
              />
            )}
          </div>
        );
      })}
    </FormSection>
  );
}

/** the servers the import made or matched: whether Vigil's agent is on each, and the command that installs it */
function Servers({ p }: { p: Preview }) {
  const list = useList('Server');
  const servers = p.servers ?? [];
  // the store follows each server live: an agent that connects shows at once
  const connected = (s: ImportServer) => s.connected || list.find((x) => x.id === s.server_id)?.state === 'Ok';
  const waiting = servers.some((s) => !connected(s));
  // one onboarding key for this page, made when the person asks for the command (never by opening the page: each one
  // admits agents for a day)
  const [onboarding, setOnboarding] = useState<{ id: string; key: string } | null>(null);
  const [making, setMaking] = useState(false);
  const core = useRead(() => read('GetCoreInfo'), waiting ? [] : null);
  const makeKey = async () => {
    if (onboarding || making) return;
    setMaking(true);
    try {
      setOnboarding(
        await write('CreateOnboardingKey', {
          name: t('importer.onboardingName', { tool: toolName(p.source) }),
          expires: Date.now() + 24 * 3600_000,
        }),
      );
    } catch (e) {
      if (!(e instanceof ApprovalWaits))
        toast.error(t('importer.noCommand'), { description: e instanceof ApiError ? e.message : String(e) });
    } finally {
      setMaking(false);
    }
  };
  const coreAddress = (core.value?.public_url || location.origin).replace(/^http/, 'ws');
  // the same command as Servers › Connect a server gives: the agent's image at this Core's version, the name as one word
  const command = (name: string) =>
    outboundAgentCommand({
      head: t('server.dockerRunDNameVigil'),
      core_address: coreAddress,
      key: onboarding!.key,
      name,
      public_key: core.value?.public_key,
      image: agentImage(core.value),
    });
  return (
    <FormSection
      id="import-servers"
      title={t('importer.servers')}
      description={t('importer.serversLine')}
      actions={
        waiting && !onboarding ? (
          <Button variant="outline" size="sm" data-act="show-command" working={making} onClick={() => void makeKey()}>
            <TerminalIcon aria-hidden="true" />
            {t('importer.showCommand')}
          </Button>
        ) : undefined
      }
    >
      {core.fault ? (
        <div className="p-3">
          <FaultNotice of={core} />
        </div>
      ) : null}
      {servers.map((s) => {
        const on = connected(s);
        return (
          <div key={s.server_id} data-server={s.name} className="grid min-w-0 gap-3 px-5 py-3">
            <span className="flex min-w-0 items-center gap-3">
              <span className="grid min-w-0 flex-1 gap-0.5">
                <span className="font-medium text-foreground">{s.name}</span>
                <span className="text-ui text-muted-foreground">
                  {on ? t('importer.agentConnected') : t('importer.agentWaiting', { at: s.was_at || '—' })}
                </span>
              </span>
              <Chip tone={on ? undefined : 'warn'}>{on ? t('importer.connected') : t('importer.notYet')}</Chip>
            </span>
            {!on && onboarding ? (
              <span className="grid gap-1.5">
                <span className="flex items-center justify-between gap-2 text-meta text-muted-foreground">
                  {t('importer.onTheHost')}
                  <CopyButton
                    value={command(s.name)}
                    size="xs"
                    variant="outline"
                    copiedLabel={t('parts.copied')}
                    failedLabel={t('login.copyFailed')}
                  >
                    {t('settings.copyTheCommand')}
                  </CopyButton>
                </span>
                <CodeBlock label={t('importer.onTheHost')}>{command(s.name)}</CodeBlock>
              </span>
            ) : null}
          </div>
        );
      })}
    </FormSection>
  );
}

/** what was imported, as blueprint files: a download */
function AsYaml({ p }: { p: Preview }) {
  const [exporting, setExporting] = useState(false);
  const download = async () => {
    if (exporting) return;
    setExporting(true);
    const targets = (p.outcomes ?? [])
      .filter((o) => o.target && DECLARED.has(o.target.type))
      .map((o) => ({ type: o.target!.type as 'App', id: o.target!.id }));
    try {
      const r = await read('ExportResources', { targets });
      if (!r.yaml) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([r.yaml], { type: 'application/yaml' }));
      a.download = `vigil-from-${p.source}.yaml`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    } catch (e) {
      toast.error(t('importer.notExported'), { description: e instanceof ApiError ? e.message : String(e) });
    } finally {
      setExporting(false);
    }
  };
  return (
    <FormSection
      id="import-yaml"
      title={t('importer.asYaml')}
      description={t('importer.asYamlLine')}
      actions={
        <Button variant="outline" size="sm" data-act="download-yaml" working={exporting} onClick={() => void download()}>
          <DownloadIcon aria-hidden="true" />
          {t('importer.downloadYaml')}
        </Button>
      }
    />
  );
}
