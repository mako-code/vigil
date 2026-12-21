/**
 * One request to an address someone gave Core (an alerter's endpoint, a browser's push address).
 *
 * The host is checked with `guardHost` (probe.ts: never link-local, metadata, unspecified or multicast; with
 * `publicOnly` never loopback or private either), and the connection then goes to the address that was checked: the
 * name is resolved once. `fetch` resolved it again by itself, so a name that answered a public address to the check
 * and a private one a moment later (DNS rebinding) was connected to unchecked. The registry client (registry.ts) and
 * the template sources (template-sources.ts) already connect this way; this is the same for a request with a body.
 *
 * Never follows a redirect, reads no more of the answer than `ANSWER_MAX` (and keeps none of it), and is done within
 * `timeoutMs` in all.
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { guardHost } from './probe.ts';
import { PassedOn } from './passed-on.ts';

/** The guard refused the host (its message says why: "a link-local address"). Nothing was sent. */
export class GuardRefused extends PassedOn {
  refused = true as const;
  // the address a person gave is not one Core sends to
  answer_status = 400;
}
/** The host's name is not in DNS (`code`: ENOTFOUND, EAI_AGAIN…). Nothing was sent, and nothing resolves it again. */
export class GuardUnresolved extends PassedOn {
  code: string;
  constructor(code: string) {
    super(`the name is not in DNS (${code})`);
    this.code = code;
  }
}

export interface GuardedAnswer {
  status: number;
  statusText: string;
}

const ANSWER_MAX = 64 * 1024;

export async function guardedRequest(
  address: string,
  o: { method?: string; headers?: Record<string, string>; body?: string | Uint8Array; timeoutMs: number; publicOnly?: boolean },
): Promise<GuardedAnswer> {
  const url = new URL(address);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error(`Not an http(s) URL: ${url.protocol}`);
  // as fetch: a login is never taken from the address (it would be sent wherever the address points)
  if (url.username || url.password) throw new Error("The address carries a username or password: give those in the endpoint's own fields");
  const t0 = Date.now();
  let target: { address: string; family: 4 | 6 };
  try {
    target = await guardHost(url.hostname, { publicOnly: o.publicOnly });
  } catch (e) {
    const code = (e as { code?: string }).code;
    throw code ? new GuardUnresolved(code) : new GuardRefused((e as Error).message);
  }
  const secure = url.protocol === 'https:';
  const bare = url.hostname.replace(/^\[|\]$/g, '');
  const body = o.body === undefined ? undefined : Buffer.from(o.body as string);
  const left = Math.max(1, o.timeoutMs - (Date.now() - t0));
  return new Promise<GuardedAnswer>((resolve, reject) => {
    let done = false;
    const finish = (f: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      f();
    };
    const req = (secure ? https : http).request(
      {
        method: o.method ?? 'GET',
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (secure ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        // what fetch said of itself, for endpoints that refuse a request with no user agent
        headers: { accept: '*/*', 'user-agent': 'Vigil', ...o.headers, ...(body ? { 'content-length': String(body.length) } : {}) },
        // a connection of its own, to the checked address and no other: whatever asks for this name gets that answer
        agent: false,
        lookup: ((_h: string, lo: { all?: boolean }, cb: (...a: unknown[]) => void) =>
          lo?.all ? cb(null, [{ address: target.address, family: target.family }]) : cb(null, target.address, target.family)) as never,
        ...(secure ? { servername: net.isIP(bare) ? undefined : url.hostname } : {}),
      },
      (res) => {
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          // the status is all that is kept: an answer that goes on is not read to its end
          if (size > ANSWER_MAX) {
            req.destroy();
            finish(() => resolve({ status: res.statusCode ?? 0, statusText: res.statusMessage ?? '' }));
          }
        });
        res.on('end', () => finish(() => resolve({ status: res.statusCode ?? 0, statusText: res.statusMessage ?? '' })));
        res.on('error', (e) => finish(() => reject(e)));
      },
    );
    const timer = setTimeout(() => {
      req.destroy();
      finish(() => reject(Object.assign(new Error(`no answer in ${Math.round(o.timeoutMs / 1000)} s`), { name: 'TimeoutError' })));
    }, left);
    req.on('error', (e) => finish(() => reject(e)));
    req.end(body);
  });
}

/** The address guard refused, the name is unknown, the answer was too large or was not JSON: said in `message`. */
export class GuardedReadError extends PassedOn {}

/**
 * A GET whose answer is read, as JSON: to the address the guard checked and no other (see above), never following a
 * redirect (a 3xx is an answer like any other that is not 2xx: `json` is null), at most `maxBytes` of answer (larger
 * is an error, not a cut-off read), done within `timeoutMs` in all. `https` only, unless `allowHttp` (a loopback
 * issuer in a test).
 */
export async function guardedGetJson(
  address: string,
  o: { headers?: Record<string, string>; timeoutMs: number; publicOnly?: boolean; maxBytes?: number; allowHttp?: boolean },
): Promise<{ status: number; json: unknown }> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new GuardedReadError('not an address');
  }
  if (url.protocol !== 'https:' && !(o.allowHttp && url.protocol === 'http:'))
    throw new GuardedReadError(`not an https address: ${url.protocol}//${url.host}`);
  if (url.username || url.password) throw new GuardedReadError('the address carries a username or password');
  const max = o.maxBytes ?? 512 * 1024;
  const t0 = Date.now();
  let target: { address: string; family: 4 | 6 };
  try {
    target = await guardHost(url.hostname, { publicOnly: o.publicOnly });
  } catch (e) {
    const code = (e as { code?: string }).code;
    throw new GuardedReadError(code ? `the name is not in DNS (${code})` : (e as Error).message);
  }
  const secure = url.protocol === 'https:';
  const bare = url.hostname.replace(/^\[|\]$/g, '');
  const left = Math.max(1, o.timeoutMs - (Date.now() - t0));
  return new Promise((resolve, reject) => {
    let done = false;
    const finish = (f: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      f();
    };
    const req = (secure ? https : http).request(
      {
        method: 'GET',
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (secure ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        headers: { accept: 'application/json', 'user-agent': 'Vigil', ...o.headers },
        agent: false,
        lookup: ((_h: string, lo: { all?: boolean }, cb: (...a: unknown[]) => void) =>
          lo?.all ? cb(null, [{ address: target.address, family: target.family }]) : cb(null, target.address, target.family)) as never,
        ...(secure ? { servername: net.isIP(bare) ? undefined : url.hostname } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        // anything but a 2xx is not read at all (a redirect's Location is never followed)
        if (status < 200 || status >= 300) {
          res.resume();
          req.destroy();
          return finish(() => resolve({ status, json: null }));
        }
        const parts: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > max) {
            req.destroy();
            return finish(() => reject(new GuardedReadError(`the answer is larger than ${max} bytes`)));
          }
          parts.push(c);
        });
        res.on('end', () =>
          finish(() => {
            try {
              resolve({ status, json: JSON.parse(Buffer.concat(parts).toString('utf8')) });
            } catch {
              reject(new GuardedReadError('the answer is not JSON'));
            }
          }),
        );
        res.on('error', (e) => finish(() => reject(new GuardedReadError(e.message))));
      },
    );
    const timer = setTimeout(() => {
      req.destroy();
      finish(() => reject(new GuardedReadError(`no answer in ${Math.round(o.timeoutMs / 1000)} s`)));
    }, left);
    req.on('error', (e) => finish(() => reject(new GuardedReadError(e.message))));
    req.end();
  });
}
