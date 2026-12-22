/**
 * The importer's connection to another tool's API (Komodo, Portainer, Arcane): JSON over http(s) to an address the
 * person gave, with a key that is used for this import only.
 *
 * - The host goes through `guardHost` (probe.ts) with private and loopback addresses allowed (it is the person's own
 *   tool, usually on their own network) and link-local, metadata, multicast and unspecified ones refused. The name is
 *   resolved once and the connection goes to the address that was checked (no DNS rebinding).
 * - https: the certificate is checked as any other. One that does not check (self-signed, an unknown CA, another
 *   name) is refused with its SHA-256 fingerprint (`CertificateNotTrusted`), and trusted on the next try only when the
 *   person confirmed exactly that fingerprint (`fingerprint`): the TLS handshake is done first and the fingerprint
 *   compared before a byte of the request (its key) is sent.
 * - No redirect is followed (an answer that is not 2xx is an error with its status only), an answer is read up to
 *   `maxBytes` (larger is an error, not a cut-off read), and every request is done within `timeoutMs`.
 * - What a request carries (its headers: the key) is never logged and never part of an error: errors say the host, the
 *   status, or what went wrong in Vigil's words.
 */
import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { guardHost } from '../probe.ts';
import { PassedOn } from '../passed-on.ts';

/** The source's certificate does not check: its fingerprint, for the person to compare with the one their tool shows. */
export class CertificateNotTrusted extends PassedOn {
  fingerprint: string;
  subject: string;
  constructor(fingerprint: string, subject: string, why: string) {
    super(`the certificate does not check (${why})`);
    this.fingerprint = fingerprint;
    this.subject = subject;
  }
}
/** The address may not be reached (its message says why), or did not answer as an API does. Nothing secret in it. */
export class SourceError extends PassedOn {
  /** the HTTP status, when the source answered */
  status: number;
  /** what kind of trouble: refused (the guard), unreachable, status, too_large, not_json, timeout, certificate */
  kind: 'refused' | 'unreachable' | 'status' | 'too_large' | 'not_json' | 'timeout' | 'certificate' | 'address';
  constructor(kind: SourceError['kind'], message: string, status = 0) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

export interface SourceAddress {
  /** scheme://host[:port][/base path], as typed: never a username or password in it */
  url: URL;
  /** the SHA-256 fingerprint the person confirmed (AA:BB:…), for a certificate that does not check */
  fingerprint?: string;
}

/** An address the importer may use, read once: http(s), no login in it, no query or fragment. Throws SourceError. */
export function sourceAddress(raw: unknown, fingerprint?: unknown): SourceAddress {
  const text = String(raw ?? '').trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new SourceError('address', 'not an address');
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new SourceError('address', `not an http(s) address (${url.protocol})`);
  // a login in the address would go wherever the address points, and into what Vigil shows of it
  if (url.username || url.password)
    throw new SourceError('address', 'the address carries a username or password: give the key in its own fields');
  if (url.search || url.hash) throw new SourceError('address', 'the address carries a query or a fragment');
  const fp = typeof fingerprint === 'string' && fingerprint.trim() ? normFingerprint(fingerprint) : undefined;
  if (fp && url.protocol !== 'https:') throw new SourceError('address', 'a certificate fingerprint requires HTTPS');
  return { url, fingerprint: fp };
}

/** AA:BB:… from any spacing or case (or plain hex). */
function normFingerprint(s: string): string {
  const hex = s.replace(/[^0-9a-f]/gi, '').toUpperCase();
  if (hex.length !== 64) throw new SourceError('certificate', 'a SHA-256 fingerprint is 32 bytes (64 hex digits)');
  return hex.match(/../g)!.join(':');
}

/** The address as Vigil shows it: scheme, host, port and path (never anything else). */
export const shownAddress = (a: SourceAddress) => `${a.url.protocol}//${a.url.host}${basePath(a)}`;
/** the address's path without its last slash ('' for none): requests go under it */
const basePath = (a: SourceAddress) => a.url.pathname.replace(/(?<!\/)\/+$/, '');

/** plain http to a host that is not this machine: the key travels unencrypted */
export function plainHttpAway(a: SourceAddress): boolean {
  if (a.url.protocol !== 'http:') return false;
  const h = a.url.hostname.replace(/^\[|\]$/g, '');
  return !(h === 'localhost' || h === '::1' || h.startsWith('127.'));
}

export interface SourceRequest {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH';
  /** the path under the address's base path (`/read`) */
  path: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs: number;
  maxBytes: number;
}

/** One JSON request to the source. Resolves with the parsed answer of a 2xx; throws SourceError or CertificateNotTrusted. */
export async function sourceJson(a: SourceAddress, r: SourceRequest): Promise<unknown> {
  const t0 = Date.now();
  let target: { address: string; family: 4 | 6 };
  try {
    // private and loopback addresses are the person's own tool; metadata and link-local never (guardHost's rules)
    target = await guardHost(a.url.hostname);
  } catch (e) {
    const code = (e as { code?: string }).code;
    throw code
      ? new SourceError('unreachable', `${a.url.hostname} is not in DNS (${code})`)
      : new SourceError('refused', `${a.url.hostname} is ${(e as Error).message}: Vigil connects to no such address`);
  }
  const secure = a.url.protocol === 'https:';
  const port = Number(a.url.port || (secure ? 443 : 80));
  const bare = a.url.hostname.replace(/^\[|\]$/g, '');
  const left = () => Math.max(1, r.timeoutMs - (Date.now() - t0));
  const socket = await connect(
    target,
    port,
    secure ? { servername: net.isIP(bare) ? undefined : bare, fingerprint: a.fingerprint } : undefined,
    left(),
  );
  const body = r.body === undefined ? undefined : Buffer.from(JSON.stringify(r.body));
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (f: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      f();
    };
    const req = http.request(
      {
        method: r.method,
        host: a.url.hostname,
        port,
        path: `${basePath(a)}${r.path}`,
        headers: {
          accept: 'application/json',
          'user-agent': 'Vigil importer',
          host: a.url.host,
          ...(body ? { 'content-type': 'application/json', 'content-length': String(body.length) } : {}),
          ...r.headers,
        },
        // the connection made (and checked) above, and no other (no agent: an agent would make its own)
        createConnection: () => socket,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          res.resume();
          req.destroy();
          return finish(() => reject(new SourceError('status', `${a.url.host} answered ${status}`, status)));
        }
        const parts: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > r.maxBytes) {
            req.destroy();
            return finish(() =>
              reject(
                new SourceError('too_large', `${a.url.host} answered more than ${Math.round(r.maxBytes / 1024 / 1024)} MB for one request`),
              ),
            );
          }
          parts.push(c);
        });
        res.on('end', () =>
          finish(() => {
            const text = Buffer.concat(parts).toString('utf8');
            if (!text.trim()) return resolve(null);
            try {
              resolve(JSON.parse(text));
            } catch {
              reject(new SourceError('not_json', `${a.url.host} did not answer JSON: is this the right address?`));
            }
          }),
        );
        res.on('error', () => finish(() => reject(new SourceError('unreachable', `${a.url.host} closed the connection`))));
      },
    );
    const timer = setTimeout(() => {
      req.destroy();
      finish(() => reject(new SourceError('timeout', `${a.url.host} did not answer in ${Math.round(r.timeoutMs / 1000)} s`)));
    }, left());
    req.on('error', () => finish(() => reject(new SourceError('unreachable', `${a.url.host} closed the connection`))));
    req.end(body);
  });
}

