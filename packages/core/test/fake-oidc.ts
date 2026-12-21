/**
 * Shared by the tests that sign people in: a browser-ish client with a cookie jar, and TOTP computed here (RFC 6238),
 * independent of Core. The stand-in identity provider (OpenID Connect and OAuth 2.0) is fake-idp.ts.
 */
import { createHmac } from 'node:crypto';
import { parseTestResponse } from './api-traffic.ts';

// ================================================================== small helpers
export const b64u = (b: Buffer | Uint8Array | string) => Buffer.from(b as Uint8Array).toString('base64url');

export function base32Decode(s: string): Buffer {
  const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of s.replace(/=+$/, '')) {
    value = (value << 5) | A.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}
/** RFC 6238 with HMAC-SHA1, computed here independently of Core. */
export function totp(secret: Buffer, step: number, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', secret).update(msg).digest();
  const o = h[19] & 0xf;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, '0');
}
export const stepNow = () => Math.floor(Date.now() / 30_000);

/** a browser-ish client for one person: a cookie jar over fetch */
export class Browser {
  jar = new Map<string, string>();
  base: string;
  constructor(base: string) {
    this.base = base;
  }
  cookie() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  take(r: Response) {
    for (const sc of r.headers.getSetCookie()) {
      const [kv, ...attrs] = sc.split(';');
      const i = kv.indexOf('=');
      const k = kv.slice(0, i).trim();
      const v = kv.slice(i + 1).trim();
      if (!v || attrs.some((a) => /max-age=0\b/i.test(a.trim()))) this.jar.delete(k);
      else this.jar.set(k, v);
    }
  }
  async fetch(path: string, init: RequestInit = {}) {
    const url = path.startsWith('http') ? path : `${this.base}${path}`;
    const r = await fetch(url, {
      redirect: 'manual',
      ...init,
      headers: { ...(init.headers as Record<string, string>), cookie: this.cookie() },
    });
    if (url.startsWith(this.base)) this.take(r);
    return r;
  }
  async post(path: string, body: unknown = {}) {
    const r = await this.fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: this.base },
      body: JSON.stringify(body),
    });
    const text = await r.text();
    return { status: r.status, data: parseTestResponse(r, text) };
  }
  async call(name: string, params: object = {}) {
    const r = await this.post(`/api/v1/${name}`, params);
    if (r.status !== 200) throw Object.assign(new Error(`${name} ${r.status}: ${r.data?.error}`), { status: r.status });
    return r.data;
  }
  async login(username: string, password: string) {
    return this.post('/auth/login', { username, password });
  }
}
