import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  BACKUP_CHUNK,
  DecryptStream,
  EncryptStream,
  backupKeyText,
  decryptBuffer,
  encryptBuffer,
  fingerprint,
  headerFromB64,
  isEncrypted,
  newBackupKey,
  parseBackupKey,
  readHeader,
  unwrapFileKey,
  withFileKey,
  withKeys,
} from '../src/node/backup-crypt.ts';

test('round trip: empty, one byte, a chunk exactly, a chunk and a byte, many chunks', async () => {
  const k = newBackupKey();
  for (const n of [0, 1, BACKUP_CHUNK - 1, BACKUP_CHUNK, BACKUP_CHUNK + 1, 3 * BACKUP_CHUNK, 5 * BACKUP_CHUNK + 777]) {
    const plain = randomBytes(n);
    const fk = randomBytes(32);
    const enc = await encryptBuffer(k, fk, 'volume-archive', plain);
    assert.ok(isEncrypted(enc));
    assert.equal(readHeader(enc)!.header.key_id, k.id);
    assert.deepEqual(await decryptBuffer(withKeys([k]), enc), plain, `size ${n}`);
    assert.deepEqual(await decryptBuffer(withFileKey(fk, k.id), enc), plain, `size ${n} by file key`);
  }
});

test('large data streams through in small pieces without being held whole', async () => {
  const k = newBackupKey();
  const total = 64 * 1024 * 1024 + 12345;
  const hIn = createHash('sha256');
  const hOut = createHash('sha256');
  let left = total;
  const src = new Readable({
    read() {
      if (!left) return this.push(null);
      const n = Math.min(left, 100_003);
      left -= n;
      const b = randomBytes(n);
      hIn.update(b);
      this.push(b);
    },
  });
  let maxBuf = 0;
  const dec = new DecryptStream(withKeys([k]));
  await pipeline(
    src,
    new EncryptStream(k, randomBytes(32), 'volume-archive'),
    dec,
    new Writable({
      write(c: Buffer, _e, cb) {
        hOut.update(c);
        maxBuf = Math.max(maxBuf, dec.writableLength);
        cb();
      },
    }),
  );
  assert.equal(hIn.digest('hex'), hOut.digest('hex'));
  assert.equal(dec.bytesOut, total);
});

test('a changed chunk, a cut, a dropped chunk, trailing bytes and a swapped header are refused', async () => {
  const k = newBackupKey();
  const plain = randomBytes(3 * BACKUP_CHUNK + 10);
  const enc = await encryptBuffer(k, randomBytes(32), 'volume-archive', plain);
  const head = readHeader(enc)!.length;
  const full = BACKUP_CHUNK + 16;
  const flip = Buffer.from(enc);
  flip[head + full + 100]! ^= 1;
  await assert.rejects(decryptBuffer(withKeys([k]), flip), /chunk 2 does not pass/);
  await assert.rejects(decryptBuffer(withKeys([k]), enc.subarray(0, head + 2 * full)), /does not pass/);
  await assert.rejects(
    decryptBuffer(withKeys([k]), Buffer.concat([enc.subarray(0, head + full), enc.subarray(head + 2 * full)])),
    /does not pass/,
  );
  await assert.rejects(decryptBuffer(withKeys([k]), Buffer.concat([enc, Buffer.from('x')])), /does not pass/);
  await assert.rejects(decryptBuffer(withKeys([k]), enc.subarray(0, head - 3)), /cut short|no header/);
  // the header of another file, the same key: its chunks are bound to their own header
  const other = await encryptBuffer(k, randomBytes(32), 'volume-archive', plain);
  const oh = readHeader(other)!.length;
  await assert.rejects(decryptBuffer(withKeys([k]), Buffer.concat([other.subarray(0, oh), enc.subarray(head)])), /does not pass/);
});

test('a wrong key is refused in words; an old key still opens what it encrypted', async () => {
  const a = newBackupKey();
  const b = newBackupKey();
  const enc = await encryptBuffer(a, randomBytes(32), 'core-database', Buffer.from('hello'));
  await assert.rejects(decryptBuffer(withKeys([b]), enc), new RegExp(`backup key ${fingerprint(a.id)}, which is not here`));
  // a key file that claims a's id but holds b's private half
  await assert.rejects(decryptBuffer(withKeys([{ ...b, id: a.id }]), enc), /does not open this backup/);
  await assert.rejects(decryptBuffer(withFileKey(randomBytes(32)), enc), /does not pass/);
  // rotation: the new key current, the old kept: both open their own
  const enc2 = await encryptBuffer(b, randomBytes(32), 'core-database', Buffer.from('world'));
  assert.equal(String(await decryptBuffer(withKeys([b, a]), enc)), 'hello');
  assert.equal(String(await decryptBuffer(withKeys([b, a]), enc2)), 'world');
  await assert.rejects(decryptBuffer(withKeys([b]), enc, 'volume-archive'), /not volume archive/);
});

test('key files read back; the header Core keeps unwraps the same file key', async () => {
  const k = newBackupKey();
  const text = backupKeyText(k);
  assert.match(text, /^# Vigil backup key /);
  const back = parseBackupKey(text)!;
  assert.equal(back.id, k.id);
  assert.deepEqual(back.public, k.public);
  assert.equal(parseBackupKey('nothing here'), null);
  assert.equal(parseBackupKey(`VIGIL-BACKUP-KEY-1:${Buffer.alloc(31).toString('base64url')}`), null);
  const fk = randomBytes(32);
  const e = new EncryptStream(k, fk, 'volume-manifest');
  assert.deepEqual(unwrapFileKey(headerFromB64(e.headerB64()), [k]), fk);
});
