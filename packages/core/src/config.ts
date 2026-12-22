/**
 * Core's settings from the environment (VIGIL_*). A setting that is a secret may instead come from a file:
 * VIGIL_<NAME>_FILE (SECRET_SETTINGS lists them; envOrFile reads them).
 *
 * A number, a time, a timezone, a proxy, an origin or a public address Core cannot use never stops it: it goes by the
 * nearest value it takes, or the default, and says so in its log and in Settings › Diagnostics (`ignore`). What stops it
 * at start, with one line that names the variable: a port nothing can listen on, a file or a security setting that
 * cannot be read (a policy, a frame origin, a short metrics token), a push contact that is none, Tailscale set up wrong.
 */
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import { cleanCidrs, runningVersion } from '@vigil/shared';
import { envOrFile, prefixedWithFiles } from '@vigil/shared/node/env';
import { tailscaleOrigin } from './tailscale.ts';
import { log } from './log.ts';

const env = (k: string) => process.env[`VIGIL_${k}`];
/** the settings that are secrets: each also read from the file VIGIL_<NAME>_FILE names */
const SECRET_SETTINGS = [
  'INIT_ADMIN_PASSWORD',
  'WEBHOOK_SECRET',
  'BACKUP_S3_ACCESS_KEY_ID',
  'BACKUP_S3_SECRET_ACCESS_KEY',
  'GIT_PROVIDERS',
  'IMAGE_REGISTRIES',
  'VAULT_KEY',
  'METRICS_TOKEN',
] as const;
const secret = (k: (typeof SECRET_SETTINGS)[number]) => envOrFile(`VIGIL_${k}`);
const bool = (v: string | undefined, d: boolean) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
const wrong = (name: string, value: string, takes: string) =>
  new Error(`VIGIL_${name}: ${JSON.stringify(value.slice(0, 200))} is not ${takes}`);

/** A setting whose value Core cannot use, and what it goes by instead ('' when the value is left out). */
interface IgnoredSetting {
  name: string;
  value: string;
  used: string;
}
const ignored = new Map<string, IgnoredSetting>();
/** The settings Core started without, for Settings › Diagnostics. */
export const ignoredSettings = () => [...ignored.values()];
/** Core starts all the same, and says it once in its log: a typo in one setting takes nobody's Vigil down. */
function ignore<T extends string | number>(name: string, value: string, takes: string, used: T): T {
  const key = `${name}=${value}`;
  if (!ignored.has(key)) {
    ignored.set(key, { name: `VIGIL_${name}`, value: value.slice(0, 200), used: String(used) });
    log.warn(`${wrong(name, value, takes).message}. ${used === '' ? 'It is left out' : `${used} is used`}`);
  }
  return used;
}

interface Bounds {
  min?: number;
  max?: number;
}
const between = (o: Bounds) =>
  o.min !== undefined && o.max !== undefined
    ? ` from ${o.min} to ${o.max}`
    : o.min !== undefined
      ? ` of at least ${o.min}`
      : o.max !== undefined
        ? ` of at most ${o.max}`
        : '';
/** the nearest one it takes, or the default when it is no number */
const inside = (n: number, d: number, o: Bounds) => (Number.isFinite(n) ? Math.min(Math.max(n, o.min ?? -Infinity), o.max ?? Infinity) : d);
/** A number, or the default when the variable is not set. */
function num(name: string, d: number, o: Bounds & { raw?: string } = {}): number {
  const v = (o.raw ?? env(name))?.trim();
  if (!v) return d;
  const n = inside(Number(v), d, o);
  return n === Number(v) ? n : ignore(name, v, `a number${between(o)} (as ${d})`, n);
}
const UNIT_S: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86_400 };
/** A time in seconds: a number, or one with its unit (90s, 30m, 12h, 7d). */
function seconds(name: string, d: number, o: Bounds = {}): number {
  const v = env(name)?.trim();
  if (!v) return d;
  const m = /^(\d+(?:\.\d+)?)\s*([smhd])$/i.exec(v);
  const given = m ? Number(m[1]) * UNIT_S[m[2]!.toLowerCase()]! : Number(v);
  const n = inside(given, d, o);
  return n === given ? n : ignore(name, v, `a time in seconds${between(o)} (as ${d}, or with a unit: 90s, 30m, 12h, 7d)`, n);
}
/** The longest a timer waits (2^31 ms, 24 days): one set longer fires at once. */
const TIMER_MAX_S = 2_147_483;
/** The longest a browser keeps a cookie. */
const COOKIE_MAX_S = 400 * 86_400;

