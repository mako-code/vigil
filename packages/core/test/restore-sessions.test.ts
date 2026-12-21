/**
 * A database restore against a real Core (restarted on its data folder): the sessions a backup holds sign nobody in
 * once it is restored.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rmSync } from 'node:fs';
import { RUN, startCore } from './helpers.ts';

const P = `sp2r-${RUN}-`;

/** Whether a session cookie still signs someone in at this Core. */
async function signedIn(url: string, cookie: string): Promise<number> {
  const r = await fetch(`${url}/api/v1/ListMySessions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie },
    body: '{}',
  });
  await r.text();
  return r.status;
}

test('a session ended after a backup was made does not come back with a restore of that backup', async () => {
  const c = await startCore({ keep: true, approveSignUps: true });
  let dataDir = c.dataDir;
  let c2: Awaited<ReturnType<typeof startCore>> | undefined;
  try {
    // ana signs in; this cookie is the one someone else got hold of
    const ana = await c.as(`${P}ana`, 'sp2r-ana-passphrase-1');
    assert.equal(await signedIn(c.url, ana.cookie), 200);
    const b = await c.run('BackupCoreDatabase', {});
    assert.ok(b.success, c.logsOf(b));
    const file = (await c.read<{ file: string }[]>('ListCoreBackups'))[0].file;
    // the theft is noticed: an admin signs her out everywhere
    await c.write('RevokeUserSessions', { user: `${P}ana` });
    assert.equal(await signedIn(c.url, ana.cookie), 401);
    // later the backup is restored (for any reason), and Core restarted
    const r = await c.run('RestoreCoreDatabase', { password: 'test-admin-pw', file });
    assert.ok(r.success, c.logsOf(r));
    const adminCookie = c.cookie;
    await c.stop();
    c2 = await startCore({ dataDir, keep: true });
    dataDir = c2.dataDir;
    // a 200 would mean the session the admin ended is alive again for whoever held its cookie
    assert.equal(await signedIn(c2.url, ana.cookie), 401, 'the ended session signs in again after the restore');
    // every session the backup held is over, the admin's own from before the restart too: everyone signs in again
    assert.equal(await signedIn(c2.url, adminCookie), 401);
    assert.equal(await signedIn(c2.url, c2.cookie), 200, 'a new sign-in works');
    // and the audit log says so, after the note of the restore
    const { events } = await c2.read<{ events: { action: string; details: { reason?: string; count?: number } }[] }>('ListAuditEvents', {
      actions: ['audit.chain.restored', 'session.revoked'],
      limit: 20,
    });
    assert.ok(events.some((e) => e.action === 'audit.chain.restored'));
    // a reason of its own, never "signed out by an admin" (the audit page words it: audit.reason.restored)
    const ended = events.filter((e) => e.action === 'session.revoked' && e.details.reason === 'restored');
    assert.ok(ended.length >= 2, `the sessions a restore ended are not said to be ended by the restore: ${JSON.stringify(events)}`);
    assert.ok(
      !events.some((e) => e.action === 'session.revoked' && e.details.reason === 'revoked_by_admin'),
      'a session the restore ended is recorded as signed out by an admin',
    );
    assert.match(c2.output(), /The restored database held \d+ open sessions?: ended/);
  } finally {
    await c2?.stop().catch(() => {});
    await c.stop().catch(() => {});
    rmSync(dataDir, { recursive: true, force: true });
  }
});
