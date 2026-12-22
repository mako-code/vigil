/**
 * A small LDAP server for tests (no network, no image): simple binds, searches with real filters (ldapts's own BER
 * reader and filter parser), StartTLS and ldaps. It keeps a log of every bind and search so a test can say what reached
 * the directory (no bind with an empty password, the filter as sent).
 *
 *   const d = await fakeLdap({ entries: SAMPLE, passwords: { 'uid=alice,…': 'pw' } });   // plain ldap://
 *   const d = await fakeLdap({ …, tls: { key, cert }, mode: 'ldaps' });                  // or mode 'starttls'
 *   d.url, d.log, d.entries (change them while it runs), await d.close()
 *
 * Run alone for the e2e (a sample directory on a port): node packages/core/test/fake-ldap.ts 9429
 */
import net from 'node:net';
import tls from 'node:tls';
import {
  AndFilter,
  BerReader,
  BerWriter,
  EqualityFilter,
  ExtensibleFilter,
  FilterParser,
  NotFilter,
  OrFilter,
  PresenceFilter,
  SubstringFilter,
  type Filter,
} from 'ldapts';

export interface FakeEntry {
  dn: string;
  attrs: Record<string, string[]>;
}
export interface FakeLdapOptions {
  entries: FakeEntry[];
  /** DN (as written in entries) → password */
  passwords: Record<string, string>;
  tls?: { key: string; cert: string };
  /** plain (default), ldaps (TLS from the first byte) or starttls (plain until StartTLS; searches refused before it) */
  mode?: 'plain' | 'ldaps' | 'starttls';
  port?: number;
  /** answer StartTLS, then never start the handshake (a directory, or someone between, that goes quiet) */
  stallAfterStartTls?: boolean;
  /** DN → a bind refusal other than 49 (389's account inactivated is 53), whatever the password */
  bindRefusals?: Record<string, [number, string]>;
}
interface FakeLdapLog {
  binds: { dn: string; password_given: boolean; ok: boolean; tls: boolean }[];
  searches: { base: string; scope: number; filter: string; bound: string }[];
  starttls: number;
}

const norm = (dn: string) =>
  dn
    .trim()
    .toLowerCase()
    .replace(/\s*([,=+])\s*/g, '$1');
const START_TLS = '1.3.6.1.4.1.1466.20037';
// ldapts writes a presence filter right and reads one wrong (from the start of the message, not from where it is): only this server reads any
PresenceFilter.prototype.parseFilter = function (reader) {
  this.attribute = reader.buffer.subarray(reader.offset, reader.offset + reader.length).toString('utf8');
  reader.offset += reader.length;
};

function vals(e: FakeEntry, attr: string): string[] {
  const k = Object.keys(e.attrs).find((x) => x.toLowerCase() === attr.toLowerCase());
  return k ? e.attrs[k] : [];
}
const DN_ATTRS = new Set(['member', 'uniquemember', 'memberof']);
function eq(attr: string, a: string, b: string) {
  return DN_ATTRS.has(attr.toLowerCase()) ? norm(a) === norm(b) : a.toLowerCase() === b.toLowerCase();
}
const IN_CHAIN = '1.2.840.113556.1.4.1941';
/** Active Directory's in-chain rule on member: e holds dn as a member, or holds a group that does (to any depth). */
function inChain(e: FakeEntry, dn: string, all: FakeEntry[], seen = new Set<string>()): boolean {
  if (seen.has(norm(e.dn))) return false;
  seen.add(norm(e.dn));
  return vals(e, 'member').some((m) => norm(m) === norm(dn) || all.some((g) => norm(g.dn) === norm(m) && inChain(g, dn, all, seen)));
}
export function matches(f: Filter, e: FakeEntry, all: FakeEntry[] = []): boolean {
  if (f instanceof AndFilter) return f.filters.every((x) => matches(x, e, all));
  if (f instanceof OrFilter) return f.filters.some((x) => matches(x, e, all));
  if (f instanceof NotFilter) return !matches(f.filter, e, all);
  if (f instanceof ExtensibleFilter)
    return f.rule === IN_CHAIN && f.matchType.toLowerCase() === 'member' && inChain(e, String(f.value), all);
  if (f instanceof PresenceFilter) return f.attribute.toLowerCase() === 'objectclass' || vals(e, f.attribute).length > 0;
  if (f instanceof EqualityFilter) return vals(e, f.attribute).some((v) => eq(f.attribute, v, String(f.value)));
  if (f instanceof SubstringFilter) {
    const parts = [f.initial ?? '', ...(f.any ?? []), f.final ?? ''];
    return vals(e, f.attribute).some((v) => {
      const s = v.toLowerCase();
      let at = 0;
      if (f.initial && !s.startsWith(f.initial.toLowerCase())) return false;
      for (const p of parts.slice(0, -1)) {
        const i = s.indexOf(p.toLowerCase(), at);
        if (i < 0) return false;
        at = i + p.length;
      }
      return !f.final || s.slice(at).endsWith(f.final.toLowerCase());
    });
  }
  return false;
}