/** How long an MCP session may sit idle (VIGIL_MCP_IDLE_S). */
export const mcpIdleS = () => seconds('MCP_IDLE_S', 1800, { min: 1 });
/** How often the directory is asked about everyone who signs in with it (VIGIL_LDAP_CHECK_INTERVAL_S). */
export const ldapCheckS = () => seconds('LDAP_CHECK_INTERVAL_S', 300, { min: 5, max: TIMER_MAX_S });
/** How long an auto update a scan held up waits (VIGIL_SCAN_HOLD_S). */
export const scanHoldS = () => seconds('SCAN_HOLD_S', 86_400, { min: 1 });
/** How long an upgraded agent has to connect again (VIGIL_UPGRADE_TIMEOUT_S). */
export const upgradeTimeoutS = () => Math.min(Math.max(seconds('UPGRADE_TIMEOUT_S', 120), 10), 900);

const isHttpUrl = (v: string) => /^https?:$/.test(URL.parse(v)?.protocol ?? '');

/**
 * The address people reach Core at, as VIGIL_PUBLIC_URL says it. One without http:// or https:// is taken as http: with
 * https the session cookie would be lost to a browser that comes over http, and a proxy that speaks https in front works
 * either way. (The Tailscale sidecar speaks nothing but https.) What names no host is as good as not set.
 */
function publicAddress(typed: string, port: number, serve: string): string {
  const unset = `http://localhost:${port}`;
  if (!typed || isHttpUrl(typed)) return typed || unset;
  const rest = typed.replace(/^(?:[a-z][a-z0-9+.-]*:?)?\/\//i, '').replace(/^([^/:]+):443(?=\/|$)/, '$1');
  const guess = `${serve === 'sidecar' ? 'https' : 'http'}://${rest}`;
  const used = /^(?:\[[0-9a-f:.]+\]|[^\s/?#@:[\]]+)(?::\d+)?(?:\/\S*)?$/i.test(rest) && isHttpUrl(guess) ? guess : unset;
  return ignore('PUBLIC_URL', typed, 'an http or https address (as https://vigil.example.com)', used);
}

const isZone = (z: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: z });
    return true;
  } catch {
    return false;
  }
};
/**
 * The timezone schedules run in: VIGIL_TIMEZONE, else TZ, else the host's. TZ is the system's, and may hold what only
 * the C library reads (`:/etc/localtime`, `CET-1CEST`): the zone it means then, or UTC, and the log says which.
 */
