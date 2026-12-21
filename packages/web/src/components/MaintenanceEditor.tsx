/**
 * Maintenance windows (Daily / Weekly / OneTime, each in its own time zone): while one is open, alerts are still
 * recorded but none is sent. Notification channels, servers and swarms each keep their own list.
 *
 *   <MaintenanceEditor value={d.draft.maintenance_windows ?? []} onChange={(ws) => d.set('maintenance_windows', ws)} what={t('parts.thisServerSubject')} />
 *   openWindows(ws)    how many of them are open now (a tab's mark)
 *   windowWords(w)     "Every day at 02:00 for 1 h (Europe/Berlin)"
 *
 * The windows are one group, divided by hairlines; each says when it is in words, and "open now" in amber. For someone
 * who may only view (`useCanChange`), each window is its words and nothing to change. An app's update windows use the
 * same list (`empty`: what none means there; `openIcon`: the mark of an open one).
 */
import { useRef } from 'react';
import { inMaintenance, type MaintenanceWindow } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { Combobox, ComboboxContent, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from '@/etro/ui/combobox';
import { Input } from '@/etro/ui/input';
import { NumberField, NumberFieldDecrement, NumberFieldGroup, NumberFieldIncrement, NumberFieldInput } from '@/etro/ui/number-field';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Switch } from '@/etro/ui/switch';
import { BellOffIcon, CalendarClockIcon, PlusIcon, TrashIcon } from '@/etro/ui/icons';
import type { Icon } from '../lib/icons';
import { cn } from '@/etro/lib/utils';
import { duration } from '../lib/format';
import { useCanChange } from '../lib/access';
import { t, locale } from '../i18n';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const ZONES = (() => {
  try {
    return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf('timeZone');
  } catch {
    return ['UTC'];
  }
})();
const pad = (n: number) => String(n).padStart(2, '0');

/** "Every day at 02:00 for 1 h (Europe/Berlin)" */
export function windowWords(w: MaintenanceWindow) {
  const at = `${pad(w.hour)}:${pad(w.minute)}`;
  const len = duration(w.duration_minutes * 60_000);
  const when =
    w.schedule_type === 'Daily'
      ? t('parts.everyDayAtAt', { at })
      : w.schedule_type === 'Weekly'
        ? t('parts.everyDayOfWeekAt', { day_of_week: w.day_of_week, at })
        : t('parts.dateAtAt', { date: w.date || t('parts.someDay'), at });
  return t('parts.whenForLenTimezone', { when, len, timezone: w.timezone || t('parts.coreSZone') });
}

/** How many of these windows are open right now (enabled ones only). */
export const openWindows = (ws: MaintenanceWindow[] | undefined) => (ws ?? []).filter((w) => w.enabled && inMaintenance(w)).length;

/** A field's label above it. */
function Labelled({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <label className={cn('grid min-w-0 gap-1', className)}>
      <span className="text-meta text-muted-foreground">{label}</span>
      {children}
    </label>
  );
}

