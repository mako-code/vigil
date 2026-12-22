/**
 * Checks: uptime checks of what an app serves (its `checks`), each an HTTP(S) request or a TCP
 * connection probed by the target's own server's agent (`net.probe`; probe.ts there says where a probe may go).
 *
 * Core runs each check on its interval, with jitter (a check first runs within its first interval, never all at once
 * after a restart, and each next run lands up to a tenth of the interval either side). Every result is kept for 48
 * hours in `check_results`; an hour's results are rolled up into `check_rollups` (count, passes, time) and kept 90
 * days. `retries` failures in a row are forgiven; the next opens CheckFailing (Critical), one per app
 * whatever number of its checks fail (it names them), resolved when the last of them passes. An https answer's certificate ending within `tls_warn_days` opens
 * CertificateExpiring (Critical under 3 days or past its end), resolved once a fresh one is seen. `alerts_on: false`
 * keeps both quiet; maintenance windows hold sending as for every alert.
 *
 * A check is its writer's text, run by the target's server's agent, and its `keyword` reads the answer
 * a byte at a time. So it runs, on its interval and through RunCheck, only while the target's last saver may still
 * point it at its server (Attach there and on its swarm, `attachStillHolds`; an admin's or Vigil's save runs as
 * System). Otherwise it is held: it says so ("Held: …") and probes nothing. A check's URL or host never takes a secret
 * (a secret variable or one of Core's own): refused when saved, and held if a variable it names became secret since.
 * An app has at most 20 checks (CheckSchema), and Core starts at most
 * PROBES_PER_SERVER_S probes a second on one server (check-budget.ts); a due check over that waits a second.
 *
 *   ListChecks       one target's checks with their state, last answer and recent results (or every check you may read)
 *   GetCheckHistory  one check's results: raw within 48 hours, hourly beyond
 * The schedule waits while a target was never deployed (and does not run) and while the last thing done to it was a
 * stop, a pause or a destroy (idleWhy): such a check shows Held with why, and what it opened closes quietly. RunCheck
 * still probes it (someone asked, now).
 *
 *   RunCheck         run a target's checks (or one by name) now
 */
import type { Check, ProbeResult, ProbeSpec, Resource, ResourceTarget, User } from '@vigil/shared';
import { redact } from '@vigil/shared';
import { execute, read, type ExecuteContext } from '../api.ts';
import { agent, isConnected } from '../agents.ts';
import { core } from '../core.ts';
import { can, require_ } from '../permissions.ts';
import { allResources, attachStillHolds, findResource, getResource, onSave, stateOf } from '../resources.ts';
import { interpolatorFor, scopeOf, secretNamesIn } from '../secrets.ts';
import { HttpError } from '../users.ts';
import { openAlert, raiseAlert, resolveAlert } from './alerts.ts';
import { ProbeBudget } from './check-budget.ts';
import { placeOf } from './deploy-safety.ts';
import { appServerId, lastLifecycle } from './apps.ts';
import { log } from '../log.ts';

type Target = Resource<'App'>;
type CheckTarget = { type: 'App'; id: string };

const RAW_KEEP_MS = 48 * 3_600_000;
const ROLLUP_KEEP_MS = 90 * 86_400_000;
const RECENT = 40;
/** one CheckFailing per target, whatever number of its checks fail */
const GROUP_KEY = 'checks';
const budget = new ProbeBudget();

interface State {
  next_at: number;
  running: boolean;
  /** failed probes in a row */
  fails: number;
  last?: ProbeResult & { ts: number };
  /** why it was held at its last run (not probed) */
  held?: string;
}
const states = new Map<string, State>();
const keyOf = (t: CheckTarget, name: string) => `${t.type}:${t.id}:${name}`;

/**
 * An app's checks, each under a name of its own: its state, results and alerts are kept by it. A save refuses two of one
 * name; an app saved before Vigil did has the later ones told apart by their place (`web`, `web (2)`) until it is saved again.
 */
