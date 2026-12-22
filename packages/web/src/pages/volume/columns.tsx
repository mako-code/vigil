/**
 * Browsing folders as columns (a volume's files, a backup's): each column lists the folder chosen in the one before it,
 * a file chosen shows in the last column, and while nothing is chosen the last column shows `idle`. Up and Down move
 * within a column, Right opens a folder, Left goes back to the one above. The columns run to the card's width and
 * scroll sideways once they need more (the deepest stays in view). On a phone each column is the strip's width, one in
 * view at a time, and a swipe moves a whole column (the trail above goes back too).
 *
 *   const f = useFolders((dir) => read(…).then((r) => r.entries))   folders read as they are opened, kept by path
 *   <FolderTrail top={name} path={here} onGo={…} label={…} />       where the browser is, each part a way back
 *   <ColumnBrowser label root path onPath preview idle />
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { ChevronRightIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import type { Icon } from '../../lib/icons';
import { faultOf, type ReadFault } from '../../lib/reads';
import { t } from '../../i18n';

/** an entry in a column: a folder has `kids` (null while it is read), a file none */
export interface ColNode {
  /** its path, the id the browser's path is made of */
  id: string;
  label: string;
  icon: Icon;
  /** quiet words at the row's end: a size, a count */
  meta?: string;
  kids?: ColNode[] | null;
}

/**
 * Folders read as they are opened, by path, each once (`again` reads it again in place, what is shown staying until the
 * new listing is in). A folder whose read failed keeps its fault (and is read again the next time it is opened).
 */
export function useFolders<E>(reader: (dir: string) => Promise<E[]>) {
  const [dirs, setDirs] = useState<Record<string, E[]>>({});
  const [faults, setFaults] = useState<Record<string, ReadFault>>({});
  const asked = useRef(new Set<string>());
  const latest = useRef(reader);
  latest.current = reader;
  const load = (dir: string, again = false) => {
    if (asked.current.has(dir) && !again) return;
    asked.current.add(dir);
    latest.current(dir).then(
      (entries) => {
        setDirs((d) => ({ ...d, [dir]: entries }));
        setFaults(({ [dir]: _, ...rest }) => rest);
      },
      (e) => {
        asked.current.delete(dir);
        setFaults((f) => ({ ...f, [dir]: faultOf(e) }));
      },
    );
  };
  /**
   * What went (a volume's path, moved or deleted) leaves its folder's listing at once, so nothing reads it again at its
   * old path while the new listing is on its way; the folders under it are forgotten.
   */
  const drop = (gone: string) => {
    const i = gone.lastIndexOf('/');
    const parent = i <= 0 ? '/' : gone.slice(0, i);
    const under = (k: string) => k === gone || k.startsWith(`${gone}/`);
    setDirs((d) => {
      const next: Record<string, E[]> = {};
      for (const [k, v] of Object.entries(d)) if (!under(k)) next[k] = v;
      if (next[parent]) next[parent] = next[parent]!.filter((x) => (x as { name: string }).name !== gone.slice(i + 1));
      return next;
    });
    for (const k of [...asked.current]) if (under(k)) asked.current.delete(k);
  };
  return { dirs, faults, load, drop };
}

/** The columns a path opens: the top, then the entries of each chosen folder; a path past what is there stops there. */
function columnsOf(root: ColNode[], path: string[]) {
  const columns: { parent: ColNode | null; nodes: ColNode[] | null }[] = [{ parent: null, nodes: root }];
  const chosen: ColNode[] = [];
  let level: ColNode[] = root;
  for (const id of path) {
    const node = level.find((n) => n.id === id);
    if (!node) break;
    chosen.push(node);
    if (node.kids === undefined) break;
    columns.push({ parent: node, nodes: node.kids });
    level = node.kids ?? [];
  }
  return { columns, chosen };
}

/** the last column's room: what is chosen, or the idle words; on a phone a whole column like the others */
const PANE = 'min-w-72 flex-1 overflow-y-auto p-3 max-sm:w-full max-sm:min-w-0 max-sm:shrink-0 max-sm:snap-start';

