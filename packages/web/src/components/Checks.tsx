/**
 * Checks on an app's page: each with its state, its last response time, a sparkline of its recent answers and a
 * "Run now"; and the checks editor for Settings (add, edit, remove). The list is read again every 10 seconds while the
 * page is in view, and at once when an alert about the target arrives.
 */
import { useState } from 'react';
import { Button } from '@/etro/ui/button';
import { NumberField, NumberFieldDecrement, NumberFieldGroup, NumberFieldIncrement, NumberFieldInput } from '@/etro/ui/number-field';
import { Roll } from '@/etro/ui/roll';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Sparkline } from '@/etro/ui/sparkline';
import { StatusMark, type MarkStatus } from '@/etro/ui/status-mark';
import { Switch } from '@/etro/ui/switch';
import { CheckCircleIcon, ChevronDownIcon, PlusIcon, TrashIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { type ReadResult, read } from '../lib/api';
import { ago, duration, tick } from '../lib/format';
import { store } from '../lib/store';
import { useRead } from '../lib/reads';
import { useValue } from '../lib/signal';
import { ALERT_WORDS } from '../lib/alert-words';
import { probeError } from '../lib/alert-said';
import { ExecButton } from './run';
import { FormRow, FormSection, TextField, type Draft } from './ConfigForm';
import { Section } from './page';
import { FaultNotice } from './FaultNotice';
import { stateWord } from './StateMark';
import { t, lower, locale } from '../i18n';

type CheckView = Extract<ReadResult<'ListChecks'>[number], { target: string }>;
/** a check's status as a state's mark and word */
const MARK: Record<CheckView['status'], [MarkStatus, string]> = {
  Up: ['healthy', 'Up'],
  Down: ['failed', 'Down'],
  Failing: ['unhealthy', 'Failing'],
  Pending: ['idle', 'NotRun'],
  Paused: ['paused', 'Paused'],
  Held: ['unhealthy', 'Held'],
};

/** "3 up, 1 down": the checks in a few words. */
function checksInWords(xs: { status: string }[]) {
  const n = (s: string) => xs.filter((x) => x.status === s).length;
  return [
    n('Up') && t('parts.nUp', { n: n('Up') }),
    n('Failing') && t('parts.nFailing', { n: n('Failing') }),
    n('Down') && t('parts.nDown', { n: n('Down') }),
    n('Pending') && t('parts.nNotRunYet', { n: n('Pending') }),
    n('Paused') && t('parts.nPaused', { n: n('Paused') }),
    n('Held') && t('parts.nHeld', { n: n('Held') }),
  ]
    .filter(Boolean)
    .join(', ');
}

/** A target's checks, live. Nothing at all when it has none. */
export function ChecksSection(p: { id: string; canExec: boolean; count: number }) {
  // an alert about this target (a check failing, recovering) reads the list again at once
  const alerts = useValue(store.alerts)
    .filter((a) => a.target?.id === p.id)
    .map((a) => a.id)
    .join();
  const checks = useRead(
    async () => (await read('ListChecks', { app: p.id })).filter((c): c is CheckView => 'recent' in c),
    [p.id, p.count, alerts],
    {
      pollMs: 10_000,
      fallback: [],
    },
  );
  useValue(tick);
  const list = checks.value ?? [];
  return (
    <Section title={t('parts.checks')} description={checksInWords(list)} flush>
      <FaultNotice of={checks} />
      <ul className="grid divide-y divide-border">
        {list.map((c) => {
          const [mark, state] = MARK[c.status];
          const why = c.held ?? probeError(c.last?.error);
          return (
            <li
              key={c.name}
              className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-5 py-3 min-[900px]:grid-cols-[minmax(8rem,1fr)_minmax(0,1.4fr)_8rem_4.5rem_minmax(0,1.6fr)_auto]"
            >
              <span className="inline-flex min-w-0 items-center gap-2 text-ui font-medium">
                <StatusMark status={mark} labels={{ [mark]: stateWord(state) }} showLabel={false} title={stateWord(state)} />
                <span className="truncate">{c.name}</span>
              </span>
              <span
                className="min-w-0 truncate font-mono text-meta text-muted-foreground max-[899px]:order-last max-[899px]:col-span-2"
                title={c.target}
              >
                {c.kind === 'tcp' ? 'TCP ' : ''}
                {c.target}
              </span>
              <span className="hidden min-w-0 min-[900px]:block">
                {c.recent.length > 1 ? (
                  <Sparkline
                    data={c.recent.map((x) => (x.ok ? (x.ms ?? 0) : 0))}
                    label={t('parts.nameResponseTimesOfThe', { name: c.name, recentCount: c.recent.length })}
                    height={24}
                    locale={locale()}
                  />
                ) : (
                  <span className="text-meta text-muted-foreground">
                    {c.status === 'Paused' ? t('parts.paused') : c.status === 'Held' ? t('parts.held') : t('parts.noAnswersYet')}
                  </span>
                )}
              </span>
              <span className="hidden text-ui tabular-nums min-[900px]:block">
                {c.last?.ok && c.last.ms !== null ? (
                  <Roll k={c.last.ms} nowrap>
                    {duration(c.last.ms)}
                  </Roll>
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </span>
              <span className="min-w-0 text-meta tabular-nums max-[899px]:col-span-2" title={why}>
                {c.held ? (
                  <>
                    <span className="text-warning-text">{t('parts.notProbedHeld', { held: c.held })}</span>
                    <span className="text-muted-foreground"> · </span>
                  </>
                ) : c.last && !c.last.ok ? (
                  <>
                    <span className={c.status === 'Down' ? 'text-destructive-text' : 'text-warning-text'}>
                      {probeError(c.last.error) ?? t('parts.failed2')}
                    </span>
                    <span className="text-muted-foreground"> · </span>
                  </>
                ) : null}
                <span className="text-muted-foreground">
                  {[
                    c.uptime_24h !== undefined ? t('parts.uptimeToday', { pct: c.uptime_24h }) : '',
                    c.cert_days !== undefined
                      ? c.cert_days < 0
                        ? t('parts.certExpired')
                        : t('parts.certDays', { days: c.cert_days })
                      : '',
                    c.last ? ago(c.last.ts) : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              {p.canExec ? (
                <ExecButton
                  name="RunCheck"
                  params={{ app: p.id, name: c.name }}
                  label={t('parts.runNow')}
                  size="xs"
                  variant="ghost"
                  className="row-start-1 justify-self-end max-[899px]:col-start-2 min-[900px]:col-start-6"
                />
              ) : null}
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

// ---------------------------------------------------------------- the editor (Settings)
type Check = ReadResult<'GetApp'>['config']['checks'][number];
const BLANK: Check = {
  name: '',
  kind: 'http',
  url: '',
  host: '',
  port: 0,
  expect: '200-399',
  keyword: '',
  keyword_absent: false,
  interval_s: 60,
  timeout_s: 10,
  retries: 1,
  tls_warn_days: 14,
  tls_verify: true,
  enabled: true,
};

/** Add, change and remove a target's checks (they save with the rest of Settings). */
export function ChecksEditor(p: { d: Pick<Draft, 'draft' | 'set'> }) {
  const list: Check[] = p.d.draft.checks ?? [];
  const put = (i: number, patch: Partial<Check>) =>
    p.d.set(
      'checks',
      list.map((c, j) => (j === i ? { ...c, ...patch } : c)),
    );
  const [open, setOpen] = useState<number | null>(null);
  const add = () => {
    const names = new Set(list.map((c) => c.name));
    let name = 'web';
    for (let n = 2; names.has(name); n++) name = `web-${n}`;
    p.d.set('checks', [...list, { ...BLANK, name }]);
    setOpen(list.length);
  };
  const remove = (i: number) => {
    p.d.set(
      'checks',
      list.filter((_, j) => j !== i),
    );
    setOpen(null);
  };
  return (
    <FormSection
      title={t('parts.checks')}
      description={t('parts.uptimeChecksOfWhatV', {
        v: t('parts.theApp'),
        toLowerCase: lower(ALERT_WORDS.CheckFailing!),
        toLowerCase2: lower(ALERT_WORDS.CertificateExpiring!),
      })}
    >
      {list.map((c, i) => (
        <div key={i} className="grid min-w-0">
          <button
            type="button"
            aria-expanded={open === i}
            onClick={() => setOpen(open === i ? null : i)}
            className="flex min-w-0 items-center gap-2.5 px-5 py-3 text-left text-ui outline-none hover:bg-accent/50 focus-visible:focus-ring"
          >
            <CheckCircleIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <b className="font-medium">{c.name || t('parts.unnamed')}</b>
            <span className="min-w-0 flex-1 truncate font-mono text-meta text-muted-foreground">
              {c.kind === 'tcp' ? `${c.host || 'host'}:${c.port || 'port'}` : c.url || t('parts.noUrlYet')}
            </span>
            <span className="text-meta text-muted-foreground">
              {c.enabled ? t('parts.everyIntervalSS', { interval_s: c.interval_s }) : t('parts.off')}
            </span>
            <ChevronDownIcon
              aria-hidden="true"
              className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open === i && 'rotate-180')}
            />
          </button>
          {open === i ? (
            <div className="grid min-w-0 border-t border-border bg-muted/30 [&>*+*]:border-t [&>*+*]:border-border">
              <FormRow label={t('parts.name')}>
                <TextField ariaLabel={t('parts.name')} value={c.name} onInput={(v) => put(i, { name: v })} placeholder={t('parts.web')} />
              </FormRow>
              <FormRow label={t('parts.kind')}>
                <SegmentedControl<'http' | 'tcp'>
                  size="sm"
                  aria-label={t('parts.kind')}
                  value={c.kind}
                  onValueChange={(v) => put(i, { kind: v })}
                >
                  <SegmentedControlItem value="http">HTTP</SegmentedControlItem>
                  <SegmentedControlItem value="tcp">TCP</SegmentedControlItem>
                </SegmentedControl>
              </FormRow>
              {c.kind === 'http' ? (
                <>
                  <FormRow label="URL" description={t('parts.nameTakesAVariableOr')} layout="stack">
                    <TextField
                      ariaLabel="URL"
                      value={c.url}
                      onInput={(v) => put(i, { url: v })}
                      placeholder="https://app.example.com/health"
                      mono
                      type="url"
                    />
                  </FormRow>
                  <FormRow label={t('parts.answersThatPass')}>
                    <TextField
                      ariaLabel={t('parts.answersThatPass')}
                      value={c.expect}
                      onInput={(v) => put(i, { expect: v })}
                      placeholder="200-399"
                      mono
                    />
                  </FormRow>
                  <FormRow
                    label={t('parts.keyword')}
                    description={c.keyword_absent ? t('parts.thePageMustNotHold') : t('parts.thePageMustHoldIt')}
                  >
                    <TextField
                      ariaLabel={t('parts.keyword')}
                      value={c.keyword}
                      onInput={(v) => put(i, { keyword: v })}
                      placeholder={t('parts.ok')}
                    />
                  </FormRow>
                  {c.keyword ? (
                    <FormRow label={t('parts.failWhenItIsThere')} dependent>
                      <Switch
                        aria-label={t('parts.failWhenItIsThere')}
                        checked={!!c.keyword_absent}
                        onCheckedChange={(v) => put(i, { keyword_absent: v })}
                      />
                    </FormRow>
                  ) : null}
                  <FormRow label={t('parts.warnBeforeTheCertificateEnds')} description={t('parts.days0NeverWarns')}>
                    <Num
                      label={t('parts.warnBeforeTheCertificateEnds')}
                      value={c.tls_warn_days}
                      onChange={(v) => put(i, { tls_warn_days: v ?? 0 })}
                      min={0}
                      max={365}
                      suffix="d"
                    />
                  </FormRow>
                  <FormRow label={t('parts.checkTheCertificate')} description={t('parts.offForASelfSigned')}>
                    <Switch
                      aria-label={t('parts.checkTheCertificate')}
                      checked={!!c.tls_verify}
                      onCheckedChange={(v) => put(i, { tls_verify: v })}
                    />
                  </FormRow>
                </>
              ) : (
                <>
                  <FormRow label={t('parts.host')}>
                    <TextField
                      ariaLabel={t('parts.host')}
                      value={c.host}
                      onInput={(v) => put(i, { host: v })}
                      placeholder={t('parts.localhost')}
                      mono
                    />
                  </FormRow>
                  <FormRow label={t('parts.port')}>
                    <Num label={t('parts.port')} value={c.port} onChange={(v) => put(i, { port: v ?? 0 })} min={1} max={65535} />
                  </FormRow>
                </>
              )}
              <FormRow label={t('parts.every')}>
                <Num
                  label={t('parts.every')}
                  value={c.interval_s}
                  onChange={(v) => put(i, { interval_s: v ?? 60 })}
                  min={5}
                  max={86400}
                  suffix="s"
                />
              </FormRow>
              <FormRow label={t('parts.giveUpAfter')}>
                <Num
                  label={t('parts.giveUpAfter')}
                  value={c.timeout_s}
                  onChange={(v) => put(i, { timeout_s: v ?? 10 })}
                  min={1}
                  max={120}
                  suffix="s"
                />
              </FormRow>
              <FormRow label={t('parts.failuresForgiven')} description={t('parts.failedProbesInARow')}>
                <Num label={t('parts.failuresForgiven')} value={c.retries} onChange={(v) => put(i, { retries: v ?? 0 })} min={0} max={10} />
              </FormRow>
              <FormRow label={t('parts.on2')}>
                <Switch aria-label={t('parts.on2')} checked={!!c.enabled} onCheckedChange={(v) => put(i, { enabled: v })} />
              </FormRow>
              <div className="flex justify-end px-5 py-2 in-data-readonly:hidden">
                <Button variant="ghost" size="xs" className="text-destructive-text" onClick={() => remove(i)}>
                  <TrashIcon aria-hidden="true" />
                  {t('parts.removeThisCheck')}
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      ))}
      <div className="flex px-5 py-2 in-data-readonly:hidden">
        <Button variant="ghost" size="xs" onClick={add}>
          <PlusIcon aria-hidden="true" />
          {t('parts.addACheck')}
        </Button>
      </div>
    </FormSection>
  );
}

/** a number with its unit after it ("60 s") */
function Num(p: { label: string; value: number; onChange: (v: number | null) => void; min: number; max: number; suffix?: string }) {
  return (
    <>
      <NumberField locale={locale()} value={p.value} onValueChange={p.onChange} min={p.min} max={p.max} className="w-40">
        <NumberFieldGroup>
          <NumberFieldDecrement />
          <NumberFieldInput aria-label={p.label} />
          <NumberFieldIncrement />
        </NumberFieldGroup>
      </NumberField>
      {p.suffix ? <span className="text-ui text-muted-foreground">{p.suffix}</span> : null}
    </>
  );
}