export function timezone(): string {
  const set = env('TIMEZONE')?.trim();
  if (set) {
    if (isZone(set)) return set;
    return ignore('TIMEZONE', set, 'a timezone (as Europe/Berlin or UTC)', systemZone());
  }
  return systemZone();
}
function systemZone(): string {
  const host = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const tz = process.env.TZ?.trim();
  if (!tz) return host && isZone(host) ? host : 'UTC';
  if (isZone(tz)) return tz;
  const path = tz.replace(/^:/, '');
  let file = path;
  try {
    if (path.startsWith('/')) file = realpathSync(path);
  } catch {
    // no such file: the name is looked at as it is
  }
  const zone = [file.replace(/^.*\/zoneinfo[^/]*\//, ''), host].find((z) => z && isZone(z)) ?? 'UTC';
  log.warn(
    `TZ is ${JSON.stringify(tz.slice(0, 200))}, which is no timezone's name: schedules use ${zone}. Set VIGIL_TIMEZONE to choose it`,
  );
  return zone;
}

/** Settings read where they are used, checked with the rest at start. */
function checkOtherSettings() {
  for (const read of [mcpIdleS, ldapCheckS, scanHoldS, upgradeTimeoutS]) read();
  num('PING_SECONDS', 15);
  for (const p of list(env('TRUSTED_PROXIES')))
    if (p !== 'loopback' && cleanCidrs([p]).bad.length)
      ignore('TRUSTED_PROXIES', p, 'an address, a range or loopback (as 172.30.84.1, 172.16.0.0/12)', '');
  for (const o of list(env('ALLOWED_ORIGINS')))
    if (!isHttpUrl(o) || URL.parse(o)!.origin !== o)
      ignore('ALLOWED_ORIGINS', o, 'an origin (scheme://host[:port], as https://vigil.example.com)', '');
}
const list = (v?: string) =>
  (v ?? '')
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean);

/** A provider: a domain and its accounts (git providers also say whether they use https). */
interface ConfigProvider {
  domain: string;
  https: boolean;
  accounts: { username: string; token: string }[];
}

/**
 * VIGIL_GIT_PROVIDERS / VIGIL_IMAGE_REGISTRIES: JSON, one provider or a list, in this shape
 * ([{ "domain": "github.com", "accounts": [{ "username": "bot", "token": "…" }] }]). A value that does not parse is
 * reported by name only (it holds tokens) and ignored.
 */
function providers(key: 'GIT_PROVIDERS' | 'IMAGE_REGISTRIES', defaultDomain: string): ConfigProvider[] {
  const raw = secret(key);
  if (!raw?.trim()) return [];
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    log.error(`VIGIL_${key} is not JSON; no accounts were read from it`);
    return [];
  }
  const out: ConfigProvider[] = [];
  for (const p of (Array.isArray(v) ? v : [v]) as Record<string, unknown>[]) {
    if (!p || typeof p !== 'object') continue;
    const accounts = (Array.isArray(p.accounts) ? p.accounts : Array.isArray(p.account) ? p.account : []) as Record<string, unknown>[];
    out.push({
      domain: String(p.domain || defaultDomain),
      https: p.https !== false,
      accounts: accounts
        .filter((a) => a && (a.username || a.account))
        .map((a) => ({ username: String(a.username ?? a.account), token: String(a.token ?? '') })),
    });
  }
  return out;
}

/**
 * The logo is shown by the browser under Core's CSP (csp.ts: img-src names Core itself, data: and the origin of an
 * https logo): other schemes never load.
 */
function logoUrl(v: string): string {
  const s = v.trim();
  if (!s) return '';
  if (/^https:\/\//i.test(s) || /^data:image\/(png|jpeg|gif|webp|svg\+xml|avif)[;,]/i.test(s) || /^\/(?!\/)/.test(s)) return s;
  log.error('VIGIL_LOGO_URL must be an https: URL, a data:image/ URL or a path on Core; it is ignored');
  return '';
}

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const ORIGIN = new RegExp(`^https?://(?:(?:\\*\\.)?${LABEL}(?:\\.${LABEL})+|localhost)(?::(\\d{1,5}))?$`);
/**
 * VIGIL_FRAME_ANCESTORS: the origins that may show Vigil in a frame (CSP frame-ancestors), separated by commas, spaces
 * or new lines. Each is scheme://host[:port], http or https, a host's first label may be `*.` with at least three
 * labels after it (https://*.apps.example.com; `*.co.uk`, `*.github.io` or `*.example.com` would let a
 * whole public suffix or every site of one owner frame Vigil); nothing else: no `*`, no bare scheme, no path, no
 * keyword, no `;`, no IPv6 literal (CSP has no form for one). One that is not is a start-up error (a security header
 * is never written from a guess). Empty: no frames at all.
 */
export function parseFrameAncestors(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const item of (raw ?? '').split(/[\s,]+/).filter(Boolean)) {
    const o = item.toLowerCase().replace(/\/$/, '');
    const m = ORIGIN.exec(o);
    const port = m?.[1] !== undefined ? Number(m[1]) : 1;
    if (!m || port < 1 || port > 65535)
      throw new Error(
        `VIGIL_FRAME_ANCESTORS: ${JSON.stringify(item.slice(0, 200))} is not an origin (scheme://host[:port], as https://dash.example.com)`,
      );
    const wild = /^https?:\/\/\*\.([^:/]+)/.exec(o);
    if (wild && wild[1]!.split('.').length < 3)
      throw new Error(
        `VIGIL_FRAME_ANCESTORS: ${JSON.stringify(item.slice(0, 200))} is not an origin Vigil takes: a wildcard needs at least three labels after it (https://*.apps.example.com), or name each origin`,
      );
    if (!out.includes(o)) out.push(o);
  }
  return out;
}

