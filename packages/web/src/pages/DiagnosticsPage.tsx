/**
 * Settings › Diagnostics: how Core reaches every server you can read and what each engine says about itself, and (for
 * admins) Core's reach to the git providers and registries it holds accounts for. Its header says Core's own facts (its
 * version, how long it has been up, its runtime, when this was read) and Check again (the one filled button: a fresh
 * read, not Core's last). Then the figures; the checks as rows, the worst first, each with its mark, what was checked,
 * what it said and, when it did not pass, what to do about it; each engine's facts under them; what failed last beside
 * them. Read again when a server connects or drops.
 */
import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Button, buttonVariants } from '@/etro/ui/button';
import { Progress } from '@/etro/ui/progress';
import { Stat, StatLabel, StatValue } from '@/etro/ui/stat';
import { StatusMark, type MarkStatus } from '@/etro/ui/status-mark';
import { AlertIcon, ArrowRightIcon, GlobeIcon, HeartPulseIcon, InfoIcon, RefreshIcon, ServerIcon } from '@/etro/ui/icons';
import { cn } from '@/etro/lib/utils';
import { type ReadResult, read } from '../lib/api';
import { onLive } from '../lib/live';
import { useRead } from '../lib/reads';
import { useValue } from '../lib/signal';
import { store } from '../lib/store';
import { ago, list as listWords, num, plainError, uptime } from '../lib/format';
import { kindName } from '../lib/kinds';
import { runFailed } from '../lib/runs';
import { A } from '../lib/router';
import type { Icon } from '../lib/icons';
import { Facts, Section } from '../components/page';
import { FaultNotice } from '../components/FaultNotice';
import { RunRow } from '../components/AutomateKit';
import { useWork } from '../components/use-work';
import { SettingsPage, Tile } from './settings/kit';
import { locale, t } from '../i18n';

// ---------------------------------------------------------------- what Core answers
type AgentDiag = NonNullable<ServerDiag['agent']>;
type ServerDiag = Diagnostics['servers'][number];

type Diagnostics = ReadResult<'GetDiagnostics'>;

/** a server becomes stable this long after its connection changes: read again then */
const SETTLE_MS = 1200;

const KIND: Record<string, () => string> = {
  local: () => t('diagnostics.thisHost'),
  inbound: () => t('diagnostics.coreDialsIt'),
  outbound: () => t('diagnostics.itDialsCore'),
};
/** the engine's name: a product's own (said as it is), or "Engine" when the agent could not tell */
const engineName = (e: AgentDiag['engine']) =>
  e === 'docker'
    ? 'Docker' // i18n-ignore: a product's name
    : e === 'podman'
      ? 'Podman' // i18n-ignore: a product's name
      : t('diagnostics.engine');
const ms = (v: number) => t('diagnostics.vMs', { v: v < 1 ? '<1' : num(Math.round(v)) });
/** the engine's version, with its API's after it as Docker says it ("29.1.0 (API 1.52)") */
const engineVersion = (a: AgentDiag) =>
  a.engine_version ? `${a.engine_version}${a.api_version ? ` (API ${a.api_version})` : ''}` : undefined;

// ---------------------------------------------------------------- a server's state, and the checks

type Look = 'live' | 'notes' | 'failed' | 'off';
/** the server's one word: it answers, answers with problems, does not answer, or is turned off */
function look(s: ServerDiag): Look {
  if (!s.enabled) return 'off';
  if (!s.connection.connected) return 'failed';
  if (s.agent && !s.agent.socket.reachable) return 'failed';
  if (s.agent?.compose_error || s.agent?.warnings?.length || s.agent_error) return 'notes';
  return 'live';
}
const LOOK: Record<Look, { mark: MarkStatus; word: (s: ServerDiag) => string; tone?: 'fail' | 'warn' }> = {
  live: { mark: 'healthy', word: () => t('diagnostics.healthy') },
  notes: { mark: 'unhealthy', word: () => t('diagnostics.answersWithNotes'), tone: 'warn' },
  failed: {
    mark: 'failed',
    word: (s) => (s.connection.connected ? t('diagnostics.engineNotAnswering') : t('diagnostics.notConnected')),
    tone: 'fail',
  },
  off: { mark: 'idle', word: () => t('diagnostics.disabled') },
};

