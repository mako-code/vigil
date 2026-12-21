/**
 * What Docker says about one thing (an image, a network, a swarm node, service, task, app, config or secret), in a
 * dialog. It reads when it opens; its views (a summary, layers, members…) sit on tabs, and "Everything" is the full
 * answer as a JSON tree (Etro's JsonViewer: fold, copy).
 *
 *   <InspectDialog open={!!x} onClose={…} title="nginx:1.27"
 *     load={() => read('InspectImage', { server, image })}
 *     views={[{ id: 'summary', label: t('…'), render: (v) => <Facts … /> }]} raw={(v) => v} />
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { ScrollCue } from '@/components/Table';
import { JsonViewer, type Json } from '@/etro/ui/json-viewer';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/etro/ui/tabs';
import { ApiError } from '../lib/api';
import { ago, dateTime, num } from '../lib/format';
import { t } from '../i18n';

export interface InspectView<T> {
  id: string;
  label: string;
  count?: number;
  render: (v: T) => ReactNode;
}

type Answer<T> = { ok: true; v: T } | { ok: false; error: string };

export function InspectDialog<T>(p: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  /** read what is shown; runs each time it opens (and again when `reload` changes) */
  load: () => Promise<T>;
  reload?: unknown;
  views: InspectView<T>[];
  /** the "Everything" tab: the full answer as JSON (leave out to have none) */
  raw?: (v: T) => unknown;
  /** the view it opens on (the first when left out) */
  view?: string;
}) {
  const [view, setView] = useState('');
  const [answer, setAnswer] = useState<Answer<T>>();
  // a new read (it opened, or `reload` changed while open) drops the last answer in the same render, so an answer
  // for the last item is never drawn under the next one's title; it opens on `view`
  const [asked, setAsked] = useState<{ open: boolean; reload: unknown }>({ open: false, reload: undefined });
  if (asked.open !== p.open || !Object.is(asked.reload, p.reload)) {
    setAsked({ open: p.open, reload: p.reload });
    if (p.open) setAnswer(undefined);
    if (p.open && !asked.open) setView(p.view ?? '');
  }
  useEffect(() => {
    if (!p.open) return;
    let current = true;
    p.load().then(
      (v) => {
        if (current) setAnswer({ ok: true, v });
      },
      (e: unknown) => {
        if (current) setAnswer({ ok: false, error: e instanceof ApiError ? e.message : String(e) });
      },
    );
    return () => {
      current = false;
    };
    // read as it opens and when `reload` changes: a caller's new `load` on every render is not a new read
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.open, p.reload]);

  // while it closes it keeps showing what it showed: callers clear their target at once
  const now = { title: p.title, description: p.description, views: p.views, raw: p.raw };
  const kept = useRef(now);
  if (p.open) kept.current = now;
  const shown = kept.current;

  const tabs: { id: string; label: string; count?: number }[] = shown.raw
    ? [...shown.views, { id: 'raw', label: t('parts.everything') }]
    : shown.views;
  const current = tabs.some((x) => x.id === view) ? view : tabs[0]?.id;
  const panel = (id: string, v: T) =>
    id === 'raw' && shown.raw ? (
      <ScrollCue box="[data-slot=json-viewer]" lines>
        <JsonViewer value={shown.raw(v) as Json} label={shown.title} depth={1} className="max-h-[460px] overflow-auto" />
      </ScrollCue>
    ) : (
      shown.views.find((x) => x.id === id)?.render(v)
    );

  return (
    <Dialog open={p.open} onOpenChange={(o) => !o && p.onClose()}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="break-words">{shown.title}</DialogTitle>
          {shown.description ? <DialogDescription>{shown.description}</DialogDescription> : null}
        </DialogHeader>
        <div className="grid min-h-40 min-w-0 content-start gap-4" aria-busy={!answer}>
          {!answer ? (
            <p role="status" className="text-ui text-muted-foreground">
              {t('parts.reading')}
            </p>
          ) : !answer.ok ? (
            <p role="alert" className="text-ui text-destructive-text">
              {answer.error}
            </p>
          ) : tabs.length > 1 ? (
            <Tabs value={current} onValueChange={(x) => setView(String(x))}>
              <TabsList
                aria-label={t('parts.titleViews', { title: shown.title })}
                className="max-w-full overflow-x-auto [scrollbar-width:none]"
              >
                {tabs.map((x) => (
                  <TabsTrigger key={x.id} value={x.id} className="shrink-0">
                    {x.label}
                    {x.count !== undefined ? <span className="text-meta text-muted-foreground tabular-nums">{num(x.count)}</span> : null}
                  </TabsTrigger>
                ))}
              </TabsList>
              {tabs.map((x) => (
                <TabsContent key={x.id} value={x.id} data-view={x.id} className="grid min-w-0 gap-4">
                  {panel(x.id, answer.v)}
                </TabsContent>
              ))}
            </Tabs>
          ) : current ? (
            <div data-view={current} className="grid min-w-0 gap-4">
              {panel(current, answer.v)}
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** small chips for labels and other key=value maps (nothing → a quiet dash) */
const MAX_CHIPS = 24;
export function KeyChips(p: { map?: Record<string, string> | null }) {
  const entries = Object.entries(p.map ?? {});
  const max = MAX_CHIPS;
  return (
    <span className="inline-flex min-w-0 flex-wrap gap-1">
      {entries.length ? (
        entries.slice(0, max).map(([k, v]) => (
          <span
            key={k}
            title={v ? `${k}=${v}` : k}
            className="max-w-full truncate rounded-sm bg-muted px-1.5 font-mono text-meta text-foreground"
          >
            {v ? `${k}=${v}` : k}
          </span>
        ))
      ) : (
        <span className="text-muted-foreground">—</span>
      )}
      {entries.length > max ? <span className="text-muted-foreground">+{num(entries.length - max)}</span> : null}
    </span>
  );
}

/** "3 hours ago · 18 Nov, 02:27", or just the date once it is old enough that "ago" already says the date */
export function whenWords(ts: number | undefined): string | undefined {
  if (ts === undefined || !Number.isFinite(ts) || ts <= 0) return undefined;
  const a = ago(ts);
  return /ago$|now$/.test(a) ? `${a} · ${dateTime(ts)}` : dateTime(ts);
}