/** VIGIL_METRICS_TOKEN, when set, is at least this long (a scrape token is guessed otherwise) */
const METRICS_TOKEN_MIN = 24;
function metricsToken(v: string | undefined): string {
  const t = v ?? '';
  if (t && t.length < METRICS_TOKEN_MIN)
    throw new Error(`VIGIL_METRICS_TOKEN is ${t.length} characters: give one of at least ${METRICS_TOKEN_MIN} (openssl rand -hex 32)`);
  return t;
}

/** VIGIL_PASSWORD_MIN_LENGTH: whole characters, never under 8 nor over 128 */
export function passwordMinLength(raw: string | undefined): number {
  const n = Math.floor(num('PASSWORD_MIN_LENGTH', 8, { raw: raw ?? '' }));
  return Math.min(128, Math.max(8, n));
}

/**
 * VIGIL_PUSH_CONTACT: who a Web Push service writes to about this Core (VAPID's `sub`). An email address or a mailto:
 * one, or an https: address; anything else is a start-up error. Unset: the public address when it is https, else
 * mailto:admin@localhost (push services that check it want a real one: set it).
 */
export function pushContact(v: string | undefined, publicUrl: string): string {
  const s = (v ?? '').trim();
  if (!s) return /^https:\/\//i.test(publicUrl) ? publicUrl.replace(/(?<!\/)\/+$/, '') : 'mailto:admin@localhost';
  if (/^mailto:[^\s@]+@[^\s@]+$/i.test(s) || /^https:\/\/[^\s/]+/i.test(s)) return s;
  if (/^[^\s@:]+@[^\s@]+$/.test(s)) return `mailto:${s}`;
  throw new Error(`VIGIL_PUSH_CONTACT: ${JSON.stringify(s.slice(0, 200))} is not an email address or an https: address`);
}

