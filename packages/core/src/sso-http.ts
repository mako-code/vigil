/**
 * Requests to a sign-in provider (sso-protocol.ts): discovery, keys, the token endpoint, userinfo.
 *
 * The address is an admin's, so it is checked like any address someone gave Core: https only (plain http only for a
 * provider on this machine: 127.0.0.0/8, ::1, localhost), never a login in the address, and the host through
 * `guardHost` (probe.ts: never link-local, a cloud's metadata address, unspecified or multicast). Private
 * addresses are allowed: an identity provider is often on the same network as Vigil. The connection goes to the
 * address that was checked (the name is resolved once; DNS rebinding finds nothing to rebind), never follows a
 * redirect, reads at most `ANSWER_MAX` bytes and is done within `TIMEOUT_MS` in all.
 *
 * What comes back is never logged here: a token endpoint's answer holds tokens.
 */
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { guardHost } from './probe.ts';
import { PassedOn } from './passed-on.ts';

const ANSWER_MAX = 512 * 1024;
const TIMEOUT_MS = 10_000;

/** A provider's address that Vigil does not take, or an answer it could not use. `message` is safe to show. */
export class ProviderError extends PassedOn {
  /** a short stable word for the audit log and tests: address | unreachable | answer | protocol */
  kind: 'address' | 'unreachable' | 'answer' | 'protocol';
  constructor(kind: ProviderError['kind'], message: string) {
    super(message);
    this.kind = kind;
  }
}

const isLoopbackHost = (hostname: string) => {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return h === 'localhost' || h === '::1' || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
};

/**
 * A provider's address as Vigil takes it: an absolute https URL (http only on this machine), no login, no fragment.
 * `what` names the field in the refusal ("The issuer").
 */
export function providerUrl(raw: unknown, what: string): URL {
  if (typeof raw !== 'string' || !raw.trim()) throw new ProviderError('address', `${what} is missing`);
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    throw new ProviderError('address', `${what} is not an address (https://id.example.com/…)`);
  }
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLoopbackHost(u.hostname)))
    throw new ProviderError('address', `${what} must be an https address (plain http is taken only for a provider on this machine)`);
  if (u.username || u.password) throw new ProviderError('address', `${what} carries a username or password`);
  if (u.hash) throw new ProviderError('address', `${what} carries a fragment (#…)`);
  return u;
}

export interface ProviderAnswer {
  status: number;
  /** the body parsed as JSON, or as a form (GitHub's token endpoint without an Accept header); null when neither */
  json: Record<string, unknown> | null;
}

/** One request to a provider. Never throws for a status: the caller reads `status` and `json`. */
export async function providerRequest(
  address: string,
  o: { method?: 'GET' | 'POST'; headers?: Record<string, string>; form?: Record<string, string>; what: string },
): Promise<ProviderAnswer> {
  const url = providerUrl(address, o.what);
  const t0 = Date.now();
  let target: { address: string; family: 4 | 6 };
  try {
    target = await guardHost(url.hostname);
  } catch (e) {
    const code = (e as { code?: string }).code;
    throw new ProviderError(
      code ? 'unreachable' : 'address',
      code
        ? `${o.what}: ${url.hostname} is not in DNS (${code})`
        : `${o.what}: ${url.hostname} is ${(e as Error).message}, which Vigil does not connect to`,
    );
  }
  const secure = url.protocol === 'https:';
  const bare = url.hostname.replace(/^\[|\]$/g, '');
  const body = o.form ? Buffer.from(new URLSearchParams(o.form).toString()) : undefined;
  const left = Math.max(1, TIMEOUT_MS - (Date.now() - t0));
  return new Promise<ProviderAnswer>((resolve, reject) => {
    let done = false;
    const finish = (f: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      f();
    };
    const fail = (kind: ProviderError['kind'], why: string) => finish(() => reject(new ProviderError(kind, `${o.what}: ${why}`)));
    const req = (secure ? https : http).request(
      {
        method: o.method ?? (body ? 'POST' : 'GET'),
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (secure ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        headers: {
          accept: 'application/json',
          'user-agent': 'Vigil',
          ...o.headers,
          ...(body ? { 'content-type': 'application/x-www-form-urlencoded', 'content-length': String(body.length) } : {}),
        },
        // a connection of its own, to the checked address and no other
        agent: false,
        lookup: ((_h: string, lo: { all?: boolean }, cb: (...a: unknown[]) => void) =>
          lo?.all ? cb(null, [{ address: target.address, family: target.family }]) : cb(null, target.address, target.family)) as never,
        ...(secure ? { servername: net.isIP(bare) ? undefined : url.hostname } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        // a redirect is never followed: the address that was checked is the one that answers
        if (status >= 300 && status < 400) {
          req.destroy();
          return fail('answer', `it answered with a redirect (${status}), which Vigil does not follow: give the address it points to`);
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > ANSWER_MAX) {
            req.destroy();
            return fail('answer', 'its answer is larger than Vigil reads');
          }
          chunks.push(c);
        });
        res.on('end', () =>
          finish(() => {
            const text = Buffer.concat(chunks).toString('utf8');
            let json: Record<string, unknown> | null = null;
            try {
              const v = JSON.parse(text) as unknown;
              if (v && typeof v === 'object' && !Array.isArray(v)) json = v as Record<string, unknown>;
            } catch {
              // a token endpoint that answers a form (access_token=…&token_type=bearer)
              if (
                /^[\w.~%+-]+=[^\s]*$/.test(text.trim()) &&
                /(^|;)\s*application\/x-www-form-urlencoded/i.test(String(res.headers['content-type'] ?? ''))
              )
                json = Object.fromEntries(new URLSearchParams(text.trim()));
            }
            resolve({ status, json });
          }),
        );
        res.on('error', (e) => fail('unreachable', (e as Error).message));
      },
    );
    const timer = setTimeout(() => {
      req.destroy();
      fail('unreachable', `no answer in ${Math.round(TIMEOUT_MS / 1000)} s`);
    }, left);
    req.on('error', (e) =>
      fail(
        'unreachable',
        (e as NodeJS.ErrnoException).code ? `${(e as NodeJS.ErrnoException).code} (${(e as Error).message})` : (e as Error).message,
      ),
    );
    req.end(body);
  });
}
