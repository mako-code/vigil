/**
 * Logs as they happen, the one viewer every page uses: a card whose head is the log's toolbar and whose body is a well of
 * mono lines drawn the way Etro's log is (the time quiet, the source in lavender, error lines washed red, a line's own
 * colour codes drawn). Lines never animate.
 *
 *   the toolbar one row: where it stands (Live or Paused, a press pauses or follows
 *               again; Searched; Loaded with Reload), the search with its options (any or every word, or the lines
 *               without them; it narrows the lines read as they arrive), View (the levels with their counts, how many
 *               lines to read first, the time column: the clock, since the first line or none, and wrap), Download
 *   following   the well follows its foot. Scrolling up pauses it: what arrives then waits, counted on the Follow pill,
 *               which brings it in and goes back to the end (so does scrolling back to the foot, or Live)
 *   Enter       searches the whole log on the server (SearchAppLog, SearchSandboxLog or SearchContainerLog by the
 *               scope; a swarm app's per service): the matches stand in place of the stream until it is cleared, and
 *               the stream picks up again
 *   a gap       after a lost connection the last lines are read again: where more came than that, a line in the log says
 *               that some are missing there
 *   read mode   where no socket follows the log (a swarm service's, read through its manager), `read` reads the last
 *               lines once and again on Reload, and `find` is the search
 *
 * A level is read from the words of a line, never from which stream it came on. Download saves what is shown (the lines
 * read and followed, or the search's matches; at most MAX) as a text file: lines the person could already read, nothing
 * fetched again. `fill` makes the well reach the foot of the window (a Logs tab). The well draws only the lines near
 * the view (@tanstack/react-virtual), so 20,000 lines cost what a screenful does.
 */
import { logSourceName, type LogSource } from '../lib/log-sources';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Button } from '@/etro/ui/button';
import { SearchInput } from '@/etro/ui/search-input';
import { SegmentedControl, SegmentedControlItem } from '@/etro/ui/segmented-control';
import { Switch } from '@/etro/ui/switch';
import { Popover, PopoverContent, PopoverHeader, PopoverTitle, PopoverTrigger } from '@/etro/ui/popover';
import { StatusMark } from '@/etro/ui/status-mark';
import {
  AlertCircleIcon,
  ArrowDownToLineIcon,
  CloseIcon,
  DownloadIcon,
  FilterIcon,
  PauseIcon,
  PlayIcon,
  RefreshIcon,
  SearchIcon,
  SlidersIcon,
} from '@/etro/ui/icons';
import { parseAnsi, ansiClass } from '@/etro/lib/ansi';
import { cn } from '@/etro/lib/utils';
import { connected, onReconnect, openStream, type StreamHandle } from '../lib/live';
import { useValue } from '../lib/signal';
import { read, ApiError } from '../lib/api';
import { clock } from '../lib/format';
import { useShellApi } from './page';
import { useWork } from './use-work';
import { Why } from './why';
import { t, fmt } from '../i18n';

type Level = 'debug' | 'info' | 'warn' | 'error';
const LEVELS: Level[] = ['error', 'warn', 'info', 'debug'];
const LEVEL_WORD: Record<Level, () => string> = {
  error: () => t('parts.levelWordError'),
  warn: () => t('parts.levelWordWarn'),
  info: () => t('parts.levelWordInfo'),
  debug: () => t('parts.levelWordDebug'),
};
const LEVEL_LINES: Record<Level, () => string> = {
  error: () => t('parts.levelErrors'),
  warn: () => t('parts.levelWarnings'),
  info: () => t('parts.levelInfo'),
  debug: () => t('parts.levelDebug'),
};
/** each level's dot, in its status ink (debug and info quiet) */
const LEVEL_DOT: Record<Level, string> = { error: 'bg-destructive', warn: 'bg-warning', info: 'bg-info', debug: 'bg-muted-foreground' };

const levelOf = (text: string): Level => {
  if (/\b(fatal|panic|error|err|exception|failed|traceback)\b/i.test(text)) return 'error';
  if (/\b(warn|warning|deprecated)\b/i.test(text)) return 'warn';
  if (/\b(debug|trace)\b/i.test(text)) return 'debug';
  return 'info';
};

/** A line as Core reads it. */
export interface LogRead {
  ts?: number;
  text: string;
  source?: string;
}

/** A search of the whole log: any or every word (or "a phrase"), or the lines without them. */
export interface LogSearch {
  terms: string[];
  combinator: 'Or' | 'And';
  invert: boolean;
}

/** a line in the well */
interface Line {
  id: string;
  time: number;
  level: Level;
  source: string;
  message: string;
  // Only for followed lines. A new subscription can send the same tail again.
  origin?: number;
  stamp?: number;
  /** no line of the log: some are missing here (its message says so) */
  gap?: boolean;
}

const MAX = 20_000;
const TAILS = [100, 500, 2000, 10_000] as const;
const TAIL_KEY = 'vigil.logs.tail';
const WRAP_KEY = 'vigil.logs.wrap';
const TIME_KEY = 'vigil.logs.time';
const load = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const keep = (k: string, v: string) => {
  try {
    localStorage.setItem(k, v);
  } catch {}
};
const savedTail = (): number => {
  const n = Number(load(TAIL_KEY));
  return (TAILS as readonly number[]).includes(n) ? n : 500;
};