function checksOf(r: Target): Check[] {
  const names = new Set<string>();
  const given = new Set(r.config.checks.map((c) => c.name));
  return r.config.checks.map((c) => {
    let name = c.name;
    for (let n = 2; names.has(name) || (name !== c.name && given.has(name)); n++) name = `${c.name} (${n})`;
    names.add(name);
    return name === c.name ? c : { ...c, name };
  });
}

function ensureTables() {
  core.db.sql.exec(`
    CREATE TABLE IF NOT EXISTS check_results (
      target_type TEXT NOT NULL, target_id TEXT NOT NULL, name TEXT NOT NULL, ts INTEGER NOT NULL,
      ok INTEGER NOT NULL, ms INTEGER, code INTEGER, error TEXT, cert_not_after INTEGER
    );
    CREATE INDEX IF NOT EXISTS check_results_target ON check_results(target_type, target_id, name, ts DESC);
    CREATE INDEX IF NOT EXISTS check_results_ts ON check_results(ts);
    CREATE TABLE IF NOT EXISTS check_rollups (
      target_type TEXT NOT NULL, target_id TEXT NOT NULL, name TEXT NOT NULL, hour INTEGER NOT NULL,
      n INTEGER NOT NULL, ok_n INTEGER NOT NULL, ms_sum INTEGER NOT NULL, ms_max INTEGER NOT NULL,
      PRIMARY KEY (target_type, target_id, name, hour)
    );
  `);
}

// ------------------------------------------------------------------ what a check asks, and where
function interpolator(r: Target) {
  return interpolatorFor(r as Resource);
}

/** The server whose agent probes for an app (its own; a swarm app's manager). */
function serverOf(t: Target): string | undefined {
  return appServerId(t);
}

/** What a check asks (interpolated), and the address in words with secrets hidden. */
function specOf(r: Target, c: Check): { spec: ProbeSpec; shown: string; secrets: string[] } {
  const ip = interpolator(r);
  if (c.kind === 'tcp') {
    const host = ip.text(c.host).trim();
    return {
      spec: { kind: 'tcp', host, port: c.port, timeout_s: c.timeout_s },
      shown: redact(`${host}:${c.port}`, ip.redactList()),
      secrets: ip.redactList(),
    };
  }
  const url = ip.text(c.url).trim();
  return {
    spec: {
      kind: 'http',
      url,
      expect: c.expect,
      keyword: c.keyword || undefined,
      keyword_absent: c.keyword_absent,
      timeout_s: c.timeout_s,
      tls_verify: c.tls_verify,
    },
    shown: redact(url, ip.redactList()),
    secrets: ip.redactList(),
  };
}

/**
 * Why a target's checks may not run now, or null when they may. A check runs as its target's last saver
 * (an admin's or Vigil's save: System), and only while that saver could still point the target at its server and
 * swarm, as a deploy is (`attachStillHolds`).
 */
function heldWhy(r: Target): string | null {
  try {
    if (r.config.server_id) {
      const s = findResource('Server', r.config.server_id);
      if (s) attachStillHolds(r, { type: 'Server', id: s.id }, s.name);
    }
    if (r.config.swarm_id) {
      const w = findResource('Swarm', r.config.swarm_id);
      if (w) attachStillHolds(r, { type: 'Swarm', id: w.id }, w.name);
    }
    return null;
  } catch (e) {
    return (e as Error).message;
  }
}

/**
 * Why a target's checks wait instead of probing: it was never deployed (and does not run), or the last thing done to
 * it was a stop, a pause or a destroy (someone took it down on purpose). They run again with its next deploy or start.
 */
function idleWhy(r: Target): string | null {
  const last = lastLifecycle(r.id);
  if (last?.down)
    return `${r.name} was ${last.operation === 'DestroyApp' ? 'taken down' : 'stopped'} on purpose: its checks wait until it runs again`;
  if (last) return null;
  if ((r.info as { last_deployed_at?: number }).last_deployed_at) return null;
  // an adopted or hand-started one that runs is checked
  const state = stateOf(r as Resource);
  if (['Running', 'Unhealthy', 'Restarting', 'Deploying'].includes(state)) return null;
  return `${r.name} has not been deployed yet: its checks start with its first deploy`;
}