function result(w: BerWriter, tag: number, code: number, msg = '') {
  w.startSequence(tag);
  w.writeEnumeration(code);
  w.writeString('');
  w.writeString(msg);
  w.endSequence();
}
function message(id: number, body: (w: BerWriter) => void): Buffer {
  const w = new BerWriter();
  w.startSequence(0x30);
  w.writeInt(id);
  body(w);
  w.endSequence();
  return w.buffer;
}

/** The length of the first whole BER element in buf, or 0 when it is not all here yet. */
function whole(buf: Buffer): number {
  if (buf.length < 2) return 0;
  let len = buf[1];
  let head = 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (buf.length < 2 + n) return 0;
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[2 + i];
    head = 2 + n;
  }
  return buf.length >= head + len ? head + len : 0;
}

export async function fakeLdap(o: FakeLdapOptions) {
  const mode = o.mode ?? 'plain';
  const log: FakeLdapLog = { binds: [], searches: [], starttls: 0 };
  const state = {
    entries: o.entries,
    passwords: o.passwords,
    stallAfterStartTls: !!o.stallAfterStartTls,
    bindRefusals: o.bindRefusals ?? {},
    searchRefusals: {} as Record<string, [number, string]>,
  };
  const ctx = o.tls ? tls.createSecureContext({ key: o.tls.key, cert: o.tls.cert }) : undefined;
  const sockets = new Set<net.Socket>();

  function serve(raw: net.Socket, secure: boolean) {
    let sock: net.Socket = raw;
    let buf = Buffer.alloc(0);
    let bound = '';
    let isTls = secure;
    sockets.add(raw);
    raw.on('close', () => sockets.delete(raw));
    const onData = (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      for (let n = whole(buf); n; n = whole(buf)) {
        const msg = buf.subarray(0, n);
        buf = buf.subarray(n);
        try {
          handle(msg);
        } catch (e) {
          if (process.env.FAKE_LDAP_DEBUG) console.error('fake-ldap:', e);
          sock.destroy(e as Error);
          return;
        }
      }
    };
    const handle = (msg: Buffer) => {
      const r = new BerReader(msg);
      r.readSequence(0x30);
      const id = r.readInt()!;
      const tag = r.peek();
      if (tag === 0x42) {
        sock.end();
        return;
      }
      if (tag === 0x60) {
        r.readSequence(0x60);
        r.readInt();
        const dn = r.readString() ?? '';
        const pw = r.peek() === 0x80 ? (r.readString(0x80) ?? '') : '';
        const ok = !pw ? true : state.passwords[dn] !== undefined && state.passwords[dn] === pw;
        log.binds.push({ dn, password_given: !!pw, ok: ok && !!pw, tls: isTls });
        if (mode === 'starttls' && !isTls) {
          sock.write(message(id, (w) => result(w, 0x61, 13, 'confidentiality required')));
          return;
        }
        const refusal = state.bindRefusals[dn];
        if (refusal) {
          sock.write(message(id, (w) => result(w, 0x61, refusal[0], refusal[1])));
          return;
        }
        bound = ok && pw ? dn : '';
        sock.write(message(id, (w) => result(w, 0x61, ok ? 0 : 49, ok ? '' : 'invalid credentials')));
        return;
      }
      if (tag === 0x77) {
        r.readSequence(0x77);
        const oid = r.readString(0x80);
        if (oid === START_TLS && ctx && !isTls) {
          log.starttls++;
          sock.removeListener('data', onData);
          if (state.stallAfterStartTls) {
            sock.write(message(id, (w) => result(w, 0x78, 0)));
            return; // and nothing more: no handshake
          }
          sock.write(
            message(id, (w) => result(w, 0x78, 0)),
            () => {
              const t = new tls.TLSSocket(raw, { isServer: true, secureContext: ctx });
              t.on('data', onData);
              t.on('error', () => raw.destroy());
              sock = t;
              isTls = true;
            },
          );
          return;
        }
        sock.write(message(id, (w) => result(w, 0x78, 2, 'unsupported extended operation')));
        return;
      }
      if (tag === 0x63) {
        r.readSequence(0x63);
        const base = r.readString() ?? '';
        const scope = r.readEnumeration()!;
        r.readEnumeration();
        const sizeLimit = r.readInt()!;
        r.readInt();
        r.readBoolean();
        const filter = FilterParser.parse(r);
        const attrs: string[] = [];
        if (r.peek() === 0x30) {
          r.readSequence(0x30);
          while (r.remain > 0 && r.peek() === 0x04) attrs.push(r.readString() ?? '');
        }
        log.searches.push({ base, scope, filter: filter.toString(), bound });
        if (!bound || (mode === 'starttls' && !isTls)) {
          sock.write(message(id, (w) => result(w, 0x65, 50, 'bind first')));
          return;
        }
        const refusedHere = Object.entries(state.searchRefusals).find(([k]) => norm(k) === norm(base))?.[1];
        if (refusedHere) {
          sock.write(message(id, (w) => result(w, 0x65, refusedHere[0], refusedHere[1])));
          return;
        }
        const b = norm(base);
        if (!state.entries.some((e) => norm(e.dn) === b || norm(e.dn).endsWith(`,${b}`))) {
          sock.write(message(id, (w) => result(w, 0x65, 32, 'no such object')));
          return;
        }
        const inScope = (e: FakeEntry) => {
          const d = norm(e.dn);
          if (scope === 0) return d === b;
          if (scope === 1)
            return (
              d.endsWith(`,${b}`) &&
              !d
                .slice(0, -b.length - 1)
                .replace(/\\,/g, '')
                .includes(',')
            );
          return d === b || d.endsWith(`,${b}`);
        };
        const found = state.entries.filter((e) => inScope(e) && matches(filter, e, state.entries));
        const out = sizeLimit > 0 ? found.slice(0, sizeLimit) : found;
        const want = attrs.filter(Boolean).map((a) => a.toLowerCase());
        for (const e of out) {
          sock.write(
            message(id, (w) => {
              w.startSequence(0x64);
              w.writeString(e.dn);
              w.startSequence(0x30);
              for (const [k, v] of Object.entries(e.attrs)) {
                if (want.length && !want.includes('*') && !want.includes(k.toLowerCase())) continue;
                w.startSequence(0x30);
                w.writeString(k);
                w.startSequence(0x31);
                for (const x of v) w.writeString(x);
                w.endSequence();
                w.endSequence();
              }
              w.endSequence();
              w.endSequence();
            }),
          );
        }
        sock.write(message(id, (w) => result(w, 0x65, found.length > out.length ? 4 : 0)));
        return;
      }
      if (tag === 0x50) return; // abandon
      sock.write(message(id, (w) => result(w, 0x78, 2, 'unsupported')));
    };
    sock.on('data', onData);
    sock.on('error', () => {});
  }

  const server =
    mode === 'ldaps'
      ? tls.createServer({ key: o.tls!.key, cert: o.tls!.cert }, (s) => serve(s, true))
      : net.createServer((s) => serve(s, false));
  await new Promise<void>((res) => server.listen(o.port ?? 0, '127.0.0.1', () => res()));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port,
    url: `${mode === 'ldaps' ? 'ldaps' : 'ldap'}://127.0.0.1:${port}`,
    /** the name the test certificate is made for */
    hostUrl: `${mode === 'ldaps' ? 'ldaps' : 'ldap'}://localhost:${port}`,
    log,
    state,
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((res) => server.close(() => res()));
    },
  };
}

