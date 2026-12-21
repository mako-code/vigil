import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { Table as EtroTable, TableCaption } from '@/etro/ui/table';
import { ChevronLeftIcon, ChevronRightIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { t } from '../i18n';

export { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/etro/ui/table';

type Props = Omit<ComponentProps<typeof EtroTable>, 'aria-label'> & { caption: string };

/** A table of the app: Etro's, named by a native caption (which also labels its scroll region when it overflows), in a `ScrollCue`. */
export function Table({ caption, children, ...props }: Props) {
  return (
    <ScrollCue>
      <EtroTable {...props}>
        <TableCaption className="sr-only">{caption}</TableCaption>
        {children}
      </EtroTable>
    </ScrollCue>
  );
}

/** where a table's scroll box is in its wrapper, and which of its edges have columns beyond them */
interface More {
  left: boolean;
  right: boolean;
  /** the box in the wrapper (px): the edges are drawn over it, not over a toolbar above it */
  top: number;
  height: number;
  /** from the wrapper's left to where the left cue starts: after the columns held in place (a name column) */
  leftAt: number;
  /** from the wrapper's right to the box's right edge */
  rightAt: number;
  /** how far a press on an arrow scrolls: most of what is in view beside the held columns */
  step: number;
}
const NONE: More = { left: false, right: false, top: 0, height: 0, leftAt: 0, rightAt: 0, step: 0 };
const same = (a: More, b: More) => (Object.keys(a) as (keyof More)[]).every((k) => a[k] === b[k]);

/**
 * A cue that a table has columns off-screen. Etro's table scrolls sideways inside its own box when it is wider than
 * its card. Nothing there says so (most systems draw a scrollbar only while scrolling), and a column cut at the card's
 * edge reads as text that was clipped. So each edge that has more beyond it wears a fade and an arrow, and a press on
 * the arrow brings the next columns in. Columns held in place while the rest scrolls (a `sticky left-…` name column)
 * stay clear of it: the left cue starts after them.
 *
 * Around Etro's `Table` (`components/Table` does it) or its `DataTable`: the box is the first
 * `[data-slot=table-container]` inside. `data-more-columns` on the wrapper says which edges have more ("left", "right",
 * "left right"; absent while every column is in view), for a check to read (e2e/route-clip.mjs).
 *
 * Any other box that scrolls sideways takes the same cue: `box` names it, and `lines` says its arrows bring more lines'
 * ends in, not columns (a JSON tree whose long keys and values run past a phone's width).
 *
 *   <ScrollCue box="[data-slot=json-viewer]" lines><JsonViewer … className="max-h-[720px] overflow-auto" /></ScrollCue>
 */
export function ScrollCue({
  children,
  className,
  box: boxSelector = '[data-slot=table-container]',
  lines,
}: {
  children: ReactNode;
  className?: string;
  /** the box that scrolls, inside the wrapper (default: a table's) */
  box?: string;
  /** what runs on is the ends of lines, not columns: the arrows say so */
  lines?: boolean;
}) {
  const wrap = useRef<HTMLDivElement | null>(null);
  const [more, setMore] = useState(NONE);
  const boxOf = () => wrap.current?.querySelector<HTMLElement>(boxSelector) ?? null;
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    let watched: Element[] = [];
    // At a sidebar breakpoint the shell moves the page after layout. That move can reset
    // scrollLeft without a scroll event, so read the final position on the next frame.
    let frame = 0;
    const afterResize = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(afterResize);
    const update = () => {
      const box = boxOf();
      const table = box?.querySelector('table') ?? null;
      // what is in the box: a table, else its last part (a JSON tree, whose height changes as a branch unfolds)
      const content = table ?? (box?.lastElementChild as HTMLElement | null) ?? null;
      // the box and its table come and go with what the table shows (a first read, a list that empties)
      const now = [el, box, content].filter((x): x is HTMLElement => !!x);
      if (now.length !== watched.length || now.some((x, i) => x !== watched[i])) {
        ro?.disconnect();
        for (const x of now) ro?.observe(x);
        watched = now;
      }
      if (!box || !content) return setMore((was) => (same(was, NONE) ? was : NONE));
      const over = box.scrollWidth - box.clientWidth;
      // heading cells held at the left: what scrolls under them is behind them, not off-screen
      const rows = table?.tHead?.rows;
      const held = [...(rows?.[rows.length - 1]?.cells ?? [])]
        .filter((c) => {
          const s = getComputedStyle(c);
          return s.position === 'sticky' && s.left !== 'auto';
        })
        .reduce((w, c) => w + c.offsetWidth, 0);
      const w = el.getBoundingClientRect();
      const b = box.getBoundingClientRect();
      const next: More = {
        left: over > 1 && box.scrollLeft > 1,
        right: over > 1 && box.scrollLeft < over - 1,
        top: Math.round(b.top - w.top) + box.clientTop,
        height: box.clientHeight,
        leftAt: Math.round(b.left - w.left) + box.clientLeft + held,
        rightAt: Math.round(w.right - b.right) + box.clientLeft,
        step: Math.max(120, Math.round((box.clientWidth - held) * 0.8)),
      };
      setMore((was) => (same(was, next) ? was : next));
    };
    update();
    // (a scroll does not bubble: caught on its way down)
    el.addEventListener('scroll', update, { capture: true, passive: true });
    return () => {
      el.removeEventListener('scroll', update, { capture: true });
      ro?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [boxSelector]);
  const edges = [more.left && 'left', more.right && 'right'].filter(Boolean).join(' ');
  const bring = (dir: 1 | -1) => boxOf()?.scrollBy({ left: dir * more.step });
  return (
    <div ref={wrap} className={cn('relative min-w-0', className)} data-scroll-cue="" data-more-columns={edges || undefined}>
      {children}
      {more.left ? <Edge side="left" more={more} lines={lines} onPress={() => bring(-1)} /> : null}
      {more.right ? <Edge side="right" more={more} lines={lines} onPress={() => bring(1)} /> : null}
    </div>
  );
}

/**
 * One edge's cue: a fade over the columns that run on, and an arrow in the heading row's height. Not for a screen
 * reader or the keyboard (the scroll region is focusable and named, and scrolls with the arrow keys): a pointer's.
 */
function Edge({ side, more, lines, onPress }: { side: 'left' | 'right'; more: More; lines?: boolean; onPress: () => void }) {
  const I = side === 'left' ? ChevronLeftIcon : ChevronRightIcon;
  return (
    <div
      aria-hidden="true"
      data-scroll-cue-edge={side}
      style={{ top: more.top, height: more.height, ...(side === 'left' ? { left: more.leftAt } : { right: more.rightAt }) }}
      className={cn(
        'pointer-events-none absolute z-20 flex w-10 items-start py-1.5',
        side === 'left' ? 'justify-start bg-linear-to-r ps-1.5' : 'justify-end bg-linear-to-l pe-1.5',
        'from-card to-transparent',
      )}
    >
      <button
        type="button"
        tabIndex={-1}
        title={
          lines
            ? side === 'left'
              ? t('ui.moreLeft')
              : t('ui.moreRight')
            : side === 'left'
              ? t('ui.moreColumnsLeft')
              : t('ui.moreColumnsRight')
        }
        onClick={onPress}
        className="pointer-events-auto grid size-5 place-items-center rounded-full border border-border-strong bg-card text-foreground hover:bg-accent"
      >
        <I className="size-3.5" />
      </button>
    </div>
  );
}