/** one check: whether something answers as it should, what it said, and what to do when it does not */
interface Check {
  key: string;
  state: 'done' | 'needs' | 'failed' | 'skipped';
  name: string;
  result: string;
  /** the result is Docker's or a dialer's own text (said as it came) */
  raw?: boolean;
  fix?: string;
  href?: string;
}
const CHECK: Record<Check['state'], { rank: number; mark: MarkStatus; word: () => string; ink: string }> = {
  failed: { rank: 0, mark: 'failed', word: () => t('diagnostics.failed'), ink: 'text-destructive-text' },
  needs: { rank: 1, mark: 'unhealthy', word: () => t('diagnostics.toLookAt'), ink: 'text-warning-text' },
  done: { rank: 2, mark: 'passed', word: () => t('diagnostics.passed'), ink: 'text-muted-foreground' },
  skipped: { rank: 3, mark: 'skipped', word: () => t('diagnostics.skipped'), ink: 'text-muted-foreground' },
};

type Unopened = NonNullable<Diagnostics['core']['unopened']>;
/** what a sealed value that does not open belongs to, as its place in the app is called */
const otherName = (o: NonNullable<Unopened['others']>[number]): string =>
  o.kind === 'resource'
    ? `${kindName(o.type ?? '')} ${o.name}`
    : o.kind === 'github_app'
      ? t('settings.githubApp')
      : o.kind === 'directory'
        ? t('settings.directorySignIn')
        : o.name;
/** What Core keeps sealed and no vault key it has opens (a backup restored without its key): named, to be entered again. */
function unopenedOf(u: Unopened | undefined): Check[] {
  if (!u) return [];
  const row = (key: string, name: string, items: string[], fix: string, href?: string): Check[] =>
    items.length ? [{ key: `sealed:${key}`, state: 'failed', name, result: listWords(items), fix, href }] : [];
  return [
    ...row(
      'secrets',
      t('diagnostics.checkSecretsOpen'),
      u.secrets.map((s) => `${s.key} (${[s.env, s.target].filter(Boolean).join(', ')})`),
      t('diagnostics.fixSecretsOpen'),
      '/secrets',
    ),
    ...row('accounts', t('diagnostics.checkAuthenticatorsOpen'), u.accounts, t('diagnostics.fixAuthenticatorsOpen'), '/settings/users'),
    ...row('others', t('diagnostics.checkOthersOpen'), (u.others ?? []).map(otherName), t('diagnostics.fixOthersOpen')),
  ];
}

/**
 * Every check the diagnostics answer, the worst first: what Core keeps sealed and cannot open; settings it cannot read; proxies it does not trust; each server's
 * connection, its agent, its engine, compose and the engine's own warnings; then Core's reach to the git providers and registries it holds accounts for.
 */