/** A check that names a secret is never probed (one made secret after the check was saved, say). */
function namesSecret(r: Target, c: Check): string | null {
  const names = secretNamesIn(c.kind === 'tcp' ? c.host : c.url, scopeOf(r.config), r.config);
  return names.length ? `${c.name} names the secret ${names.join(', ')}, which a check's address may not hold` : null;
}

/**
 * How a check stood when Core stopped, while its target's alert is still open: without it the first probe after a
 * restart found nothing down, and said a check that still fails had recovered.
 */
function remembered(t: CheckTarget, name: string): Pick<State, 'fails' | 'last'> {
  if (!openAlert(t as ResourceTarget, 'CheckFailing', GROUP_KEY)) return { fails: 0 };
  const rows = core.db.all<{
    ts: number;
    ok: number;
    ms: number | null;
    code: number | null;
    error: string | null;
    cert_not_after: number | null;
  }>(
    'SELECT ts, ok, ms, code, error, cert_not_after FROM check_results WHERE target_type = ? AND target_id = ? AND name = ? ORDER BY ts DESC LIMIT 50',
    t.type,
    t.id,
    name,
  );
  if (!rows.length) return { fails: 0 };
  const passed = rows.findIndex((r) => r.ok);
  return { fails: passed < 0 ? rows.length : passed, last: { ...rows[0]!, ok: !!rows[0]!.ok } };
}

// ------------------------------------------------------------------ one run
/** Probe one check now, keep the result, and open or resolve its alerts. A held check probes nothing. */
/** `asked`: RunCheck, someone asking now: it probes a target whose schedule waits (never deployed, stopped on purpose) */
async function runOne(r: Target, c: Check, asked = false): Promise<ProbeResult & { ts: number; shown: string; held?: string }> {
  const t: CheckTarget = { type: r.type as CheckTarget['type'], id: r.id };
  const k = keyOf(t, c.name);
  const st = states.get(k) ?? { next_at: 0, running: false, ...remembered(t, c.name) };
  states.set(k, st);
  const { spec, shown, secrets } = specOf(r, c);
  const server = serverOf(r);
  const ts = Date.now();
  let res: ProbeResult;
  const idle = asked ? null : idleWhy(r);
  if (idle) {
    // nothing to check: what failed before is forgotten, and an open CheckFailing closes quietly
    st.held = idle;
    st.fails = 0;
    st.last = undefined;
    if (!failingChecks(r).length)
      resolveAlert({ type: r.type, id: r.id } as ResourceTarget, 'CheckFailing', undefined, {
        send: false,
        data: { closed_note: 'Not running on purpose' },
      });
    return { ok: false, ms: null, code: null, error: `Held: ${idle}`, cert_not_after: null, ts, shown, held: idle };
  }
  const held = heldWhy(r) ?? namesSecret(r, c);
  if (held) {
    // nothing was asked, so nothing is known: no result, no alert
    st.held = held;
    return { ok: false, ms: null, code: null, error: `Held: ${held}`, cert_not_after: null, ts, shown, held };
  }
  st.held = undefined;
  if (!server || !isConnected(server)) {
    // nothing is known while the server is away (ServerUnreachable says so): no result, no alert
    return { ok: false, ms: null, code: null, error: 'Its server is not connected', cert_not_after: null, ts, shown };
  }
  st.running = true;
  try {
    res = await agent(server).call('net.probe', spec, { timeout: (c.timeout_s + 5) * 1000 });
  } catch (e) {
    res = { ok: false, ms: null, code: null, error: (e as Error).message, cert_not_after: null };
  } finally {
    st.running = false;
  }
  res = { ...res, error: res.error ? redact(res.error, secrets) : null };
  record(t, c.name, ts, res);
  st.last = { ...res, ts };
  st.fails = res.ok ? 0 : st.fails + 1;
  judge(r, c, st, shown);
  return { ...res, ts, shown };
}

