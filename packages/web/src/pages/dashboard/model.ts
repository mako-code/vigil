/**
 * What the dashboard says, worked out from the store: pure functions with no React and no words of their own (the
 * words come in as `Words`: the page passes its t(), a test the English catalog), so the page only draws and a test
 * reads what a person reads.
 *
 *   glance       the header's line: is everything OK, in numbers
 *   attentionOf  what is open, worst first: every open alert, then what is ready to apply with no alert of its own
 *   changesOf    what changed, as recent-activity's events: the runs that change something (a workflow's run and what
 *                it started told as one) and the secret changes (by the secret's name, so the same name changed in two
 *                environments folds into one line)
 *   lineWords    a line of what changed in words: its sentence, its note, a folded part's words
 *   appsFirst    the apps, the ones that want a look first
 *   serverRank   the servers, unreachable first, then the busiest
 */
import { EXECUTIONS, type ResourceType } from '@vigil/shared';
import { rowsById } from '../../lib/list-index.ts';
import { alertTargetName, type AlertItem } from '../../lib/alerts.ts';
import type { ListItem, UpdateItem } from '../../lib/store';
import type { Key } from '../../i18n';

/** the words the functions say things in */
export interface Words {
  t: (key: Key, values?: Record<string, string | number>) => string;
  /** a run's operation in words ("Deploy", "Apply") */
  op: (operation: string) => string;
  /** a run's step ("Pulling images") */
  stage: (stage: string) => string;
  duration: (ms: number) => string;
  /** "a, b and c" */
  list: (items: string[]) => string;
}

const BAD = new Set(['NotOk', 'Failed', 'Dead', 'Unhealthy']);
const RUNNING = new Set(['Running', 'Ok', 'Healthy']);

/** an app's or a sandbox's state as one of a figure's parts: running, unhealthy (amber), failing (red), not running */
export type Part = 'live' | 'warn' | 'fail' | 'off';
export const partOf = (state: string): Part =>
  state === 'Running' ? 'live' : state === 'Unhealthy' ? 'warn' : BAD.has(state) ? 'fail' : 'off';

// ---------------------------------------------------------------- the header's line