/** Words to look for: "quoted phrases" stay whole, the rest split on spaces. */
const termsOf = (q: string): string[] => {
  const out: string[] = [];
  for (const m of q.matchAll(/"([^"]+)"|(\S+)/g)) {
    const it = (m[1] ?? m[2] ?? '').trim();
    if (it) out.push(it);
  }
  return out;
};

/** does a line's text match the search (any or every word, case aside; inverted, the lines without them) */
function lineMatches(text: string, s: LogSearch): boolean {
  const it = text.toLowerCase();
  const hit =
    s.combinator === 'And' ? s.terms.every((x) => it.includes(x.toLowerCase())) : s.terms.some((x) => it.includes(x.toLowerCase()));
  return hit !== s.invert;
}

/** The search Core does for this scope: an app's by its services (a swarm app's tasks name theirs). */
function searchFor(sources: LogSource[], s: LogSearch): Promise<LogRead[]> {
  const scope = sources[0]?.scope ?? {};
  const base = { terms: s.terms, combinator: s.combinator, invert: s.invert };
  if (scope.app)
    return read('SearchAppLog', { app: scope.app, services: [...new Set(sources.map((x) => x.service ?? x.source))], ...base });
  if (scope.sandbox) return read('SearchSandboxLog', { sandbox: scope.sandbox, ...base });
  return Promise.all(
    sources.map(async (x) => {
      if (!x.container) return [];
      const lines = await read('SearchContainerLog', { server: x.scope.server, container: x.container, ...base });
      return lines.map((line) => ({ ...line, source: x.source }));
    }),
  ).then((all) => all.flat());
}

const TIME_MODES = ['absolute', 'relative', 'none'] as const;
type TimeMode = (typeof TIME_MODES)[number];
const TIME_WORDS: Record<TimeMode, () => string> = {
  absolute: () => t('parts.clockTime'),
  relative: () => t('parts.sinceTheFirstLine'),
  none: () => t('parts.noTimes'),
};

const merge = (cur: Line[], add: Line[]) => {
  const merged = cur.concat(add);
  // a container's backlog arrives in a burst: keep the view in time order
  if (add.length > 1 || (cur.length && add[0]!.time < cur[cur.length - 1]!.time)) merged.sort((a, b) => a.time - b.time);
  return merged.length > MAX ? merged.slice(-MAX) : merged;
};

