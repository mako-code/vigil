/**
 * The alert history (Alerts › History): resolved and once-only alerts, newest first, a page at a time, filtered by type
 * and by resource. Read again as alerts open and close (once for a burst). A press on a row opens its whole record
 * under it.
 */
import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { RESOURCE_TYPES } from '@vigil/shared';
import { Button } from '@/etro/ui/button';
import { Select, SelectContent, SelectGroup, SelectGroupLabel, SelectItem, SelectTrigger, SelectValue } from '@/etro/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/Table';
import { cn } from '@/etro/lib/utils';
import { read } from '../../lib/api';
import { alertWindow, type AlertFilter, type AlertItem } from '../../lib/alerts';
import { onLiveRefresh } from '../../lib/live';
import { useValue } from '../../lib/signal';
import { store } from '../../lib/store';
import { ago, dateTime } from '../../lib/format';
import { faultOf, type ReadFault } from '../../lib/reads';
import { kindNames } from '../../lib/kinds';
import { ALERT_WORDS } from '../../lib/alert-words';
import { Section } from '../../components/page';
import { FaultNotice } from '../../components/FaultNotice';
import { AlertFacts, LevelMark, said, TargetLink } from './record';
import { t } from '../../i18n';

const PAGE = 50;
/** a select's value for "every" (a select's value is never empty) */
const ANY = '*';

