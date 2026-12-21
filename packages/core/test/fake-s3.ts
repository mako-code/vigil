/**
 * A tiny S3 on 127.0.0.1 for tests (never the real one): path-style PUT, GET and DELETE of objects, and multipart
 * uploads (start, parts, complete, abort). Every request's SigV4 signature is checked from scratch (not with Vigil's
 * signer), query string included; a request that does not verify gets 403 SignatureDoesNotMatch.
 */
import { createHash, createHmac } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';

export interface FakeS3 {
  url: string;
  port: number;
  bucket: string;
  key: string;
  secret: string;
  region: string;
  objects: Map<string, Buffer>;
  /** every request: method, path with query, whether its signature held */
  requests: { method: string; path: string; ok: boolean; why: string; bytes: number }[];
  /** parts uploaded in multipart uploads, all told */
  parts: () => number;
  /** answer every request with 500 while true */
  fail: boolean;
  close: () => Promise<void>;
}

const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const h = (k: string | Buffer, s: string) => createHmac('sha256', k).update(s).digest();

function verify(req: IncomingMessage, body: Buffer, o: { key: string; secret: string; region: string }): { ok: boolean; why: string } {
  const auth = String(req.headers.authorization ?? '');
  const m =
    /^AWS4-HMAC-SHA256 Credential=([^/]+)\/(\d{8})\/([^/]+)\/s3\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=([0-9a-f]{64})$/.exec(
      auth,
    );
  if (!m) return { ok: false, why: 'authorization shape' };
  const [, akid, day, region, signedHeaders, signature] = m;
  if (akid !== o.key) return { ok: false, why: 'access key id' };
  if (region !== o.region) return { ok: false, why: 'region' };
  const amzDate = String(req.headers['x-amz-date'] ?? '');
  if (!/^\d{8}T\d{6}Z$/.test(amzDate) || amzDate.slice(0, 8) !== day) return { ok: false, why: 'x-amz-date' };
  const payload = createHash('sha256').update(body).digest('hex');
  if (req.headers['x-amz-content-sha256'] !== payload) return { ok: false, why: 'x-amz-content-sha256 is not the hash of the body' };
  const names = signedHeaders.split(';');
  for (const need of ['host', 'x-amz-content-sha256', 'x-amz-date'])
    if (!names.includes(need)) return { ok: false, why: `${need} not signed` };
  const url = new URL(req.url!, `http://${req.headers.host}`);
  const path = url.pathname
    .split('/')
    .map((s) => enc(decodeURIComponent(s)))
    .join('/');
  const query = [...url.searchParams.entries()]
    .map(([k, v]) => `${enc(k)}=${enc(v)}`)
    .sort()
    .join('&');
  const headers = names.map((n) => `${n}:${String(req.headers[n] ?? '').trim()}\n`).join('');
  const canonical = [req.method, path, query, headers, signedHeaders, payload].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, createHash('sha256').update(canonical).digest('hex')].join('\n');
  const k = h(h(h(h(`AWS4${o.secret}`, day), region), 's3'), 'aws4_request');
  return createHmac('sha256', k).update(toSign).digest('hex') === signature
    ? { ok: true, why: '' }
    : { ok: false, why: 'signature does not match' };
}

export async function startFakeS3(o: { bucket?: string; key?: string; secret?: string; region?: string } = {}): Promise<FakeS3> {
  const cfg = {
    bucket: o.bucket ?? 'g3-volumes',
    key: o.key ?? 'AKIDG3VOLUMETEST',
    secret: o.secret ?? 'g3-s3-secret-never-shown-9f2c',
    region: o.region ?? 'eu-central-1',
  };
  const objects = new Map<string, Buffer>();
  const uploads = new Map<string, { key: string; parts: Map<number, Buffer> }>();
  let parts = 0;
  const s3 = { fail: false } as FakeS3;
  const requests: FakeS3['requests'] = [];
  const srv: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const check = verify(req, body, cfg);
      requests.push({ method: req.method!, path: req.url!, ok: check.ok, why: check.why, bytes: body.length });
      const xml = (status: number, code: string) => {
        res.writeHead(status, { 'content-type': 'application/xml' });
        res.end(`<?xml version="1.0"?><Error><Code>${code}</Code><Message>no</Message></Error>`);
      };
      if (s3.fail) return xml(500, 'InternalError');
      if (!check.ok) return xml(403, 'SignatureDoesNotMatch');
      const url = new URL(req.url!, 'http://x');
      const [, bucket, ...rest] = url.pathname.split('/').map((x) => decodeURIComponent(x));
      if (bucket !== cfg.bucket) return xml(404, 'NoSuchBucket');
      const key = rest.join('/');
      const q = url.searchParams;
      if (req.method === 'POST' && q.has('uploads')) {
        const id = `up-${Math.random().toString(36).slice(2)}`;
        uploads.set(id, { key, parts: new Map() });
        res.writeHead(200, { 'content-type': 'application/xml' });
        return res.end(
          `<InitiateMultipartUploadResult><Bucket>${bucket}</Bucket><Key>${key}</Key><UploadId>${id}</UploadId></InitiateMultipartUploadResult>`,
        );
      }
      if (req.method === 'PUT' && q.has('uploadId')) {
        const u = uploads.get(q.get('uploadId')!);
        if (!u) return xml(404, 'NoSuchUpload');
        u.parts.set(Number(q.get('partNumber')), body);
        parts++;
        res.writeHead(200, { etag: `"${createHash('md5').update(body).digest('hex')}"` });
        return res.end();
      }
      if (req.method === 'POST' && q.has('uploadId')) {
        const u = uploads.get(q.get('uploadId')!);
        if (!u) return xml(404, 'NoSuchUpload');
        const order = [...body.toString().matchAll(/<PartNumber>(\d+)<\/PartNumber>/g)].map((x) => Number(x[1]));
        objects.set(u.key, Buffer.concat(order.map((n) => u.parts.get(n) ?? Buffer.alloc(0))));
        uploads.delete(q.get('uploadId')!);
        res.writeHead(200, { 'content-type': 'application/xml' });
        return res.end(`<CompleteMultipartUploadResult><Key>${u.key}</Key></CompleteMultipartUploadResult>`);
      }
      if (req.method === 'DELETE' && q.has('uploadId')) {
        uploads.delete(q.get('uploadId')!);
        res.writeHead(204);
        return res.end();
      }
      if (req.method === 'PUT') {
        objects.set(key, body);
        res.writeHead(200, { etag: '"x"' });
        return res.end();
      }
      if (req.method === 'GET') {
        const b = objects.get(key);
        if (!b) return xml(404, 'NoSuchKey');
        res.writeHead(200, { 'content-length': String(b.length), 'content-type': 'application/octet-stream' });
        return res.end(b);
      }
      if (req.method === 'DELETE') {
        objects.delete(key);
        res.writeHead(204);
        return res.end();
      }
      xml(400, 'NotImplemented');
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  return Object.assign(s3, {
    url: `http://127.0.0.1:${port}`,
    port,
    ...cfg,
    objects,
    requests,
    parts: () => parts,
    close: () => new Promise<void>((r) => srv.close(() => r())),
  });
}
