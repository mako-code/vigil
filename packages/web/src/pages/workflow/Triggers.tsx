/**
 * What starts a workflow besides a person: its schedules (in English or cron, each in a zone of its own or Core's, each
 * on or off, one switch for all; the next runs beside them as they are typed), an alert each time a schedule starts it,
 * its events (a deploy that went well or failed, an alert opened, Core starting, narrowed by kind and name) and its
 * push webhook. One save bar for all of it.
 */
import { ALERT_TYPES, nextRuns, RESOURCE_TYPES, WORKFLOW_EVENTS, type ResourceType } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { MultiSelect, MultiSelectContent, MultiSelectItem, MultiSelectList } from '@/etro/ui/multi-select';
import { SelectionInput } from '@/components/SelectionInput';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Switch } from '@/etro/ui/switch';
import { AlarmIcon, ClockIcon, CloseIcon, PlusIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { kindName } from '../../lib/kinds';
import { cronInZone, cronWords, zoneOf } from '../../lib/schedule-words';
import { ALERT_WORDS } from '../../lib/alert-words';
import { useCanChange } from '../../lib/access';
import { Columns, Section } from '../../components/page';
import { BoolRow, FormSection, ReadOnlyFence, SaveBar, TextField, useDraft } from '../../components/ConfigForm';
import { Countdown, WebhookRows } from '../../components/RunParts';
import { eventWords, hookVerbs, META, type Ev, type Sched, type WorkflowConfig } from './model';
import { unreadWords } from '../../components/NewFlow';
import { fmt, lower, t } from '../../i18n';

/** the kinds a deploy can be of (the executions that deploy one thing) */
const DEPLOY_TYPES = [
  ...new Set(
    Object.entries(META)
      .filter(([op, m]) => /^Deploy/.test(op) && !m.batch && m.target !== 'System')
      .map(([, m]) => m.target as ResourceType),
  ),
];

type Draft = {
  schedules: Sched[];
  schedules_enabled: boolean;
  alert_on_schedule: boolean;
  events: Ev[];
  webhook_enabled: boolean;
  webhook_secret: string;
};

/** a choice from a few, as Etro's select draws it */
function Choose<T extends string>({
  value,
  onChange,
  options,
  label,
  className,
}: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  label: string;
  className?: string;
}) {
  return (
    <Select<T> items={options} value={value} onValueChange={(v) => v !== null && onChange(v)}>
      <SelectTrigger aria-label={label} className={cn('w-44 max-w-full', className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** One schedule: English or cron, its words (what it reads as, or why it cannot be read), its zone, on or off. */
function ScheduleRow({ s, set, remove }: { s: Sched; set: (patch: Partial<Sched>) => void; remove: () => void }) {
  const text = s.schedule.trim();
  const preview = text ? nextRuns(s.format ?? 'English', text, zoneOf(s.timezone), 1) : null;
  const said =
    (preview && unreadWords(preview)) ??
    (preview ? cronWords(preview.cron!) : s.format === 'Cron' ? t('workflow.cronLine') : t('workflow.englishLine'));
  return (
    <div className="grid gap-2 px-5 py-3 @[700px]:grid-cols-[auto_minmax(0,1fr)_minmax(10rem,14rem)_auto] @[700px]:items-start">
      <SegmentedControl
        aria-label={t('workflow.format')}
        size="sm"
        value={s.format ?? 'English'}
        onValueChange={(v) => set({ format: v as Sched['format'] })}
      >
        <SegmentedControlItem value="English">{t('workflow.english')}</SegmentedControlItem>
        <SegmentedControlItem value="Cron">{t('workflow.cron')}</SegmentedControlItem>
      </SegmentedControl>
      <span className="grid min-w-0 gap-1">
        <TextField
          ariaLabel={t('workflow.schedule')}
          value={s.schedule}
          onInput={(v) => set({ schedule: v })}
          placeholder={s.format === 'Cron' ? t('workflow.cronExample') : t('workflow.englishExample')}
          mono={s.format === 'Cron'}
          invalid={!!preview?.error}
        />
        <span className={cn('text-meta', preview?.error ? 'text-warning-text' : 'text-muted-foreground')}>{said}</span>
      </span>
      <TextField
        ariaLabel={t('workflow.timeZone')}
        value={s.timezone}
        onInput={(v) => set({ timezone: v })}
        placeholder={zoneOf('')}
        mono
      />
      {/* on and remove together, on one line however narrow the card */}
      <span className="flex h-8 items-center gap-1">
        <Switch aria-label={t('workflow.scheduleOn')} checked={s.enabled} onCheckedChange={(v) => set({ enabled: v })} />
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('workflow.removeSchedule')}
          className="in-data-readonly:hidden"
          onClick={remove}
        >
          <CloseIcon aria-hidden="true" />
        </Button>
      </span>
    </div>
  );
}

/** One event: what happens, on what kind and names (an alert: which types), on or off. */
function EventRow({ e, set, remove }: { e: Ev; set: (patch: Partial<Ev>) => void; remove: () => void }) {
  const types = [
    { value: '', label: t('workflow.anyKind') },
    ...(e.on === 'alert_opened' ? [...RESOURCE_TYPES] : DEPLOY_TYPES).map((it) => ({ value: it, label: kindName(it) })),
  ];
  const alertOpts = ALERT_TYPES.map((a) => ({ value: a as string, label: ALERT_WORDS[a] ?? a }));
  const labelOf = (v: unknown) => alertOpts.find((o) => o.value === v)?.label ?? String(v);
  return (
    <div className="flex min-w-0 flex-wrap items-start gap-2 px-5 py-3">
      <Choose
        label={t('workflow.when')}
        className="w-60"
        value={e.on}
        onChange={(v) => set({ on: v })}
        options={WORKFLOW_EVENTS.map((x) => ({ value: x, label: eventWords({ on: x, type: '', names: '', alert_types: [] }) }))}
      />
      {e.on !== 'core_started' ? (
        <>
          <Choose label={t('workflow.onWhatKind')} value={e.type} onChange={(v) => set({ type: v })} options={types} className="w-40" />
          <TextField
            ariaLabel={t('workflow.namesToMatch')}
            value={e.names}
            onInput={(v) => set({ names: v })}
            placeholder={t('workflow.anyName')}
            mono
            className="w-36"
          />
        </>
      ) : null}
      {e.on === 'alert_opened' ? (
        <MultiSelect<string>
          items={alertOpts.map((o) => o.value)}
          value={e.alert_types}
          onValueChange={(v) => set({ alert_types: v })}
          itemToStringLabel={labelOf}
        >
          <SelectionInput
            getChipLabel={labelOf}
            label={t('workflow.alertTypes')}
            placeholder={t('workflow.anyAlert')}
            className="min-w-56"
          />
          <MultiSelectContent>
            <MultiSelectList>
              {(v: string) => (
                <MultiSelectItem key={v} value={v}>
                  {labelOf(v)}
                </MultiSelectItem>
              )}
            </MultiSelectList>
          </MultiSelectContent>
        </MultiSelect>
      ) : null}
      <span className="ms-auto flex h-8 items-center gap-1">
        <Switch aria-label={t('workflow.eventOn')} checked={e.enabled} onCheckedChange={(v) => set({ enabled: v })} />
        <Button variant="ghost" size="icon-sm" aria-label={t('workflow.removeEvent')} className="in-data-readonly:hidden" onClick={remove}>
          <CloseIcon aria-hidden="true" />
        </Button>
      </span>
    </div>
  );
}

export function TriggersTab(p: { id: string; c: WorkflowConfig; save: (c: Record<string, unknown>) => Promise<unknown> }) {
  const d = useDraft<Draft>({
    schedules: p.c.schedules ?? [],
    schedules_enabled: p.c.schedules_enabled,
    alert_on_schedule: p.c.alert_on_schedule,
    events: p.c.events ?? [],
    webhook_enabled: p.c.webhook_enabled,
    webhook_secret: p.c.webhook_secret,
  });
  const canChange = useCanChange();
  const scheds = d.draft.schedules ?? [];
  const evs = d.draft.events ?? [];
  const setSched = (i: number, patch: Partial<Sched>) =>
    d.setDraft((x) => ({ ...x, schedules: x.schedules.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));
  const setEv = (i: number, patch: Partial<Ev>) =>
    d.setDraft((x) => ({ ...x, events: x.events.map((s, j) => (j === i ? { ...s, ...patch } : s)) }));
  return (
    <div className="grid gap-4">
      <Columns
        main={
          <>
            <FormSection title={t('workflow.schedules')} description={t('workflow.schedulesLine')}>
              <BoolRow d={d} k="schedules_enabled" label={t('workflow.runOnItsSchedules')} />
              <ReadOnlyFence>
                {scheds.map((s, i) => (
                  <ScheduleRow
                    key={i}
                    s={s}
                    set={(patch) => setSched(i, patch)}
                    remove={() => d.setDraft((x) => ({ ...x, schedules: x.schedules.filter((_, j) => j !== i) }))}
                  />
                ))}
              </ReadOnlyFence>
              {canChange ? (
                <div className="px-4 py-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      d.setDraft((x) => ({
                        ...x,
                        schedules: [...x.schedules, { format: 'English', schedule: '', timezone: '', enabled: true }],
                      }))
                    }
                  >
                    <PlusIcon aria-hidden="true" />
                    {t('workflow.addASchedule')}
                  </Button>
                </div>
              ) : null}
              <BoolRow
                d={d}
                k="alert_on_schedule"
                label={t('workflow.alertWhenAScheduleStarts')}
                line={t('workflow.alertEachTime', { alert: lower(ALERT_WORDS.ScheduleRun ?? '') })}
              />
            </FormSection>
            <FormSection title={t('workflow.events')} description={t('workflow.eventsLine')}>
              {evs.length ? null : <p className="px-5 py-3 text-ui text-muted-foreground">{t('workflow.noEventsYet')}</p>}
              <ReadOnlyFence>
                {evs.map((e, i) => (
                  <EventRow
                    key={i}
                    e={e}
                    set={(patch) => setEv(i, patch)}
                    remove={() => d.setDraft((x) => ({ ...x, events: x.events.filter((_, j) => j !== i) }))}
                  />
                ))}
              </ReadOnlyFence>
              {canChange ? (
                <div className="px-4 py-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      d.setDraft((x) => ({
                        ...x,
                        events: [...x.events, { on: 'deploy_failed', type: '', names: '', alert_types: [], enabled: true }],
                      }))
                    }
                  >
                    <PlusIcon aria-hidden="true" />
                    {t('workflow.addAnEvent')}
                  </Button>
                </div>
              ) : null}
            </FormSection>
            <WebhookRows d={d} kind="workflow" id={p.id} verbs={hookVerbs()} />
          </>
        }
        side={<NextRuns schedules={scheds} on={d.draft.schedules_enabled !== false} typed={d.dirty} />}
      />
      <SaveBar
        dirty={d.dirty}
        count={Object.keys(d.changes).length}
        onReset={d.reset}
        conflict={d.conflictBar}
        onSave={() => p.save(d.changes)}
      />
    </div>
  );
}

