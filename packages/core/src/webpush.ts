/**
 * Web Push on node:crypto alone, no dependency: the message encryption of RFC 8291 (aes128gcm, RFC 8188, one record)
 * and the VAPID signature of RFC 8292 (an ES256 JWT, `Authorization: vapid t=…, k=…`). Pure apart from the key file:
 * the test vector of RFC 8291 Appendix A holds `encryptPush`, and `decryptPush` is the browser's side (tests and the
 * local push stand-in use it).
 *
 * Why no package: the whole of it is an ECDH, two HKDFs, one AES-GCM and one ECDSA signature, all in node:crypto;
 * a package would bring its own HTTP client and key handling for the 120 lines below.
 */
import { trimTrailing } from '@vigil/shared/trim';
import {
  createCipheriv,
  createDecipheriv,
  createECDH,
  createPrivateKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  type ECDH,
} from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const b64u = (b: Uint8Array) => Buffer.from(b).toString('base64url');
export const fromB64u = (s: string) => Buffer.from(trimTrailing(s, '='), 'base64url');

/** A browser's subscription, as PushSubscription.toJSON() gives it. */
export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

/** The default record size: the whole message is one record, so a payload is at most 4096 - 16 - 1 - 86 bytes. */
const RS = 4096;
/** the most plaintext one record of RS carries (RS - the tag - the delimiter), and what push services take (4 KiB body) */
export const MAX_PAYLOAD = 3993;

/**
 * RFC 8291 §3.4: encrypt `plaintext` for the browser whose public key is `uaPublic` (65 bytes, uncompressed P-256) and
 * whose auth secret is `authSecret` (16 bytes). `as` and `salt` are fresh unless given (the test vector gives them).
 * The body: salt (16) · rs (4) · idlen (1) · the server's public key (65) · the record (plaintext · 0x02 · tag).
 */
export function encryptPush(
  plaintext: Uint8Array,
  uaPublic: Uint8Array,
  authSecret: Uint8Array,
  o: { as?: ECDH; salt?: Uint8Array } = {},
): Buffer {
  if (plaintext.length > MAX_PAYLOAD) throw new Error(`A push message is at most ${MAX_PAYLOAD} bytes (this one is ${plaintext.length})`);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('The browser’s key is not an uncompressed P-256 point');
  if (authSecret.length !== 16) throw new Error('The browser’s auth secret is not 16 bytes');
  const as =
    o.as ??
    (() => {
      const e = createECDH('prime256v1');
      e.generateKeys();
      return e;
    })();
  const salt = Buffer.from(o.salt ?? randomBytes(16));
  const asPublic = as.getPublicKey();
  const secret = as.computeSecret(Buffer.from(uaPublic));
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), Buffer.from(uaPublic), asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', secret, Buffer.from(authSecret), keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const cipher = createCipheriv('aes-128-gcm', cek, nonce);
  const record = Buffer.concat([
    cipher.update(Buffer.concat([Buffer.from(plaintext), Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  const head = Buffer.alloc(21);
  salt.copy(head, 0);
  head.writeUInt32BE(RS, 16);
  head[20] = asPublic.length;
  return Buffer.concat([head, asPublic, record]);
}

/** The browser's side of RFC 8291: the plaintext of a body `encryptPush` made, with the browser's ECDH and secret. */
export function decryptPush(body: Uint8Array, ua: ECDH, authSecret: Uint8Array): Buffer {
  const b = Buffer.from(body);
  const salt = b.subarray(0, 16);
  const idlen = b[20]!;
  const asPublic = b.subarray(21, 21 + idlen);
  const record = b.subarray(21 + idlen);
  const secret = ua.computeSecret(asPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0'), ua.getPublicKey(), asPublic]);
  const ikm = Buffer.from(hkdfSync('sha256', secret, Buffer.from(authSecret), keyInfo, 32));
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(record.subarray(record.length - 16));
  const padded = Buffer.concat([d.update(record.subarray(0, record.length - 16)), d.final()]);
  // the last record ends with 0x02, then zero padding: take everything before the delimiter
  let end = padded.length - 1;
  while (end >= 0 && padded[end] === 0) end--;
  if (padded[end] !== 2) throw new Error('Not a last record (no 0x02 delimiter)');
  return padded.subarray(0, end);
}

// ---------------------------------------------------------------- VAPID (RFC 8292)
export interface Vapid {
  /** the uncompressed public key, base64url (what the browser's subscribe() takes as applicationServerKey) */
  publicKey: string;
  /** the private key as a JWK (P-256) */
  jwk: { kty: 'EC'; crv: 'P-256'; x: string; y: string; d: string };
}

export function makeVapid(): Vapid {
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = privateKey.export({ format: 'jwk' }) as Vapid['jwk'];
  return {
    publicKey: b64u(Buffer.concat([Buffer.from([4]), fromB64u(jwk.x), fromB64u(jwk.y)])),
    jwk: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d },
  };
}

/** keys/vapid.json, made on first use (0600, written whole by `write`), read again on every later start */
export function loadVapid(dataDir: string, write: (file: string, contents: string) => void): Vapid {
  const file = join(dataDir, 'keys', 'vapid.json');
  if (existsSync(file)) {
    const v = JSON.parse(readFileSync(file, 'utf8')) as Vapid;
    if (!v?.publicKey || !v.jwk?.d)
      throw new Error(
        `${file} does not hold a VAPID key pair. Remove it: Core makes a new one (every browser then turns its notifications on again).`,
      );
    return v;
  }
  const v = makeVapid();
  write(file, `${JSON.stringify(v, null, 2)}\n`);
  return v;
}

/**
 * The Authorization header for one push service: a JWT for the endpoint's origin, signed ES256 (raw r‖s), valid for
 * 12 hours, with `sub` the contact the push service may write to about this sender.
 */
export function vapidHeader(endpoint: string, v: Vapid, contact: string, now = Date.now()): string {
  const aud = new URL(endpoint).origin;
  const enc = (o: object) => b64u(Buffer.from(JSON.stringify(o)));
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud, exp: Math.floor(now / 1000) + 12 * 3600, sub: contact })}`;
  const key = createPrivateKey({ key: v.jwk, format: 'jwk' });
  const sig = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${b64u(sig)}, k=${v.publicKey}`;
}
