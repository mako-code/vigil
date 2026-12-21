/**
 * In this process (no Docker): Core's own secrets (VIGIL_SECRET_*) are asked of whoever a resource runs as, like every
 * stored secret.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { rmSync } from 'node:fs';
import type { User } from '@vigil/shared';
import { testDataDir } from './helpers.ts';

const dir = testDataDir(0);
let core: (typeof import('../src/core.ts'))['core'];
let secrets: typeof import('../src/secrets.ts');
let newId: () => string;

const ADMIN = { id: 'System', username: 'System', admin: true, super_admin: true, enabled: true } as unknown as User;
const person = (id: string): User => ({ id, username: id, admin: false, super_admin: false, enabled: true, all: {} }) as unknown as User;
const grant = (user_id: string, pattern: string, level: string) =>
  core.db.run(
    'INSERT INTO permissions (id, user_type, user_id, resource_type, resource_id, level, specific) VALUES (?, ?, ?, ?, ?, ?, ?)',
    newId(),
    'User',
    user_id,
    'Secrets',
    pattern,
    level,
    '[]',
  );

before(async () => {
  const c = await import('../src/core.ts');
  c.initCore({ data_dir: dir, public_url: 'http://127.0.0.1:1' });
  core = c.core;
  secrets = await import('../src/secrets.ts');
  newId = (await import('../src/db.ts')).newId;
});
after(() => rmSync(dir, { recursive: true, force: true }));

test("one of Core's own secrets is filled in only for a runner who may use it (base:/NAME), as a stored secret is", () => {
  const VALUE = 'sp2-core-own-9f31c7';
  core.config.secrets.SP2_CORE = VALUE;
  const ana = person('u-sp2-ana');
  const fill = (runner: User | null | undefined, text = 'token=${{ secrets.SP2_CORE }}') => {
    const ip = new secrets.Interpolator(false, [], { runner });
    return { out: ip.text(text), ip };
  };

  // Use only by grant (no grant for her): the value stays out of what she saves and runs, and is never opened for it
  let r = fill(ana);
  assert.equal(r.out, 'token=${{ secrets.SP2_CORE }}', "Core's own secret was filled in for someone with no Use on it");
  assert.deepEqual([...r.ip.refused], ['/SP2_CORE']);
  assert.equal(r.ip.missing.size, 0, 'a refused secret is not said to be undefined');
  assert.match(r.ip.blocked() ?? '', /u-sp2-ana may not use \/SP2_CORE/);
  assert.ok(!r.ip.redactList().includes(VALUE), 'a refused value was opened');

  // at save, as for a stored secret: refused, and the value is not in the refusal
  assert.throws(
    () => secrets.checkSecretUse({ environment: 'TOKEN=${{ secrets.SP2_CORE }}' }, ana),
    (e: Error & { status?: number }) => e.status === 403 && !JSON.stringify(e).includes(VALUE) && !e.message.includes(VALUE),
  );

  // in a command it is no variable of that command either
  const ip = new secrets.Interpolator(false, [], { runner: ana });
  const cmd = ip.forCommand('echo ${{ secrets.SP2_CORE }}');
  assert.ok(!JSON.stringify(cmd).includes(VALUE), 'the value went into a command for someone with no Use on it');
  assert.deepEqual([...ip.refused], ['/SP2_CORE']);

  // nobody (whoever saved the resource is gone) gets nothing
  assert.equal(fill(null).out, 'token=${{ secrets.SP2_CORE }}');

  // View is not Use; Use on base:/NAME is
  grant('u-sp2-ana', 'base:/SP2_CORE', 'View');
  assert.equal(fill(ana).out, 'token=${{ secrets.SP2_CORE }}');
  core.db.run("DELETE FROM permissions WHERE user_id = 'u-sp2-ana'");
  grant('u-sp2-ana', 'base:/SP2_CORE', 'Operate');
  r = fill(ana);
  assert.equal(r.out, `token=${VALUE}`);
  assert.ok(r.ip.redactList().includes(VALUE), 'a value that was filled in is hidden in output');
  secrets.checkSecretUse({ environment: 'TOKEN=${{ secrets.SP2_CORE }}' }, ana);

  // an admin's resource (it runs as the platform) and Core's own work are as before
  assert.equal(fill(ADMIN).out, `token=${VALUE}`);
  assert.equal(fill(undefined).out, `token=${VALUE}`);
});
