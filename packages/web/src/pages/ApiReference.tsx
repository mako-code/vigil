/**
 * The API reference: every read, write and execution, from Core's own /openapi.json. The header says the version and
 * the counts by kind, with the way to your API keys; under it the search (by name, what a call does, its permission or
 * a param) and the kinds as filters. Then the calls by kind, a card each with its count and what the kind does. A call
 * opens under its row, one at a time and in the address (/api?call=read/GetTag: a link opens it and scrolls to it); a
 * press on it again closes it, and the arrow keys move through the calls. Open, a call says what it needs and answers,
 * its params as a table, how to call it with a key (curl or TypeScript, to copy) and, for a read, Try it: it runs with
 * your own session. At the foot, how to call with a key. Reached from the account menu; no place in the sidebar.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button, buttonVariants } from '@/etro/ui/button';
import { Card } from '@/etro/ui/card';
import { CodeTabs } from '@/etro/ui/command-snippet';
import { Field, FieldError, FieldLabel } from '@/etro/ui/field';
import { AlertCircleIcon, DownloadIcon, KeyIcon, LockIcon, PlayIcon, RefreshIcon } from '@/etro/ui/icons';
import { JsonViewer, type Json } from '@/etro/ui/json-viewer';
import { SearchInput } from '@/etro/ui/search-input';
import { Skeleton } from '@/etro/ui/skeleton';
import { Textarea } from '@/etro/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/etro/ui/toggle-group';
import { WorkButton } from '@/etro/ui/work-button';
import { cn } from '@/etro/lib/utils';
import { ApiError, callByName, reach } from '../lib/api';
import { useFaultShown, useRead, type Read } from '../lib/reads';
import { A, setQuery, useQuery } from '../lib/router';
import { CardHead, Facts, ListHeader, Page, hasBody } from '../components/page';
import { HowToCall } from '../components/HowToCall';
import { Notice } from '../components/Notice';
import { t, useWords } from '../i18n';
import { KINDS, callsOf, example, findCalls, typescriptOf, type Call, type Doc, type Kind } from './api/calls';
import { curlOf, paramLine, parseParams } from './api/words';
import { fieldsOf } from './api/schema';
import { FieldTable, ResponseFields } from './api/Fields';

const KIND_TITLE: Record<Kind, () => string> = {
  read: () => t('apiref.kindReads'),
  write: () => t('apiref.kindWrites'),
  execute: () => t('apiref.kindExecutions'),
};
/** a kind's count and what its calls do, one sentence ("253 calls, which answer at once…"; "12 of 253 calls, …" filtered) */
type KindFacts = { n: number; shown: number; filtered: 'yes' | 'no' };
const KIND_FACTS: Record<Kind, (v: KindFacts) => string> = {
  read: (v) => t('apiref.readsFacts', v),
  write: (v) => t('apiref.writesFacts', v),
  execute: (v) => t('apiref.executionsFacts', v),
};

/** Core's document; a refusal is an ApiError, so the page says what went wrong (never "no calls") */
async function readDoc(): Promise<Doc> {
  const r = await reach('/openapi.json', { credentials: 'same-origin' });
  if (!r.ok) throw new ApiError(r.status, `${r.status} ${r.statusText}`.trim());
  return (await r.json()) as Doc;
}