function record(t: CheckTarget, name: string, ts: number, r: ProbeResult) {
  try {
    core.db.run(
      'INSERT INTO check_results (target_type, target_id, name, ts, ok, ms, code, error, cert_not_after) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      t.type,
      t.id,
      name,
      ts,
      r.ok ? 1 : 0,
      r.ms,
      r.code,
      r.error,
      r.cert_not_after,
    );
    const hour = Math.floor(ts / 3_600_000) * 3_600_000;
    core.db.run(
      `INSERT INTO check_rollups (target_type, target_id, name, hour, n, ok_n, ms_sum, ms_max) VALUES (?, ?, ?, ?, 1, ?, ?, ?)
       ON CONFLICT(target_type, target_id, name, hour) DO UPDATE SET n = n + 1, ok_n = ok_n + excluded.ok_n, ms_sum = ms_sum + excluded.ms_sum, ms_max = MAX(ms_max, excluded.ms_max)`,
      t.type,
      t.id,
      name,
      hour,
      r.ok ? 1 : 0,
      r.ms ?? 0,
      r.ms ?? 0,
    );
  } catch (e) {
    log.error('check result not kept', e);
  }
}

/** Open, refresh or resolve CheckFailing and CertificateExpiring for one check after a result. */
function judge(r: Target, c: Check, st: State, shown: string) {
  const t = { type: r.type, id: r.id } as ResourceTarget;
  const base = { ...placeOf(r), check: c.name, kind: c.kind, target_url: shown };
  if (!r.config.alerts_on) {
    // alerts off: whatever is open closes quietly
    resolveAlert(t, 'CheckFailing', undefined, { send: false });
    resolveAlert(t, 'CertificateExpiring', c.name, { send: false });
    return;
  }
  const last = st.last!;
  // one CheckFailing for the target, naming every check of it that is down now
  const down = failingChecks(r);
  // every check it named since it opened: its end speaks of all of them
  const seen = () => [
    ...new Set([...((openAlert(t, 'CheckFailing', GROUP_KEY)?.data.checks_seen as string[] | undefined) ?? []), ...down]),
  ];
  if (!down.length) {
    // every open one of the target (nothing when none is open)
    resolveAlert(t, 'CheckFailing', undefined, { data: { ms: last.ms, code: last.code } });
  } else if (!last.ok && st.fails > c.retries) {
    raiseAlert(
      t,
      'CheckFailing',
      'Critical',
      { ...base, check: down[0], checks: down, checks_seen: seen(), error: last.error, code: last.code, fails: st.fails },
      { key: GROUP_KEY },
    );
  } else if (openAlert(t, 'CheckFailing', GROUP_KEY)) {
    // one of them passes again, others still fail: the open alert names the ones left (quietly)
    raiseAlert(t, 'CheckFailing', 'Critical', { check: down[0], checks: down }, { key: GROUP_KEY, send: false });
  }
  // nothing to warn of any more: the warning is off, or it asks an address with no certificate
  if (c.kind !== 'http' || c.tls_warn_days <= 0 || (last.ok && !last.cert_not_after))
    resolveAlert(t, 'CertificateExpiring', c.name, { send: false, data: { closed_note: 'Not watched any more' } });
  else if (last.cert_not_after) {
    const days = Math.floor((last.cert_not_after - Date.now()) / 86_400_000);
    if (days < c.tls_warn_days)
      raiseAlert(
        t,
        'CertificateExpiring',
        days < 3 ? 'Critical' : 'Warning',
        { ...base, key: c.name, days, not_after: last.cert_not_after },
        { key: c.name },
      );
    else if (openAlert(t, 'CertificateExpiring', c.name))
      resolveAlert(t, 'CertificateExpiring', c.name, { data: { days, not_after: last.cert_not_after } });
  }
}

/** The target's checks that are down now: failed past their retries at their last probe. */
function failingChecks(r: Target): string[] {
  const t: CheckTarget = { type: r.type as CheckTarget['type'], id: r.id };
  return checksOf(r)
    .filter((c) => {
      const st = states.get(keyOf(t, c.name));
      return c.enabled && !!st?.last && !st.last.ok && st.fails > c.retries;
    })
    .map((c) => c.name);
}

