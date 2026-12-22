/**
 * An app's checks by name and by time: two of one name are refused, an app saved with two keeps both probed until its
 * checks are saved again, a shorter interval counts at once (also from a blueprint), and a certificate no longer watched
 * closes its alert. The app is one deployed before (no container is made).
 *
 *   node --test packages/core/test/checks-names-and-intervals.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { startCore, type Vigil } from './helpers.ts';

const hits: string[] = [];
const server = createServer((req, res) => (hits.push(req.url!), res.end('ok')));
let base = '';
let v: Vigil;
const count = (path: string) => hits.filter((h) => h === path).length;
async function until(what: string, fn: () => boolean | Promise<boolean>, ms = 30_000) {
  for (const end = Date.now() + ms; !(await fn()); await new Promise((r) => setTimeout(r, 100)))
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
}
before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  v = await startCore({ keep: true });
  const checks = [
    { name: 'web', url: `${base}/one`, interval_s: 5 },
    { name: 'other', url: `${base}/two`, interval_s: 5 },
    { name: 'slow', url: `${base}/slow`, interval_s: 3600 },
    { name: 'late', url: `${base}/late`, interval_s: 3600 },
  ];
  const { id } = await v.write('CreateApp', { name: 'checked', config: { server_id: 'local', compose: 'services: {}', checks } });
  await v.stop();
  // as Vigil 1.1.3 kept it: two checks of one name; and deployed, so its checks run
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  db.exec(
    `UPDATE resources SET config = replace(config, '"name":"other"', '"name":"web"'), info = json_set(info, '$.last_deployed_at', 1) WHERE id = '${id}'`,
  );
  db.close();
  v = await startCore({ dataDir: v.dataDir, keep: true });
});
after(async () => {
  await v?.stop();
  rmSync(v.dataDir, { recursive: true, force: true });
  server.close();
});

test('two checks of one name saved before are both probed, told apart by their place, until the checks are saved', async () => {
  await until('both to be asked', () => count('/one') > 0 && count('/two') > 0);
  const names = async () => (await v.read<any[]>('ListChecks', { app: 'checked' })).map((c) => c.name);
  assert.deepEqual(await names(), ['web', 'web (2)', 'slow', 'late']);
  assert.ok((await v.read('GetCheckHistory', { app: 'checked', name: 'web (2)' })).points.length);
  // anything else of the app is still saved
  await v.write('UpdateApp', { app: 'checked', config: { links: ['https://example.com'] } });
  const checks = (await v.read('GetApp', { app: 'checked' })).config.checks;
  await assert.rejects(
    v.write('UpdateApp', { app: 'checked', config: { checks: [...checks].reverse() } }),
    /400: Two checks of this app are named web\. Give each check a name of its own/,
  );
  await assert.rejects(v.write('CreateApp', { name: 'new', config: { checks: [{ url: base }, { url: base }] } }), /named web/);
});

test('a shorter interval counts from the save, from a blueprint too', async () => {
  await until('the hourly ones to have run', () => count('/slow') === 1 && count('/late') === 1);
  const checks = (await v.read('GetApp', { app: 'checked' })).config.checks.map((c: any, i: number) => ({ ...c, name: `c${i}` }));
  await v.write('UpdateApp', { app: 'checked', config: { checks } });
  await until('both under their new names', () => count('/slow') === 2 && count('/late') === 2, 17_000);
  checks[2].interval_s = 5;
  await v.write('UpdateApp', { app: 'checked', config: { checks } });
  await until('the new interval', () => count('/slow') > 2, 17_000);
  assert.equal(count('/late'), 2);
  const { yaml } = await v.read('ExportResources', { targets: [{ type: 'App', id: 'checked' }] });
  await v.write('CreateBlueprint', {
    name: 'b',
    config: { script_steps: true, file_contents: yaml.replace('interval_s: 3600', 'interval_s: 5') },
  });
  const u = await v.run('ApplyBlueprint', { blueprint: 'b' });
  assert.ok(u.success, v.logsOf(u));
  await until("the blueprint's interval", () => count('/late') > 2, 17_000);
});

test('a certificate no longer watched closes its alert, quietly', async () => {
  const app = await v.read('GetApp', { app: 'checked' });
  const db = new DatabaseSync(join(v.dataDir, 'vigil.db'));
  db.prepare(
    "INSERT INTO alerts (id, ts, resolved, level, target_type, target_id, type, data) VALUES ('cert', ?, 0, 'Warning', 'App', ?, 'CertificateExpiring', ?)",
  ).run(Date.now(), app.id, JSON.stringify({ key: 'c0', check: 'c0' }));
  db.close();
  await v.write('UpdateApp', { app: 'checked', config: { checks: app.config.checks.map((c: any) => ({ ...c, tls_warn_days: 0 })) } });
  await until('the alert to close', async () => (await v.read('GetAlert', { id: 'cert' })).resolved, 15_000);
});

test('an app’s checks that recover one after the other: the end names every one that was down, in whole sentences', async () => {
  const down = new Set(['/a', '/b']);
  const web = createServer((req, res) => res.writeHead(down.has(req.url!) ? 500 : 200).end());
  await new Promise<void>((r) => web.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
  try {
    const checks = ['a', 'b'].map((name) => ({ name, url: `${at}/${name}`, interval_s: 5, retries: 0 }));
    await v.write('UpdateApp', { app: 'checked', config: { checks } });
    const alert = async () => (await v.read<any[]>('ListAlerts', { query: { type: 'CheckFailing' } }))[0];
    await until('both to be down', async () => (await alert())?.data.checks?.length === 2);
    assert.match((await alert()).body, new RegExp(`Address: ${at}/[ab]\\. \\d+ failed probes in a row\\. On local\\.$`));
    down.delete('/a');
    await until('one to be left', async () => (await alert()).data.checks.length === 1);
    down.delete('/b');
    await until('the end', async () => (await alert()).resolved);
    assert.match((await alert()).title, /^The checks on checked pass again: (a, b|b, a)$/);
  } finally {
    web.closeAllConnections();
    web.close();
  }
});