// ------------------------------------------------------------------ a sample directory

export const BASE = 'dc=example,dc=org';
export function sampleDirectory(): { entries: FakeEntry[]; passwords: Record<string, string> } {
  const person = (uid: string, name: string, extra: Record<string, string[]> = {}): FakeEntry => ({
    dn: `uid=${uid},ou=people,${BASE}`,
    attrs: {
      objectClass: ['top', 'person', 'inetOrgPerson'],
      uid: [uid],
      cn: [name],
      displayName: [name],
      mail: [`${uid}@example.org`],
      entryUUID: [`uuid-${uid}`],
      ...extra,
    },
  });
  const entries: FakeEntry[] = [
    { dn: BASE, attrs: { objectClass: ['top', 'domain'], dc: ['example'] } },
    { dn: `ou=people,${BASE}`, attrs: { objectClass: ['organizationalUnit'], ou: ['people'] } },
    { dn: `ou=groups,${BASE}`, attrs: { objectClass: ['organizationalUnit'], ou: ['groups'] } },
    { dn: `cn=vigil,ou=services,${BASE}`, attrs: { objectClass: ['person'], cn: ['vigil'] } },
    person('alice', 'Alice Archer', { memberOf: [`cn=ops,ou=groups,${BASE}`, `cn=staff,ou=groups,${BASE}`] }),
    person('bob', 'Bob Baker', { memberOf: [`cn=staff,ou=groups,${BASE}`] }),
    person('carol', 'Carol Cole', { memberOf: [`cn=staff,ou=groups,${BASE}`], userAccountControl: ['514'] }),
    person('dave', 'Dave Dunn', { memberOf: [] }),
    { dn: `cn=ops,ou=groups,${BASE}`, attrs: { objectClass: ['groupOfNames'], cn: ['ops'], member: [`uid=alice,ou=people,${BASE}`] } },
    {
      dn: `cn=staff,ou=groups,${BASE}`,
      attrs: {
        objectClass: ['groupOfNames'],
        cn: ['staff'],
        member: [`uid=alice,ou=people,${BASE}`, `uid=bob,ou=people,${BASE}`, `uid=carol,ou=people,${BASE}`],
      },
    },
    { dn: `cn=devs,ou=groups,${BASE}`, attrs: { objectClass: ['posixGroup'], cn: ['devs'], memberUid: ['bob'] } },
  ];
  const passwords: Record<string, string> = {
    [`cn=vigil,ou=services,${BASE}`]: 'service-bind-pw-7731',
    [`uid=alice,ou=people,${BASE}`]: 'alice-pw',
    [`uid=bob,ou=people,${BASE}`]: 'bob-pw',
    [`uid=carol,ou=people,${BASE}`]: 'carol-pw',
    [`uid=dave,ou=people,${BASE}`]: 'dave-pw',
  };
  return { entries, passwords };
}

if (import.meta.main) {
  const port = Number(process.argv[2] ?? 9429);
  const d = await fakeLdap({ ...sampleDirectory(), port });
  console.log(`fake LDAP on ${d.url} (base ${BASE}; bind cn=vigil,ou=services,${BASE})`);
}
