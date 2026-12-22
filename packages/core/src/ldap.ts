/**
 * Directory sign-in (LDAP and Active Directory).
 *
 * Settings live in kv `ldap_settings`; the bind password in them is sealed with the vault (purpose `ldap:bind_password`)
 * and never returned (RevealLdapBindPassword answers it to an admin who may see secrets).
 *
 * A sign-in (auth-routes.ts /login) comes here when LDAP is on and the username is not a Vigil account of its own (or
 * is one the directory made): an empty password is refused before anything is sent; Core binds with its service
 * account, searches the user (the typed name escaped per RFC 4515 into the user filter), binds as the found DN with
 * the given password on a second connection, and only then reads the person's groups. The Vigil user is made or
 * updated (linked_logins.Ldap, display name and email from the directory); mapped groups are set after the second
 * factor, when the account has one.
 *
 * Every LDAP_CHECK_MS (5 minutes; VIGIL_LDAP_CHECK_INTERVAL_S) Core asks the directory about every directory user it
 * knows: one gone, disabled, or no longer in the allowed groups is marked `directory_refused`, which ends their
 * sessions and API keys (users.ts) until a sign-in the directory accepts again. A directory that cannot be reached
 * changes nothing.
 *
 * Connections: `ldaps://` is TLS from the first byte; `ldap://` takes StartTLS before anything else unless the
 * `insecure` switch is on. TLS verifies the server against the system's CAs, or the CA certificate given.
 */
import { randomBytes, X509Certificate } from 'node:crypto';
import { connect, isIP } from 'node:net';
import tls, { type ConnectionOptions } from 'node:tls';
import {
  AndFilter,
  Client,
  ExtensibleFilter,
  FilterParser,
  InvalidCredentialsError,
  NotFilter,
  OrFilter,
  PresenceFilter,
  type Entry,
  type Filter,
} from 'ldapts';
import type { ResourceTarget, User } from '@vigil/shared';
import { coreText, type Coded } from '@vigil/shared/i18n/core';
import { guardHost } from './probe.ts';
import { core } from './core.ts';
import { json } from './db.ts';
import { openValue, sealValue } from './at-rest.ts';
import { recordWrite } from './updates.ts';
import {
  createUser,
  getUser,
  getUserByName,
  HttpError,
  noteTwoStepCover,
  revokeAllSessions,
  storedData,
  updateStored,
  userCount,
} from './users.ts';
import { log } from './log.ts';
import { PassedOn } from './passed-on.ts';

const SYS: ResourceTarget = { type: 'System', id: '' };
const LDAP_KV = 'ldap_settings';
export const LDAP_PURPOSE = 'ldap:bind_password';

interface GroupMapRow {
  /** a directory group: its DN (has an `=`) or its name */
  directory: string;
  /** a Vigil user group's id */
  group: string;
}
export interface LdapSettings {
  enabled: boolean;
  urls: string[];
  /** ldap:// without StartTLS: the bind password and every person's password cross the network as typed */
  insecure: boolean;
  /** PEM: the CA (or the server's own certificate) to trust instead of the system's */
  ca_cert: string;
  bind_dn: string;
  /** sealed at rest; '' when none */
  bind_password: string;
  user_base: string;
  /** `{username}` is replaced by the typed name, escaped */
  user_filter: string;
  /** the attributes Vigil's username comes from, the first one present (comma separated) */
  attr_username: string;
  attr_display_name: string;
  attr_email: string;
  group_source: 'member_of' | 'search';
  attr_member_of: string;
  group_base: string;
  /** `{dn}` and `{username}` are replaced, escaped */
  group_filter: string;
  attr_group_name: string;
  group_map: GroupMapRow[];
  /** when any: only members of one of these may sign in */
  allowed_groups: string[];
  /** a new directory user is enabled at once (the directory already decides who may sign in) */
  auto_enable: boolean;
  timeout_s: number;
  /** Active Directory: the groups a person is in through other groups too (LDAP_MATCHING_RULE_IN_CHAIN) */
  nested_groups: boolean;
}

export const DEFAULT_USER_FILTER = '(&(objectClass=person)(|(uid={username})(sAMAccountName={username})(mail={username})))';
const DEFAULT_GROUP_FILTER = '(|(member={dn})(uniqueMember={dn})(memberUid={username}))';
const LDAP_DEFAULTS: LdapSettings = {
  enabled: false,
  urls: [],
  insecure: false,
  ca_cert: '',
  bind_dn: '',
  bind_password: '',
  user_base: '',
  user_filter: DEFAULT_USER_FILTER,
  attr_username: 'uid, sAMAccountName',
  attr_display_name: 'displayName, cn',
  attr_email: 'mail',
  group_source: 'member_of',
  attr_member_of: 'memberOf',
  group_base: '',
  group_filter: DEFAULT_GROUP_FILTER,
  attr_group_name: 'cn',
  group_map: [],
  allowed_groups: [],
  auto_enable: true,
  timeout_s: 10,
  nested_groups: false,
};
/** AD's LDAP_MATCHING_RULE_IN_CHAIN: `member:<this>:=<dn>` matches every group the DN is in, directly or through others */
const IN_CHAIN = '1.2.840.113556.1.4.1941';

// ------------------------------------------------------------------ pure helpers (tested in ldap-unit.test.ts)

/** RFC 4515 §3: a value inside a filter, with `\ * ( )` and NUL as `\XX` (and every byte outside printable ASCII). */
export function escapeFilterValue(v: string): string {
  let out = '';
  for (const b of Buffer.from(v, 'utf8')) {
    const c = String.fromCharCode(b);
    out += b < 0x20 || b > 0x7e || c === '\\' || c === '*' || c === '(' || c === ')' ? `\\${b.toString(16).padStart(2, '0')}` : c;
  }
  return out;
}