export function useHistory() {
  const [type, setType] = useState(ANY);
  const [target, setTarget] = useState(ANY);
  const [items, setItems] = useState<AlertItem[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [fault, setFault] = useState<ReadFault>();
  const had = useRef(items);
  const wanted = useRef(PAGE);
  const latest = useRef(0);
  const load = useCallback(
    async (append: boolean) => {
      const generation = ++latest.current;
      const current = () => generation === latest.current;
      const q: AlertFilter = { resolved: true };
      if (type !== ANY) q.type = type;
      if (target !== ANY) {
        const [it = ANY, id] = target.split(':');
        q.target = id ? { type: it, id } : { type: it };
      }
      setLoading(true);
      try {
        const prev = append ? had.current : [];
        if (append) wanted.current = prev.length + PAGE;
        const result = await alertWindow((p) => read('ListAlerts', p), q, current, wanted.current - prev.length, prev.at(-1));
        if (!result || !current()) return;
        had.current = [...prev, ...result.items];
        setItems(had.current);
        setMore(result.more);
        setFault(undefined);
      } catch (e) {
        if (current()) setFault(faultOf(e));
      } finally {
        if (current()) setLoading(false);
      }
    },
    [type, target],
  );
  useEffect(() => {
    had.current = [];
    wanted.current = PAGE;
    setItems([]);
    setFault(undefined);
    setMore(false);
    void load(false);
    return () => {
      latest.current++;
    };
  }, [load]);
  useEffect(() => {
    return onLiveRefresh(
      (e) => e.type === 'alert' && e.alert.resolved,
      () => void load(false),
      400,
    );
  }, [load]);
  return { items, more, loading, fault, load, type, setType, target, setTarget, filtered: type !== ANY || target !== ANY };
}
export type History = ReturnType<typeof useHistory>;

/** the history's filters: by type and by resource */
function HistoryFilters({ h }: { h: History }) {
  const lists = useValue(store.lists);
  const types = [{ value: ANY, label: t('alerts.everyType') }, ...Object.entries(ALERT_WORDS).map(([value, label]) => ({ value, label }))];
  const groups = RESOURCE_TYPES.map((it) => ({ type: it, items: lists[it].filter((r) => !r.template) })).filter((g) => g.items.length);
  const targetLabel = (v: string) => {
    if (v === ANY) return t('alerts.allResources');
    if (v === 'System:') return t('alerts.coreCustomAlerts');
    const [it, id] = v.split(':');
    return lists[it as keyof typeof lists]?.find((r) => r.id === id)?.name ?? id;
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select<string> items={types} value={h.type} onValueChange={(v) => v !== null && h.setType(v)}>
        <SelectTrigger size="sm" aria-label={t('alerts.type')} className="w-auto min-w-36">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {types.map((o) => (
            <SelectItem key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select<string> value={h.target} onValueChange={(v) => v !== null && h.setTarget(v)}>
        <SelectTrigger size="sm" aria-label={t('alerts.resource')} className="w-auto min-w-36">
          <SelectValue>{(v: string) => targetLabel(v)}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY}>{t('alerts.allResources')}</SelectItem>
          <SelectGroup>
            <SelectGroupLabel>{t('alerts.core')}</SelectGroupLabel>
            <SelectItem value="System:">{t('alerts.coreCustomAlerts')}</SelectItem>
          </SelectGroup>
          {groups.map((g) => (
            <SelectGroup key={g.type}>
              <SelectGroupLabel>{kindNames(g.type)}</SelectGroupLabel>
              {g.items.map((r) => (
                <SelectItem key={r.id} value={`${g.type}:${r.id}`}>
                  {r.name}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** the history as a table in a card: its level's mark, what, where, when; a press on a row opens its record under it */
export function HistorySection({
  h,
  opened,
  onOpen,
  others,
}: {
  h: History;
  opened: string | null;
  onOpen: (id: string) => void;
  others: AlertItem[];
}) {
  const facts = h.items.length
    ? t('count.alert', { n: h.items.length })
    : h.loading || h.fault
      ? undefined
      : h.filtered
        ? t('alerts.noneMatchChooseAnotherType')
        : t('alerts.noneYetResolvedAlertsAnd');
  return (
    <Section title={t('alerts.history')} description={facts} flush>
      <div className="px-4 py-2.5">
        <HistoryFilters h={h} />
      </div>
      {h.fault ? (
        <div className="p-3">
          <FaultNotice of={{ fault: h.fault, refetch: () => void h.load(false) }} />
        </div>
      ) : null}
      {h.items.length ? (
        <>
          <Table caption={t('alerts.alertHistory')} containerClassName="rounded-none border-0 bg-transparent">
            <TableHeader>
              <TableRow>
                <TableHead className="w-10">
                  <span className="sr-only">{t('alerts.level')}</span>
                </TableHead>
                <TableHead>{t('alerts.colAlert')}</TableHead>
                <TableHead className="max-md:hidden">{t('alerts.where')}</TableHead>
                <TableHead className="max-md:hidden">{t('alerts.colWhen')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {h.items.map((a) => {
                const open = opened === a.id;
                return (
                  <Fragment key={a.id}>
                    <TableRow
                      data-key={a.id}
                      aria-selected={open}
                      onClick={(e) => {
                        if ((e.target as Element).closest('a')) return;
                        onOpen(a.id);
                      }}
                      className={cn('cursor-pointer', open && 'bg-accent/40')}
                    >
                      <TableCell className="w-10">
                        <LevelMark alert={a} />
                      </TableCell>
                      <TableCell className="min-w-0">
                        <button
                          type="button"
                          aria-expanded={open}
                          onClick={(e) => {
                            e.stopPropagation();
                            onOpen(a.id);
                          }}
                          className="min-h-6 min-w-6 max-w-full rounded-sm text-left font-medium [overflow-wrap:anywhere] outline-none focus-visible:focus-ring"
                        >
                          <span className={open ? undefined : 'line-clamp-3'}>{said(a)}</span>
                        </button>
                        {/* a narrow pane has no Where and When columns: they are this line */}
                        <span className="flex flex-wrap items-center gap-x-2 text-meta text-muted-foreground md:hidden">
                          <TargetLink alert={a} />
                          <span className="tabular-nums">{dateTime(a.ts)}</span>
                        </span>
                      </TableCell>
                      <TableCell className="max-md:hidden">
                        <TargetLink alert={a} />
                      </TableCell>
                      <TableCell className="whitespace-nowrap tabular-nums text-muted-foreground max-md:hidden" title={ago(a.ts)}>
                        {dateTime(a.ts)}
                      </TableCell>
                    </TableRow>
                    {open ? (
                      <TableRow className="hover:bg-transparent">
                        <TableCell colSpan={4} className="px-4 pb-4 sm:pl-14">
                          <AlertFacts alert={a} others={others} />
                        </TableCell>
                      </TableRow>
                    ) : null}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
          {h.more ? (
            <div className="flex justify-center border-t border-border p-2">
              <Button variant="ghost" size="sm" disabled={h.loading} onClick={() => void h.load(true)}>
                {t('alerts.showPageOlder', { PAGE })}
              </Button>
            </div>
          ) : null}
        </>
      ) : null}
    </Section>
  );
}
