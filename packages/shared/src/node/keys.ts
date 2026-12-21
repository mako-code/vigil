/**
 * Ed25519 identities for Core and agents. Each side keeps a key pair on disk (mode 0600) and proves itself by
 * signing the other's nonce. Public keys travel as base64 DER SPKI: short, one line, easy to paste.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify, type KeyObject } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Identity {
  privateKey: KeyObject;
  publicKey: KeyObject;
  /** base64 DER SPKI */
  pub: string;
}

export function generateIdentity(): Identity {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return { privateKey, publicKey, pub: exportPub(publicKey) };
}

export function exportPub(k: KeyObject): string {
  return k.export({ type: 'spki', format: 'der' }).toString('base64');
}

export function importPub(pub: string): KeyObject {
  return createPublicKey({ key: Buffer.from(pub, 'base64'), format: 'der', type: 'spki' });
}

export function identityFromPem(pem: string): Identity {
  const privateKey = createPrivateKey(pem);
  const publicKey = createPublicKey(privateKey);
  return { privateKey, publicKey, pub: exportPub(publicKey) };
}

export function identityToPem(id: Identity): string {
  return id.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
}

/** Load the key pair kept in dir, making one the first time. */
export function loadOrCreateIdentity(dir: string, file = 'identity.pem'): Identity {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, file);
  if (existsSync(path)) return identityFromPem(readFileSync(path, 'utf8'));
  const id = generateIdentity();
  saveIdentity(dir, id, file);
  return id;
}

export function saveIdentity(dir: string, id: Identity, file = 'identity.pem') {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, file);
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, identityToPem(id), { mode: 0o600 });
  try {
    chmodSync(tmp, 0o600);
  } catch {}
  renameSync(tmp, path);
}

export const nonce = () => randomBytes(32).toString('base64');

/**
 * A key rotation's proof: the agent signs, with the key it just made, Core's challenge under a fixed prefix
 * (so the signature is never one a handshake would accept). Core pins the answered key only when this verifies: an
 * agent can rotate only to a key it holds.
 */
const rotationMessage = (challenge: string) => Buffer.from(`vigil-key-rotation\n${challenge}`, 'utf8');
export function signRotation(id: Identity, challenge: string): string {
  return sign(null, rotationMessage(challenge), id.privateKey).toString('base64');
}
export function verifyRotation(pub: string, challenge: string, sig: string): boolean {
  try {
    return verify(null, rotationMessage(challenge), importPub(pub), Buffer.from(sig, 'base64'));
  } catch {
    return false;
  }
}

/**
 * The fingerprint people compare by eye: the first 16 bytes of SHA-256 over the raw public key (the 32 bytes
 * of the Ed25519 key, not its DER wrapping), as eight groups of four hex digits. Two keys that show alike here are the
 * same key, short of 2^64 work for any two and 2^128 for one that matches a given key; the hash before this (FNV, 64
 * bits shown) made no such claim, and two keys that showed alike cost 2^32 tries. Pinning always used the whole key:
 * this is only what is shown.
 */
export function fingerprint(pub: string): string {
  let raw: Buffer;
  try {
    raw = Buffer.from(importPub(pub).export({ format: 'jwk' }).x ?? '', 'base64url');
  } catch {
    // not a key: still a stable mark of what was given, never a throw from a log line
    raw = Buffer.from(String(pub ?? '').trim(), 'base64');
  }
  return createHash('sha256').update(raw).digest('hex').slice(0, 32).match(/.{4}/g)!.join(':');
}