export interface CoreConfig {
  title: string;
  port: number;
  bind: string;
  tailscale_serve: 'off' | 'sidecar' | number;
  data_dir: string;
  /** the public URL people and webhooks reach Core at */
  public_url: string;
  /**
   * The audience a CI job's token must carry: VIGIL_CI_AUDIENCE, else VIGIL_PUBLIC_URL as it was set. Empty
   * when neither is: the address Core falls back to (http://localhost:<port>) is every install's, so it is no audience.
   */
  ci_audience: string;
  /** serve the built web app from here */
  web_dir: string;
  /** serve the built user documentation at /docs from here (docs/site, npm run docs:build) */
  docs_dir: string;
  /** run an agent inside Core for its own host */
  local_agent: boolean;
  local_server_name: string;
  jwt_ttl_s: number;
  /**
   * no new accounts from the sign-up form or a first sign-in with a provider, whatever the security policy says
   * (invitations and SCIM still make them: an admin or the identity provider vouches for those)
   */
  disable_user_registration: boolean;
  /** the shortest password Core takes (8 to 128) */
  password_min_length: number;
  /** origins that may frame Vigil (CSP frame-ancestors); empty: none */
  frame_ancestors: string[];
  /** the contact Web Push services may write to about this Core (VAPID `sub`): a mailto: or an https: address */
  push_contact: string;
  /** GET /metrics answers a bearer of this token; empty: off */
  metrics_token: string;
  admins_create_only: boolean;
  everyone_views: boolean;
  read_only_ui: boolean;
  /** VIGIL_MCP=false: the MCP server at /mcp is off whatever Settings › AI says (mcp.ts) */
  mcp_enabled: boolean;
  no_confirm_dialogs: boolean;
  init_admin_username: string;
  init_admin_password: string;
  locked_logins: string[];
  webhook_secret: string;
  /**
   * Vigil: host:port pairs an app template source may be read from although they are private or plain http (a git
   * server on the LAN). Everything else is https to a public address only.
   */
  template_source_allow: string[];
  /**
   * Registry hosts (host[:port], as an image names them) Core may read tags from although they are
   * private, and over plain http when they do not speak https. Everything else is https to a public address, or to the
   * host of a registry account.
   */
  registry_allow: string[];
  monitoring_interval_s: number;
  resource_poll_interval_s: number;
  keep_stats_for_days: number;
  keep_alerts_for_days: number;
  keep_runs_for_days: number;
  /** how long audit events are kept (VIGIL_KEEP_AUDIT_FOR_DAYS, 365; 0 keeps them for ever); Settings can change it */
  keep_audit_for_days: number;
  /** an audit sink this far behind raises AuditForwardingFailing (VIGIL_AUDIT_FORWARD_ALERT_S, 15 minutes) */
  audit_forward_alert_s: number;
  /** a session with no request for this long ends (VIGIL_SESSION_IDLE_S, 12 hours; 0 turns the idle limit off) */
  session_idle_s: number;
  /** secrets defined in Core's environment: VIGIL_SECRET_NAME=value, usable as ${{ secrets.NAME }} and never shown */
  secrets: Record<string, string>;
  /** git provider / registry accounts from the environment, never stored */
  git_providers: ConfigProvider[];
  image_registries: ConfigProvider[];
  /** a logo for the sign-in page and the shell: https:, data:image/ or a path on Core; anything else is ignored */
  logo_url: string;
  /** where each database backup is also uploaded (S3 or anything that speaks its API); off when no bucket */
  backup_s3: {
    endpoint: string;
    bucket: string;
    region: string;
    prefix: string;
    access_key_id: string;
    secret_access_key: string;
    allow_http?: boolean;
  };
  timezone: string;
  version: string;
}