/** Summarise only confirmed counts. An unavailable alert feed cannot establish that the fleet is clear. */
export function glance(w: Words, apps: ListItem[], servers: ListItem[], alerts: number | undefined, waiting = 0, filtered = false): string {
  const running = apps.filter((r) => RUNNING.has(r.state)).length;
  const unhealthy = apps.filter((r) => r.state === 'Unhealthy').length;
  const failing = apps.filter((r) => BAD.has(r.state) && r.state !== 'Unhealthy').length;
  const away = servers.filter((s) => s.state !== 'Ok' && s.state !== 'Disabled').length;
  const disabled = servers.filter((s) => s.state === 'Disabled').length;
  const serverLine = disabled
    ? w.t('dashboard.glanceDisabled', { n: servers.length, up: servers.length - disabled - away, disabled, away })
    : w.t('dashboard.glanceServers', { n: servers.length, away });
  return [
    apps.length
      ? w.t('dashboard.glanceApps', { n: apps.length, running, unhealthy, failing })
      : filtered
        ? w.t('dashboard.noMatchingApps')
        : w.t('dashboard.glanceNoApps'),
    filtered && !servers.length ? w.t('dashboard.noMatchingServers') : serverLine,
    alerts === undefined ? '' : w.t('dashboard.glanceAlerts', { n: alerts }),
    waiting ? w.t(filtered ? 'dashboard.waitingGlobal' : 'dashboard.glanceWaiting', { n: waiting }) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

// ---------------------------------------------------------------- what is open

type Level = 'fail' | 'warn' | 'note';
/** the one thing to do about it, in place: deploy an app (to take a newer image in, or new commits), apply a blueprint */
interface Act {
  kind: 'update' | 'deploy' | 'apply';
  id: string;
}
export interface Attention {
  key: string;
  level: Level;
  type?: ResourceType;
  id?: string;
  name: string;
  ts?: number;
  /** the open alert, as Core keeps it */
  alert?: AlertItem;
  /** what waits with no alert of its own */
  waits?: 'newerImage' | 'changesWaiting' | 'repoMoved';
  /** a newer image: the services it is for, else the image */
  services?: string[];
  image?: string;
  act?: Act;
}

/** an alert's own action, where there is one to take from here (a blueprint whose last apply failed has none) */
function alertAct(a: AlertItem, lists: Record<ResourceType, ListItem[]>): Act | undefined {
  const id = a.target.id;
  if (a.type === 'BlueprintChangesPending')
    return rowsById(lists.Blueprint ?? []).get(id)?.state === 'Failed' ? undefined : { kind: 'apply', id };
  if (a.type === 'AppImageUpdateAvailable' && a.target.type === 'App') return { kind: 'update', id };
  return undefined;
}

const RANK: Record<Level, number> = { fail: 0, warn: 1, note: 2 };

/**
 * What is open: every open alert (the bell's, the sidebar's and the Alerts page's, so the numbers agree), worst first,
 * then what is ready to apply with no alert of its own (a newer image, a blueprint's changes, a repository that moved
 * on). `keep` narrows it to what the chosen tags hold; an alert about Vigil itself is always kept.
 */
export function attentionOf(
  lists: Record<ResourceType, ListItem[]>,
  alerts: AlertItem[],
  keep: (r: ListItem) => boolean,
  types: readonly ResourceType[],
): Attention[] {
  const out: Attention[] = [];
  const alerted = new Set<string>();
  for (const a of alerts) {
    const it = a.target.type;
    if (it !== 'System') {
      const r = rowsById(lists[it] ?? []).get(a.target.id);
      if (r && !keep(r)) continue;
      alerted.add(`${it}:${a.target.id}`);
    }
    out.push({
      key: `alert:${a.id}`,
      level: a.level === 'Critical' ? 'fail' : a.level === 'Warning' ? 'warn' : 'note',
      type: it === 'System' ? undefined : it,
      id: it === 'System' ? undefined : a.target.id,
      name: alertTargetName(a) ?? (it === 'System' ? 'Core' : a.target.id),
      ts: a.ts,
      alert: a,
      act: alertAct(a, lists),
    });
  }
  for (const it of types) {
    for (const r of lists[it]) {
      if (r.template || !keep(r) || alerted.has(`${it}:${r.id}`) || BAD.has(r.state)) continue;
      const base = { key: `${it}:${r.id}`, type: it, id: r.id, name: r.name };
      if (r.info.update_available)
        out.push({
          ...base,
          level: 'warn',
          waits: 'newerImage',
          services: r.info.services_with_update ?? [],
          image: r.info.image,
          act: it === 'App' ? { kind: 'update', id: r.id } : undefined,
        });
      else if (it === 'Blueprint' && r.state === 'Pending')
        out.push({ ...base, level: 'note', waits: 'changesWaiting', act: { kind: 'apply', id: r.id } });
      else if (it === 'App' && r.info.changed) out.push({ ...base, level: 'note', waits: 'repoMoved', act: { kind: 'deploy', id: r.id } });
    }
  }
  return out.sort((a, b) => RANK[a.level] - RANK[b.level] || (b.ts ?? 0) - (a.ts ?? 0));
}

// ---------------------------------------------------------------- what changed

/** runs that start others: a burst is told by them */
const LEADS = new Set(['RunWorkflow', 'ApplyBlueprint']);

/** runs that look or tell rather than change anything: not among what changed */
const LOOKS = new Set([
  'RunCheck',
  'TestNotificationChannel',
  'SendAlert',
  'ScanImage',
  'BackupVolume',
  'BackupCoreDatabase',
  'ExportAuditEvents',
  'TestAuditSink',
  'CheckForUpgrades',
  'Sleep',
  'RunSandboxCommand',
  'RunAppService',
  'ClearRepoCache',
]);
/** a run that changes something (what "What changed" tells) */
const changes = (op: string) => op in EXECUTIONS && !LOOKS.has(op) && !op.startsWith('Cancel');

/** a change of secrets (ListSecretChanges): who, when, which names, in which environment; never a value */
export interface SecretChange {
  id: string;
  ts: number;
  by: string;
  env: string;
  env_name: string;
  status: 'applied' | 'pending' | 'rejected' | 'withdrawn';
  /** prev_version 0: the name is new */
  items: { name: string; kind: 'set' | 'remove'; prev_version?: number }[];
}

/** how a change came out: a run's outcome, or a secret change applied or waiting for approval */
export type ChangeKind = 'done' | 'failed' | 'working' | 'secret' | 'secretWaiting';
/**
 * One change, as recent-activity tells it: runs of alike changes (the same kind, by the same person, to the same
 * `target`) fold into one line. A run's `target` is what ran on what with what it started, so a schedule's repeats fold;
 * a secret change's is the secret's name, so "Added RS_TOKEN" in two environments folds.
 */
export interface Change {
  id: string;
  actor: string;
  kind: ChangeKind;
  target: string;
  at: number;
  /** its page: the run's, or the environment's */
  href: string;
  /** a run, with the runs started with it (a workflow's deploys) */
  run?: { lead: UpdateItem; rest: UpdateItem[] };
  secret?: SecretChange;
}

const outcomeOf = (us: UpdateItem[]): 'working' | 'done' | 'failed' =>
  us.some((u) => u.status !== 'Complete') ? 'working' : us.every((u) => u.success || u.cancelled) ? 'done' : 'failed';
const whoRan = (u: UpdateItem) => u.operator_name ?? u.operator;

/**
 * What changed, newest first. Runs by one person that started within `gap` of each other are one change, told by the
 * run that started the others (a workflow's, a blueprint's apply) or the first of them; one under way, or one that
 * ended a moment ago (`held`), stands alone so its ending is seen where it ran.
 */
export function changesOf(
  updates: UpdateItem[],
  o: { gap?: number; held?: (id: string) => boolean; keep?: (op: string) => boolean; secrets?: SecretChange[] } = {},
): Change[] {
  const gap = o.gap ?? 5000;
  const live = (u: UpdateItem) => u.status !== 'Complete' || !!o.held?.(u.id);
  const keep = o.keep ?? changes;
  const sorted = updates.filter((u) => keep(u.operation)).sort((a, b) => b.start_ts - a.start_ts);
  const bursts: UpdateItem[][] = [];
  for (const u of sorted) {
    const cur = bursts[bursts.length - 1];
    const last = cur?.[cur.length - 1];
    if (cur && last && !live(u) && !live(last) && last.operator === u.operator && last.start_ts - u.start_ts <= gap) cur.push(u);
    else bursts.push([u]);
  }
  const out: Change[] = bursts.map((b) => {
    const lead = b.find((u) => LEADS.has(u.operation)) ?? b[b.length - 1]!;
    const rest = b.filter((u) => u !== lead);
    const with_ = rest
      .map((u) => `${u.operation}:${u.target.id}`)
      .sort()
      .join(',');
    return {
      id: lead.id,
      actor: whoRan(lead),
      kind: outcomeOf(b),
      target: `${lead.operation}:${lead.target.type}:${lead.target.id}|${with_}`,
      at: lead.start_ts,
      href: `/activity/${lead.id}`,
      run: { lead, rest },
    };
  });
  for (const c of o.secrets ?? [])
    if (c.status === 'applied' || c.status === 'pending')
      out.push({
        id: `secret:${c.id}`,
        actor: c.by,
        kind: c.status === 'pending' ? 'secretWaiting' : 'secret',
        target: c.items
          .map((it) => it.name)
          .sort()
          .join(','),
        at: c.ts,
        href: `/secrets/e/${encodeURIComponent(c.env)}`,
        secret: c,
      });
  return out.sort((a, b) => b.at - a.at);
}

/** what came with a run, said once per kind: "Deploy: wa-api, wa-web" */
function withWords(w: Words, rest: UpdateItem[]): string {
  const by = new Map<string, string[]>();
  for (const u of [...rest].sort((a, b) => a.start_ts - b.start_ts)) {
    const k = w.op(u.operation);
    const names = by.get(k) ?? [];
    const name = u.target_name ?? u.target.id;
    if (!names.includes(name)) names.push(name);
    by.set(k, names);
  }
  return [...by].map(([k, names]) => `${k}: ${names.join(', ')}`).join(' · ');
}

/** how a run that ended came out, with how long it took: "Done in 12 s", "Failed after 3 s", "Cancelled after 1 min" */
function outcomeWords(w: Words, u: UpdateItem, kind: ChangeKind): string {
  const took = u.end_ts ? w.duration(u.end_ts - u.start_ts) : undefined;
  if (u.cancelled) return took ? w.t('dashboard.cancelledAfter', { duration: took }) : w.t('state.Cancelled');
  if (kind === 'failed') return took ? w.t('parts.failedAfterDuration', { duration: took }) : w.t('state.Failed');
  return took ? w.t('dashboard.doneIn', { duration: took }) : w.t('state.RunDone');
}

/** a secret change's verb: every name removed, every name new, or changed */
const secretVerb = (cs: SecretChange[]): 'removed' | 'added' | 'changed' => {
  const items = cs.flatMap((c) => c.items);
  if (items.length && items.every((it) => it.kind === 'remove')) return 'removed';
  if (items.length && items.every((it) => it.kind === 'set' && it.prev_version === 0)) return 'added';
  return 'changed';
};

/**
 * A line of what changed in words. `changes` are the line's, newest first (one, or a run of alike ones folded);
 * `live` is the newest's run as it runs now (its steps), `now` the clock.
 *   sentence   "Deploy wa-api", "Added RS_TOKEN in rs-staging", folded across environments "Added RS_TOKEN"
 *   note       what it came to and who: "Failed after 12 s · admin", "Pulling images · 42 s · admin",
 *              "rs-staging and Base · admin · waits for approval"
 *   part       one folded change's own words: its outcome, or its environment
 */
export function lineWords(w: Words, changes: Change[], o: { now: number; live?: UpdateItem }) {
  const first = changes[0]!;
  if (first.secret) {
    const cs = changes.map((c) => c.secret!);
    const c = cs[0]!;
    const n = c.items.length;
    const name = c.items[0]?.name ?? '';
    const verb = secretVerb(cs);
    const sentence =
      cs.length === 1
        ? w.t(verb === 'removed' ? 'dashboard.secretsRemoved' : verb === 'added' ? 'dashboard.secretsAdded' : 'dashboard.secretsChanged', {
            n,
            name,
            env: c.env_name || c.env,
          })
        : w.t(verb === 'removed' ? 'dashboard.secretRemoved' : verb === 'added' ? 'dashboard.secretAdded' : 'dashboard.secretChanged', {
            n,
            name,
          });
    const envs = [...new Set(cs.map((x) => x.env_name || x.env))];
    const note = [cs.length > 1 ? w.list(envs) : '', c.by, first.kind === 'secretWaiting' ? w.t('dashboard.secretWaits') : '']
      .filter(Boolean)
      .join(' · ');
    return { sentence, note, part: (x: Change) => x.secret!.env_name || x.secret!.env };
  }
  const u = o.live ?? first.run!.lead;
  const name = u.target_name ?? (u.target.type === 'System' ? 'Core' : u.target.id);
  const sentence = w.t('dashboard.opOnName', { opWords: w.op(u.operation), name });
  const with_ = first.run!.rest.length ? withWords(w, first.run!.rest) : '';
  let note: string;
  if (first.kind === 'working') {
    const logs = o.live?.logs ?? [];
    const step = w.stage(logs.length ? logs[logs.length - 1]!.stage : 'Starting');
    const stepsDone = logs.filter((l) => l.end_ts && l.success).length;
    note = [
      with_,
      step,
      stepsDone ? w.t('dashboard.stepsDone', { n: stepsDone }) : '',
      w.duration(Math.max(0, o.now - u.start_ts)),
      first.actor,
    ]
      .filter(Boolean)
      .join(' · ');
  } else note = [outcomeWords(w, u, first.kind), with_, first.actor].filter(Boolean).join(' · ');
  return { sentence, note, part: (x: Change) => outcomeWords(w, x.run!.lead, x.kind) };
}

// ---------------------------------------------------------------- apps and servers

/** the apps, the ones that want a look first (failing, a newer image or new commits, then the rest), then the latest
 * deployed */
export function appsFirst(apps: ListItem[]): ListItem[] {
  const rank = (r: ListItem) =>
    BAD.has(r.state)
      ? 0
      : r.info.update_available || r.info.changed
        ? 1
        : RUNNING.has(r.state)
          ? 3
          : ['Down', 'NotDeployed', 'Stopped', 'Unknown'].includes(r.state)
            ? 4
            : 2;
  return [...apps].sort(
    (a, b) => rank(a) - rank(b) || (b.info.last_deployed_at ?? 0) - (a.info.last_deployed_at ?? 0) || a.name.localeCompare(b.name),
  );
}

/** a server's rank on the dashboard: unreachable first, then the busiest, the disabled last */
export const serverRank = (s: ListItem) =>
  (s.state === 'NotOk' ? 0 : s.state === 'Disabled' ? 3 : 1) * 1000 -
  Math.max(s.info.cpu_perc ?? 0, s.info.mem_perc ?? 0, s.info.disk_perc ?? 0);