export function ApiReferencePage() {
  const doc = useRead(readDoc, []);
  const { locale, version } = useWords();
  const calls = useMemo(
    () => (doc.value ? callsOf(doc.value).map((call) => ({ ...call, params: call.summary ? '' : paramLine(call) })) : []),
    [doc.value, locale, version],
  );
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<Kind | null>(null);
  const chosen = useQuery().get('call');
  const count = useMemo(() => {
    const n = { read: 0, write: 0, execute: 0 };
    for (const c of calls) n[c.kind]++;
    return n;
  }, [calls]);
  const shown = useMemo(() => findCalls(calls, q, kind), [calls, q, kind]);
  const groups = useMemo(
    () => KINDS.map((k) => ({ kind: k, calls: shown.filter((c) => c.kind === k) })).filter((g) => g.calls.length),
    [shown],
  );
  // the calls in the order the arrow keys go through them; the one Tab lands on is the open one, else the first
  const ordered = useMemo(() => groups.flatMap((g) => g.calls), [groups]);
  const focusKey = ordered.some((c) => c.key === chosen) ? chosen : ordered[0]?.key;
  const filtered = !!q.trim() || kind !== null;

  const list = useRef<HTMLDivElement>(null);
  const rowOf = (key: string) => list.current?.querySelector<HTMLElement>(`[data-call="${CSS.escape(key)}"]`) ?? null;
  const toggle = useCallback((key: string, open: boolean) => setQuery({ call: open ? key : null }), []);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = (e.target as Element).closest<HTMLElement>('[data-call]');
    if (!at) return;
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const i = ordered.findIndex((c) => c.key === at.dataset.call);
    const next = ordered[Math.min(ordered.length - 1, Math.max(0, i < 0 ? 0 : i + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (!next) return;
    setQuery({ call: next.key });
    const row = rowOf(next.key);
    row?.focus({ preventScroll: true });
    requestAnimationFrame(() => row?.scrollIntoView({ block: 'nearest' }));
  };
  // a link to a call scrolls the page to it once the calls are there
  const scrolled = useRef(false);
  useEffect(() => {
    if (!calls.length || scrolled.current) return;
    scrolled.current = true;
    const want = new URLSearchParams(window.location.search).get('call');
    if (want) requestAnimationFrame(() => rowOf(want)?.scrollIntoView({ block: 'start' }));
  }, [calls.length]);

  return (
    <Page kind="list">
      <ListHeader
        title={t('apiref.apiReference')}
        description={
          doc.value
            ? `${t('apiref.versionVersion', { version: doc.value.info.version })} · ${t('apiref.callsByKind', {
                n: calls.length,
                reads: count.read,
                writes: count.write,
                executions: count.execute,
              })}`
            : t('apiref.everyCallIsAPost')
        }
        actions={
          <Button variant="outline" nativeButton={false} render={<A href="/profile?tab=keys" morph={false} />}>
            <KeyIcon aria-hidden="true" />
            {t('apiref.yourApiKeys')}
          </Button>
        }
        below={
          // the search first (what most come for: one call by its name), then the kinds
          <div className="flex w-full flex-wrap items-center gap-2" data-filter-bar="">
            <SearchInput
              size="sm"
              shortcut={null}
              className="w-full sm:max-w-96"
              aria-label={t('apiref.findACallByIts')}
              placeholder={t('apiref.findACallByIts')}
              value={q}
              onValueChange={(v) => setQ(String(v))}
            />
            {q ? (
              <span className="text-ui text-muted-foreground tabular-nums" role="status" data-call-count="">
                {t('count.call', { n: shown.length })}
              </span>
            ) : null}
            <ToggleGroup
              aria-label={t('apiref.kind')}
              size="sm"
              value={kind ? [kind] : []}
              onValueChange={(v) => setKind((v[v.length - 1] as Kind | undefined) ?? null)}
            >
              {KINDS.map((k) => (
                <ToggleGroupItem key={k} value={k} data-kind={k}>
                  {KIND_TITLE[k]()}
                  {count[k] ? <span className="text-muted-foreground tabular-nums">{count[k]}</span> : null}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        }
      />
      <div ref={list} data-page-part="1" className="grid min-w-0 gap-5 px-5 pt-5 @container" onKeyDown={onKeyDown}>
        {doc.fault ? (
          <DocFault doc={doc} />
        ) : !doc.value ? (
          <HeadingCard title={t('apiref.calls')} facts={t('apiref.readingOpenapiJson')}>
            <div className="grid gap-3 px-5 py-4" aria-hidden="true">
              {[0, 1, 2, 3, 4].map((i) => (
                <Skeleton key={i} className="h-4 w-2/3" />
              ))}
            </div>
          </HeadingCard>
        ) : groups.length ? (
          groups.map((g) => (
            <CallGroup
              key={g.kind}
              kind={g.kind}
              calls={g.calls}
              of={count[g.kind]}
              filtered={filtered}
              chosen={chosen}
              focusKey={focusKey}
              onToggle={toggle}
            />
          ))
        ) : (
          // nothing found is said in the heading (no box holding one line)
          <HeadingCard title={t('apiref.calls')} facts={t('apiref.noneHasQInIts', { q: q.trim() })} />
        )}
      </div>
      <div data-page-part="2" className="min-w-0 px-5 pt-5">
        <HowToCall who="you" here />
      </div>
    </Page>
  );
}

/** a card with only its heading and its facts line, or with rows under them: a Section's head (page.tsx `CardHead`),
 *  its rule edge to edge over the rows, as every card's is */
function HeadingCard({ title, facts, id, children }: { title: string; facts: string; id?: string; children?: ReactNode }) {
  return (
    <Card id={id} className="min-w-0 scroll-mt-4 gap-0 overflow-hidden py-0">
      <CardHead title={title} description={facts} ruled={hasBody(children)} />
      {children}
    </Card>
  );
}

/** the API document did not load: said with what Core (or the browser) said, and Try again */
function DocFault({ doc }: { doc: Read<Doc> }) {
  useFaultShown(doc.fault);
  return (
    <Notice
      tone="fail"
      icon={AlertCircleIcon}
      action={
        <Button variant="ghost" size="xs" onClick={() => doc.refetch()}>
          <RefreshIcon aria-hidden="true" />
          {t('app.tryAgain')}
        </Button>
      }
    >
      <span className="font-medium">{t('apiref.theApiDocumentDidNot')}</span>{' '}
      <span className="text-muted-foreground">{doc.fault?.message}</span>
    </Notice>
  );
}

/** one kind's calls: its heading (how many, what they do), the calls as rows; a call opens under its row */
type ListedCall = Call & { params: string };

function CallGroup({
  kind,
  calls,
  of,
  filtered,
  chosen,
  focusKey,
  onToggle,
}: {
  kind: Kind;
  calls: ListedCall[];
  of: number;
  filtered: boolean;
  chosen: string | null;
  focusKey: string | null | undefined;
  onToggle: (key: string, open: boolean) => void;
}) {
  return (
    <HeadingCard
      id={`api-${kind}`}
      title={KIND_TITLE[kind]()}
      facts={KIND_FACTS[kind]({ n: of, shown: calls.length, filtered: filtered ? 'yes' : 'no' })}
    >
      <ul aria-label={KIND_TITLE[kind]()} className="divide-y divide-border">
        {calls.map((c) => (
          <CallRow key={c.key} call={c} open={chosen === c.key} tabbable={focusKey === c.key} onToggle={onToggle} />
        ))}
      </ul>
    </HeadingCard>
  );
}

const CallRow = memo(function CallRow({
  call,
  open,
  tabbable,
  onToggle,
}: {
  call: ListedCall;
  open: boolean;
  tabbable: boolean;
  onToggle: (key: string, open: boolean) => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? `api-detail-${call.name}` : undefined}
        onClick={() => onToggle(call.key, !open)}
        data-call={call.key}
        tabIndex={tabbable ? 0 : -1}
        className={cn(
          'flex min-h-9 w-full cursor-pointer scroll-mt-4 items-center gap-3 px-5 py-1.5 text-left text-ui outline-none',
          'hover:bg-accent focus-visible:focus-ring-inset aria-expanded:bg-mark-wash',
        )}
      >
        <span className="min-w-0 font-mono text-meta font-medium wrap-anywhere text-foreground @md:max-w-2/3 @md:shrink-0">
          {call.name}
        </span>
        {call.permission === 'Admin' ? (
          <span title={t('apiref.adminsOnly')} className="inline-flex shrink-0">
            <LockIcon label={t('apiref.adminsOnly')} className="size-3.5 text-muted-foreground" />
          </span>
        ) : null}
        {/* what it does beside its name, or (when it has no summary) what it takes */}
        {call.summary ? (
          <span lang="en" className="hidden min-w-0 flex-1 truncate text-muted-foreground @md:block">
            <Summary text={call.summary} />
          </span>
        ) : call.params ? (
          <span className="hidden min-w-0 flex-1 truncate font-mono text-meta text-muted-foreground @md:block">{call.params}</span>
        ) : null}
      </button>
      {open ? <Detail call={call} /> : null}
    </li>
  );
});

/** a call's summary (the API's English): what it writes in backticks (`values: true`) is code, in mono */
function Summary({ text }: { text: string }) {
  return (
    <>
      {text.split(/`([^`]+)`/).map((part, i) =>
        i % 2 ? (
          <code key={i} className="font-mono text-foreground">
            {part}
          </code>
        ) : (
          part
        ),
      )}
    </>
  );
}

/** a small heading inside an open call */
function Sub({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid min-w-0 content-start gap-2.5" aria-label={title}>
      <h3 className="text-ui font-semibold text-foreground">{title}</h3>
      {children}
    </section>
  );
}

/** an open call: what it is, its params, how to call it; on a wide card the params beside the calling */
function Detail({ call }: { call: Call }) {
  const rows = fieldsOf(call.schema, call.components);
  const [how, setHow] = useState<'curl' | 'ts'>('curl');
  const origin = window.location.origin;
  const facts: [string, ReactNode][] = [
    [t('apiref.call2'), <code className="font-mono text-meta">{t('apiref.postName', { name: call.name })}</code>],
    // a call's permission is the API's own words (English, as the API's descriptions are)
    [t('apiref.needs'), call.permission ? <span lang="en">{call.permission}</span> : t('apiref.signedInTheCallChecks')],
    [
      t('apiref.answers'),
      call.kind === 'execute'
        ? t('apiref.theRunThatTracksIt')
        : call.kind === 'read'
          ? t('apiref.atOnceItChangesNothing')
          : t('apiref.atOnceTheChangeIs'),
    ],
  ];
  if (call.source) facts.push([t('apiref.definedIn'), <code className="font-mono text-meta">{call.source}</code>]);
  return (
    <article
      id={`api-detail-${call.name}`}
      aria-label={call.name}
      className="grid min-w-0 gap-6 border-t border-border bg-muted/30 px-5 py-5"
      data-call-detail=""
    >
      {call.summary ? (
        <p lang="en" className="text-ui wrap-anywhere text-muted-foreground">
          <Summary text={call.summary} />
        </p>
      ) : null}
      <Facts rows={facts} className="max-w-3xl" />
      <ResponseFields call={call} />
      <div className="grid min-w-0 gap-6 @5xl:grid-cols-2">
        <Sub title={t('apiref.params')}>
          {!call.documented ? (
            <p className="text-ui text-muted-foreground">
              {t('apiref.itsParamsAreNotWritten')} {call.source ? t('apiref.theyAreInSource', { source: call.source }) : ''}
            </p>
          ) : rows.length ? (
            <FieldTable name={t('apiref.nameParams', { name: call.name })} fields={rows} components={call.components} input />
          ) : (
            <p className="text-ui text-muted-foreground">{t('apiref.noneSend')}</p>
          )}
        </Sub>
        <div className="grid min-w-0 content-start gap-6">
          <Sub title={t('apiref.callIt')}>
            <CodeTabs
              label={t('apiref.as')}
              value={how}
              onValueChange={setHow}
              examples={[
                { value: 'curl', label: 'curl', language: 'bash', code: curlOf(call, origin) },
                { value: 'ts', label: t('apiref.typescript'), language: 'ts', code: typescriptOf(call, origin) },
              ]}
            />
            {how === 'ts' ? (
              <a
                className={cn(buttonVariants({ variant: 'outline' }), 'w-fit max-w-full')}
                href="/vigil-client.ts"
                download="vigil-client.ts"
              >
                <DownloadIcon aria-hidden="true" />
                {t('apiref.downloadClient')}
              </a>
            ) : null}
          </Sub>
          {call.kind === 'read' ? (
            <TryIt call={call} />
          ) : (
            <p className="text-ui text-muted-foreground" data-no-try="">
              {t('apiref.writesAndExecutionsChangeThings')}
            </p>
          )}
        </div>
      </div>
    </article>
  );
}

/** a read, run with your own session: params as JSON (checked as you type), the answer as a tree or Core's refusal */
function TryIt({ call }: { call: Call }) {
  const [text, setText] = useState(() => JSON.stringify(example(call.schema), null, 2));
  const [result, setResult] = useState<{ ok: true; value: unknown } | { ok: false; error: string } | null>(null);
  const parsed = parseParams(text);
  const run = t('apiref.runName', { name: call.name });
  return (
    <Sub title={t('apiref.tryIt')}>
      <p className="text-ui text-muted-foreground">{t('apiref.itRunsAsYouWith')}</p>
      <Field invalid={!parsed.ok} className="min-w-0">
        <FieldLabel>{t('apiref.params')}</FieldLabel>
        <Textarea
          value={text}
          onValueChange={(v) => setText(String(v))}
          minRows={3}
          maxRows={12}
          spellCheck={false}
          className="font-mono"
          data-try-params=""
        />
        {parsed.ok ? null : <FieldError match>{parsed.error}</FieldError>}
      </Field>
      <div>
        <WorkButton
          variant="default"
          icon={<PlayIcon aria-hidden="true" />}
          labels={{ idle: run, working: t('work.reading'), done: t('apiref.read'), failed: run }}
          disabled={!parsed.ok}
          focusableWhenDisabled
          check={() => parsed.ok}
          work={async () => {
            if (!parsed.ok) return;
            try {
              setResult({ ok: true, value: await callByName(call.name, parsed.value) });
            } catch (e) {
              setResult({ ok: false, error: e instanceof ApiError ? e.message : String(e) });
              throw e;
            }
          }}
          data-try-run=""
        />
      </div>
      {result === null ? null : result.ok ? (
        <JsonViewer
          value={(result.value ?? null) as Json}
          label={t('apiref.answer')}
          depth={1}
          className="max-h-[420px] overflow-auto"
          data-try-answer=""
        />
      ) : (
        <Notice tone="fail" icon={AlertCircleIcon}>
          <span className="font-medium">{t('apiref.coreSaidNo')}</span>{' '}
          <span className="text-muted-foreground" data-try-refusal="">
            {result.error}
          </span>
        </Notice>
      )}
    </Sub>
  );
}