// ------------------------------------------------------------------ the schedule
const jitter = (intervalMs: number) => (Math.random() * 2 - 1) * Math.min(intervalMs * 0.1, 30_000);
const targets = (): Target[] => allResources('App').filter((r) => (r.config.checks ?? []).length > 0);

/** Run what is due. A check first runs within its first interval (spread out), then every interval give or take a tenth. */
function tick() {
  const now = Date.now();
  const live = new Set<string>();
  for (const r of targets()) {
    const server = serverOf(r) ?? '';
    for (const c of checksOf(r)) {
      const k = keyOf({ type: r.type as CheckTarget['type'], id: r.id }, c.name);
      // one turned off is no longer kept: what it failed is forgotten, and its alert closes, as a removed one's
      if (!c.enabled) continue;
      live.add(k);
      let st = states.get(k);
      if (!st) {
        st = {
          next_at: now + Math.random() * Math.min(c.interval_s * 1000, 15_000),
          running: false,
          ...remembered({ type: r.type as CheckTarget['type'], id: r.id }, c.name),
        };
        states.set(k, st);
      }
      // its interval was made shorter since: the new one counts from now, not from the end of the old
      if (st.next_at - now > c.interval_s * 1100) st.next_at = now + Math.random() * Math.min(c.interval_s * 1000, 15_000);
      if (st.running || now < st.next_at) continue;
      // this server's probes for this second are spent: it waits for the next one
      if (!budget.take(server, now)) continue;
      st.next_at = now + c.interval_s * 1000 + jitter(c.interval_s * 1000);
      void runOne(r, c).catch((e) => log.error(`check ${c.name} on ${r.name} failed`, e));
    }
  }
  // a check removed (or its resource deleted) stops; its open alerts close quietly (CheckFailing when no other check
  // of the target is down)
  for (const k of [...states.keys()]) {
    if (live.has(k)) continue;
    states.delete(k);
    const [type, id, ...rest] = k.split(':');
    const name = rest.join(':');
    const r = type === 'App' ? (findResource(type, id) as Target | undefined) : undefined;
    const down = r ? failingChecks(r) : [];
    if (!down.length)
      resolveAlert({ type: type as 'App', id }, 'CheckFailing', undefined, { send: false, data: { closed_note: 'Check removed' } });
    else if (r)
      raiseAlert(
        { type: r.type, id: r.id } as ResourceTarget,
        'CheckFailing',
        'Critical',
        { check: down[0], checks: down },
        { key: GROUP_KEY, send: false },
      );
    resolveAlert({ type: type as 'App', id }, 'CertificateExpiring', name, { send: false, data: { closed_note: 'Check removed' } });
  }
}

function prune() {
  try {
    const now = Date.now();
    core.db.run('DELETE FROM check_results WHERE ts < ?', now - RAW_KEEP_MS);
    core.db.run('DELETE FROM check_rollups WHERE hour < ?', now - ROLLUP_KEEP_MS);
  } catch (e) {
    log.error('check retention failed', e);
  }
}

// ------------------------------------------------------------------ the API
function targetOf(p: { app?: string; target?: { type: string; id: string } }): Target {
  if (p.app) return getResource('App', p.app);
  if (p.target?.type === 'App') return getResource('App', p.target.id);
  throw new HttpError(400, { code: 'err.checks.nameAnApp' });
}