/** A filter with its placeholders filled, each value escaped. */
export function fillFilter(filter: string, values: Record<string, string>): string {
  return filter.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? escapeFilterValue(values[k]) : m));
}

/** Whether the directory library can read the filter once its placeholders are filled: in parentheses, each one closed. */
function readableFilter(filter: string): boolean {
  if (!/^\(.*\)$/s.test(filter)) return false;
  try {
    FilterParser.parseString(fillFilter(filter, { username: 'x', dn: 'cn=x' }));
    return true;
  } catch {
    return false;
  }
}

/**
 * The user filter for a person whose entry is read by its DN: every part that looks for the username asks only that the
 * entry has that attribute. Which name found them is settled (the DN is theirs), and it may have changed since, here
 * (they renamed their Vigil account) or there. Everything else the filter asks still holds.
 */
export function filterForKnown(filter: string): string {
  const MARK = 'vigilnamemark';
  const settle = (f: Filter, not: boolean): Filter => {
    if (f instanceof AndFilter) return new AndFilter({ filters: f.filters.map((x) => settle(x, not)) });
    if (f instanceof OrFilter) return new OrFilter({ filters: f.filters.map((x) => settle(x, not)) });
    if (f instanceof NotFilter) return new NotFilter({ filter: settle(f.filter, !not) });
    if (!f.toString().includes(MARK)) return f;
    // inside a `not` the part is false for them, as it was when they signed in
    if (not) return new NotFilter({ filter: new PresenceFilter({ attribute: 'objectClass' }) });
    const attribute = f instanceof ExtensibleFilter ? f.matchType : (f as Filter & { attribute?: string }).attribute;
    return new PresenceFilter({ attribute: attribute || 'objectClass' });
  };
  return settle(FilterParser.parseString(fillFilter(filter, { username: MARK })), false).toString();
}

/** A DN as an id is made of it (an entry with no entryUUID or objectGUID): stored with accounts, so it never changes. */
const dnId = (dn: string) =>
  dn
    .trim()
    .toLowerCase()
    .replace(/(?<!\s)\s+(?=[,=+])|(?<=[,=+])\s+/g, '');

/** The escapes of a DN's text (RFC 4514): `\2C` or `\C3\A9` (bytes, in hex) and `\,` (the character itself). */
const DN_ESCAPES = /(?:\\[0-9a-f]{2})+|\\(.)/gis;
const unescapeDn = (s: string, each: (text: string) => string = (x) => x) =>
  s.replace(DN_ESCAPES, (m, one: string | undefined) => each(one ?? Buffer.from(m.replaceAll('\\', ''), 'hex').toString('utf8')));
/**
 * A DN compared loosely: case and the spaces around `,` and `=` do not count, nor how a character is escaped (Active
 * Directory writes a comma in a name `\,`, OpenLDAP `\2C`).
 */