function checksOf(d: Diagnostics): Check[] {
  const out: Check[] = unopenedOf(d.core.unopened);
  for (const x of d.core.ignored_settings ?? [])
    out.push({
      key: `setting:${x.name}:${x.value}`,
      state: 'needs',
      name: t('diagnostics.checkSettings'),
      result: t(x.used ? 'diagnostics.settingReplaced' : 'diagnostics.settingLeftOut', x),
      fix: t('diagnostics.fixSetting'),
    });
  for (const address of d.core.untrusted_forwarders ?? [])
    out.push({
      key: `forwarder:${address}`,
      state: 'needs',
      name: t('diagnostics.checkClientAddresses'),
      result: t('diagnostics.forwarderNotTrusted', { address }),
      fix: t('diagnostics.fixForwarder', { address }),
    });
  for (const s of d.servers) {
    const href = `/servers/${s.id}`;
    const connect = t('diagnostics.checkConnect', { name: s.name });
    if (!s.enabled) {
      out.push({ key: `${s.id}:conn`, state: 'skipped', name: connect, result: t('diagnostics.disabled'), href });
      continue;
    }
    const lat = s.connection.latency_ms;
    out.push(
      s.connection.connected
        ? {
            key: `${s.id}:conn`,
            state: 'done',
            name: connect,
            result: [s.connection.kind ? (KIND[s.connection.kind]?.() ?? s.connection.kind) : '', lat !== undefined ? ms(lat) : '']
              .filter(Boolean)
              .join(' · '),
            href,
          }
        : {
            key: `${s.id}:conn`,
            state: 'failed',
            name: connect,
            result: plainError(s.connection.error) || t('diagnostics.notConnected'),
            fix: t('diagnostics.fixConnect', { name: s.name }),
            href,
          },
    );
    if (s.connection.connected && s.agent_error)
      out.push({
        key: `${s.id}:agent`,
        state: 'needs',
        name: t('diagnostics.checkAgent', { name: s.name }),
        result: plainError(s.agent_error),
        fix: t('diagnostics.fixAgent', { name: s.name }),
        href,
      });
    const a = s.agent;
    if (!a) continue;
    const engine = engineName(a.engine);
    out.push(
      a.socket.reachable
        ? {
            key: `${s.id}:engine`,
            state: 'done',
            name: t('diagnostics.checkEngine', { engine, name: s.name }),
            result: [engineVersion(a) ?? '', a.socket.ms !== undefined ? ms(a.socket.ms) : ''].filter(Boolean).join(' · '),
            href,
          }
        : {
            key: `${s.id}:engine`,
            state: 'failed',
            name: t('diagnostics.checkEngine', { engine, name: s.name }),
            result: a.socket.error ?? t('diagnostics.engineNotAnswering'),
            raw: !!a.socket.error,
            fix: t('diagnostics.fixEngine', { engine, name: s.name, socket: a.socket.host || t('diagnostics.defaultSocket') }),
            href,
          },
    );
    out.push(
      a.compose_version
        ? { key: `${s.id}:compose`, state: 'done', name: t('diagnostics.checkCompose', { name: s.name }), result: a.compose_version, href }
        : {
            key: `${s.id}:compose`,
            state: 'needs',
            name: t('diagnostics.checkCompose', { name: s.name }),
            result: a.compose_error ?? t('diagnostics.notFound'),
            raw: !!a.compose_error,
            fix: t('diagnostics.fixCompose', { name: s.name }),
            href,
          },
    );
    (a.warnings ?? []).forEach((w, i) =>
      out.push({
        key: `${s.id}:warn:${i}`,
        state: 'needs',
        name: t('diagnostics.checkWarning', { engine, name: s.name }),
        result: w,
        raw: true,
        href,
      }),
    );
  }
  for (const x of d.reachability ?? []) {
    const key = `reach:${x.kind}:${x.domain}`;
    const name = t('diagnostics.checkReach', { domain: x.domain });
    out.push(
      x.reachable
        ? {
            key,
            state: 'done',
            name,
            result: [
              x.kind === 'git' ? t('diagnostics.gitProvider') : t('diagnostics.registry'),
              x.status === 401 ? t('diagnostics.answersAsksToSignIn') : t('diagnostics.answersHttpStatus', { status: x.status ?? '' }),
              x.ms !== undefined ? ms(x.ms) : '',
            ]
              .filter(Boolean)
              .join(' · '),
          }
        : { key, state: 'failed', name, result: x.error ?? x.url, raw: true, fix: t('diagnostics.fixReach', { domain: x.domain }) },
    );
  }
  return out
    .map((c, i) => [c, i] as const)
    .sort(([a, i], [b, j]) => CHECK[a.state].rank - CHECK[b.state].rank || i - j)
    .map(([c]) => c);
}

// ---------------------------------------------------------------- the page