type Status = 'Up' | 'Down' | 'Failing' | 'Pending' | 'Paused' | 'Held' | 'Unknown';
/** One check as the UI shows it: its state now, its last answer and its recent results. */
function present(r: Target, c: Check) {
  const t = { type: r.type as CheckTarget['type'], id: r.id };
  const st = states.get(keyOf(t, c.name));
  const recent = core.db
    .all<{ ts: number; ok: number; ms: number | null; code: number | null; error: string | null; cert_not_after: number | null }>(
      'SELECT ts, ok, ms, code, error, cert_not_after FROM check_results WHERE target_type = ? AND target_id = ? AND name = ? ORDER BY ts DESC LIMIT ?',
      t.type,
      t.id,
      c.name,
      RECENT,
    )
    .reverse();
  const last = recent[recent.length - 1];
  const day = core.db.get<{ n: number; ok_n: number }>(
    'SELECT COUNT(*) AS n, SUM(ok) AS ok_n FROM check_results WHERE target_type = ? AND target_id = ? AND name = ? AND ts >= ?',
    t.type,
    t.id,
    c.name,
    Date.now() - 86_400_000,
  );
  const fails = st?.fails ?? (last && !last.ok ? 1 : 0);
  // a check that may not run says why, whatever it answered before
  const held = c.enabled ? (heldWhy(r) ?? namesSecret(r, c) ?? idleWhy(r)) : null;
  const status: Status = !c.enabled
    ? 'Paused'
    : held
      ? 'Held'
      : !last
        ? 'Pending'
        : last.ok
          ? 'Up'
          : fails > c.retries
            ? 'Down'
            : 'Failing';
  const certDays = last?.cert_not_after ? Math.floor((last.cert_not_after - Date.now()) / 86_400_000) : undefined;
  return {
    name: c.name,
    kind: c.kind,
    target: specOf(r, c).shown,
    enabled: c.enabled,
    interval_s: c.interval_s,
    retries: c.retries,
    status,
    held: held ?? undefined,
    fails,
    last: last
      ? { ts: last.ts, ok: !!last.ok, ms: last.ms, code: last.code, error: last.error, cert_not_after: last.cert_not_after }
      : undefined,
    next_at: st?.next_at,
    cert_days: certDays,
    uptime_24h: day?.n ? Math.round(((day.ok_n ?? 0) / day.n) * 1000) / 10 : undefined,
    recent: recent.map((x) => ({ ts: x.ts, ok: !!x.ok, ms: x.ms })),
  };
}

/**
 * A check's URL or host takes plain variables only. A secret there would go wherever the check points
 * (any host, any path), and redaction only hides what is shown.
 */
function refuseSecretsInChecks(next: { config: { checks?: Check[]; server_id?: string; swarm_id?: string } }) {
  for (const c of next.config.checks ?? []) {
    const names = secretNamesIn(`${c.url ?? ''}\n${c.host ?? ''}`, scopeOf(next.config), next.config);
    if (names.length)
      throw new HttpError(400, { code: 'err.checks.theCheckNameNamesTheSecret', params: { name: c.name, names: names.join(', ') } });
  }
}

/** Two checks of one name would share one state, and one of them never run. Asked when the checks change: a save of anything else goes on. */
function refuseSameNames(next: { config: { checks?: Check[] } }, prev?: { config: { checks?: Check[] } }) {
  const checks = next.config.checks ?? [];
  const names = checks.map((c) => c.name);
  const twice = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))];
  if (twice.length && JSON.stringify(checks) !== JSON.stringify(prev?.config.checks))
    throw new HttpError(400, { code: 'err.checks.sameName', params: { n: twice.length, names: twice.join(', ') } });
}