/** The list of windows, each editable, with a way to add one; `what` names what they silence ("This server"). */
export function MaintenanceEditor(p: {
  value: MaintenanceWindow[];
  onChange: (ws: MaintenanceWindow[]) => void;
  what: string;
  /** what no window means, when it is not that nothing is silenced */
  empty?: string;
  /** an open window's mark (default: alerts silenced) */
  openIcon?: Icon;
}) {
  const canChange = useCanChange();
  // each window keeps its own key while it is edited (an edit makes a new object; a removal moves the indices)
  const seq = useRef(0);
  const ids = useRef<string[]>([]);
  while (ids.current.length < p.value.length) ids.current.push(`mw-${seq.current++}`);
  if (ids.current.length > p.value.length) ids.current = ids.current.slice(0, p.value.length);
  const put = (i: number, patch: Partial<MaintenanceWindow>) => p.onChange(p.value.map((w, j) => (j === i ? { ...w, ...patch } : w)));
  const remove = (i: number) => {
    ids.current = ids.current.filter((_, j) => j !== i);
    p.onChange(p.value.filter((_, j) => j !== i));
  };
  const add = () =>
    p.onChange([
      ...p.value,
      {
        name: '',
        description: '',
        schedule_type: 'Weekly',
        day_of_week: 'Sunday',
        date: '',
        hour: 2,
        minute: 0,
        duration_minutes: 60,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        enabled: true,
      },
    ]);
  return (
    <div className="grid gap-3">
      {p.value.length ? (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {p.value.map((w, at) => {
            const open = w.enabled && inMaintenance(w);
            const named = w.name || t('parts.windowN2', { n: at + 1 });
            const Mark = open ? (p.openIcon ?? BellOffIcon) : CalendarClockIcon;
            return (
              <li key={ids.current[at]} data-open={open || undefined} className="grid gap-3 p-3">
                <div className="flex min-w-0 items-center gap-2.5">
                  <Mark aria-hidden="true" className={cn('size-4 shrink-0', open ? 'text-warning-text' : 'text-muted-foreground')} />
                  {canChange ? (
                    <>
                      <Input
                        size="sm"
                        aria-label={t('parts.name')}
                        className="min-w-0 flex-1"
                        value={w.name}
                        placeholder={t('parts.windowN', { n: at + 1 })}
                        onChange={(e) => put(at, { name: e.currentTarget.value })}
                      />
                      <label className="flex shrink-0 items-center gap-2 text-ui text-muted-foreground">
                        <Switch checked={w.enabled} onCheckedChange={(v) => put(at, { enabled: v })} />
                        {t('parts.on2')}
                      </label>
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={t('parts.removeName', { name: named })}
                        title={t('parts.removeName', { name: named })}
                        onClick={() => remove(at)}
                      >
                        <TrashIcon aria-hidden="true" />
                      </Button>
                    </>
                  ) : (
                    <>
                      <span className="min-w-0 flex-1 truncate font-medium">{w.name || t('parts.windowN', { n: at + 1 })}</span>
                      {w.enabled ? null : <span className="shrink-0 text-ui text-muted-foreground">{t('parts.windowTurnedOff')}</span>}
                    </>
                  )}
                </div>
                <p className="text-ui text-muted-foreground">
                  {windowWords(w)}
                  {open ? <span className="text-warning-text"> {t('parts.openNow')}</span> : null}
                </p>
                {canChange ? (
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-[auto_minmax(9rem,1fr)_8rem_10rem_minmax(12rem,1.4fr)]">
                    <Labelled label={t('parts.repeats')}>
                      <SegmentedControl
                        size="sm"
                        aria-label={t('parts.repeats')}
                        value={w.schedule_type}
                        onValueChange={(v) => put(at, { schedule_type: v as MaintenanceWindow['schedule_type'] })}
                      >
                        <SegmentedControlItem value="Daily">{t('parts.daily')}</SegmentedControlItem>
                        <SegmentedControlItem value="Weekly">{t('parts.weekly')}</SegmentedControlItem>
                        <SegmentedControlItem value="OneTime">{t('parts.once')}</SegmentedControlItem>
                      </SegmentedControl>
                    </Labelled>
                    {w.schedule_type === 'Weekly' ? (
                      <Labelled label={t('parts.day')}>
                        <Select<string>
                          items={DAYS.map((x) => ({ value: x, label: t('parts.dayName', { day: x }) }))}
                          value={w.day_of_week}
                          onValueChange={(v) => v !== null && put(at, { day_of_week: v })}
                        >
                          <SelectTrigger size="sm" className="w-full">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {DAYS.map((x) => (
                              <SelectItem key={x} value={x}>
                                {t('parts.dayName', { day: x })}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </Labelled>
                    ) : w.schedule_type === 'OneTime' ? (
                      <Labelled label={t('parts.date')}>
                        <Input
                          size="sm"
                          type="date"
                          className="font-mono"
                          value={w.date}
                          onChange={(e) => put(at, { date: e.currentTarget.value })}
                        />
                      </Labelled>
                    ) : (
                      <span className="hidden xl:block" />
                    )}
                    <Labelled label={t('parts.starts')}>
                      <Input
                        size="sm"
                        type="time"
                        className="font-mono tabular-nums"
                        value={`${pad(w.hour)}:${pad(w.minute)}`}
                        onChange={(e) => {
                          const [h, m] = e.currentTarget.value.split(':').map((x) => parseInt(x, 10) || 0);
                          put(at, { hour: Math.min(23, h ?? 0), minute: Math.min(59, m ?? 0) });
                        }}
                      />
                    </Labelled>
                    <Labelled label={t('parts.lasts')}>
                      <span className="flex items-center gap-2">
                        <NumberField
                          // in the person's language ("1.440" in German), not the browser's
                          locale={locale()}
                          value={w.duration_minutes}
                          onValueChange={(v) => put(at, { duration_minutes: Math.max(1, v ?? 60) })}
                          min={1}
                          step={15}
                          className="w-full"
                        >
                          <NumberFieldGroup>
                            <NumberFieldDecrement />
                            <NumberFieldInput aria-label={t('parts.lasts')} />
                            <NumberFieldIncrement />
                          </NumberFieldGroup>
                        </NumberField>
                        <span className="text-ui text-muted-foreground">{t('parts.min')}</span>
                      </span>
                    </Labelled>
                    <Labelled label={t('parts.timeZone')}>
                      <Combobox<string>
                        items={ZONES}
                        value={w.timezone || null}
                        onValueChange={(v) => put(at, { timezone: (v as string | null) ?? '' })}
                      >
                        <ComboboxInput size="sm" placeholder={t('parts.coreSZone')} aria-label={t('parts.timeZone')} />
                        <ComboboxContent>
                          <ComboboxEmpty>{t('parts.noZoneMatches')}</ComboboxEmpty>
                          <ComboboxList>
                            {(z: string) => (
                              <ComboboxItem key={z} value={z}>
                                {z}
                              </ComboboxItem>
                            )}
                          </ComboboxList>
                        </ComboboxContent>
                      </Combobox>
                    </Labelled>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="text-ui text-muted-foreground">{p.empty ?? t('parts.noWindowsWhatSendsAt', { what: p.what })}</p>
      )}
      {canChange ? (
        <div>
          <Button variant="outline" size="sm" onClick={add}>
            <PlusIcon aria-hidden="true" />
            {t('parts.addAWindow')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
