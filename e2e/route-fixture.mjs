import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fakeMsb } from '../packages/core/test/fake-msb.ts';
import { startCore } from '../packages/core/test/helpers.ts';
import { clean, seed } from './route-sweep-seed.mjs';

/** A temporary store and agent backed by the test Docker, with a stand-in for the optional sandbox runtime. */
export async function withRouteFixture(run) {
  const tmp = mkdtempSync(join(tmpdir(), 'vigil-routes-'));
  const prefix = 'rs-' + randomBytes(4).toString('hex') + '-';
  const admin = ['admin', 'vigil-admin-pw'];
  let core;
  try {
    core = await startCore({
      admin,
      env: {
        VIGIL_WEB_DIR: resolve(import.meta.dirname, '../packages/web/dist'),
        VIGIL_MSB_BIN: fakeMsb(join(tmp, 'msb')).bin,
        VIGIL_MSB_HYPERVISOR: 'assume',
        VIGIL_PULL_POLICY: 'missing',
      },
    });
    const target = [core.url, ...admin, prefix];
    try {
      await seed(...target);
      return await run(...target);
    } finally {
      await clean(...target);
    }
  } finally {
    try {
      await core?.stop();
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }
}
