// These keys come from test seeds. The reference library runs only in the fixture generator.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { openSealedBox, sealedBox, sealedBoxKeyPair, sealedBoxPublicKey, sealText, SEALED_BOX_OVERHEAD } from '../src/node/sealed-box.ts';

interface Vector {
  plain: string;
  recipient_public: string;
  recipient_private: string;
  ephemeral_public: string;
  ephemeral_private: string;
  nonce: string;
  box: string;
  sealed_by_libsodium: string;
}
const { vectors } = JSON.parse(readFileSync(new URL('./fixtures/sealed-box.libsodium.json', import.meta.url), 'utf8')) as {
  vectors: Vector[];
};
const hex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'));
const toHex = (b: Uint8Array) => Buffer.from(b).toString('hex');

test('sealed box: the saved vectors agree with an independent libsodium run', () => {
  const script = fileURLToPath(new URL('./fixtures/sealed-box.gen.mjs', import.meta.url));
  const fresh = JSON.parse(execFileSync(process.execPath, [script], { encoding: 'utf8' })) as { vectors: Vector[] };
  // crypto_box_seal chooses a new ephemeral key. All the seeded fields must still match.
  const seeded = ({ sealed_by_libsodium: _, ...fields }: Vector) => fields;
  assert.deepEqual(fresh.vectors.map(seeded), vectors.map(seeded));
  for (const v of fresh.vectors) {
    assert.equal(toHex(openSealedBox(hex(v.sealed_by_libsodium), hex(v.recipient_public), hex(v.recipient_private))), v.plain);
  }
});

test("sealed box: sealing with a known one-time key gives libsodium's bytes", () => {
  assert.ok(vectors.length >= 8);
  for (const v of vectors) {
    assert.equal(toHex(sealedBoxPublicKey(hex(v.ephemeral_private))), v.ephemeral_public, 'the public half of a private key');
    assert.equal(toHex(sealedBox(hex(v.plain), hex(v.recipient_public), hex(v.ephemeral_private))), v.box);
  }
});

test('sealed box: opens what libsodium sealed by itself', () => {
  for (const v of vectors) {
    assert.equal(toHex(openSealedBox(hex(v.sealed_by_libsodium), hex(v.recipient_public), hex(v.recipient_private))), v.plain);
    assert.equal(toHex(openSealedBox(hex(v.box), hex(v.recipient_public), hex(v.recipient_private))), v.plain);
  }
});

test('sealed box: a changed byte, another key or a short box does not open', () => {
  const v = vectors[3]!;
  const box = hex(v.box);
  for (const at of [0, 31, 32, 47, 48, box.length - 1]) {
    const bad = box.slice();
    bad[at] ^= 1;
    assert.throws(() => openSealedBox(bad, hex(v.recipient_public), hex(v.recipient_private)), /does not open|not a valid/);
  }
  const other = vectors[4]!;
  assert.throws(() => openSealedBox(box, hex(other.recipient_public), hex(other.recipient_private)), /does not open/);
  assert.throws(
    () => openSealedBox(box.subarray(0, SEALED_BOX_OVERHEAD - 1), hex(v.recipient_public), hex(v.recipient_private)),
    /too short/,
  );
  assert.throws(() => sealedBox(hex(v.plain), new Uint8Array(31)), /32 bytes/);
  // a low-order point as the recipient's key: the shared secret would be zero for everyone
  assert.throws(() => sealedBox(hex(v.plain), new Uint8Array(32)), /not a valid X25519 key/);
});

test('sealed box: every box has its own one-time key, and whoever sealed it cannot open it', () => {
  const me = sealedBoxKeyPair();
  const a = sealedBox(new TextEncoder().encode('same'), me.publicKey);
  const b = sealedBox(new TextEncoder().encode('same'), me.publicKey);
  assert.notEqual(toHex(a), toHex(b));
  assert.equal(a.length, 4 + SEALED_BOX_OVERHEAD);
  assert.equal(new TextDecoder().decode(openSealedBox(a, me.publicKey, me.privateKey)), 'same');
  const other = sealedBoxKeyPair();
  assert.throws(() => openSealedBox(a, other.publicKey, other.privateKey));
});

test('sealed box: a text sealed to a base64 key, and a key that is not 32 bytes', () => {
  const me = sealedBoxKeyPair();
  const sealed = sealText('MIGRATION_TOKEN=abc', Buffer.from(me.publicKey).toString('base64'));
  assert.equal(
    new TextDecoder().decode(openSealedBox(new Uint8Array(Buffer.from(sealed, 'base64')), me.publicKey, me.privateKey)),
    'MIGRATION_TOKEN=abc',
  );
  assert.throws(() => sealText('x', 'AAAA'), /32 bytes/);
});