export function ColumnBrowser(p: {
  label: string;
  root: ColNode[];
  path: string[];
  onPath: (ids: string[]) => void;
  /** a chosen file, in the last column */
  preview?: (n: ColNode) => ReactNode;
  /** the last column while nothing is chosen */
  idle?: ReactNode;
  className?: string;
}) {
  const { columns, chosen } = columnsOf(p.root, p.path);
  const last = chosen[chosen.length - 1];
  const box = useRef<HTMLDivElement>(null);
  // the deepest column stays in view; at the top, nothing chosen yet, the top column is where it starts (a narrow
  // card would otherwise open on the idle column with a sliver of the top's)
  const deepest = chosen.map((n) => n.id).join('\n');
  useEffect(() => {
    const el = box.current;
    if (el) el.scrollLeft = deepest ? el.scrollWidth : 0;
  }, [deepest]);

  const focusAt = (col: number, idx: number) =>
    box.current?.querySelector<HTMLButtonElement>(`[data-col="${col}"][data-idx="${idx}"]`)?.focus();
  const onKey = (e: KeyboardEvent<HTMLButtonElement>, col: number, idx: number, nodes: ColNode[]) => {
    const node = nodes[idx]!;
    const at = (i: number) => {
      const next = nodes[i];
      if (!next) return;
      e.preventDefault();
      p.onPath([...p.path.slice(0, col), next.id]);
      requestAnimationFrame(() => focusAt(col, i));
    };
    if (e.key === 'ArrowDown') at(idx + 1);
    else if (e.key === 'ArrowUp') at(idx - 1);
    else if (e.key === 'Home') at(0);
    else if (e.key === 'End') at(nodes.length - 1);
    else if (e.key === 'ArrowRight' && node.kids?.length) {
      e.preventDefault();
      p.onPath([...p.path.slice(0, col), node.id, node.kids[0]!.id]);
      requestAnimationFrame(() => focusAt(col + 1, 0));
    } else if (e.key === 'ArrowLeft' && col > 0) {
      e.preventDefault();
      const parent = columns[col]!.parent!;
      const above = columns[col - 1]!.nodes ?? [];
      p.onPath(p.path.slice(0, col));
      requestAnimationFrame(() => focusAt(col - 1, Math.max(0, above.indexOf(parent))));
    }
  };

  return (
    <div
      ref={box}
      role="group"
      aria-label={p.label}
      // columns side by side are the way through the folders: the strip scrolls sideways once they need more than the
      // card, with the next column in sight at its edge (e2e/route-clip.mjs leaves it alone for that reason); on a
      // phone, where two never fit, one column at a time, snapped whole
      data-scrolls-sideways=""
      className={cn(
        'flex h-[26rem] min-w-0 overflow-x-auto rounded-lg border border-border bg-background/40 max-sm:snap-x max-sm:snap-mandatory',
        p.className,
      )}
    >
      {columns.map((c, col) => (
        <div
          key={c.parent?.id ?? '/'}
          role="list"
          aria-label={c.parent?.label ?? p.label}
          className="flex w-60 shrink-0 flex-col gap-px overflow-y-auto border-e border-border p-1.5 max-sm:w-full max-sm:snap-start"
        >
          {c.nodes === null ? (
            <p role="status" className="px-2 py-1.5 text-ui text-muted-foreground">
              {t('volume.reading')}
            </p>
          ) : c.nodes.length === 0 ? (
            <p className="px-2 py-1.5 text-ui text-muted-foreground">{t('volume.empty')}</p>
          ) : (
            c.nodes.map((n, idx) => {
              const on = chosen[col]?.id === n.id;
              const I = n.icon;
              return (
                <div role="listitem" key={n.id}>
                  <button
                    type="button"
                    data-col={col}
                    data-idx={idx}
                    aria-current={on ? 'true' : undefined}
                    tabIndex={on || (!chosen[col] && idx === 0) ? 0 : -1}
                    onClick={() => p.onPath([...p.path.slice(0, col), n.id])}
                    onKeyDown={(e) => onKey(e, col, idx, c.nodes!)}
                    className={cn(
                      'flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui',
                      'transition-colors duration-(--etro-dur-fast) ease-out focus-visible:focus-ring focus-visible:outline-none',
                      on ? 'bg-selected text-foreground' : 'text-foreground hover:bg-accent',
                    )}
                  >
                    <I aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{n.label}</span>
                    {n.meta ? <span className="shrink-0 text-meta text-muted-foreground tabular-nums">{n.meta}</span> : null}
                    {n.kids !== undefined ? (
                      <ChevronRightIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
                    ) : null}
                  </button>
                </div>
              );
            })
          )}
        </div>
      ))}
      {last && last.kids === undefined && p.preview ? (
        <div className={PANE}>{p.preview(last)}</div>
      ) : !last && p.idle ? (
        <div className={PANE}>{p.idle}</div>
      ) : (
        <div className="min-w-8 flex-1 max-sm:hidden" />
      )}
    </div>
  );
}

/** Where the browser is: the top (named), then each folder down to the one open; each part goes back to it. */
export function FolderTrail(p: { top: string; parts: string[]; onGo: (depth: number) => void; label: string }) {
  return (
    <nav aria-label={p.label} className="flex min-w-0 flex-wrap items-center gap-0.5 text-ui">
      {[p.top, ...p.parts].map((x, i, all) => (
        <span key={i} className="inline-flex min-w-0 items-center gap-0.5">
          {i > 0 ? <ChevronRightIcon aria-hidden="true" className="size-3.5 text-muted-foreground" /> : null}
          <button
            type="button"
            aria-current={i === all.length - 1 ? 'location' : undefined}
            onClick={() => p.onGo(i)}
            className={cn(
              'max-w-64 truncate rounded-md px-1.5 py-0.5 focus-visible:focus-ring focus-visible:outline-none',
              i === all.length - 1 ? 'bg-muted font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {x}
          </button>
        </span>
      ))}
    </nav>
  );
}