export function registerChecks() {
  ensureTables();
  onSave('App', (next, prev) => {
    refuseSecretsInChecks(next);
    refuseSameNames(next, prev);
  });
  read(
    'ListChecks',
    (p: { app?: string; target?: { type: string; id: string } }, ctx) => {
      if (p.app || p.target) {
        const r = targetOf(p);
        require_(ctx.user, { type: r.type, id: r.id }, 'View');
        return checksOf(r).map((c) => present(r, c));
      }
      // every check the caller may read, with its target (a dashboard: "3 up, 1 down")
      return targets()
        .filter((r) => can(ctx.user as User, { type: r.type, id: r.id }, 'View'))
        .flatMap((r) =>
          checksOf(r).map((c) => ({
            ...present(r, c),
            address: specOf(r, c).shown,
            target: { type: r.type, id: r.id },
            target_name: r.name,
            recent: undefined,
          })),
        );
    },
    { summary: 'The checks of an app ({ app }) with their state and recent results; without one, every check you may read' },
  );
  read(
    'GetCheckHistory',
    (p: { app?: string; target?: { type: string; id: string }; name: string; hours?: number }, ctx) => {
      const r = targetOf(p);
      require_(ctx.user, { type: r.type, id: r.id }, 'View');
      const c = checksOf(r).find((x) => x.name === p.name);
      if (!c) throw new HttpError(404, { code: 'err.checks.nameHasNoCheckNamedName2', params: { name: r.name, name2: p.name } });
      const hours = Math.max(1, Math.min(Number(p.hours ?? 24), 90 * 24));
      const since = Date.now() - hours * 3_600_000;
      if (hours <= 48) {
        const points = core.db.all<{ ts: number; ok: number; ms: number | null; code: number | null; error: string | null }>(
          'SELECT ts, ok, ms, code, error FROM check_results WHERE target_type = ? AND target_id = ? AND name = ? AND ts >= ? ORDER BY ts ASC',
          r.type,
          r.id,
          c.name,
          since,
        );
        return { name: c.name, resolution: 'raw', points: points.map((x) => ({ ...x, ok: !!x.ok })) };
      }
      const hoursRows = core.db.all<{ hour: number; n: number; ok_n: number; ms_sum: number; ms_max: number }>(
        'SELECT hour, n, ok_n, ms_sum, ms_max FROM check_rollups WHERE target_type = ? AND target_id = ? AND name = ? AND hour >= ? ORDER BY hour ASC',
        r.type,
        r.id,
        c.name,
        since,
      );
      return {
        name: c.name,
        resolution: 'hour',
        points: hoursRows.map((x) => ({
          ts: x.hour,
          n: x.n,
          ok_n: x.ok_n,
          uptime: x.n ? x.ok_n / x.n : null,
          ms_avg: x.n ? Math.round(x.ms_sum / x.n) : null,
          ms_max: x.ms_max,
        })),
      };
    },
    { summary: "One check's results: raw for up to 48 hours, hourly rollups (kept 90 days) beyond" },
  );
  execute(
    'RunCheck',
    async (p: { app?: string; target?: { type: string; id: string }; name?: string }, ctx: ExecuteContext) => {
      const r = targetOf(p);
      const list = checksOf(r).filter((c) => !p.name || c.name === p.name);
      if (!list.length)
        throw new HttpError(
          404,
          p.name
            ? { code: 'err.checks.nameHasNoCheckNamedName2', params: { name: r.name, name2: p.name } }
            : { code: 'err.checks.nameHasNoChecks', params: { name: r.name } },
        );
      for (const c of list) {
        ctx.update.stage(c.name, `${c.kind === 'tcp' ? 'connect to' : 'GET'} ${specOf(r, c).shown}`);
        const res = await runOne(getResource(r.type, r.id) as Target, c, true);
        if (res.held) ctx.update.err(`Not probed. Held: ${res.held}`);
        else if (res.ok)
          ctx.update.out(
            `${c.kind === 'tcp' ? 'Connected' : `Answered ${res.code}`} in ${res.ms} ms${res.cert_not_after ? `. Its certificate ends ${new Date(res.cert_not_after).toISOString().slice(0, 10)}` : ''}.`,
          );
        else ctx.update.err(res.error ?? 'Failed');
        ctx.update.end(res.ok);
        const st = states.get(keyOf({ type: r.type as CheckTarget['type'], id: r.id }, c.name));
        if (st) st.next_at = Date.now() + c.interval_s * 1000 + jitter(c.interval_s * 1000);
      }
    },
    {
      target: (p) => {
        const r = targetOf(p);
        return { type: r.type, id: r.id };
      },
    },
  );
}

export function startChecks() {
  const t = setInterval(tick, 1_000);
  t.unref();
  setTimeout(prune, 30_000).unref();
  setInterval(prune, 3_600_000).unref();
}