/** The next runs of all its schedules together, each in its zone, the first counting down. */
function NextRuns({ schedules, on, typed }: { schedules: Sched[]; on: boolean; typed: boolean }) {
  const runs = schedules
    .filter((s) => s.enabled && s.schedule.trim())
    .flatMap((s) => {
      const r = nextRuns(s.format ?? 'English', s.schedule.trim(), zoneOf(s.timezone), 5);
      return r.error
        ? []
        : r.runs.map((at) => ({ at, zone: zoneOf(s.timezone), words: cronInZone(r.cron!, zoneOf(s.timezone), at.getTime()) }));
    })
    .sort((a, b) => a.at.getTime() - b.at.getTime())
    .slice(0, 6);
  const when = (x: { at: Date; zone: string }) => fmt().zoned(x.at.getTime(), { zone: x.zone, day: true });
  return (
    <Section
      title={
        <span className="inline-flex flex-wrap items-baseline gap-x-2">
          {typed ? t('workflow.nextRunsAsTyped') : t('workflow.nextRuns')}
          {!runs.length || !on ? (
            <span className="text-ui font-normal text-muted-foreground">
              {!runs.length ? t('workflow.noScheduleByHand') : t('workflow.paused')}
            </span>
          ) : null}
        </span>
      }
      flush
    >
      {runs.length ? (
        <ol className="grid divide-y divide-border py-1">
          {runs.map((r, i) => {
            const I = i === 0 ? AlarmIcon : ClockIcon;
            return (
              <li key={`${r.at.getTime()}-${i}`} className="flex min-w-0 items-start gap-3 px-4 py-2.5 text-ui">
                <I aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                <span className="grid min-w-0 gap-0.5">
                  <span className="flex flex-wrap items-baseline gap-x-2">
                    <span className="text-foreground tabular-nums">{when(r)}</span>
                    {i === 0 && on ? <Countdown to={r.at.getTime()} className="text-muted-foreground" /> : null}
                  </span>
                  <span className="text-meta text-muted-foreground">{r.words}</span>
                </span>
              </li>
            );
          })}
        </ol>
      ) : null}
    </Section>
  );
}
