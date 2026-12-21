/**
 * Acting on several rows at once. `useSelection` holds what is picked (in the list's order; DataTable's `rowSelection`
 * reads and writes it, a shift-click takes the run from the last one); `BulkBar` is Etro's bulk action bar at the foot
 * of the table's card: how many are picked, the type's actions, and Clear. An action runs once per row, three at a time,
 * each its own execution (its own run and permission check: a row the person may not act on fails on its own), and
 * the bar counts them as they land ("Deploying 2 of 3"), each row's mark following its own run. A destructive one asks
 * first, naming the count and the rows; one that needs more first (Add tags…) opens its own dialog (`open`). Rows that
 * failed are said in a toast with the first one's words and a way to the runs; the bar offers to try them again.
 * Escape clears. As many actions stay buttons as fit beside the picked count's words; the rest go into More.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { RowSelectionState } from '@tanstack/react-table';
import { BulkBar as EtroBulkBar, type BulkAction as EtroBulkAction } from '@/etro/ui/bulk-bar';
import { toast } from '@/etro/ui/toast';
import { execute, ApiError, ApprovalWaits, type Execution } from '../lib/api';
import { go } from '../lib/router';
import { list } from '../lib/format';
import { waitForRun } from './run';
import { useAsk } from './AskFirst';
import { t } from '../i18n';

/** what is picked of a list, by key, in the list's order (`keys`: every row the filters leave) */
export function useSelection(keys: string[]) {
  const [sel, setSel] = useState<ReadonlySet<string>>(() => new Set());
  // the picked keys still in the list (a filter that hides one leaves it out)
  const picked = useMemo(() => keys.filter((k) => sel.has(k)), [keys, sel]);
  const rowSelection = useMemo<RowSelectionState>(() => Object.fromEntries(picked.map((k) => [k, true as const])), [picked]);
  const all = keys.length > 0 && picked.length === keys.length;
  return {
    has: (k: string) => sel.has(k),
    picked,
    all,
    some: picked.length > 0 && !all,
    toggle: (k: string, on: boolean) =>
      setSel((was) => {
        const next = new Set(was);
        if (on) next.add(k);
        else next.delete(k);
        return next;
      }),
    setAll: (on: boolean) => setSel(new Set(on ? keys : [])),
    set: (ks: string[]) => setSel(new Set(ks)),
    clear: () => setSel(new Set()),
    /** DataTable's controlled selection */
    rowSelection,
    onRowSelectionChange: (next: RowSelectionState) => setSel(new Set(Object.keys(next).filter((k) => next[k]))),
  };
}
export type Selection = ReturnType<typeof useSelection>;

/** a row's mark while a bulk action works on it, and after (DataTable's `rowStatus`) */
export type RowRun = 'running' | 'success' | 'failed';

export interface BulkAction<T> {
  label: string;
  icon?: ReactNode;
  destructive?: boolean;
  /** the words while it runs: "Deploying" */
  working?: string;
  /** one row's execution: its API name and params */
  exec?: (x: T) => Execution;
  /**
   * its question and button, one message with its count: "Destroy 3 apps?", "Destroy 3 apps". A destructive one always
   * asks; one that is not asks when it has a question (Stop asks first)
   */
  ask?: (n: number, as: 'title' | 'button') => string;
  /** what the question says after the names, in the type's words (else: this cannot be undone) */
  askBody?: () => string;
  /** or the action opens something of its own first (Add tags…): the work for each row, or null when it was cancelled */
  open?: (items: T[]) => Promise<{ one: (x: T) => Promise<unknown>; working: string } | null>;
}

interface Failure {
  name: string;
  error: string;
  update?: string;
}

/** one row's execution, followed to its end (a request for approval is no failure: the app has said so) */
async function runOne({ name, params }: Execution): Promise<void> {
  let u: Awaited<ReturnType<typeof execute>>;
  try {
    u = await execute(name, params);
  } catch (e) {
    if (e instanceof ApprovalWaits) return;
    throw e;
  }
  await waitForRun(u.id).catch((e: Error) => {
    throw Object.assign(new Error(e.message), { update: u.id });
  });
}

const CONCURRENCY = 3;
/** names in a question: the first twelve, then how many more */
const namesIn = (names: string[]) =>
  names.length > 12 ? `${names.slice(0, 12).join(', ')} ${t('parts.andNMore', { n: names.length - 12 })}` : list(names);

/**
 * How many of `count` actions stay buttons in the bar `box` holds: as many as fit beside the picked count's words (a
 * German list at 1100 px had them squeezed to three broken lines under five buttons). The buttons' widths are read
 * while every one is drawn and the bar is down (its panel is laid out, out of sight), then kept.
 */
