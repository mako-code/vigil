/** The image form's two fields as one reference (pages/app-new-image/image-ref). */
import assert from 'node:assert/strict';
import test from 'node:test';
import { joinRef, splitRef } from '../src/pages/app-new-image/image-ref.ts';

const DIGEST = `sha256:${'20'.repeat(32)}`;

test('an image named by digest runs as it is written, whatever the tag field holds', () => {
  for (const image of [`traefik/whoami@${DIGEST}`, `localhost:5000/app:1.2@${DIGEST}`]) {
    assert.equal(joinRef(image, 'latest'), image);
    assert.deepEqual(splitRef(image), [image, '']);
  }
});

test('any other image takes its tag', () => {
  assert.equal(joinRef(' nginx ', ' 1.29 '), 'nginx:1.29');
  assert.equal(joinRef('nginx', ''), 'nginx');
  assert.deepEqual(splitRef('localhost:5000/app:2'), ['localhost:5000/app', '2']);
});