export function readCoreConfig(over: Partial<CoreConfig> = {}): CoreConfig {
  // VIGIL_SECRET_NAME=value, or VIGIL_SECRET_NAME_FILE=/run/secrets/name
  const secrets = prefixedWithFiles('VIGIL_SECRET_', process.env, { keepEmpty: true });
  const port = num('PORT', 8460);
  if (!Number.isInteger(port) || port < 0 || port > 65_535) throw wrong('PORT', String(port), 'a port from 0 to 65535 (as 8460)');
  const publicUrl = env('PUBLIC_URL')?.trim() ?? '';
  checkOtherSettings();
  const serve = env('TAILSCALE_SERVE')?.trim() || 'off';
  if (!['off', 'sidecar'].includes(serve) && (!/^[1-9]\d{0,4}$/.test(serve) || Number(serve) > 65535))
    throw new Error('VIGIL_TAILSCALE_SERVE must be off, sidecar or an HTTPS port from 1 to 65535.');
  const c: CoreConfig = {
    title: env('TITLE') ?? 'Vigil',
    port,
    bind: env('BIND') || (serve === 'off' ? '0.0.0.0' : '127.0.0.1'),
    tailscale_serve: serve === 'off' || serve === 'sidecar' ? serve : Number(serve),
    data_dir: resolve(env('DATA_DIR') ?? './data'),
    // an empty VIGIL_PUBLIC_URL (a compose file's `${VIGIL_PUBLIC_URL:-}`) is one that was not set
    public_url: publicAddress(publicUrl, port, serve),
    // (as typed, also without its https://: CI jobs that work ask for exactly that)
    ci_audience: (env('CI_AUDIENCE')?.trim() || publicUrl).replace(/(?<!\/)\/+$/, ''),
    web_dir: resolve(env('WEB_DIR') ?? fileURLToPath(new URL('../../web/dist', import.meta.url))),
    docs_dir: resolve(env('DOCS_DIR') ?? fileURLToPath(new URL('../../../docs/site/.vitepress/dist', import.meta.url))),
    local_agent: bool(env('LOCAL_AGENT'), true),
    local_server_name: env('LOCAL_SERVER_NAME') ?? 'local',
    jwt_ttl_s: seconds('JWT_TTL_S', 60 * 60 * 24 * 7, { min: 60, max: COOKIE_MAX_S }),
    disable_user_registration: bool(env('DISABLE_USER_REGISTRATION'), false),
    password_min_length: passwordMinLength(env('PASSWORD_MIN_LENGTH')),
    frame_ancestors: parseFrameAncestors(env('FRAME_ANCESTORS')),
    push_contact: pushContact(env('PUSH_CONTACT'), publicUrl),
    metrics_token: metricsToken(secret('METRICS_TOKEN')),
    admins_create_only: bool(env('ADMINS_CREATE_ONLY'), false),
    everyone_views: bool(env('EVERYONE_VIEWS'), false),
    read_only_ui: bool(env('READ_ONLY_UI'), false),
    mcp_enabled: bool(env('MCP'), true),
    no_confirm_dialogs: bool(env('NO_CONFIRM_DIALOGS'), false),
    init_admin_username: env('INIT_ADMIN_USERNAME') ?? '',
    init_admin_password: secret('INIT_ADMIN_PASSWORD') ?? '',
    locked_logins: list(env('LOCKED_LOGINS')),
    webhook_secret: secret('WEBHOOK_SECRET') ?? '',
    template_source_allow: list(env('TEMPLATE_SOURCE_ALLOW')).map((x) => x.toLowerCase()),
    registry_allow: list(env('REGISTRY_ALLOW')).map((x) => x.toLowerCase()),
    monitoring_interval_s: seconds('MONITORING_INTERVAL_S', 5, { max: TIMER_MAX_S }),
    resource_poll_interval_s: seconds('RESOURCE_POLL_INTERVAL_S', 300, { max: TIMER_MAX_S }),
    keep_stats_for_days: num('KEEP_STATS_FOR_DAYS', 14, { min: 0 }),
    keep_alerts_for_days: num('KEEP_ALERTS_FOR_DAYS', 30),
    keep_runs_for_days: num('KEEP_RUNS_FOR_DAYS', 0),
    keep_audit_for_days: num('KEEP_AUDIT_FOR_DAYS', 365, { min: 0 }),
    audit_forward_alert_s: Math.max(1, seconds('AUDIT_FORWARD_ALERT_S', 900)),
    session_idle_s: seconds('SESSION_IDLE_S', 12 * 3600, { min: 0 }),
    secrets,
    git_providers: providers('GIT_PROVIDERS', 'github.com'),
    image_registries: providers('IMAGE_REGISTRIES', 'docker.io'),
    logo_url: logoUrl(env('LOGO_URL') ?? ''),
    backup_s3: {
      // (as typed, right or wrong: a backup is refused for one that is no address, and never goes to AWS in its place)
      endpoint: (env('BACKUP_S3_ENDPOINT')?.trim() ?? '').replace(/(?<!\/)\/+$/, ''),
      bucket: env('BACKUP_S3_BUCKET') ?? '',
      region: env('BACKUP_S3_REGION') || 'us-east-1',
      prefix: env('BACKUP_S3_PREFIX') ?? 'vigil/',
      access_key_id: secret('BACKUP_S3_ACCESS_KEY_ID') ?? '',
      secret_access_key: secret('BACKUP_S3_SECRET_ACCESS_KEY') ?? '',
      // the whole database goes there; plain http only when someone says so (a MinIO on this host)
      allow_http: bool(env('BACKUP_S3_ALLOW_HTTP'), false),
    },
    timezone: timezone(),
    version: runningVersion(),
    ...over,
  };
  if (c.tailscale_serve !== 'off') {
    if (!['127.0.0.1', '0.0.0.0'].includes(c.bind))
      throw new Error('Tailscale Serve needs Core to listen on 127.0.0.1. Leave VIGIL_BIND unset for loopback only.');
    if (c.tailscale_serve === 'sidecar' && !tailscaleOrigin(c.public_url, 443))
      throw new Error('The Tailscale sidecar needs VIGIL_PUBLIC_URL=https://device.tailnet.ts.net.');
  }
  return c;
}
