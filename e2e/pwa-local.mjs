import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { startCore } from '../packages/core/test/helpers.ts';

// pwa-check simulates two releases by replacing boot.js and sw.js in the served build.
const web = mkdtempSync(join(tmpdir(), 'vigil-pwa-'));
try {
  cpSync(resolve(import.meta.dirname, '../packages/web/dist'), web, { recursive: true });
  const core = await startCore({ admin: ['admin', 'pwa-admin-pw'], env: { VIGIL_LOCAL_AGENT: 'false', VIGIL_WEB_DIR: web } });
  try {
    const child = spawn(process.execPath, [join(import.meta.dirname, 'pwa-check.mjs'), core.url, web], { stdio: 'inherit' });
    const [code] = await once(child, 'exit');
    process.exitCode = code ?? 1;
  } finally {
    await core.stop();
  }
} finally {
  rmSync(web, { recursive: true, force: true });
}