/**
 * A connection to the checked address: plain, or TLS whose handshake is done (and its certificate checked, or its
 * fingerprint compared) before it is handed on. A certificate that does not check is CertificateNotTrusted unless
 * `fingerprint` is exactly its own.
 */
function connect(
  target: { address: string; family: 4 | 6 },
  port: number,
  t: { servername?: string; fingerprint?: string } | undefined,
  timeoutMs: number,
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    let done = false;
    const timer = setTimeout(() => fail(new SourceError('timeout', `no connection in ${Math.round(timeoutMs / 1000)} s`)), timeoutMs);
    const fail = (e: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      sock.destroy();
      reject(e);
    };
    const ok = (s: net.Socket) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(s);
    };
    let sock: net.Socket;
    if (!t) {
      sock = net.connect({ host: target.address, port, family: target.family }, () => ok(sock));
      sock.once('error', () => fail(new SourceError('unreachable', `nothing answers at port ${port}`)));
      return;
    }
    // Inspect even untrusted certificates so the user can confirm one. Never release the socket
    // before matching an explicit pin, or (without a pin) verifying both chain and identity.
    const s = tls.connect(
      { host: target.address, port, servername: t.servername, rejectUnauthorized: false, ALPNProtocols: ['http/1.1'] },
      () => {
        const cert = s.getPeerCertificate();
        const fp = String(cert?.fingerprint256 ?? '').toUpperCase();
        if (!fp) return fail(new SourceError('certificate', 'the source showed no certificate'));
        // a verified chain still has to be for the name that was typed (rejectUnauthorized: false skips that check too)
        const nameProblem = s.authorized ? tls.checkServerIdentity(t.servername ?? target.address, cert) : undefined;
        if (!t.fingerprint && s.authorized && !nameProblem) return ok(s);
        if (t.fingerprint && t.fingerprint === fp) return ok(s);
        const why = nameProblem ? 'it is for another name' : String(s.authorizationError ?? 'not signed by a known authority');
        const subject = String((cert.subject as { CN?: string } | undefined)?.CN ?? '');
        fail(
          t.fingerprint
            ? new SourceError(
                'certificate',
                'the certificate is not the one you confirmed: it changed, or something else answers at this address',
              )
            : new CertificateNotTrusted(fp, subject, why),
        );
      },
    );
    sock = s;
    s.once('error', (e) => fail(new SourceError('unreachable', `no TLS connection (${(e as NodeJS.ErrnoException).code ?? 'closed'})`)));
  });
}
