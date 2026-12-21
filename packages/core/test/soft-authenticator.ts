/**
 * A software authenticator for the tests (WebAuthn, ES256 over node:crypto, CBOR attestation of format "none" and
 * assertions): what a browser hands Core after `navigator.credentials.create` and `.get`, made here so no hardware
 * and no browser is needed. identity.test.ts made it; the tests of a recent sign-in and of security keys use it too.
 */
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { b64u } from './fake-oidc.ts';

function cbor(v: unknown): Buffer {
  const head = (major: number, n: number) => {
    if (n < 24) return Buffer.from([(major << 5) | n]);
    if (n < 256) return Buffer.from([(major << 5) | 24, n]);
    if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
    const b = Buffer.alloc(5);
    b[0] = (major << 5) | 26;
    b.writeUInt32BE(n, 1);
    return b;
  };
  if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
  if (typeof v === 'string') {
    const b = Buffer.from(v);
    return Buffer.concat([head(3, b.length), b]);
  }
  if (v instanceof Uint8Array) return Buffer.concat([head(2, v.length), Buffer.from(v)]);
  if (v instanceof Map) return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
  if (v && typeof v === 'object') return cbor(new Map(Object.entries(v)));
  throw new Error(`cbor: ${typeof v}`);
}

/**
 * What kind of authenticator it plays (the flags it sets, WebAuthn §6.1):
 *   platform   a device's own key with its lock: the person is verified, the credential stays on the device
 *   u2f        a hardware key with no PIN and no fingerprint reader: a touch only (user present, never verified), over
 *              USB, the credential bound to the key
 *   synced     a passkey a password manager or a platform account copies between devices (backup eligible and backed
 *              up): the person is verified, the credential is multi-device
 */
export type SoftKind = 'platform' | 'u2f' | 'synced';
const UP = 0x01;
const UV = 0x04;
const BE = 0x08;
const BS = 0x10;
const AT = 0x40;

export class SoftAuthenticator {
  credId = randomBytes(32);
  keys = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  count = 0;
  userHandle = '';
  rpId: string;
  origin: string;
  kind: SoftKind;
  constructor(rpId: string, origin: string, kind: SoftKind = 'platform') {
    this.rpId = rpId;
    this.origin = origin;
    this.kind = kind;
  }
  /** the flags every answer of this authenticator carries (beside AT at registration) */
  private flags(noUv = false) {
    return UP | (this.kind === 'u2f' || noUv ? 0 : UV) | (this.kind === 'synced' ? BE | BS : 0);
  }
  private rpHash() {
    return createHash('sha256').update(this.rpId).digest();
  }
  private counter() {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(++this.count);
    return b;
  }
  create(options: any) {
    assert.equal(options.rp.id, this.rpId);
    this.userHandle = options.user.id;
    const jwk = this.keys.publicKey.export({ format: 'jwk' }) as { x: string; y: string };
    const cose = cbor(
      new Map<number, unknown>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x, 'base64url')],
        [-3, Buffer.from(jwk.y, 'base64url')],
      ]),
    );
    const idLen = Buffer.alloc(2);
    idLen.writeUInt16BE(this.credId.length);
    const authData = Buffer.concat([
      this.rpHash(),
      Buffer.from([this.flags() | AT]),
      this.counter(),
      Buffer.alloc(16),
      idLen,
      this.credId,
      cose,
    ]);
    const clientData = Buffer.from(
      JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin: this.origin, crossOrigin: false }),
    );
    const attestationObject = cbor(
      new Map<string, unknown>([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', authData],
      ]),
    );
    return {
      id: b64u(this.credId),
      rawId: b64u(this.credId),
      type: 'public-key',
      response: {
        clientDataJSON: b64u(clientData),
        attestationObject: b64u(attestationObject),
        transports: this.kind === 'u2f' ? ['usb'] : this.kind === 'synced' ? ['internal', 'hybrid'] : ['internal'],
      },
      clientExtensionResults: {},
      authenticatorAttachment: this.kind === 'u2f' ? 'cross-platform' : 'platform',
    };
  }
  get(options: any, o: { withHandle?: boolean; noUv?: boolean } = {}) {
    if (options.allowCredentials?.length)
      assert.ok(
        options.allowCredentials.some((c: any) => c.id === b64u(this.credId)),
        'the server did not ask for this credential',
      );
    // flags: user present, and user verified unless asked to leave it out (a key with no PIN never verifies)
    const authData = Buffer.concat([this.rpHash(), Buffer.from([this.flags(o.noUv)]), this.counter()]);
    const clientData = Buffer.from(
      JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin: this.origin, crossOrigin: false }),
    );
    const signature = sign('sha256', Buffer.concat([authData, createHash('sha256').update(clientData).digest()]), this.keys.privateKey);
    return {
      id: b64u(this.credId),
      rawId: b64u(this.credId),
      type: 'public-key',
      response: {
        clientDataJSON: b64u(clientData),
        authenticatorData: b64u(authData),
        signature: b64u(signature),
        ...(o.withHandle ? { userHandle: this.userHandle } : {}),
      },
      clientExtensionResults: {},
    };
  }
}