/** a status line under the head: it fades in (Etro's fade; at once under Reduce motion) */
function Status({ tone, icon, children, action }: { tone?: 'search' | 'fail'; icon: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <div
      role={tone === 'fail' ? 'alert' : 'status'}
      className={cn(
        'flex min-h-9 flex-wrap items-center gap-2 border-t border-border px-5 py-1.5 text-ui transition-opacity duration-(--etro-dur-fade) ease-out starting:opacity-0 [&_svg]:size-4 [&_svg]:shrink-0',
        tone === 'fail' ? 'text-destructive-text' : 'text-foreground',
        tone === 'search' && 'bg-mark-wash',
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 tabular-nums">{children}</span>
      {action}
    </div>
  );
}

export function LiveLogs(p: {
  sources: LogSource[];
  /** the well's height in px (default 520); with `fill`, the least it takes */
  height?: number;
  /** the well reaches the foot of the window (a Logs tab) */
  fill?: boolean;
  label: string;
  /** read the last lines once (and on Reload) instead of following: for logs no socket follows */
  read?: (tail: number) => Promise<LogRead[]>;
  /** the search, where the scope is not an app's, a deployment's or a server's containers' */
  find?: (s: LogSearch) => Promise<LogRead[]>;
  /** what the tail counts, after "Last 500" (default "lines"; docker tails a swarm service per task) */
  tailUnit?: string;
}) {
  const reading = !!p.read;
  // the latest props, for the streams and reads (opened again only when what they follow changes)
  const latest = useRef(p);
  latest.current = p;
  /** one source: where a line came from goes without saying (the well drops the column) */
  const many = p.sources.some((x) => x.source !== p.sources[0]?.source);
  const [lines, setLines] = useState<Line[]>([]);
  const [tail, setTail] = useState<number>(savedTail);
  const [q, setQ] = useState('');
  const [combinator, setCombinator] = useState<'Or' | 'And'>('Or');
  const [invert, setInvert] = useState(false);
  const [levels, setLevels] = useState<Level[]>([...LEVELS]);
  const [wrap, setWrap] = useState(() => load(WRAP_KEY) !== '0');
  const [time, setTime] = useState<TimeMode>(() => TIME_MODES.find((x) => x === load(TIME_KEY)) ?? 'absolute');
  /** following paused (a scroll up, or Live pressed): what arrives waits here until it follows again */
  const [paused, setPaused] = useState(false);
  const pausedRef = useRef(false);
  pausedRef.current = paused;
  const [held, setHeld] = useState(0);
  const holding = useRef<Line[]>([]);
  /** the search of the whole log shown in place of the stream */
  const [applied, setApplied] = useState<LogSearch | null>(null);
  const [found, setFound] = useState<Line[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState('');
  /** a search asked again (Reload while one stands) */
  const [again, setAgain] = useState(0);
  const [readError, setReadError] = useState('');
  const [readBusy, setReadBusy] = useState(false);
  /** …and has taken long enough to say so (Docker can take minutes over a swarm service's logs) */
  const [readSlow, setReadSlow] = useState(false);
  const readAgainWork = useWork();

  const resume = () => {
    const add = holding.current;
    holding.current = [];
    setHeld(0);
    setPaused(false);
    if (add.length) setLines((cur) => merge(cur, add));
  };

  // The same names on another server or app need new streams.
  const containersKey = useMemo(() => JSON.stringify(p.sources), [p.sources]);
  const searchingNow = !!applied;
  const online = useValue(connected) === 'open';
  const visible = useRef(lines);
  visible.current = lines;
  const [ended, setEnded] = useState<Record<number, { error?: string; last?: number; retry: () => void }>>({});
  const stopped = Object.entries(ended);
  const remaining = p.sources.length - stopped.length;

  // the stream: opened again when the containers or the tail change, closed while a search stands in its place
  useEffect(() => {
    // another stream (or a search in its place) starts at its foot, following
    setPaused(false);
    setEnded({});
    if (reading) return;
    setLines([]);
    holding.current = [];
    setHeld(0);
    if (searchingNow) return;
    let seq = 0;
    let queue: Line[] = [];
    let raf = 0;
    const flush = () => {
      raf = 0;
      if (!queue.length) return;
      const add = queue;
      queue = [];
      if (pausedRef.current) {
        holding.current = holding.current.concat(add).slice(-MAX);
        setHeld(holding.current.length);
        return;
      }
      setLines((cur) => merge(cur, add));
    };
    const handles = new Map<number, StreamHandle>();
    const last = new Map<number, number>();
    // Count copies, rather than de-duplicating text. Two identical lines in the same millisecond can both be real.
    // Reconcile only the new tail, and only against lines still in the well or waiting while paused.
    const replay = new Map<number, Map<string, number>>();
    // The time of the newest line had, by source, while the first line read again is awaited.
    const rejoin = new Map<number, number>();
    const remember = (index?: number) => {
      for (const batch of [visible.current, holding.current, queue]) {
        for (const line of batch) {
          const i = line.origin;
          if (line.gap || i === undefined || (index !== undefined && i !== index) || !handles.has(i)) continue;
          rejoin.set(i, Math.max(rejoin.get(i) ?? 0, line.stamp ?? 0));
          const copies = replay.get(i) ?? new Map<string, number>();
          const key = JSON.stringify([line.stamp, line.message]);
          copies.set(key, (copies.get(key) ?? 0) + 1);
          replay.set(i, copies);
        }
      }
    };
    const off = onReconnect(() => {
      replay.clear();
      rejoin.clear();
      remember();
    });
    const subscribe = (src: LogSource, index: number) => {
      const kind = src.follow === 'service' ? 'service_logs' : src.follow === 'sandbox' ? 'sandbox_logs' : 'container_logs';
      const params =
        src.follow === 'service'
          ? { ...src.scope, service: src.service ?? src.source, tail, timestamps: true }
          : src.follow === 'sandbox'
            ? { ...src.scope, tail }
            : { ...src.scope, container: src.container, tail, timestamps: true };
      const retry = () => {
        if (handles.has(index)) return;
        setEnded((current) => {
          const next = { ...current };
          delete next[index];
          return next;
        });
        subscribe(src, index);
        remember(index);
      };
      const handle = openStream(
        kind,
        params,
        (d: { ts?: number; text: string; stream: string }) => {
          const copies = replay.get(index);
          const had = rejoin.get(index);
          rejoin.delete(index);
          // The tail read again starts after everything had: what was printed in between was never sent.
          if (had !== undefined && copies && !copies.has(JSON.stringify([d.ts, d.text])) && !(d.ts && d.ts <= had))
            queue.push({
              id: `l${seq++}`,
              time: d.ts ?? Date.now(),
              level: 'info',
              source: src.source,
              message: t('parts.logGap'),
              origin: index,
              gap: true,
            });
          if (copies) {
            const key = JSON.stringify([d.ts, d.text]);
            const count = copies.get(key) ?? 0;
            if (count) {
              if (count === 1) copies.delete(key);
              else copies.set(key, count - 1);
              if (!copies.size) replay.delete(index);
              return;
            }
            // The previous tail has passed. New output must never be treated as replay.
            replay.delete(index);
          }
          last.set(index, Date.now());
          queue.push({
            id: `l${seq++}`,
            time: d.ts ?? Date.now(),
            level: levelOf(d.text),
            source: src.source,
            message: d.text,
            origin: index,
            stamp: d.ts,
          });
          if (!raf) raf = requestAnimationFrame(flush);
        },
        ({ error }) => {
          handles.delete(index);
          replay.delete(index);
          setEnded((current) => ({ ...current, [index]: { error, last: last.get(index), retry } }));
        },
      );
      handles.set(index, handle);
    };
    latest.current.sources.forEach(subscribe);
    return () => {
      off();
      handles.forEach((h) => h.close());
      cancelAnimationFrame(raf);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [containersKey, tail, searchingNow, reading]);

  // read mode: the last lines, read when the tail changes, on Reload, and when a search is put away. Each ask goes at
  // once (a slow one never holds up the next); an answer to an earlier ask never lands over a newer one
  const readAsk = useRef(0);
  const slowTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(slowTimer.current), []);
  const readNow = async (n: number) => {
    const mine = ++readAsk.current;
    setReadBusy(true);
    clearTimeout(slowTimer.current);
    slowTimer.current = setTimeout(() => {
      if (mine === readAsk.current) setReadSlow(true);
    }, 600);
    const settle = () => {
      if (mine !== readAsk.current) return false;
      clearTimeout(slowTimer.current);
      setReadBusy(false);
      setReadSlow(false);
      return true;
    };
    try {
      const r = await latest.current.read!(n);
      if (!settle()) return;
      setReadError('');
      const out = r
        .map((l, i): Line => ({
          id: `r${i}`,
          time: l.ts ?? 0,
          level: levelOf(l.text),
          source: l.source ?? latest.current.sources[0]?.source ?? '',
          message: l.text,
        }))
        .sort((a, b) => a.time - b.time);
      setLines(out.length > MAX ? out.slice(-MAX) : out);
    } catch (e) {
      if (!settle()) return;
      setReadError(e instanceof ApiError ? e.message : String(e));
      throw e;
    }
  };
  useEffect(() => {
    if (!reading || searchingNow) return;
    void readNow(tail).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reading, tail, searchingNow]);
  const readAgain = () => {
    if (applied) return setAgain((n) => n + 1);
    void readAgainWork.run(() => readNow(tail));
  };

  // the search of the whole log: run on Enter, again when its options change, and dropped when the field is emptied
  const asked = useRef(0);
  useEffect(() => {
    const mine = ++asked.current;
    setError('');
    if (!applied) {
      // put away while one was under way: its answer is moot, and nothing is searching now
      setSearching(false);
      setFound(null);
      return;
    }
    setSearching(true);
    const { find, sources } = latest.current;
    (find ? find(applied) : searchFor(sources, applied)).then(
      (r) => {
        if (mine !== asked.current) return;
        const name = logSourceName(sources);
        setFound(
          r
            .map((l, i): Line => ({ id: `f${i}`, time: l.ts ?? 0, level: levelOf(l.text), source: name(l.source), message: l.text }))
            .sort((a, b) => a.time - b.time),
        );
        setSearching(false);
      },
      (e) => {
        if (mine !== asked.current) return;
        setFound([]);
        setError(e instanceof ApiError ? e.message : String(e));
        setSearching(false);
      },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applied, containersKey, again]);

  /** the filter as typed (it narrows the lines read, live) */
  const filter = useMemo<LogSearch | null>(() => {
    const terms = termsOf(q);
    return terms.length ? { terms, combinator, invert } : null;
  }, [q, combinator, invert]);
  const submit = (text = q) => {
    const terms = termsOf(text);
    setApplied(terms.length ? { terms, combinator, invert } : null);
  };
  const onInput = (v: string) => {
    setQ(v);
    if (!v.trim()) setApplied(null);
  };
  // a change of how it matches searches again, when a search of the whole log stands
  const how = `${combinator}:${invert}`;
  const howWas = useRef(how);
  useEffect(() => {
    if (howWas.current === how) return;
    howWas.current = how;
    if (applied) setApplied({ terms: applied.terms, combinator, invert });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [how]);
  const pickTail = (n: number) => {
    setTail(n);
    keep(TAIL_KEY, String(n));
  };

  /** what the well shows: the search's matches, else the lines read narrowed by the filter */
  const base = found ?? lines;
  const filtered = useMemo(
    () => (filter && !applied ? base.filter((l) => l.gap || lineMatches(l.message, filter)) : base),
    [base, filter, applied],
  );
  const counts = useMemo(() => {
    const c: Record<Level, number> = { error: 0, warn: 0, info: 0, debug: 0 };
    for (const l of filtered) if (!l.gap) c[l.level]++;
    return c;
  }, [filtered]);
  const shown = useMemo(
    () => (levels.length === LEVELS.length ? filtered : filtered.filter((l) => l.gap || levels.includes(l.level))),
    [filtered, levels],
  );
  const toggleLevel = (l: Level) => setLevels((xs) => (xs.includes(l) ? xs.filter((x) => x !== l) : [...xs, l]));

  const download = () => {
    const text = shown
      .map((l) => [l.time ? new Date(l.time).toISOString() : '', many ? l.source : '', l.message].filter(Boolean).join(' '))
      .join('\n');
    const url = URL.createObjectURL(new Blob([`${text}\n`], { type: 'text/plain;charset=utf-8' }));
    const a = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
    a.href = url;
    a.download = `${
      p.label
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '') || 'logs'
    }${applied ? '-search' : ''}-${stamp}.log`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2_000);
  };

  // ---- where it stands: Live or Paused (a press pauses following or follows again), Searched, or Loaded
  const live = !reading && !applied;
  const standWord = applied
    ? t('parts.searched')
    : reading
      ? readBusy
        ? t('parts.reading2')
        : t('parts.read')
      : paused
        ? t('parts.paused')
        : !online
          ? t('parts.logReconnecting')
          : !remaining
            ? stopped.some(([, s]) => s.error)
              ? t('parts.logInterrupted')
              : t('parts.logEnded')
            : stopped.length
              ? t('parts.logCoverage', { count: remaining, total: p.sources.length })
              : t('parts.live');
  const standDot = applied
    ? 'bg-mark'
    : reading
      ? 'bg-muted-foreground'
      : paused || !online || stopped.length || !remaining
        ? 'bg-warning'
        : 'bg-signal';
  const standId = useId();
  // each word in the language's own quotes („…“ in German), joined by its "and" or "or"
  const matchWords = applied
    ? fmt().list(
        applied.terms.map((it) => t('parts.quoted', { it })),
        applied.combinator === 'And' ? 'and' : 'or',
      )
    : '';

  // ---- the well's height: its own, or to the foot of the window
  const shell = useShellApi();
  const head = useRef<HTMLDivElement>(null);
  const wellBox = useRef<HTMLDivElement>(null);
  const [h, setH] = useState(p.height ?? 520);
  useEffect(() => {
    if (!p.fill) return;
    const fit = () => {
      const el = wellBox.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + (shell?.scroller.current?.scrollTop ?? 0);
      setH(Math.max(p.height ?? 360, Math.round(window.innerHeight - top - 32)));
    };
    const ro = new ResizeObserver(() => requestAnimationFrame(fit));
    if (head.current) ro.observe(head.current);
    addEventListener('resize', fit);
    requestAnimationFrame(fit);
    return () => {
      ro.disconnect();
      removeEventListener('resize', fit);
    };
  }, [p.fill, p.height, shell]);

  const query = applied && !applied.invert && applied.terms.length === 1 ? applied.terms[0]!.toLowerCase() : '';
  const empty = applied
    ? t('parts.noLinesMatch')
    : filter
      ? t('parts.noLineReadMatchesYet')
      : reading
        ? t('parts.nothingPrinted')
        : !remaining || !online
          ? standWord
          : t('parts.waitingForALine');
  const hiddenLevels = LEVELS.length - levels.length;
  const label = cn('text-meta font-medium text-muted-foreground');

  return (
    <section
      aria-label={p.label}
      aria-busy={readBusy || searching ? 'true' : undefined}
      data-searching={applied ? '' : undefined}
      data-paused={paused ? '' : undefined}
      className="min-w-0 overflow-hidden rounded-xl border border-border bg-card text-card-foreground"
    >
      <div ref={head}>
        {/* one row: where it stands, the search with its options, View, Download */}
        {/* the toolbar's words start at the card's text edge, where the lines do: the first quiet button's own padding
            hangs outside it */}
        <div role="toolbar" aria-label={t('parts.logOptions')} className="flex flex-wrap items-center gap-2 ps-5 pe-3 py-2">
          {live && ((online && remaining > 0) || paused) ? (
            <Button
              variant="ghost"
              size="sm"
              className="-ms-3"
              aria-describedby={standId}
              title={paused ? t('parts.goOnFollowing') : t('parts.pauseTheStream')}
              onClick={() => (paused ? resume() : setPaused(true))}
            >
              <span aria-hidden="true" className={cn('size-1.5 rounded-full', standDot)} />
              {standWord}
              {paused ? (
                <PlayIcon aria-hidden="true" className="text-muted-foreground" />
              ) : (
                <PauseIcon aria-hidden="true" className="text-muted-foreground" />
              )}
              <span id={standId} hidden>
                {paused ? t('parts.goOnFollowing') : t('parts.pauseTheStream')}
              </span>
            </Button>
          ) : (
            <span aria-live="polite" className="inline-flex h-7 items-center gap-1.5 text-ui font-medium text-foreground">
              <span aria-hidden="true" className={cn('size-1.5 rounded-full', standDot)} />
              {standWord}
            </span>
          )}
          {reading ? (
            <Button variant="ghost" size="sm" working={readAgainWork.working} seal={readAgainWork.seal} onClick={readAgain}>
              <RefreshIcon aria-hidden="true" />
              {readAgainWork.working ? t('work.reading') : readAgainWork.status === 'done' ? t('parts.upToDate') : t('parts.readAgain')}
            </Button>
          ) : null}
          <div className="flex min-w-0 flex-[1_1_28rem] flex-wrap items-center gap-2">
            <div
              className="min-w-48 flex-[1_1_16rem]"
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  submit((e.target as HTMLInputElement).value ?? q);
                }
              }}
            >
              <SearchInput
                size="sm"
                shortcut={null}
                aria-label={t('parts.filterTheLinesOrPress')}
                title={t('parts.filterTheLinesOrPress')}
                placeholder={t('parts.filterTheLinesWordsOr')}
                value={q}
                onValueChange={(v) => onInput(String(v))}
                onClear={() => onInput('')}
              />
            </div>
            {applied && !searching ? (
              <span className="text-meta text-muted-foreground tabular-nums">{t('count.line', { n: found?.length ?? 0 })}</span>
            ) : filter ? (
              <span className="text-meta text-muted-foreground tabular-nums">{t('count.line', { n: filtered.length })}</span>
            ) : null}
            <SegmentedControl
              size="sm"
              aria-label={t('parts.whichLinesMatch')}
              value={combinator}
              onValueChange={(v) => setCombinator(v as 'Or' | 'And')}
            >
              <SegmentedControlItem value="Or">{t('parts.anyWord')}</SegmentedControlItem>
              <SegmentedControlItem value="And">{t('parts.everyWord')}</SegmentedControlItem>
            </SegmentedControl>
            <label className="inline-flex items-center gap-2 text-ui">
              <Switch checked={invert} onCheckedChange={setInvert} />
              {t('parts.withoutThem')}
            </label>
          </div>
          {/* the display: what is changed now and then, out of the row */}
          <Popover>
            <PopoverTrigger render={<Button variant="ghost" size="sm" className="ms-auto" />}>
              <SlidersIcon aria-hidden="true" />
              {t('forms.view')}
              {hiddenLevels ? <span aria-hidden="true" className="size-1.5 rounded-full bg-mark" /> : null}
            </PopoverTrigger>
            <PopoverContent align="end" className="grid w-[22rem] gap-4">
              <PopoverHeader>
                <PopoverTitle className="text-title">{t('forms.viewOptions')}</PopoverTitle>
              </PopoverHeader>
              <div role="group" aria-label={t('parts.levels')} className="grid gap-1.5">
                <span className={label}>{t('parts.levels')}</span>
                <div className="flex flex-wrap gap-1.5">
                  {LEVELS.map((l) => {
                    const on = levels.includes(l);
                    return (
                      <button
                        key={l}
                        type="button"
                        aria-pressed={on}
                        data-level={l}
                        title={
                          on
                            ? t('parts.hideTheLevelLines', { LEVEL_LINES: LEVEL_LINES[l]() })
                            : t('parts.showTheLevelLines', { LEVEL_LINES: LEVEL_LINES[l]() })
                        }
                        onClick={() => toggleLevel(l)}
                        className={cn(
                          'etro-press inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-ui outline-none focus-visible:focus-ring [--etro-press-scale:0.96]',
                          'transition-[border-color,background-color] duration-(--etro-dur-fade) ease-out',
                          on ? 'border-mark-line bg-mark-wash text-foreground' : 'border-input bg-card text-muted-foreground',
                        )}
                      >
                        <i aria-hidden="true" className={cn('size-1.5 rounded-full', LEVEL_DOT[l], !on && 'opacity-40')} />
                        {LEVEL_WORD[l]()}
                        <span className="text-meta text-muted-foreground tabular-nums">{fmt().int(counts[l])}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="grid gap-1.5">
                <span className={label}>{reading ? t('parts.linesToRead') : t('parts.linesReadBeforeFollowing')}</span>
                <div className="flex flex-wrap items-center gap-2 text-ui text-muted-foreground">
                  <span>{t('parts.last')}</span>
                  <SegmentedControl
                    size="sm"
                    aria-label={reading ? t('parts.linesToRead') : t('parts.linesReadBeforeFollowing')}
                    value={String(tail)}
                    onValueChange={(v) => {
                      if (!applied) pickTail(Number(v));
                    }}
                  >
                    {TAILS.map((n) => (
                      <SegmentedControlItem key={n} value={String(n)}>
                        {fmt().int(n)}
                      </SegmentedControlItem>
                    ))}
                  </SegmentedControl>
                  <span>{p.tailUnit ?? t('parts.linesWord')}</span>
                </div>
              </div>
              <div className="grid gap-1.5">
                <span className={label}>{t('parts.theTimeColumn')}</span>
                <SegmentedControl
                  size="sm"
                  aria-label={t('parts.theTimeColumn')}
                  value={time}
                  onValueChange={(v) => {
                    setTime(v as TimeMode);
                    keep(TIME_KEY, String(v));
                  }}
                >
                  {TIME_MODES.map((m) => (
                    <SegmentedControlItem key={m} value={m}>
                      {TIME_WORDS[m]()}
                    </SegmentedControlItem>
                  ))}
                </SegmentedControl>
              </div>
              <label className="flex items-center justify-between gap-3 text-ui">
                {t('parts.wrapLongLines')}
                <Switch
                  checked={wrap}
                  onCheckedChange={(v) => {
                    setWrap(v);
                    keep(WRAP_KEY, v ? '1' : '0');
                  }}
                />
              </label>
            </PopoverContent>
          </Popover>
          <Why why={shown.length ? undefined : empty}>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={t('parts.download')}
              title={applied ? t('parts.saveTheMatchingLinesAs') : t('parts.saveTheLinesShownAs')}
              onClick={download}
            >
              <DownloadIcon aria-hidden="true" />
            </Button>
          </Why>
        </div>
        {applied ? (
          <Status
            tone="search"
            icon={<SearchIcon aria-hidden="true" />}
            action={
              <Button variant="ghost" size="xs" onClick={() => onInput('')}>
                {reading ? <CloseIcon aria-hidden="true" /> : <PlayIcon aria-hidden="true" />}
                {reading ? t('parts.clearTheSearch') : t('parts.backToLive')}
              </Button>
            }
          >
            {searching
              ? t('parts.searchingTheWholeLog')
              : error
                ? error
                : t('parts.foundcountVV2MatchwordsIn', {
                    n: found?.length ?? 0,
                    invert: applied.invert ? 'yes' : 'no',
                    matchWords,
                    v3: reading ? '' : ' ' + t('parts.theLiveStreamIsPaused'),
                  })}
          </Status>
        ) : filter && !reading ? (
          <Status
            icon={<FilterIcon aria-hidden="true" />}
            action={
              <Button variant="ghost" size="xs" onClick={() => submit()}>
                <SearchIcon aria-hidden="true" />
                {t('parts.searchTheWholeLog')}
              </Button>
            }
          >
            {t('parts.linesFound', {
              n: fmt().int(filtered.length),
              total: fmt().int(lines.length),
              invert: filter.invert ? 'yes' : 'no',
              terms: fmt().list(
                filter.terms.map((it) => t('parts.quoted', { it })),
                filter.combinator === 'And' ? 'and' : 'or',
              ),
            })}
          </Status>
        ) : null}
        {live &&
          stopped.map(([i, state]) => {
            const src = p.sources[Number(i)];
            if (!src) return null;
            return (
              <div key={i} data-log-source-state={src.source}>
                <Status
                  tone={state.error ? 'fail' : undefined}
                  icon={<AlertCircleIcon aria-hidden="true" />}
                  action={
                    <Button
                      variant="outline"
                      size="xs"
                      disabled={!online}
                      onClick={state.retry}
                      aria-label={t('parts.retryLog', { name: src.source })}
                    >
                      <RefreshIcon aria-hidden="true" />
                      {t('app.tryAgain')}
                    </Button>
                  }
                >
                  <span className="wrap-anywhere">
                    <strong>{src.source}</strong> · {state.error ? t('parts.logInterrupted') : t('parts.logEnded')}
                    {state.error ? <span> · {state.error}</span> : null}
                    {state.last ? <span> · {t('parts.lastLogLine', { time: clock(state.last) })}</span> : null}
                  </span>
                </Status>
              </div>
            );
          })}
        {!applied && readSlow ? (
          <Status icon={<StatusMark status="running" size="sm" showLabel={false} />}>
            {t('parts.readingTheLastN', { n: fmt().int(tail), unit: p.tailUnit ?? t('parts.linesWord') })}
          </Status>
        ) : null}
        {!applied && !readSlow && readError ? (
          <Status tone="fail" icon={<AlertCircleIcon aria-hidden="true" />}>
            {t('parts.couldnTReadTheLogs', { readError })}
          </Status>
        ) : null}
      </div>
      <div ref={wellBox} data-stream className="border-t border-border">
        <Well
          lines={shown}
          label={applied ? t('parts.labelSearch', { label: p.label }) : p.label}
          height={h}
          time={time}
          wrap={wrap}
          many={many}
          query={query}
          follows={!applied}
          following={!paused}
          held={held}
          onPause={() => setPaused(true)}
          onFollow={resume}
          empty={base.length && !shown.length ? t('parts.noLinesAtTheseLevels') : empty}
        />
      </div>
    </section>
  );
}

// ---------------------------------------------------------------- the well

/** One line of the well, in px (Etro's log line): every row is at least this tall. */
const LINE_PX = 20;

/** A line's words with their colour codes drawn, and the search's word washed where it stands. */
function Words({ text, query }: { text: string; query: string }) {
  const runs = useMemo(() => parseAnsi(text), [text]);
  if (!query)
    return (
      <>
        {runs.map((r, i) =>
          r.style.fg || r.style.bold || r.style.dim || r.style.underline ? (
            <span key={i} className={ansiClass(r.style)}>
              {r.text}
            </span>
          ) : (
            r.text
          ),
        )}
      </>
    );
  const out: ReactNode[] = [];
  let k = 0;
  for (const r of runs) {
    const low = r.text.toLowerCase();
    let at = 0;
    for (let i = low.indexOf(query); i !== -1; i = low.indexOf(query, at)) {
      if (i > at)
        out.push(
          <span key={k++} className={ansiClass(r.style)}>
            {r.text.slice(at, i)}
          </span>,
        );
      out.push(
        <mark key={k++} className={cn('rounded-sm bg-mark-wash text-inherit', ansiClass(r.style))}>
          {r.text.slice(i, i + query.length)}
        </mark>,
      );
      at = i + query.length;
    }
    if (at < r.text.length)
      out.push(
        <span key={k++} className={ansiClass(r.style)}>
          {r.text.slice(at)}
        </span>,
      );
  }
  return <>{out}</>;
}

/**
 * The lines, drawn near the view only, and never animated. While it follows (`following`, where it `follows` at all:
 * not over a search's matches), every growth scrolls it to its foot. A person's scroll up pauses following (the
 * browser's own adjustments never do), and the Follow pill (with what came since, `held`) brings it back to the end;
 * scrolling back to the foot follows again too.
 */
function Well(p: {
  lines: Line[];
  label: string;
  height: number;
  time: TimeMode;
  wrap: boolean;
  many: boolean;
  query: string;
  follows: boolean;
  following: boolean;
  held: number;
  onPause: () => void;
  onFollow: () => void;
  empty: string;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    count: p.lines.length,
    getScrollElement: () => scroller.current,
    estimateSize: () => LINE_PX,
    overscan: 24,
    getItemKey: (i) => p.lines[i]!.id,
  });
  const follow = p.follows && p.following;
  // while following, any growth of the lines (a new line, a measured wrap) scrolls the view to its foot
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && follow) el.scrollTop = el.scrollHeight;
  });
  useEffect(() => {
    const el = content.current;
    if (!el || !follow) return;
    const ro = new ResizeObserver(() => {
      const s = scroller.current;
      if (s) s.scrollTop = s.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [follow, p.lines.length > 0]);
  // only a person's gesture moves the view off the foot, or back onto it
  const intent = useRef(0);
  const gesture = () => {
    intent.current = performance.now();
  };
  const onScroll = () => {
    const el = scroller.current;
    if (!el || !p.follows || performance.now() - intent.current > 600) return;
    const atFoot = el.scrollHeight - el.clientHeight - el.scrollTop < 4;
    if (atFoot && !p.following) p.onFollow();
    else if (!atFoot && p.following) p.onPause();
  };
  const t0 = p.lines[0]?.time ?? 0;
  const stamp = (l: Line) =>
    p.time === 'absolute'
      ? l.time
        ? clock(l.time)
        : ''
      : p.time === 'relative'
        ? `+${fmt().number((l.time - t0) / 1000, { min: 3, max: 3 })}`
        : '';
  const columns = cn(
    'grid gap-x-4 px-5',
    p.many
      ? p.time !== 'none'
        ? 'grid-cols-[auto_fit-content(32%)_minmax(0,1fr)] @max-md:grid-cols-[auto_minmax(0,1fr)]'
        : 'grid-cols-[fit-content(32%)_minmax(0,1fr)] @max-md:grid-cols-[minmax(0,1fr)]'
      : p.time !== 'none'
        ? 'grid-cols-[auto_minmax(0,1fr)]'
        : 'grid-cols-[minmax(0,1fr)]',
  );
  return (
    // the room above and below the lines is outside the scroller: a line scrolled under the toolbar's rule is cut a
    // little below it, never against it
    <div className="@container relative bg-background py-1.5">
      <div
        ref={scroller}
        role="log"
        aria-live="off"
        aria-label={p.label}
        tabIndex={0}
        onScroll={onScroll}
        onWheel={(e) => {
          gesture();
          if (e.deltaY < 0 && follow) p.onPause();
        }}
        onPointerDown={gesture}
        onTouchMove={gesture}
        onKeyDown={gesture}
        style={{ height: `calc(${p.height}px - 0.75rem)` }}
        className={cn(
          'overflow-auto overscroll-contain font-mono text-meta leading-5 [font-variant-ligatures:none] [scrollbar-color:var(--border-strong)_transparent] [scrollbar-width:thin] outline-none focus-visible:focus-ring-inset',
          !p.wrap && 'overflow-x-auto',
        )}
      >
        {!p.lines.length ? (
          <p className="px-5 py-2 font-sans text-ui text-muted-foreground">{p.empty}</p>
        ) : (
          <div ref={content} className={cn('relative', !p.wrap && 'w-max min-w-full')} style={{ height: v.getTotalSize() }}>
            {v.getVirtualItems().map((row) => {
              const l = p.lines[row.index]!;
              if (l.gap)
                return (
                  <div
                    key={row.key}
                    data-index={row.index}
                    data-log-gap=""
                    ref={v.measureElement}
                    className="absolute top-0 left-0 min-h-5 w-full border-y border-dashed border-border px-5 font-sans whitespace-normal text-warning-text"
                    style={{ transform: `translateY(${row.start}px)` }}
                  >
                    {p.many ? <span className="font-mono text-mark">{l.source} </span> : null}
                    {l.message}
                  </div>
                );
              return (
                <div
                  key={row.key}
                  data-index={row.index}
                  data-level={l.level}
                  ref={v.measureElement}
                  className={cn(
                    columns,
                    'absolute top-0 left-0 min-h-5 w-full',
                    p.wrap ? 'break-words whitespace-pre-wrap [overflow-wrap:anywhere]' : 'whitespace-pre',
                    l.level === 'error' && 'bg-[color-mix(in_oklab,var(--destructive)_8%,transparent)]',
                    l.level === 'warn' && 'bg-[color-mix(in_oklab,var(--warning)_8%,transparent)]',
                  )}
                  style={{ transform: `translateY(${row.start}px)` }}
                >
                  {p.time !== 'none' ? (
                    <span className="whitespace-nowrap text-muted-foreground tabular-nums select-none">{stamp(l)}</span>
                  ) : null}
                  {p.many ? (
                    <span className="min-w-0 whitespace-normal text-mark select-none [overflow-wrap:anywhere]">{l.source}</span>
                  ) : null}
                  <span className={cn('min-w-0 text-foreground', p.many && '@max-md:col-span-full @max-md:pb-1')}>
                    <Words text={l.message} query={p.query} />
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {p.follows && !p.following ? (
        <div className="absolute bottom-3 left-1/2 z-[3] -translate-x-1/2 rounded-md shadow-float">
          <Button variant="secondary" size="sm" onClick={p.onFollow}>
            <ArrowDownToLineIcon aria-hidden="true" />
            {t('forms.follow', { n: p.held })}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