export function DiagnosticsPage() {
  // Check again reads afresh (Core asks every agent now, not its last answer): the next read is fresh, and says when
  // it is in
  const fresh = useRef<{ resolve: () => void; reject: (e: unknown) => void } | null>(null);
  const d = useRead(() => {
    const waiting = fresh.current;
    fresh.current = null;
    const p = read('GetDiagnostics', waiting ? { fresh: true } : {});
    if (waiting) p.then(() => waiting.resolve(), waiting.reject);
    return p;
  }, []);
  const w = useWork();
  const again = () =>
    void w.run(
      () =>
        new Promise<void>((resolve, reject) => {
          fresh.current = { resolve, reject };
          d.refetch();
        }),
    );

  // a server connecting or dropping changes the picture: read again, once things settle
  const { refetch } = d;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onLive((e) => {
      if (e.type !== 'resource' || e.target.type !== 'Server') return;
      clearTimeout(timer);
      timer = setTimeout(refetch, SETTLE_MS);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [refetch]);

  const x = d.value;
  const checks = useMemo(() => (x ? checksOf(x) : []), [x]);
  return (
    <SettingsPage
      title={t('diagnostics.diagnostics')}
      description={
        x
          ? [
              t('diagnostics.coreVersionUpUptime', { version: x.core.version, uptime: uptime(x.core.uptime_s) }),
              x.core.node
                ? t('diagnostics.nodeReplaceOnPlatform', { replace: x.core.node.replace(/^v/, ''), platform: x.core.platform ?? '' })
                : '',
              t('diagnostics.readAgo', { ago: ago(x.ts) }),
            ]
              .filter(Boolean)
              .join(' · ')
          : t('diagnostics.howCoreReachesEachServer')
      }
      actions={
        <Button working={w.working} seal={w.seal} onClick={again}>
          <RefreshIcon aria-hidden="true" />
          {w.status === 'working' ? t('work.checking') : w.status === 'done' ? t('diagnostics.checked') : t('diagnostics.checkAgain')}
        </Button>
      }
      notices={
        d.fault && !x ? (
          <Section title={t('diagnostics.diagnosticsDidNotLoad')}>
            <FaultNotice of={d} />
          </Section>
        ) : x ? (
          <AtAGlance d={x} />
        ) : undefined
      }
      side={d.fault && !x ? undefined : <FailedLast />}
    >
      {d.fault && !x ? null : (
        <>
          <Checks checks={checks} loading={!x} />
          {x ? <Engines servers={x.servers} read={x.ts} /> : null}
        </>
      )}
    </SettingsPage>
  );
}

// ---------------------------------------------------------------- the figures

function AtAGlance({ d }: { d: Diagnostics }) {
  const servers = d.servers;
  const connected = servers.filter((s) => s.connection.connected).length;
  const notes = servers.filter((s) => look(s) === 'notes' || look(s) === 'failed').length;
  const reach = d.reachability;
  const reached = reach?.filter((r) => r.reachable).length ?? 0;
  return (
    <div
      role="group"
      aria-label={t('diagnostics.diagnosticsAtAGlance')}
      className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(14rem,1fr))]"
    >
      <Figure
        label={t('diagnostics.serversConnected')}
        icon={ServerIcon}
        value={connected}
        unit={t('diagnostics.ofServerscount', { serversCount: servers.length })}
        warn={connected < servers.length}
        line={
          connected < servers.length ? t('diagnostics.nNotConnected', { n: servers.length - connected }) : t('diagnostics.everyOneAnswers')
        }
        meter={servers.length ? connected / servers.length : undefined}
      />
      <Figure
        label={t('diagnostics.toLookAt')}
        icon={HeartPulseIcon}
        value={notes}
        unit={notes === 1 ? t('diagnostics.server') : t('diagnostics.servers')}
        warn={notes > 0}
        line={notes ? t('diagnostics.anEngineThatWarnsOr') : t('diagnostics.noEngineWarns')}
      />
      {/* Core's version and how long it has been up are the header's */}
      {reach ? (
        <Figure
          label={t('diagnostics.gitAndRegistries')}
          icon={GlobeIcon}
          value={reached}
          unit={t('diagnostics.ofReachcountReached', { reachCount: reach.length })}
          warn={reached < reach.length}
          line={t('diagnostics.theHostsCoreHoldsAccounts')}
        />
      ) : null}
    </div>
  );
}