export const normalizeDn = (dn: string) =>
  dnId(unescapeDn(dn, (text) => text.replace(/[,=+"\\<>;]/g, (c) => `\\${c.charCodeAt(0).toString(16).padStart(2, '0')}`)));

/** The directory's root a DN is under, its trailing dc= parts: `ou=people,dc=example,dc=org` → `dc=example,dc=org`. */
export function domainOf(dn: string): string {
  // Split only at unescaped commas. A non-domain component resets the trailing run.
  let start = 0;
  let domain = -1;
  for (let i = 0; i <= dn.length; i++) {
    if (dn[i] === '\\' && i + 1 < dn.length) {
      i++;
      continue;
    }
    if (i !== dn.length && dn[i] !== ',') continue;
    if (!/^\s*dc\s*=/i.test(dn.slice(start, i))) domain = -1;
    else if (domain < 0) domain = start;
    start = i + 1;
  }
  return domain < 0 ? dn : dn.slice(domain).trimStart();
}

/** A DN's first RDN value: `cn=Ops,ou=groups,dc=example,dc=org` → `Ops`. */
export function rdnValue(dn: string): string {
  const first = dn.match(/^((?:\\.|[^,])*)/)?.[1] ?? dn;
  const v = first.includes('=') ? first.slice(first.indexOf('=') + 1) : first;
  return unescapeDn(v.trim());
}

export interface DirGroup {
  dn: string;
  name: string;
}
/** Whether a configured group (a DN when it has `=`, else a name; case does not count) is one of these. */
export function groupMatches(configured: string, groups: DirGroup[]): boolean {
  const c = configured.trim();
  if (!c) return false;
  if (c.includes('=')) {
    const n = normalizeDn(c);
    return groups.some((g) => normalizeDn(g.dn) === n);
  }
  const l = c.toLowerCase();
  return groups.some((g) => g.name.toLowerCase() === l);
}

const attrList = (s: string) =>
  s
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
const first = (e: Entry, attrs: string): string => {
  for (const a of attrList(attrs)) {
    const k = Object.keys(e).find((x) => x.toLowerCase() === a.toLowerCase());
    const v = k ? e[k] : undefined;
    const one = Array.isArray(v) ? v[0] : v;
    if (one !== undefined && String(one) !== '') return Buffer.isBuffer(one) ? one.toString('utf8') : String(one);
  }
  return '';
};
const all = (e: Entry, attr: string): string[] => {
  const k = Object.keys(e).find((x) => x.toLowerCase() === attr.toLowerCase());
  const v = k ? e[k] : undefined;
  return (Array.isArray(v) ? v : v === undefined ? [] : [v]).map((x) => (Buffer.isBuffer(x) ? x.toString('utf8') : String(x)));
};

/** Why the directory says this account may not sign in (AD's ACCOUNTDISABLE, ppolicy's lock, 389's nsAccountLock). */
export function disabledWhy(e: Entry): string | undefined {
  const uac = Number(first(e, 'userAccountControl'));
  if (Number.isFinite(uac) && uac & 2) return 'disabled in the directory';
  if (first(e, 'pwdAccountLockedTime')) return 'locked in the directory';
  if (/^true$/i.test(first(e, 'nsAccountLock'))) return 'locked in the directory';
  return undefined;
}

const ATTR = /^[A-Za-z][A-Za-z0-9-]*(\s*,\s*[A-Za-z][A-Za-z0-9-]*)*$/;
/** Settings as an admin sends them, checked and completed; `prev` gives what is not sent (and the sealed password). */
export function cleanSettings(p: Record<string, unknown>, prev: LdapSettings): LdapSettings {
  const s: LdapSettings = { ...prev };
  const str = (k: keyof LdapSettings, max = 4096) => {
    if (p[k] === undefined) return;
    if (typeof p[k] !== 'string') throw new HttpError(400, { code: 'err.ldap.kText', params: { k } });
    const v = (p[k] as string).trim();
    if (v.length > max) throw new HttpError(400, { code: 'err.ldap.kAtMostMaxCharacters', params: { k, max } });
    (s as unknown as Record<string, unknown>)[k] = v;
  };
  const bool = (k: keyof LdapSettings) => {
    if (p[k] === undefined) return;
    if (typeof p[k] !== 'boolean') throw new HttpError(400, { code: 'err.ldap.kTrueOrFalse', params: { k } });
    (s as unknown as Record<string, unknown>)[k] = p[k];
  };
  const names = (k: 'allowed_groups', v: unknown) => {
    if (v === undefined) return;
    if (!Array.isArray(v)) throw new HttpError(400, { code: 'err.ldap.kAList', params: { k } });
    const out = [...new Set(v.map((x) => String(x ?? '').trim()).filter(Boolean))];
    if (out.length > 200 || out.some((x) => x.length > 1024))
      throw new HttpError(400, { code: 'err.ldap.kAtMost200GroupsOf', params: { k } });
    s[k] = out;
  };
  bool('enabled');
  bool('insecure');
  bool('auto_enable');
  bool('nested_groups');
  for (const k of ['bind_dn', 'user_base', 'group_base'] as const) str(k, 1024);
  for (const k of ['user_filter', 'group_filter'] as const) str(k, 2048);
  for (const k of ['attr_username', 'attr_display_name', 'attr_email', 'attr_member_of', 'attr_group_name'] as const) {
    str(k, 256);
    if (s[k] && !ATTR.test(s[k])) throw new HttpError(400, { code: 'err.ldap.kAttributeNamesSeparatedByCommas', params: { k } });
  }
  str('ca_cert', 65536);
  if (p.urls !== undefined) {
    const raw = Array.isArray(p.urls) ? p.urls : typeof p.urls === 'string' ? p.urls.split(/[\s,]+/) : null;
    if (!raw) throw new HttpError(400, { code: 'err.ldap.urlsAListOfLdapsOr' });
    const urls = raw.map((x) => String(x ?? '').trim()).filter(Boolean);
    if (urls.length > 10) throw new HttpError(400, { code: 'err.ldap.urlsAtMost10Servers' });
    for (const u of urls) {
      let url: URL;
      try {
        url = new URL(u);
      } catch {
        throw new HttpError(400, { code: 'err.ldap.uIsNotAnAddressWrite', params: { u } });
      }
      if (url.protocol !== 'ldaps:' && url.protocol !== 'ldap:')
        throw new HttpError(400, { code: 'err.ldap.uAnAddressStartsLdapsOr', params: { u } });
      if (!url.hostname || url.username || url.password || (url.pathname && url.pathname !== '/') || url.search)
        throw new HttpError(400, { code: 'err.ldap.uOnlyAHostAndA', params: { u } });
    }
    s.urls = urls;
  }
  if (p.group_source !== undefined) {
    if (p.group_source !== 'member_of' && p.group_source !== 'search')
      throw new HttpError(400, { code: 'err.ldap.groupSourceMemberOfOrSearch' });
    s.group_source = p.group_source;
  }
  if (p.timeout_s !== undefined) {
    const n = Number(p.timeout_s);
    if (!Number.isInteger(n) || n < 1 || n > 60) throw new HttpError(400, { code: 'err.ldap.timeoutS1To60Seconds' });
    s.timeout_s = n;
  }
  names('allowed_groups', p.allowed_groups);
  if (p.group_map !== undefined) {
    if (!Array.isArray(p.group_map)) throw new HttpError(400, { code: 'err.ldap.groupMapAListOfDirectory' });
    const rows = (p.group_map as Record<string, unknown>[])
      .map((r) => ({ directory: String(r?.directory ?? '').trim(), group: String(r?.group ?? '').trim() }))
      .filter((r) => r.directory || r.group);
    if (rows.length > 200) throw new HttpError(400, { code: 'err.ldap.groupMapAtMost200Rows' });
    for (const r of rows) {
      if (!r.directory || r.directory.length > 1024) throw new HttpError(400, { code: 'err.ldap.eachMappingNamesADirectoryGroup' });
      if (!core.db.get('SELECT 1 FROM user_groups WHERE id = ?', r.group))
        throw new HttpError(400, { code: 'err.ldap.eachMappingNamesAVigilGroup', params: { directory: r.directory } });
    }
    s.group_map = rows;
  }
  if (s.ca_cert) {
    try {
      new X509Certificate(s.ca_cert);
    } catch {
      throw new HttpError(400, { code: 'err.ldap.theCaCertificateIsNotA' });
    }
  }
  for (const [k, f] of [
    ['user_filter', s.user_filter],
    ['group_filter', s.group_filter],
  ] as const) {
    if (f && !readableFilter(f)) throw new HttpError(400, { code: 'err.ldap.kAFilterInParenthesesLike', params: { k } });
  }
  if (s.user_filter && !s.user_filter.includes('{username}')) throw new HttpError(400, { code: 'err.ldap.theUserFilterSaysWhereThe' });
  if (s.enabled) {
    const missing = [
      !s.urls.length && 'a server address',
      !s.bind_dn && 'the bind DN',
      !s.bind_password && !p.bind_password && 'the bind password',
      !s.user_base && 'the user search base',
      s.group_source === 'search' && !s.group_base && 'the group search base',
    ].filter(Boolean);
    if (missing.length)
      throw new HttpError(400, { code: 'err.ldap.directorySignInNeedsMissingBefore', params: { missing: missing.join(', ') } });
  }
  return s;
}

// ------------------------------------------------------------------ stored settings

/** The settings as stored (the bind password still sealed). */
export function storedSettings(): LdapSettings {
  return { ...LDAP_DEFAULTS, ...(core.db.kvGet<Partial<LdapSettings>>(LDAP_KV) ?? {}) };
}
export function saveSettings(s: LdapSettings, bindPassword?: string) {
  const next = { ...s, bind_password: bindPassword ? sealValue(bindPassword, LDAP_PURPOSE) : s.bind_password };
  core.db.kvSet(LDAP_KV, next);
}
export const bindPassword = (s: LdapSettings = storedSettings()) => (s.bind_password ? openValue(s.bind_password, LDAP_PURPOSE) : '');
export const ldapOn = () => storedSettings().enabled;
/** Settings as an admin reads them: never the bind password, only whether one is set. */
export function presentSettings(s: LdapSettings = storedSettings()) {
  const { bind_password, ...rest } = s;
  return { ...rest, has_bind_password: !!bind_password, check_seconds: Math.round(checkMs() / 1000) };
}

/** Whether this Vigil user signs in with the directory. */
export const isLdapUser = (u: Pick<User, 'linked_logins'> | undefined) => !!u?.linked_logins?.Ldap;

// ------------------------------------------------------------------ talking to the directory

export class DirectoryUnreachable extends PassedOn {}
/** A refusal to show as it is (wrong password and unknown user say the same): Vigil's own words by their code, or the directory's. */
export class DirectoryRefused extends PassedOn {
  status: number;
  /** what the sign-in page is told: the code when the words are Vigil's */
  says: string | Coded;
  /** the directory's id of the person it refused, once their password was right */
  person?: string;
  constructor(says: string | Coded, status = 403, person?: string) {
    super(typeof says === 'string' ? says : coreText(says.code, says.params));
    this.status = status;
    this.answer_status = status;
    this.says = says;
    if (person) this.person = person;
  }
}
const MISMATCH: Coded = { code: 'err.authRoutes.thatUsernameAndPasswordDoNot' };
const SEVERAL = 'More than one directory account matches that username. Make the user filter stricter.';

/**
 * ldapts bounds the connection and each operation, not the TLS handshake after StartTLS. A directory (or
 * anyone between) that answers StartTLS and then says nothing held a sign-in, and the check every 5 minutes, for good.
 * Every TLS socket gets the time to answer for its handshake.
 */
const boundedTls = (ms: number, address: string) =>
  ((...args: unknown[]) => {
    // ldaps is asked for as (port, host, options): it goes to the checked address, and the certificate is
    // still checked against the name, which the options carry as `servername`. StartTLS is (options) on the open socket
    const to = typeof args[0] === 'number' ? [args[0], address, args[2]] : args;
    const sock = (tls.connect as (...a: unknown[]) => tls.TLSSocket)(...to);
    sock.setTimeout(ms, () => sock.destroy(Object.assign(new Error('no answer in time (TLS)'), { code: 'ETIMEDOUT' })));
    sock.once('secureConnect', () => sock.setTimeout(0));
    return sock;
  }) as unknown as typeof tls.connect;

const tlsFor = (s: LdapSettings, host: string): ConnectionOptions => ({
  ...(s.ca_cert ? { ca: s.ca_cert } : {}),
  ...(isIP(host) ? {} : { servername: host }),
  minVersion: 'TLSv1.2',
  rejectUnauthorized: true,
});

/** Why a connection failed, in plain words (never a password: ldapts's errors carry none). */
export function connectWords(e: unknown): string {
  const code = (e as NodeJS.ErrnoException)?.code ?? '';
  const msg = (e as Error)?.message ?? String(e);
  if (code === 'ECONNREFUSED') return 'nothing answers there';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'that name does not resolve';
  if (/timeout|timed out/i.test(msg) || code === 'ETIMEDOUT') return 'no answer in time';
  if (
    code === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' ||
    code === 'SELF_SIGNED_CERT_IN_CHAIN' ||
    code === 'DEPTH_ZERO_SELF_SIGNED_CERT' ||
    code === 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY' ||
    /self[- ]signed|unable to verify|certificate/i.test(msg)
  ) {
    return `its certificate is not trusted (${code || msg}): give the CA certificate`;
  }
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') return 'its certificate is for another name: use the name it was made for';
  return msg.slice(0, 300);
}

/**
 * A connection with TLS settled (ldaps, or StartTLS on ldap:// unless insecure), bound as `dn`. Each address is tried in
 * turn while it cannot be reached; wrong credentials stop at once (DirectoryRefused for a person; an admin's error for
 * the service account).
 */
async function connectAndBind(
  s: LdapSettings,
  dn: string,
  password: string,
  said?: string[],
  person = false,
): Promise<{ client: Client; url: string }> {
  // never an anonymous or unauthenticated bind (RFC 4513 §5.1.2): no DN or no password is refused here, before any bytes
  if (!dn || !password) throw new DirectoryRefused(MISMATCH, 401);
  const errors: string[] = [];
  for (const url of s.urls) {
    const u = new URL(url);
    let client: Client | undefined;
    try {
      // the connection goes to the address the guard checked. The client resolved the name again by itself,
      // so a name that answered an allowed address to the check and a link-local one a moment later was connected to
      // (and sent the service account's bind). The name is resolved once; TLS still checks the certificate against it
      const target = await guardHost(u.hostname);
      const tls = tlsFor(s, u.hostname.replace(/^\[|\]$/g, ''));
      client = new Client({
        url,
        timeout: s.timeout_s * 1000,
        connectTimeout: s.timeout_s * 1000,
        strictDN: false,
        createConnection: ((port: number) => connect(port, target.address)) as unknown as typeof connect,
        createSecureConnection: boundedTls(s.timeout_s * 1000, target.address),
        ...(u.protocol === 'ldaps:' ? { tlsOptions: tls } : {}),
      });
      if (u.protocol === 'ldap:' && !s.insecure) await client.startTLS(tls);
      said?.push(`Connected to ${url} (${u.protocol === 'ldaps:' ? 'TLS' : s.insecure ? 'no TLS: insecure' : 'StartTLS'})`);
    } catch (e) {
      await client?.unbind().catch(() => {});
      errors.push(`${url}: ${connectWords(e)}`);
      said?.push(`Could not connect to ${url}: ${connectWords(e)}`);
      continue;
    }
    try {
      await client.bind(dn, password);
      return { client, url };
    } catch (e) {
      await client.unbind().catch(() => {});
      if (e instanceof InvalidCredentialsError) throw new DirectoryRefused(MISMATCH, 401);
      // a server that answers but refuses the bind for another reason (busy, unwilling, confidentiality required)
      const code = (e as { code?: number }).code;
      if (typeof code === 'number') {
        // a person's bind refused for any reason answers as a wrong password does (a server's words, such
        // as 389's "account inactivated", would say who exists before their password is known); the admin's log has it
        if (person) {
          log.error(`directory sign-in: the bind was refused (${code}): ${(e as Error).message}`);
          throw new DirectoryRefused(MISMATCH, 401);
        }
        throw new DirectoryRefused(`The directory refused the bind: ${(e as Error).message}`, 401);
      }
      errors.push(`${url}: ${connectWords(e)}`);
      said?.push(`Could not bind at ${url}: ${connectWords(e)}`);
    }
  }
  throw new DirectoryUnreachable(errors.length ? errors.join('; ') : 'no server address is set');
}

/** The service account's connection (its wrong password is an admin's problem, said so). */
async function serviceClient(s: LdapSettings, said?: string[]) {
  try {
    return await connectAndBind(s, s.bind_dn, bindPassword(s), said);
  } catch (e) {
    if (e instanceof DirectoryRefused)
      throw new DirectoryUnreachable(e.says === MISMATCH ? "The directory refused Vigil's bind DN and password" : e.message);
    throw e;
  }
}

export interface DirUser {
  dn: string;
  /** a stable id: entryUUID, objectGUID, or the DN */
  id: string;
  username: string;
  display_name: string;
  email: string;
  groups: DirGroup[];
  disabled?: string;
}

const userAttrs = (s: LdapSettings) => [
  ...new Set([
    ...attrList(s.attr_username),
    ...attrList(s.attr_display_name),
    ...attrList(s.attr_email),
    ...(s.group_source === 'member_of' ? [s.attr_member_of] : []),
    'entryUUID',
    'objectGUID',
    'userAccountControl',
    'pwdAccountLockedTime',
    'nsAccountLock',
  ]),
];

function toDirUser(s: LdapSettings, e: Entry, typed: string): DirUser {
  const guid = e.objectGUID ?? e.objectGuid;
  const g = Array.isArray(guid) ? guid[0] : guid;
  const id = first(e, 'entryUUID') || (Buffer.isBuffer(g) ? g.toString('hex') : g ? String(g) : '') || dnId(e.dn);
  return {
    dn: e.dn,
    id,
    username: first(e, s.attr_username) || typed,
    display_name: first(e, s.attr_display_name),
    email: first(e, s.attr_email),
    groups: s.group_source === 'member_of' ? all(e, s.attr_member_of).map((dn) => ({ dn, name: rdnValue(dn) })) : [],
    disabled: disabledWhy(e),
  };
}

/** One match for the filter (scope `base` on a DN, or the user base); none: undefined; two: a refusal. */
async function searchUser(client: Client, s: LdapSettings, name: string, at?: string): Promise<DirUser | undefined> {
  const { searchEntries } = await client.search(at ?? s.user_base, {
    scope: at ? 'base' : 'sub',
    filter: at ? filterForKnown(s.user_filter) : fillFilter(s.user_filter, { username: name }),
    attributes: userAttrs(s),
    explicitBufferAttributes: ['objectGUID'],
    sizeLimit: 2,
  });
  if (searchEntries.length > 1) throw new DirectoryRefused(SEVERAL);
  return searchEntries[0] ? toDirUser(s, searchEntries[0], name) : undefined;
}

async function readGroups(client: Client, s: LdapSettings, u: DirUser): Promise<DirGroup[]> {
  const find = async (base: string, filter: string) =>
    (await client.search(base, { scope: 'sub', filter, attributes: [s.attr_group_name], sizeLimit: 1000 })).searchEntries.map((e) => ({
      dn: e.dn,
      name: first(e, s.attr_group_name) || rdnValue(e.dn),
    }));
  const groups =
    s.group_source === 'search' ? await find(s.group_base, fillFilter(s.group_filter, { dn: u.dn, username: u.username })) : [...u.groups];
  if (s.nested_groups) {
    // the groups the person is in through other groups too: one search, Active Directory's in-chain rule
    for (const g of await find(s.group_base || domainOf(s.user_base), fillFilter(`(member:${IN_CHAIN}:={dn})`, { dn: u.dn }))) {
      if (!groups.some((x) => normalizeDn(x.dn) === normalizeDn(g.dn))) groups.push(g);
    }
  }
  return groups;
}

const allowedBy = (s: LdapSettings, groups: DirGroup[]) =>
  !s.allowed_groups.length || s.allowed_groups.some((g) => groupMatches(g, groups));

const isNoSuchObject = (e: unknown) => (e as { code?: number })?.code === 32;

/**
 * The directory's word on a username and password: the person as it knows them, or a refusal (DirectoryRefused) or
 * DirectoryUnreachable. The password is checked by a bind as the person's own DN on a connection of its own.
 */
async function directoryAuthenticate(username: string, password: string, s: LdapSettings = storedSettings()): Promise<DirUser> {
  if (!password) throw new DirectoryRefused(MISMATCH, 401);
  if (!username || username.length > 256) throw new DirectoryRefused(MISMATCH, 401);
  const { client } = await serviceClient(s);
  try {
    let found: DirUser | undefined;
    try {
      found = await searchUser(client, s, username);
    } catch (e) {
      if (e instanceof DirectoryRefused && e.message === SEVERAL) log.error(`directory sign-in: ${SEVERAL} (${username.slice(0, 64)})`);
      else if (isNoSuchObject(e)) throw new DirectoryUnreachable('The user search base is not in the directory');
      else throw new DirectoryUnreachable(`The search failed: ${(e as Error).message}`);
    }
    if (!found) {
      // nobody (or several) found takes the same round trips as a wrong password: a connection
      // of its own and a bind that cannot succeed (a DN made up now, under the user base, with a random password)
      await connectAndBind(
        s,
        `cn=vigil-nobody-${randomBytes(9).toString('hex')},${s.user_base}`,
        randomBytes(18).toString('base64url'),
        undefined,
        true,
      )
        .then((c) => c.client.unbind().catch(() => {}))
        .catch((e) => {
          if (!(e instanceof DirectoryRefused)) throw e;
        });
      throw new DirectoryRefused(MISMATCH, 401);
    }
    const mine = await connectAndBind(s, found.dn, password, undefined, true);
    await mine.client.unbind().catch(() => {});
    if (found.disabled)
      throw new DirectoryRefused(
        { code: 'err.ldap.yourAccountIsOff', params: { why: found.disabled.startsWith('locked') ? 'locked' : 'disabled' } },
        403,
        found.id,
      );
    found.groups = await readGroups(client, s, found);
    if (!allowedBy(s, found.groups)) throw new DirectoryRefused({ code: 'err.ldap.notInAGroupThatMaySignIn' }, 403, found.id);
    return found;
  } finally {
    await client.unbind().catch(() => {});
  }
}

/** Whether the directory still lets this Vigil user in: 'ok', a reason, or undefined when it cannot be asked. */
async function stillAllowed(client: Client, s: LdapSettings, u: User): Promise<string | 'ok'> {
  const d = storedData(u.id);
  const dn = d.ldap_dn;
  if (!dn) return 'ok';
  let found: DirUser | undefined;
  try {
    // the name is the directory's own, as it was at their last sign-in: their Vigil username may be another
    found = await searchUser(client, s, d.ldap_username ?? u.username, dn);
  } catch (e) {
    if (isNoSuchObject(e)) return 'no longer in the directory';
    throw e;
  }
  if (!found) return 'no longer matches the user filter';
  if (found.disabled) return found.disabled;
  found.groups = await readGroups(client, s, found);
  if (!allowedBy(s, found.groups)) return 'no longer in a group that may sign in';
  return 'ok';
}

// ------------------------------------------------------------------ the Vigil side

const findLinked = (id: string) => {
  const r = core.db.get<{ id: string }>(`SELECT id FROM users WHERE json_extract(data, '$.linked_logins.Ldap.id') = ?`, id);
  return r ? getUser(r.id) : undefined;
};

/** The Vigil user for a directory person: made, or brought up to date (display name, email, DN). */
function upsertDirectoryUser(d: DirUser, s: LdapSettings = storedSettings()): User {
  let user = findLinked(d.id);
  if (!user) {
    if (userCount() === 0) throw new DirectoryRefused({ code: 'err.sso.setUpVigilFirst' });
    const same = getUserByName(d.username);
    if (same) throw new DirectoryRefused({ code: 'err.ldap.nameIsAVigilAccount', params: { username: d.username } }, 409);
    user = createUser({ username: d.username, login: 'Ldap', external: { provider: 'Ldap', id: d.id }, email: d.email || undefined });
    if (s.auto_enable && !user.enabled) updateStored(user.id, (x) => (x.enabled = true));
    recordWrite(
      'CreateUserFromDirectory',
      SYS,
      getUser(user.id)!,
      `${d.username} signed in with the directory for the first time`,
      {},
      { target: { type: 'User', id: user.id, name: user.username }, details: { method: 'ldap', reason: 'first_sign_in' } },
    );
  }
  const was = storedData(user.id);
  // the email follows the directory, gone too when it is gone there (not while no attribute for it is set)
  const email = attrList(s.attr_email).length ? d.email || undefined : was.email;
  if (
    was.display_name !== (d.display_name || undefined) ||
    was.email !== email ||
    was.ldap_dn !== d.dn ||
    was.ldap_username !== d.username ||
    was.directory_refused
  ) {
    updateStored(user.id, (x) => {
      x.display_name = d.display_name || undefined;
      x.email = email;
      x.ldap_dn = d.dn;
      x.ldap_username = d.username;
      delete x.directory_refused;
      delete x.directory_refused_why;
    });
  }
  return getUser(user.id)!;
}

/** Marks a directory user refused: their sessions and API keys stop working now (users.ts), until the directory lets them in again. */
function refuseDirectoryUser(u: User, why: string) {
  if ((storedData(u.id) as { directory_refused?: number }).directory_refused) return;
  updateStored(u.id, (x) => Object.assign(x, { directory_refused: Date.now(), directory_refused_why: why }));
  revokeAllSessions(u.id, { reason: 'directory' });
  recordWrite(
    'RefuseDirectoryUser',
    SYS,
    u,
    `${u.username}'s sessions ended: ${why}`,
    {},
    { target: { type: 'User', id: u.id, name: u.username }, details: { reason: 'directory' } },
  );
}

/** The mapped groups set from the person's directory groups: in when a mapping names one of them, out when none does. */
export function applyDirectoryGroups(user: User, groups: DirGroup[], s: LdapSettings = storedSettings()): string[] {
  const byGroup = new Map<string, string[]>();
  for (const r of s.group_map) byGroup.set(r.group, [...(byGroup.get(r.group) ?? []), r.directory]);
  const said: string[] = [];
  core.db.tx(() => {
    for (const [gid, dirs] of byGroup) {
      const r = core.db.get<{ id: string; name: string; data: string }>('SELECT * FROM user_groups WHERE id = ?', gid);
      if (!r) continue;
      const d = json<{ users?: string[]; everyone?: boolean; updated_at?: number }>(r.data, {});
      if (d.everyone) continue;
      const users = d.users ?? [];
      const want = dirs.some((x) => groupMatches(x, groups));
      if (want === users.includes(user.id)) continue;
      d.users = want ? [...users, user.id] : users.filter((x) => x !== user.id);
      d.updated_at = Date.now();
      core.db.run('UPDATE user_groups SET data = ? WHERE id = ?', JSON.stringify(d), r.id);
      said.push(`${want ? 'added to' : 'taken out of'} ${r.name}`);
    }
  });
  if (said.length) noteTwoStepCover();
  if (said.length)
    recordWrite(
      'UpdateUserGroupsFromDirectory',
      SYS,
      user,
      `${user.username} signed in with the directory: ${said.join(', ')}`,
      {},
      { target: { type: 'User', id: user.id, name: user.username }, details: { method: 'ldap' } },
    );
  return said;
}

/** Which mapped Vigil groups a person would be in and out of (the Test button), by name. */
function mappedGroupsFor(groups: DirGroup[], s: LdapSettings): { in: string[]; out: string[] } {
  const byGroup = new Map<string, string[]>();
  for (const r of s.group_map) byGroup.set(r.group, [...(byGroup.get(r.group) ?? []), r.directory]);
  const out = { in: [] as string[], out: [] as string[] };
  for (const [gid, dirs] of byGroup) {
    const name = core.db.get<{ name: string }>('SELECT name FROM user_groups WHERE id = ?', gid)?.name ?? gid;
    (dirs.some((x) => groupMatches(x, groups)) ? out.in : out.out).push(name);
  }
  return out;
}

/**
 * A password sign-in through the directory: the Vigil user (made or updated) and the groups to apply once the sign-in
 * is complete. A refusal of a known directory user (disabled, not allowed) also ends their sessions.
 */
export async function ldapSignIn(username: string, password: string): Promise<{ user: User; groups: DirGroup[] }> {
  const s = storedSettings();
  let d: DirUser;
  try {
    d = await directoryAuthenticate(username, password, s);
  } catch (e) {
    // whose account that is comes from the directory's own id: the name typed may be another person's Vigil username
    const known = e instanceof DirectoryRefused && e.person ? findLinked(e.person) : undefined;
    if (known) refuseDirectoryUser(known, (e as Error).message);
    throw e;
  }
  return { user: upsertDirectoryUser(d, s), groups: d.groups };
}

/** A passkey or other sign-in of a directory user: refused when the directory says no (unreachable: the last word stands). */
export async function directoryStillAllows(u: User): Promise<void> {
  if (!isLdapUser(u)) return;
  const s = storedSettings();
  if (s.enabled) {
    try {
      const { client } = await serviceClient(s);
      try {
        const why = await stillAllowed(client, s, u);
        if (why !== 'ok') refuseDirectoryUser(u, why);
      } finally {
        await client.unbind().catch(() => {});
      }
    } catch (e) {
      if (!(e instanceof DirectoryUnreachable)) log.error('directory check failed', (e as Error).message);
    }
  }
  if ((storedData(u.id) as { directory_refused?: number }).directory_refused)
    throw new HttpError(403, { code: 'err.authExtra.theDirectoryNoLongerLetsThis' });
}

/**
 * A signed-in directory user proves it is them again (turning two-step on or off, a passkey
 * added or removed) with their directory password: a bind as their DN. True when the directory accepts it; false on a
 * wrong password; DirectoryUnreachable when it cannot be asked (or directory sign-in is off).
 */
export async function directoryConfirm(u: User, password: string): Promise<boolean> {
  const s = storedSettings();
  const dn = (storedData(u.id) as { ldap_dn?: string }).ldap_dn;
  if (!s.enabled) throw new DirectoryUnreachable('Directory sign-in is off');
  if (!dn || !password) return false;
  try {
    const { client } = await connectAndBind(s, dn, password, undefined, true);
    await client.unbind().catch(() => {});
    return true;
  } catch (e) {
    if (e instanceof DirectoryRefused) return false;
    throw e;
  }
}

/**
 * Directory sign-ins waiting on the directory at once. Each holds two connections to it; past this many,
 * the next is told to try again rather than queue more connections (a flood of made-up names, a directory that is slow).
 */
const MAX_DIRECTORY_SIGN_INS = 32;
let inFlight = 0;
export async function oneDirectorySignIn<T>(fn: () => Promise<T>): Promise<T> {
  if (inFlight >= MAX_DIRECTORY_SIGN_INS) throw new DirectoryUnreachable('busy: too many directory sign-ins at once');
  inFlight++;
  try {
    return await fn();
  } finally {
    inFlight--;
  }
}

// ------------------------------------------------------------------ the check every few minutes

const checkMs = () => {
  const v = Number(process.env.VIGIL_LDAP_CHECK_INTERVAL_S);
  return Number.isFinite(v) && v >= 5 ? v * 1000 : 5 * 60_000;
};
let checking = false;
/** Every directory user Vigil knows, asked about once: refused ones are marked. Returns how many were refused. */
async function checkDirectoryUsers(): Promise<number> {
  const s = storedSettings();
  if (!s.enabled || checking) return 0;
  checking = true;
  let n = 0;
  try {
    const ids = core.db.all<{ id: string }>(
      `SELECT id FROM users WHERE json_extract(data, '$.linked_logins.Ldap.id') IS NOT NULL AND json_extract(data, '$.directory_refused') IS NULL AND json_extract(data, '$.enabled') = 1`,
    );
    if (!ids.length) return 0;
    let client: Client;
    try {
      client = (await serviceClient(s)).client;
    } catch {
      return 0; // unreachable: nobody is refused for it
    }
    try {
      for (const { id } of ids) {
        const u = getUser(id);
        if (!u) continue;
        try {
          const why = await stillAllowed(client, s, u);
          if (why !== 'ok') {
            refuseDirectoryUser(u, why);
            n++;
          }
        } catch (e) {
          // an answer about this one person (a referral, a DN the server will not read) skips them only;
          // the connection gone ends this round (the rest are asked next time)
          if (typeof (e as { code?: unknown }).code === 'number') {
            log.error(`directory check: ${u.username}: ${(e as Error).message}`);
            continue;
          }
          break;
        }
      }
    } finally {
      await client.unbind().catch(() => {});
    }
  } finally {
    checking = false;
  }
  return n;
}
export function startDirectoryChecks() {
  setInterval(() => void checkDirectoryUsers().catch((e) => log.error('directory check', (e as Error).message)), checkMs()).unref();
}

// ------------------------------------------------------------------ the Test button

interface TestStep {
  ok: boolean;
  line: string;
}
/** Binds as the service account, finds `username` (no password: never binds as them) and says what Vigil would see. */
export async function testDirectory(s: LdapSettings, username: string) {
  const steps: TestStep[] = [];
  const said: string[] = [];
  const push = (ok: boolean, line: string) => steps.push({ ok, line });
  if (!s.urls.length) {
    push(false, 'No server address is set');
    return { ok: false, steps };
  }
  let client: Client;
  try {
    client = (await serviceClient(s, said)).client;
    for (const l of said) push(!l.startsWith('Could not'), l);
    push(true, `Bound as ${s.bind_dn}`);
  } catch (e) {
    for (const l of said) push(!l.startsWith('Could not'), l);
    push(false, (e as Error).message);
    return { ok: false, steps };
  }
  try {
    if (!username) {
      push(true, 'Type a username to see what Vigil would read for it');
      return { ok: true, steps };
    }
    let found: DirUser | undefined;
    try {
      found = await searchUser(client, s, username);
    } catch (e) {
      push(false, isNoSuchObject(e) ? `The user search base ${s.user_base} is not in the directory` : (e as Error).message);
      return { ok: false, steps };
    }
    if (!found) {
      push(false, `No entry under ${s.user_base} matches ${fillFilter(s.user_filter, { username })}`);
      return { ok: false, steps };
    }
    push(true, `Found ${found.dn}`);
    try {
      found.groups = await readGroups(client, s, found);
      push(
        true,
        `${found.groups.length} directory group${found.groups.length === 1 ? '' : 's'}${s.group_source === 'search' ? ` under ${s.group_base}` : ` from ${s.attr_member_of}`}`,
      );
    } catch (e) {
      push(false, `The group search failed: ${isNoSuchObject(e) ? `${s.group_base} is not in the directory` : (e as Error).message}`);
    }
    const allowed = allowedBy(s, found.groups);
    if (found.disabled) push(false, `The account is ${found.disabled}`);
    if (!allowed) push(false, 'Not in any of the groups that may sign in');
    const linked = findLinked(found.id);
    const clash = !linked && getUserByName(found.username);
    if (clash) push(false, `${found.username} is already a Vigil account that does not sign in with the directory`);
    return {
      ok: !found.disabled && allowed && !clash,
      steps,
      user: {
        dn: found.dn,
        username: found.username,
        display_name: found.display_name,
        email: found.email,
        groups: found.groups,
        may_sign_in: !found.disabled && allowed && !clash,
        vigil_user: linked ? linked.username : undefined,
        vigil_groups: mappedGroupsFor(found.groups, s),
      },
    };
  } finally {
    await client.unbind().catch(() => {});
  }
}
