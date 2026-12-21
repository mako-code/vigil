/**
 * S3 (or anything that speaks its API: MinIO, R2, B2…), path-style and signed with SigV4 by hand (no SDK). Core's
 * database backups and the agents' volume backups both go through here.
 *
 * Every request goes to an address the probe guard checked (no link-local or metadata address, the connection pinned
 * to the checked address), over https unless the settings say plain http may be used, and a redirect is an answer,
 * never followed (a body is never sent on to another address). Bodies are signed by their hash. Errors say what S3 said,
 * never the keys.
 */
import { trimTrailing } from '@vigil/shared/trim';
import http, { type IncomingMessage } from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type { VolumeBackupS3 } from '@vigil/shared';
import { redact } from '@vigil/shared';
import { sha256, sigv4 } from '@vigil/shared/node/sigv4';
import { guardHost } from './probe.ts';
import { PassedOn } from './passed-on.ts';

export type S3Settings = VolumeBackupS3;

const s3Endpoint = (c: S3Settings) => trimTrailing(c.endpoint || `https://s3.${c.region || 'us-east-1'}.amazonaws.com`, '/');

/** What is wrong with S3 settings, in words, or undefined. Pure. */
export function s3Problem(c: Partial<S3Settings> | null | undefined): string | undefined {
  if (!c) return 'No S3 settings';
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(c.bucket ?? ''))
    return 'A bucket name has 3 to 63 lowercase letters, digits, dots and dashes';
  if (!/^[a-z0-9-]{1,40}$/.test(c.region || 'us-east-1')) return 'A region is written like eu-west-1';
  if (!/^[A-Za-z0-9._/-]{0,200}$/.test(c.prefix ?? '') || (c.prefix ?? '').split('/').some((x) => x === '..' || x === '.'))
    return 'A prefix has letters, digits, dots, dashes, underscores and slashes';
  if (!c.access_key_id || !c.secret_access_key) return 'Give an access key id and a secret access key';
  if (c.endpoint) {
    let u: URL;
    try {
      u = new URL(c.endpoint);
    } catch {
      return 'The endpoint is not a URL';
    }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return 'The endpoint is an https URL';
    if (u.username || u.password || u.search || u.hash || (u.pathname && u.pathname !== '/'))
      return 'The endpoint is a scheme, a host and a port only (https://s3.example.com)';
  }
  if (!/^https:\/\//i.test(s3Endpoint(c as S3Settings)) && !c.allow_http)
    return 'The endpoint is not https: allow plain http only for an S3 on this host or network';
  return undefined;
}

/** RFC 3986, as SigV4 wants it */
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);

/** The object's key under the settings' prefix. */
export const s3Key = (c: S3Settings, key: string) => `${c.prefix ?? ''}${key}`.replace(/^\/+/, '');

class S3Error extends PassedOn {}

function words(c: S3Settings, msg: string) {
  return redact(
    msg,
    [c.secret_access_key, c.access_key_id].filter((x) => x && x.length >= 4),
  );
}

/** One signed request; resolves with the response (status < 300), or throws in words. */
async function request(
  c: S3Settings,
  method: string,
  key: string,
  o: { query?: Record<string, string>; body?: Buffer; headers?: Record<string, string>; signal?: AbortSignal } = {},
): Promise<IncomingMessage> {
  // the settings were checked when they were saved (s3Problem); here only what a request cannot go without
  if (!c.bucket || !c.access_key_id || !c.secret_access_key) throw new S3Error('S3 is not set up (a bucket and keys)');
  if (!/^https:\/\//i.test(s3Endpoint(c)) && !c.allow_http)
    throw new S3Error(`The S3 endpoint ${new URL(s3Endpoint(c)).host} is not https, and plain http was not allowed`);
  const path = `/${enc(c.bucket)}/${key.split('/').map(enc).join('/')}`;
  const query = Object.entries(o.query ?? {})
    .map(([k, v]) => `${enc(k)}=${enc(v)}`)
    .sort()
    .join('&');
  const url = new URL(`${s3Endpoint(c)}${path}${query ? `?${query}` : ''}`);
  const secure = url.protocol === 'https:';
  let target: { address: string; family: 4 | 6 };
  try {
    target = await guardHost(url.hostname);
  } catch (e) {
    throw new S3Error(`Not sent to ${url.host}: ${(e as Error).message}`);
  }
  const body = o.body ?? Buffer.alloc(0);
  const headers = sigv4({
    method,
    url: url.toString(),
    region: c.region || 'us-east-1',
    service: 's3',
    headers: { ...(o.headers ?? {}), 'x-amz-content-sha256': sha256(body) },
    // sigv4 hashes the body with createHash, which takes the bytes as they are
    body: body as unknown as string,
    accessKeyId: c.access_key_id,
    secretAccessKey: c.secret_access_key,
    date: new Date(),
  });
  if (body.length || method === 'PUT' || method === 'POST') headers['content-length'] = String(body.length);
  return new Promise<IncomingMessage>((resolve, reject) => {
    const req = (secure ? https : http).request(
      {
        method,
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (secure ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        headers,
        agent: false,
        // the address that was checked, whatever the name resolves to now
        lookup: ((_h: string, lo: { all?: boolean }, cb: (...a: unknown[]) => void) =>
          lo?.all ? cb(null, [{ address: target.address, family: target.family }]) : cb(null, target.address, target.family)) as never,
        ...(secure ? { servername: net.isIP(url.hostname.replace(/^\[|\]$/g, '')) ? undefined : url.hostname } : {}),
        signal: o.signal,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 200 && status < 300) return resolve(res);
        if (status >= 300 && status < 400) {
          res.resume();
          return reject(new S3Error('S3 answered with a redirect; nothing is sent on to another address'));
        }
        const parts: Buffer[] = [];
        let n = 0;
        res.on('data', (d: Buffer) => {
          if (n < 4096) parts.push(d);
          n += d.length;
        });
        res.on('end', () => {
          const text = Buffer.concat(parts).toString('utf8').slice(0, 400);
          const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1];
          reject(new S3Error(words(c, `S3 said ${status}${code ? ` ${code}` : ''}${text && !code ? `: ${text}` : ''}`)));
        });
        res.on('error', () => reject(new S3Error(`S3 said ${status}`)));
      },
    );
    req.setTimeout(120_000, () => req.destroy(new Error('S3 did not answer in 120 s')));
    req.on('error', (e) => reject(e instanceof S3Error ? e : new S3Error(words(c, `S3 could not be reached: ${(e as Error).message}`))));
    req.end(body.length ? body : undefined);
  });
}

/** PUT one object whole (a manifest, a database backup). */
export async function putObject(c: S3Settings, key: string, body: Buffer, contentType: string, signal?: AbortSignal): Promise<void> {
  const res = await request(c, 'PUT', key, { body, headers: { 'content-type': contentType }, signal });
  res.resume();
}