/** A figure: what it counts, the number (it rolls), "of N" beside it, a line under it, and a meter when it is a share. */
function Figure(p: { label: string; icon: Icon; value: number; unit: string; line: string; warn?: boolean; meter?: number }) {
  const I = p.warn ? AlertIcon : p.icon;
  return (
    <Stat className="h-full p-4">
      <StatLabel className="flex items-center gap-1.5">
        <I aria-hidden="true" className={cn('size-4', p.warn ? 'text-warning-text' : 'text-muted-foreground')} />
        {p.label}
      </StatLabel>
      <span className="flex items-baseline gap-1.5">
        <StatValue value={p.value} locale={locale()} className={cn('text-2xl', p.warn && 'text-warning-text')} />
        <span className="text-ui text-muted-foreground">{p.unit}</span>
      </span>
      <p className="text-meta text-muted-foreground">{p.line}</p>
      {p.meter !== undefined ? (
        <Progress
          value={p.meter * 100}
          aria-label={p.label}
          className={cn('pt-1.5', p.warn && '[&_[data-slot=progress-indicator]]:bg-warning')}
        />
      ) : null}
    </Stat>
  );
}

// ---------------------------------------------------------------- the checks

function Checks({ checks, loading }: { checks: Check[]; loading: boolean }) {
  const n = (s: Check['state']) => checks.filter((c) => c.state === s).length;
  const words = useMemo(
    () => Object.fromEntries(Object.values(CHECK).map((c) => [c.mark, c.word()])) as Partial<Record<MarkStatus, string>>,
    [locale()],
  );
  return (
    <Section
      title={t('diagnostics.checks')}
      description={loading ? t('parts.reading') : t('diagnostics.checksFacts', { ok: n('done'), warn: n('needs'), fail: n('failed') })}
      flush
    >
      {loading ? null : !checks.length ? (
        <p className="flex items-start gap-2 px-4 py-3 text-ui text-muted-foreground">
          <ServerIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          {t('diagnostics.noServersToShowServers')}
        </p>
      ) : (
        <ul aria-label={t('diagnostics.checks')} className="divide-y divide-border">
          {checks.map((c) => (
            <li key={c.key} data-key={c.key} data-state={c.state} className="flex items-start gap-3 px-4 py-3">
              <StatusMark status={CHECK[c.state].mark} labels={words} className="mt-0.5 shrink-0" />
              <span className="grid min-w-0 gap-0.5 text-ui">
                <span className="font-medium text-foreground">
                  {c.href ? (
                    <A href={c.href} morph={false} className="rounded-sm hover:underline focus-visible:focus-ring">
                      {c.name}
                    </A>
                  ) : (
                    c.name
                  )}
                </span>
                <span lang={c.raw ? 'en' : undefined} className={cn('break-words [overflow-wrap:anywhere]', CHECK[c.state].ink)}>
                  {c.result}
                </span>
                {c.fix ? (
                  <span className="flex items-start gap-1.5 text-foreground">
                    <ArrowRightIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                    <span>{c.fix}</span>
                  </span>
                ) : null}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------- each engine's facts

function Engines({ servers, read: at }: { servers: ServerDiag[]; read: number }) {
  const withAgent = servers.filter((s) => s.agent);
  if (!withAgent.length) return null;
  return (
    <Section title={t('diagnostics.engines')} description={t('diagnostics.howCoreReachesEachAnd', { ago: ago(at) })} flush>
      <ul aria-label={t('diagnostics.engines')} className="divide-y divide-border">
        {withAgent.map((s) => (
          <Engine key={s.id} s={s} a={s.agent!} />
        ))}
      </ul>
      {withAgent.some((s) => s.agent?.engine === 'podman') ? (
        <p className="flex items-start gap-2 border-t border-border px-4 py-3 text-ui text-muted-foreground">
          <InfoIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          {t('diagnostics.podmanAnswersThroughItsDocker')}
        </p>
      ) : null}
    </Section>
  );
}

function Engine({ s, a }: { s: ServerDiag; a: AgentDiag }) {
  const l = LOOK[look(s)];
  const system = [a.os, a.arch].filter(Boolean).join(', ');
  const rows: [ReactNode, ReactNode][] = [
    [engineName(a.engine), engineVersion(a) ?? '—'],
    [t('diagnostics.compose'), a.compose_version ?? <span className="text-destructive-text">{t('diagnostics.notFound')}</span>],
    [t('diagnostics.storageDriver'), a.storage_driver],
    [t('diagnostics.cgroups'), a.cgroup_version ? `v${a.cgroup_version}${a.cgroup_driver ? `, ${a.cgroup_driver}` : ''}` : a.cgroup_driver],
    [t('diagnostics.operatingSystem'), system ? <span title={system}>{system}</span> : undefined],
    [
      t('diagnostics.kernel'),
      a.kernel ? (
        <span className="font-mono text-meta" title={a.kernel}>
          {a.kernel}
        </span>
      ) : undefined,
    ],
    [
      t('diagnostics.socket'),
      <span className="font-mono text-meta" title={a.socket.error ?? a.socket.host}>
        {a.socket.host || t('diagnostics.defaultSocket')}
      </span>,
    ],
    [
      t('diagnostics.agent'),
      a.local_secrets
        ? t('diagnostics.agentWithSecrets', { version: a.agent_version || s.connection.agent_version || '—', n: a.local_secrets })
        : a.agent_version || s.connection.agent_version || '—',
    ],
    [t('diagnostics.swarm'), a.swarm && a.swarm !== 'inactive' ? a.swarm : undefined],
    [t('diagnostics.mode'), a.rootless ? 'Rootless' : undefined],
  ];
  return (
    <li data-key={s.id} data-state={look(s)} className="grid gap-3 px-4 py-4">
      <A href={`/servers/${s.id}`} data-morph-key={s.id} className="flex min-w-0 items-center gap-3 rounded-md focus-visible:focus-ring">
        <Tile icon={ServerIcon} tone={l.tone} />
        <span className="min-w-0 truncate text-ui font-medium text-foreground hover:underline">{s.name}</span>
        <StatusMark status={l.mark} labels={{ [l.mark]: l.word(s) }} showLabel className="ms-auto shrink-0 text-ui" />
      </A>
      <Facts
        className="grid-cols-1 gap-y-1 sm:grid-cols-[minmax(8rem,auto)_minmax(0,1fr)] sm:gap-y-2 sm:pl-11 [&_dt:not(:first-child)]:max-sm:pt-2"
        rows={rows.filter(([, v]) => v !== undefined && v !== '')}
      />
    </li>
  );
}

// ---------------------------------------------------------------- what failed last

/** The runs that failed last, across what this person can read: one read of Activity, the live ones from the store. */
function FailedLast() {
  const kept = useRead(() => read('ListActivity', { limit: 80 }), [], { fallback: [] });
  const updates = useValue(store.updates);
  const failed = useMemo(() => {
    const seen = new Set<string>();
    return [...updates, ...(kept.value ?? [])]
      .filter((u) => runFailed(u) && !seen.has(u.id) && (seen.add(u.id), true))
      .sort((a, b) => b.start_ts - a.start_ts)
      .slice(0, 6);
  }, [updates, kept.value]);
  return (
    <Section
      title={t('diagnostics.whatFailedLast')}
      description={
        kept.fault
          ? undefined
          : !kept.value
            ? t('parts.reading')
            : failed.length
              ? t('count.run', { n: failed.length })
              : t('diagnostics.noneOfTheLastRuns')
      }
      actions={
        <A href="/activity?show=failed" morph={false} className={cn(buttonVariants({ variant: 'ghost', size: 'xs' }))}>
          {t('diagnostics.allRuns')}
        </A>
      }
      flush
    >
      {kept.fault && !failed.length ? (
        <div className="p-3">
          <FaultNotice of={kept} />
        </div>
      ) : failed.length ? (
        <div className="divide-y divide-border">
          {failed.map((u) => (
            <RunRow key={u.id} u={u} on={u.target.type === 'System' ? undefined : u.target_name} />
          ))}
        </div>
      ) : null}
    </Section>
  );
}
