/**
 * Secrets from files: VIGIL_X_FILE names a file whose trimmed contents are VIGIL_X; both set is an error naming the
 * variable; a file that cannot be read is an error naming the file; no error ever holds the value.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { envOrFile, prefixedWithFiles } from '../src/node/env.ts';

const dir = mkdtempSync(join(tmpdir(), 'vigil-env-test-'));
const file = (name: string, contents: string | Buffer) => {
  const p = join(dir, name);
  writeFileSync(p, contents);
  return p;
};

test('envOrFile: the plain value, or the file trimmed; both set and an unreadable file are errors naming them', () => {
  assert.equal(envOrFile('VIGIL_X', { VIGIL_X: 'plain' }), 'plain');
  assert.equal(envOrFile('VIGIL_X', {}), undefined);
  const p = file('x', '  s3cret-from-file \n\n');
  assert.equal(envOrFile('VIGIL_X', { VIGIL_X_FILE: p }), 's3cret-from-file');
  // an empty plain value beside a file is no conflict (compose writes empty variables)
  assert.equal(envOrFile('VIGIL_X', { VIGIL_X: '', VIGIL_X_FILE: p }), 's3cret-from-file');

  const both = (() => {
    try {
      envOrFile('VIGIL_X', { VIGIL_X: 'the-plain-secret', VIGIL_X_FILE: p });
    } catch (e) {
      return (e as Error).message;
    }
  })();
  assert.match(both ?? '', /VIGIL_X and VIGIL_X_FILE are both set/);
  assert.ok(!both!.includes('the-plain-secret') && !both!.includes('s3cret-from-file'), 'the error holds no value');

  const missing = join(dir, 'nope');
  assert.throws(
    () => envOrFile('VIGIL_X', { VIGIL_X_FILE: missing }),
    (e: Error) => e.message.includes('VIGIL_X_FILE') && e.message.includes(missing) && /ENOENT/.test(e.message),
  );
  // a folder, a device or a huge file is not a secret
  assert.throws(() => envOrFile('VIGIL_X', { VIGIL_X_FILE: dir }), /not a plain file/);
  assert.throws(() => envOrFile('VIGIL_X', { VIGIL_X_FILE: file('big', Buffer.alloc(1024 * 1024 + 1, 97)) }), /larger than 1 MiB/);
  if (process.platform !== 'win32') assert.throws(() => envOrFile('VIGIL_X', { VIGIL_X_FILE: '/dev/zero' }), /not a plain file/);
});

test('prefixedWithFiles: VIGIL_SECRET_NAME and VIGIL_SECRET_NAME_FILE by NAME; both set is an error', () => {
  const p = file('db', 'db-pass\n');
  const env = { VIGIL_SECRET_TOKEN: 'tok', VIGIL_SECRET_DB_FILE: p, VIGIL_SECRET_EMPTY: '', OTHER: 'x', VIGIL_SECRET_FILE: 'named-file' };
  assert.deepEqual(prefixedWithFiles('VIGIL_SECRET_', env), { TOKEN: 'tok', DB: 'db-pass', FILE: 'named-file' });
  assert.deepEqual(prefixedWithFiles('VIGIL_SECRET_', env, { keepEmpty: true }).EMPTY, '');
  assert.deepEqual(
    Object.keys(
      prefixedWithFiles('VIGIL_SECRET_', { VIGIL_SECRET_bad$name: 'x', VIGIL_SECRET_ok: 'y' }, { valid: /^[A-Za-z_][A-Za-z0-9_.-]*$/ }),
    ),
    ['ok'],
  );
  assert.throws(
    () => prefixedWithFiles('VIGIL_SECRET_', { VIGIL_SECRET_DB: 'plain', VIGIL_SECRET_DB_FILE: p }),
    /VIGIL_SECRET_DB and VIGIL_SECRET_DB_FILE are both set/,
  );
  assert.throws(() => prefixedWithFiles('VIGIL_SECRET_', { VIGIL_SECRET_DB_FILE: join(dir, 'gone') }), /VIGIL_SECRET_DB_FILE names .*gone/);
});

test.after(() => rmSync(dir, { recursive: true, force: true }));
