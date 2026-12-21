import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv } from 'node:crypto';
import { encryptShare, MAX_SHARE_BYTES } from '@vigil/shared/share-link';

test('a one-view link carries a fresh key and opens the exact text with its own fragment', async () => {
  for (const value of ['  Grüße 🔐\nnext line\n', 'x'.repeat(MAX_SHARE_BYTES)]) {
    const first = await encryptShare(value);
    const second = await encryptShare(value);
    assert.notEqual(first.fragment, second.fragment);
    assert.notEqual(first.ciphertext, second.ciphertext);
    assert.match(first.fragment, /^[a-zA-Z0-9_-]{43}$/);
    const data = Buffer.from(first.ciphertext, 'base64url');
    const open = (fragment: string) => {
      const decipher = createDecipheriv('aes-256-gcm', Buffer.from(fragment, 'base64url'), data.subarray(0, 12));
      decipher.setAuthTag(data.subarray(-16));
      return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString('utf8');
    };
    assert.equal(open(first.fragment), value);
    assert.throws(() => open(second.fragment));
    data[12] ^= 1;
    assert.throws(() => open(first.fragment));
  }
});
