/**
 * libsodium's sealed box (`crypto_box_seal`), the form GitHub asks for an Actions secret in and the form a CI job
 * hands Vigil a value in:
 *
 *   box = epk ‖ crypto_box(m, nonce = BLAKE2b-24(epk ‖ pk), pk, esk)
 *
 * with an X25519 key pair (epk, esk) made for this one box and thrown away. `crypto_box` is XSalsa20-Poly1305 under
 * HSalsa20(X25519(esk, pk), 0¹⁶). Only the holder of pk's private half opens it; whoever sealed it cannot.
 *
 * X25519 is Node's. BLAKE2b with a 24-byte output (its length is in the parameter block, so a longer digest cut short
 * is another hash) and XSalsa20-Poly1305 are `@noble/hashes` and `@noble/ciphers`: Node has neither. Checked against
 * vectors libsodium made (test/sealed-box.test.ts).
 */
import { createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { blake2b } from '@noble/hashes/blake2.js';
import { hsalsa, xsalsa20poly1305 } from '@noble/ciphers/salsa.js';

const SEALED_BOX_KEY_BYTES = 32;
/** what a box is longer than its plaintext by: the one-time public key and the authentication tag */
export const SEALED_BOX_OVERHEAD = 32 + 16;

const bytes32 = (b: Uint8Array, what: string) => {
  if (!(b instanceof Uint8Array) || b.length !== SEALED_BOX_KEY_BYTES) throw new Error(`${what} is 32 bytes`);
  return b;
};
// X25519 keys travel raw (32 bytes); Node takes them as DER, whose prefixes are fixed for this curve
const SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const PKCS8 = Buffer.from('302e020100300506032b656e04220420', 'hex');
const publicKeyOf = (pk: Uint8Array): KeyObject =>
  createPublicKey({ key: Buffer.concat([SPKI, bytes32(pk, 'A public key')]), format: 'der', type: 'spki' });
const privateKeyOf = (sk: Uint8Array): KeyObject =>
  createPrivateKey({ key: Buffer.concat([PKCS8, bytes32(sk, 'A private key')]), format: 'der', type: 'pkcs8' });
const rawPublic = (k: KeyObject) => new Uint8Array(k.export({ format: 'der', type: 'spki' }).subarray(SPKI.length));
const rawPrivate = (k: KeyObject) => new Uint8Array(k.export({ format: 'der', type: 'pkcs8' }).subarray(PKCS8.length));

/** "expand 32-byte k", as four little-endian words */
const SIGMA = new Uint32Array([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]);
const words = (b: Uint8Array) => {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  return Uint32Array.from({ length: b.length / 4 }, (_x, i) => v.getUint32(i * 4, true));
};
const unwords = (w: Uint32Array) => {
  const out = new Uint8Array(w.length * 4);
  const v = new DataView(out.buffer);
  w.forEach((x, i) => v.setUint32(i * 4, x, true));
  return out;
};

/** crypto_box_beforenm: the key two parties share, HSalsa20 over their X25519 secret with a zero nonce. */
function boxKey(mine: KeyObject, theirs: KeyObject): Uint8Array {
  // an all-zero secret is what a low-order public key gives: nothing is sealed to it (libsodium refuses it, and so
  // does OpenSSL, by failing the derivation)
  let shared: Uint8Array;
  try {
    shared = new Uint8Array(diffieHellman({ privateKey: mine, publicKey: theirs }));
  } catch {
    throw new Error('The public key is not a valid X25519 key');
  }
  if (shared.every((x) => x === 0)) throw new Error('The public key is not a valid X25519 key');
  const out = new Uint32Array(8);
  hsalsa(SIGMA, words(shared), new Uint32Array(4), out);
  shared.fill(0);
  return unwords(out);
}
const nonceOf = (epk: Uint8Array, pk: Uint8Array) => {
  const both = new Uint8Array(64);
  both.set(epk, 0);
  both.set(pk, 32);
  return blake2b(both, { dkLen: 24 });
};

/** A new X25519 key pair, raw (32 bytes each). */
export function sealedBoxKeyPair(): { publicKey: Uint8Array; privateKey: Uint8Array } {
  const { privateKey } = generateKeyPairSync('x25519');
  return { publicKey: rawPublic(createPublicKey(privateKey)), privateKey: rawPrivate(privateKey) };
}
/** The public half of a raw X25519 private key. */
export function sealedBoxPublicKey(privateKey: Uint8Array): Uint8Array {
  return rawPublic(createPublicKey(privateKeyOf(privateKey)));
}

/**
 * Seal `plain` to a public key. `ephemeral` is the one-time private key: left out (always, outside a known-answer
 * test), a new one is made.
 */
export function sealedBox(plain: Uint8Array, recipientPk: Uint8Array, ephemeral?: Uint8Array): Uint8Array {
  bytes32(recipientPk, 'A public key');
  const esk = ephemeral ? bytes32(ephemeral, 'A private key') : sealedBoxKeyPair().privateKey;
  const epk = sealedBoxPublicKey(esk);
  const key = boxKey(privateKeyOf(esk), publicKeyOf(recipientPk));
  const sealed = xsalsa20poly1305(key, nonceOf(epk, recipientPk)).encrypt(plain);
  key.fill(0);
  const out = new Uint8Array(32 + sealed.length);
  out.set(epk, 0);
  out.set(sealed, 32);
  return out;
}

/** Open a sealed box with the key pair it was sealed to. Throws when it is not one, or not for this key. */
export function openSealedBox(box: Uint8Array, publicKey: Uint8Array, privateKey: Uint8Array): Uint8Array {
  bytes32(publicKey, 'A public key');
  if (!(box instanceof Uint8Array) || box.length < SEALED_BOX_OVERHEAD) throw new Error('Not a sealed box: it is too short');
  const epk = box.subarray(0, 32);
  const key = boxKey(privateKeyOf(privateKey), publicKeyOf(epk));
  try {
    return xsalsa20poly1305(key, nonceOf(epk, publicKey)).decrypt(box.subarray(32));
  } catch {
    throw new Error('The sealed box does not open with this key');
  } finally {
    key.fill(0);
  }
}

/** A text sealed to a base64 public key, as base64: what GitHub's `encrypted_value` and Vigil's `sealed` take. */
export function sealText(text: string, publicKeyB64: string): string {
  const pk = Buffer.from(publicKeyB64, 'base64');
  if (pk.length !== SEALED_BOX_KEY_BYTES) throw new Error('The public key is not 32 bytes of base64');
  return Buffer.from(sealedBox(new TextEncoder().encode(text), new Uint8Array(pk))).toString('base64');
}
