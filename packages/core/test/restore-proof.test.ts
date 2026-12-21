/**
 * Restoring Core's database is one admin's act that undoes what was protected since, so it
 * asks that admin to prove who they are as they ask for it, leaves a record that survives the restore, and tells the
 * others. A real Core, restarted on its data folder; a notification channel that posts to a listener here.
 *
 *   - no proof, or a wrong one: refused before any run starts, nothing staged, said in the audit log as denied;
 *   - the password (also with an API key, as the CLI sends it) stages the restore; the proof is nowhere in the run;
 *   - a workflow's step and an AI client (MCP) cannot restore: they have no way to prove anything;
 *   - after the restart: `audit.chain.restored` names who restored and when the backup was made, a Critical
 *     `CoreDatabaseRestored` alert is on record and went to the channel the restored database holds.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createServer } from 'node:http';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ElicitRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { RUN, startCore } from './helpers.ts';

const P = `rsp-${RUN}-`;
const ADMIN_PW = 'test-admin-pw';

test('a restore asks its admin for proof, is on record after it, and raises a Critical alert', async () => {
  // what the notification channel is told
  const told: { title: string; type: string; level: string; message: string }[] = [];
  const listener = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      try {
        told.push(JSON.parse(body));
      } catch {}
      res.writeHead(200).end('ok');
    });
  });
  await new Promise<void>((r) => listener.listen(0, '127.0.0.1', () => r()));
  const hook = `http://127.0.0.1:${(listener.address() as { port: number }).port}/alerts`;

  const c = await startCore({ keep: true, approveSignUps: true });
  const dataDir = c.dataDir;
  let c2: Awaited<ReturnType<typeof startCore>> | undefined;
  const pending = () => existsSync(join(dataDir, 'restore-pending.db'));
  const raw = async (cookieOrKey: Record<string, string>, params: object) => {
    const r = await fetch(`${c.url}/api/v1/RestoreCoreDatabase`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...cookieOrKey },
      body: JSON.stringify(params),
    });
    return { status: r.status, data: (await r.json()) as any };
  };
  const mine = { cookie: c.cookie };
  try {
    // the channel is in the database before the backup: it is there again after the restore
    await c.write('CreateNotificationChannel', {
      name: `${P}ops`,
      // (it filters for another type: a restore is told to every channel whatever it filters by)
      config: { endpoint: { type: 'Custom', params: { url: hook } }, alert_types: ['ServerUnreachable'] },
    });
    const b = await c.run('BackupCoreDatabase', {});
    assert.ok(b.success, c.logsOf(b));
    const backup = (await c.read<{ file: string; ts: number }[]>('ListCoreBackups'))[0];
    const madeAt = Math.round(statSync(join(dataDir, 'backups', backup.file)).mtimeMs);
    const runs = async () => (await c.read<any[]>('ListActivity', { operation: 'RestoreCoreDatabase' })).length;

    // ---- no proof, a wrong one: refused before anything runs
    const bare = await raw(mine, { file: backup.file });
    assert.deepEqual([bare.status, bare.data.code], [403, 'err.authExtra.proofWanted']);
    assert.match(bare.data.error, /confirm it is you: send your password as password, or a code/);
    const wrong = await raw(mine, { file: backup.file, password: 'not-the-admins-password' });
    assert.deepEqual([wrong.status, wrong.data.code], [403, 'err.authExtra.thatPasswordIsNotRight']);
    const badCode = await raw(mine, { file: backup.file, code: '000000' });
    assert.equal(badCode.status, 403);
    assert.equal(pending(), false, 'a refused restore staged something');
    assert.equal(await runs(), 0, 'a refused restore is a run in Activity');

    // someone who is no admin is refused as before, and their password is not looked at (no wrong try is counted)
    const mal = await c.as(`${P}mal`, 'rsp-mal-passphrase-1');
    const notAdmin = await raw({ cookie: mal.cookie }, { file: backup.file, password: 'rsp-mal-passphrase-1' });
    assert.equal(notAdmin.status, 403);
    assert.notEqual(notAdmin.data.code, 'err.authExtra.thatPasswordIsNotRight');

    // ---- a workflow's step cannot restore: nobody is there to prove anything, whatever its params hold
    const w = await c.write('CreateWorkflow', {
      name: `${P}restore`,
      config: { steps: [{ kind: 'call', call: 'RestoreCoreDatabase', params: { file: backup.file, password: ADMIN_PW } }] },
    });
    const wr = await c.run('RunWorkflow', { workflow: w.id });
    assert.equal(wr.success, false);
    assert.match(c.logsOf(wr) + JSON.stringify(wr), /runs only when its person asks for it themselves/);
    assert.equal(pending(), false, 'a workflow staged a restore');

    // ---- nor an AI client, with the admin's own whole key and the person saying yes to "are you sure"
    const key = await c.write<{ key: string; secret: string }>('CreateApiKey', { name: `${P}mcp` });
    const transport = new StreamableHTTPClientTransport(new URL(`${c.url}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${key.key}:${key.secret}` } },
    });
    const ai = new Client({ name: 'vigil-test', version: '1.0.0' }, { capabilities: { elicitation: {} } });
    ai.setRequestHandler(ElicitRequestSchema, async () => ({ action: 'accept', content: { confirm: true } }));
    await ai.connect(transport);
    const viaMcp = (await ai.callTool({
      name: 'vigil_execute',
      arguments: { call: 'RestoreCoreDatabase', params: { file: backup.file, password: ADMIN_PW }, confirm: true },
    })) as { isError?: boolean; content?: { text?: string }[] };
    assert.ok(viaMcp.isError, JSON.stringify(viaMcp));
    assert.match(String(viaMcp.content?.[0]?.text), /runs only when its person asks for it themselves|not offered over MCP/);
    await ai.close();
    assert.equal(pending(), false, 'an AI client staged a restore');

    // ---- an API key with no proof says how; with the password it restores (the CLI's path: --password-stdin)
    const withKey = { 'x-api-key': key.key, 'x-api-secret': key.secret };
    const keyBare = await raw(withKey, { file: backup.file });
    assert.deepEqual([keyBare.status, keyBare.data.code], [403, 'err.authExtra.proofWanted']);
    assert.match(keyBare.data.error, /vigil run RestoreCoreDatabase … --password-stdin, or --code 123456/);
    assert.equal(await runs(), 0);

    // something changes after the backup: it is what the restore will take away
    await c.write('CreateSecret', { name: `${P}AFTER`.replace(/-/g, '_').toUpperCase(), value: 'yes', is_secret: false });

    const ok = await raw(withKey, { file: backup.file, password: ADMIN_PW });
    assert.equal(ok.status, 200, JSON.stringify(ok.data));
    const run = await c.waitUpdate(ok.data.id);
    assert.ok(run.success, c.logsOf(run));
    assert.equal(pending(), true);
    // the proof is not in the run, nor in the note beside the staged database
    assert.ok(!JSON.stringify(run).includes(ADMIN_PW), 'the password is in the run');
    const note = JSON.parse(readFileSync(join(dataDir, 'restore-pending.json'), 'utf8'));
    assert.deepEqual(
      [note.file, note.staged_by, note.backup_ts, Object.keys(note).includes('password')],
      [backup.file, 'admin', madeAt, false],
    );

    // the refusals are in the audit log as denied, the staging as a success: none holds what was typed
    const staged = (await c.read<{ events: any[] }>('ListAuditEvents', { actions: ['backup.restore_staged'], limit: 50 })).events;
    assert.deepEqual(staged.map((e) => `${e.outcome}:${e.reason_code}`).sort(), [
      'denied:err.authExtra.proofWanted',
      'denied:err.authExtra.proofWanted',
      // (a wrong code for an account with a password is answered as its wrong password is)
      'denied:err.authExtra.thatPasswordIsNotRight',
      'denied:err.authExtra.thatPasswordIsNotRight',
      'success:',
    ]);
    assert.ok(!JSON.stringify(staged).includes(ADMIN_PW) && !JSON.stringify(staged).includes('not-the-admins-password'));

    // ---- Core restarts on the restored database
    await c.stop();
    assert.equal(told.length, 0, 'nothing was said before the restore');
    c2 = await startCore({ dataDir, keep: true });
    // the record that survives: written after the restored database is in place, naming who and from when
    const { events } = await c2.read<{ events: any[] }>('ListAuditEvents', { actions: ['audit.chain.restored'], limit: 5 });
    assert.equal(events.length, 1);
    assert.deepEqual(
      [events[0].actor_name, events[0].details.restored_file, events[0].details.backup_made_at],
      ['admin', backup.file, new Date(madeAt).toISOString()],
    );
    // the alert: Critical, on record in the restored database (an event: it happened, it does not stay open)
    const alerts = await c2.read<any>('ListAlerts', { type: 'CoreDatabaseRestored', resolved: true });
    const list = Array.isArray(alerts) ? alerts : alerts.alerts;
    assert.equal(list.length, 1, JSON.stringify(alerts));
    assert.deepEqual(
      [list[0].level, list[0].data.by, list[0].data.file, list[0].data.backup_made_at],
      ['Critical', 'admin', backup.file, new Date(madeAt).toISOString()],
    );
    // and the other admins hear of it: the channel the restored database holds was told
    for (let i = 0; i < 50 && !told.length; i++) await new Promise((r) => setTimeout(r, 100));
    assert.equal(told.length, 1, 'the notification channel was not told of the restore');
    assert.match(JSON.stringify(told[0]), /admin restored Core's database from a backup/);
    assert.match(JSON.stringify(told[0]), new RegExp(`${new Date(madeAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`));
    assert.match(JSON.stringify(told[0]), /Critical/i);
    // a second start says nothing again
    await c2.stop();
    c2 = await startCore({ dataDir, keep: true });
    const again = await c2.read<any>('ListAlerts', { type: 'CoreDatabaseRestored', resolved: true });
    assert.equal((Array.isArray(again) ? again : again.alerts).length, 1);
    assert.equal(told.length, 1);
  } finally {
    await c2?.stop().catch(() => {});
    await c.stop().catch(() => {});
    await new Promise<void>((r) => listener.close(() => r()));
    rmSync(dataDir, { recursive: true, force: true });
  }
});