function useFitting(count: number) {
  const box = useRef<HTMLDivElement>(null);
  const widths = useRef<number[]>([]);
  const [fit, setFit] = useState(count);
  const [was, setWas] = useState(count);
  if (was !== count) {
    // another set of actions: all drawn again, to be read
    setWas(count);
    setFit(count);
    widths.current = [];
  }
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const bar = el.querySelector<HTMLElement>('[data-slot=bulk-bar]');
      const panel = el.querySelector<HTMLElement>('[data-slot=bulk-bar-panel]');
      const row = panel?.lastElementChild;
      if (!bar || !panel || !row) return;
      if (fit === count && !bar.hasAttribute('data-open') && row.children.length >= count)
        widths.current = [...row.children].slice(0, count).map((b) => b.getBoundingClientRect().width);
      if (widths.current.length !== count) return;
      const css = getComputedStyle(panel);
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      // the panel's padding, the words (12 rem: "12 Apps ausgewählt"), the gap, More and Clear (two small icons)
      const room = panel.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight) - 12 * rem - 8 - 2 * (1.75 * rem + 4);
      let k = 0;
      let used = 0;
      for (const w of widths.current) {
        if (used + w + 4 > room) break;
        used += w + 4;
        k++;
      }
      setFit(Math.max(1, k));
    };
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
  }, [count, fit]);
  return { box, fit };
}

export function BulkBar<T>(p: {
  sel: Selection;
  /** the rows picked, as the page knows them */
  items: T[];
  idOf: (x: T) => string;
  nameOf: (x: T) => string;
  actions: BulkAction<T>[];
  /** the rows' name: ["app", "apps"] */
  noun: [string, string];
  /** what the strip says with nothing picked (the list's count) */
  rest?: ReactNode;
  /** each row as its run starts and ends */
  onRow?: (id: string, state: RowRun | null) => void;
}) {
  const { ask, Asking } = useAsk();
  const { box, fit } = useFitting(p.actions.length);
  // a cancelled question or dialog puts the bar back as it was: a new one, with what is picked kept
  const [epoch, setEpoch] = useState(0);
  const working = useRef(false);
  const latest = useRef(p);
  latest.current = p;

  const actions = useMemo<EtroBulkAction[]>(
    () =>
      p.actions.map((a, i) => ({
        id: `a${i}`,
        label: a.label,
        icon: a.icon,
        danger: a.destructive,
        verb: [a.working ?? a.label, t('work.done')],
        run: async (ids, land, signal) => {
          const { items, idOf, nameOf, onRow } = latest.current;
          const byId = new Map(items.map((x) => [idOf(x), x]));
          const rows = ids.map((id) => byId.get(id)).filter((x): x is T => x !== undefined);
          const cancelled = async () => {
            setEpoch((n) => n + 1);
            // the bar that asked is replaced: its run ends as superseded, saying nothing
            await new Promise<void>((done) => signal.addEventListener('abort', () => done(), { once: true }));
          };
          let one: (x: T) => Promise<unknown>;
          let label = a.label;
          if (a.open) {
            const it = await a.open(rows);
            if (!it) return cancelled();
            one = it.one;
            label = it.working;
          } else {
            if (
              (a.destructive || a.ask) &&
              !(await ask({
                title: a.ask?.(rows.length, 'title') ?? a.label,
                body: `${namesIn(rows.map(nameOf))}. ${a.askBody?.() ?? t('parts.thisCannotBeUndoneEach')}`,
                confirm: a.ask?.(rows.length, 'button') ?? a.label,
                danger: true,
              }))
            )
              return cancelled();
            one = (x) => runOne(a.exec!(x));
          }
          working.current = true;
          const failures: Failure[] = [];
          let next = 0;
          let done = 0;
          for (const x of rows) onRow?.(idOf(x), 'running');
          const worker = async () => {
            while (next < rows.length && !signal.aborted) {
              const x = rows[next++]!;
              const id = idOf(x);
              try {
                await one(x);
                done++;
                onRow?.(id, 'success');
                land(id, true);
              } catch (e) {
                failures.push({
                  name: nameOf(x),
                  error: e instanceof ApiError ? e.message : (e as Error).message,
                  update: (e as { update?: string }).update,
                });
                onRow?.(id, 'failed');
                land(id, false);
              }
            }
          };
          try {
            await Promise.all(Array.from({ length: Math.min(CONCURRENCY, rows.length) }, worker));
          } finally {
            working.current = false;
          }
          // what failed, in its own words, with a way to the run (one) or the runs (several)
          const first = failures[0];
          if (first) {
            const href = failures.length === 1 && first.update ? `/activity/${first.update}` : '/activity';
            toast.error(t('parts.bulkProgress', { label, done, total: rows.length, failed: failures.length }), {
              description: `${first.name}: ${first.error}`,
              action: {
                label: failures.length === 1 && first.update ? t('parts.seeTheFailedRun') : t('parts.seeTheRuns'),
                onClick: () => go(href),
              },
            });
          }
        },
      })),
    // the actions' words and work are read as they run (latest); a new set of actions makes new ones
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [p.actions],
  );

  const clear = () => {
    const { sel, items, idOf, onRow } = latest.current;
    for (const x of items) onRow?.(idOf(x), null);
    sel.clear();
  };

  // Escape clears what is picked (not while a dialog or a menu has it, nor while an action works)
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || working.current || !latest.current.sel.picked.length) return;
      if ((e.target as Element | null)?.closest?.('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
      clear();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
    // clear reads the latest props
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <>
      <div ref={box} className="min-w-0">
        <EtroBulkBar key={epoch} selected={p.sel.picked} noun={p.noun} actions={actions} onClear={clear} rest={p.rest} visible={fit} />
      </div>
      <Asking />
    </>
  );
}
