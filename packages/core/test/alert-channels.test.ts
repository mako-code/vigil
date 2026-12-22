/**
 * Notification channels against stand-ins that refuse what each service's documentation says it refuses (a field missing,
 * a text past its limit), with a report far too long for any of them; how loud each event is; and the order of an opening
 * and its resolution on a slow channel, also when Core stops in between. No Docker, no network.
 *
 *   node --test packages/core/test/alert-channels.test.ts
 */
import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { rmSync } from 'node:fs';
import { startCore, type Vigil } from './helpers.ts';

type Got = { path: string; method: string; headers: IncomingHttpHeaders; body: string };
const got: Got[] = [];
const refused: string[] = [];
/** answers this path only once the test lets it */
const held = new Map<string, () => void>();
const need = (ok: unknown, what: string) => {
  if (!ok) throw new Error(what);
};
/** how long Telegram counts a text: its tags not at all, an entity as one character */
const shownLength = (html: string) => {
  let n = html.length;
  for (const [m] of html.matchAll(/<[^>]+>|&(?:amp|lt|gt|quot);/g)) n -= m.startsWith('&') ? m.length - 1 : m.length;
  return n;
};
const CHECKS: Record<string, (r: Got) => void> = {
  // https://docs.slack.dev/reference/block-kit/blocks
  slack: (r) => {
    const b = JSON.parse(r.body);
    need(b.text, 'no_text');
    need(b.blocks.length <= 50, 'too many blocks');
    for (const x of b.blocks) {
      if (x.type === 'header') need(x.text.type === 'plain_text' && x.text.text.length <= 150, 'header');
      if (x.type === 'section') need(x.text.text.length >= 1 && x.text.text.length <= 3000, `section ${x.text.text.length}`);
      if (x.type === 'context') need(x.elements.length <= 10, 'context');
    }
  },
  // https://discord.com/developers/docs/resources/message#embed-object-embed-limits
  discord: (r) => {
    const [e] = JSON.parse(r.body).embeds;
    need(e.title.length <= 256 && (e.description ?? 'x').length <= 4096 && e.footer.text.length <= 2048, 'embed limits');
    need(e.title.length + (e.description ?? '').length + e.footer.text.length <= 6000, 'embed total');
    need(!Number.isNaN(Date.parse(e.timestamp)) && Number.isInteger(e.color), 'embed fields');
  },
  // https://docs.ntfy.sh/publish/
  ntfy: (r) => {
    need(Buffer.byteLength(r.body) <= 4096, 'becomes an attachment');
    need(['1', '2', '3', '4', '5'].includes(String(r.headers['x-priority'])), 'priority');
  },
  // https://pushover.net/api
  pushover: (r) => {
    need(r.headers['content-type'] === 'application/x-www-form-urlencoded', 'type');
    const f = new URLSearchParams(r.body);
    need(f.get('token') && f.get('user') && f.get('message'), 'missing');
    need([...f.get('message')!].length <= 1024, 'message too long');
    need(f.get('title')!.length <= 250 && f.get('url')!.length <= 512 && f.get('url_title')!.length <= 100, 'title or url too long');
    need(['-2', '-1', '0', '1'].includes(f.get('priority')!), 'priority (2 needs retry and expire)');
  },
  // https://core.telegram.org/bots/api#sendmessage
  telegram: (r) => {
    const b = JSON.parse(r.body);
    need(/^\/telegram\/bot[^/]+\/sendMessage$/.test(r.path) && b.chat_id && b.parse_mode === 'HTML', 'call');
    need(shownLength(b.text) <= 4096, 'message is too long');
    need(!/<(?!\/?(?:b|a)\b)/.test(b.text), 'an unsupported tag');
  },
  // https://gotify.net/api-docs#/message/createMessage
  gotify: (r) => {
    const b = JSON.parse(r.body);
    need(r.path === '/gotify/message' && r.headers['x-gotify-key'] && b.message && Number.isInteger(b.priority), 'message');
  },
  // https://learn.microsoft.com/microsoftteams/platform/webhooks-and-connectors/how-to/connectors-using
  teams: (r) => {
    need(Buffer.byteLength(r.body) <= 28_000, 'over 28 KB');
    const [a] = JSON.parse(r.body).attachments;
    need(a.contentType === 'application/vnd.microsoft.card.adaptive' && a.content.type === 'AdaptiveCard' && a.content.version, 'card');
  },
  // https://spec.matrix.org/latest/client-server-api/#put_matrixclientv3roomsroomidsendeventtypetxnid
  matrix: (r) => {
    need(r.method === 'PUT' && r.headers.authorization && Buffer.byteLength(r.body) <= 65_000, 'event');
    const b = JSON.parse(r.body);
    need(b.msgtype && b.body && b.format === 'org.matrix.custom.html', 'content');
  },
  // https://developers.google.com/workspace/chat/quickstart/webhooks
  chat: (r) => need(/^application\/json/.test(String(r.headers['content-type'])) && JSON.parse(r.body).text.length <= 4096, 'text'),
};
const server = createServer((req, res) => {
  let body = '';
  req.setEncoding('utf8').on('data', (d) => (body += d));
  req.on('end', () => {
    const r = { path: req.url!, method: req.method!, headers: req.headers, body };
    const kind = r.path.split('/')[1]!;
    try {
      CHECKS[kind]?.(r);
    } catch (e) {
      refused.push(`${kind}: ${(e as Error).message}`);
      return void res.writeHead(400).end();
    }
    got.push(r);
    if (kind !== 'slow') return void res.end('{}');
    held.set(JSON.parse(body).delivery, () => res.end('{}'));
  });
});
let base = '';
let v: Vigil;
const channel = (name: string, type: string, params: object, more: object = {}) =>
  v.write('CreateNotificationChannel', { name, config: { endpoint: { type, params }, ...more } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(what: string, fn: () => T | Promise<T>, ms = 60_000): Promise<NonNullable<T>> {
  for (const end = Date.now() + ms; ;) {
    const x = await fn();
    if (x) return x;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(50);
  }
}
const ENV = { VIGIL_LOCAL_AGENT: 'false', VIGIL_MONITORING_INTERVAL_S: '1' };
before(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  v = await startCore({ keep: true, env: ENV });
});
after(async () => {
  await v?.stop();
  rmSync(v.dataDir, { recursive: true, force: true });
  server.closeAllConnections();
  server.close();
});

test('a report too long for a service arrives cut, never refused, on every kind of channel; an event is as loud as its level', async () => {
  const only = { alert_types: ['Custom', 'WorkflowFailed'] };
  await channel('slack', 'Slack', { url: `${base}/slack` }, only);
  await channel('discord', 'Discord', { url: `${base}/discord` }, only);
  await channel('ntfy', 'Ntfy', { url: `${base}/ntfy` }, only);
  await channel('pushover', 'Pushover', { url: `${base}/pushover`, token: 'app-token', chat_id: 'user' }, only);
  await channel('telegram', 'Telegram', { url: `${base}/telegram`, token: '1:bot-token', chat_id: '-1' }, only);
  await channel('gotify', 'Gotify', { url: `${base}/gotify`, token: 'app-token' }, only);
  await channel('teams', 'Teams', { url: `${base}/teams` }, only);
  await channel('matrix', 'Matrix', { url: `${base}/matrix`, token: 'matrix-token', chat_id: '!r:x' }, only);
  await channel('chat', 'GoogleChat', { url: `${base}/chat` }, only);
  const long = '<web & "döts"> is down 🚨 '.repeat(2000);
  for (const p of [
    { message: 'Fleet report', details: long },
    { message: long, details: long },
    { message: 'x'.repeat(9000) },
    { level: 'Critical', message: 'The database is gone' },
  ]) {
    got.length = 0;
    const u = await v.run('SendAlert', p);
    assert.ok(u.success, `${refused.join('\n')}\n${v.logsOf(u).slice(0, 2000)}`);
    assert.equal(got.length, 9);
  }
  assert.deepEqual(refused, []);
  const at = (kind: string) => got.find((r) => r.path.startsWith(`/${kind}`))!;
  assert.deepEqual([at('ntfy').headers['x-priority'], at('ntfy').headers['x-tags']], ['5', 'rotating_light']);
  assert.equal(new URLSearchParams(at('pushover').body).get('priority'), '1');
  assert.equal(JSON.parse(at('gotify').body).priority, 8);
  // a failed workflow is a warning, recorded as over the moment it happens
  got.length = 0;
  await v.write('CreateWorkflow', { name: 'fails', config: { steps: [{ kind: 'call', call: 'DeployApp', params: { app: 'none' } }] } });
  await v.run('RunWorkflow', { workflow: 'fails' });
  await until('the alert', () => got.length === 9);
  assert.deepEqual([at('ntfy').headers['x-priority'], at('ntfy').headers['x-tags']], ['4', 'warning']);
  assert.equal(new URLSearchParams(at('pushover').body).get('priority'), '0');
});

test('an end never overtakes its opening on a slow channel, and follows it when Core stopped in between', async () => {
  await channel('pager', 'Custom', { url: `${base}/slow` }, { alert_types: ['ServerUnreachable'] });
  const said = (name: string) =>
    got
      .filter((r) => r.path === '/slow')
      .map((r) => JSON.parse(r.body))
      .filter((a) => a.target_name === name)
      .map((a) => [a.level, a.resolved, a.delivery]);
  for (const name of ['first', 'second']) await v.write('CreateServer', { name, config: { address: 'ws://127.0.0.1:1' } });
  await until('both openings', () => said('first').length && said('second').length);
  for (const server of ['first', 'second']) await v.write('UpdateServer', { server, config: { enabled: false } });
  await until('both to be over', async () => !(await v.read<any[]>('ListAlerts', { query: { resolved: false } })).length);
  await sleep(1500);
  const [[level, open, delivery]] = said('first');
  assert.deepEqual([level, open, said('first').length], ['Critical', false, 1], 'the end waits for the opening');
  held.get(delivery)!();
  await until('the end of the first', () => said('first').length === 2);
  assert.deepEqual(said('first')[1]!.slice(0, 2), ['Ok', true]);
  held.get(said('first')[1]![2])!();
  // the second is still on its way when Core stops: the next one says it again, then its end
  await until('the first to be done', async () => (await v.read<any[]>('ListNotificationDeliveries', { channel: 'pager' })).length === 2);
  const [, , same] = said('second')[0]!;
  held.clear();
  await v.stop();
  v = await startCore({ dataDir: v.dataDir, keep: true, env: ENV });
  await until('the opening again', () => said('second').length === 2);
  await sleep(500);
  assert.deepEqual(said('second')[1], ['Critical', false, same], 'the same delivery, so a receiver tells it');
  held.get(same)!();
  await until('its end', () => said('second').length === 3);
  assert.deepEqual(said('second')[2]!.slice(0, 2), ['Ok', true]);
  held.get(said('second')[2]![2])!();
  assert.equal(said('first').length, 2, 'what was done before is not said again');
});

test('a channel for Critical alone hears the end of what it heard open, held by its window too; a dismissed alert it was never told of is not said', async () => {
  const at = new Date(Date.now() - 60_000);
  const [hour, minute] = [at.getUTCHours(), at.getUTCMinutes()];
  const window = { name: 'w', schedule_type: 'Daily', hour, minute, duration_minutes: 600, timezone: 'UTC' };
  const only = { alert_types: ['ServerUnreachable'], alert_levels: ['Critical', 'Warning'] };
  await channel('crit', 'Custom', { url: `${base}/crit` }, only);
  await channel('later', 'Custom', { url: `${base}/later` }, only);
  await channel('quiet', 'Custom', { url: `${base}/quiet` }, { ...only, maintenance_windows: [window] });
  const said = (path: string, name: string) =>
    got
      .filter((r) => r.path === path)
      .map((r) => JSON.parse(r.body))
      .filter((a) => a.target_name === name)
      .map((a) => [a.level, a.resolved]);
  const open = async (name: string) =>
    (await v.read<any[]>('ListAlerts', { query: { resolved: false } })).find((a) => a.target_name === name);
  for (const name of ['third', 'fourth']) await v.write('CreateServer', { name, config: { address: 'ws://127.0.0.1:1' } });
  await until('the openings', () => ['third', 'fourth'].every((n) => said('/crit', n).length && said('/later', n).length));
  // one ends while a window holds its end
  await v.write('UpdateNotificationChannel', { channel: 'later', config: { maintenance_windows: [window] } });
  await v.write('UpdateServer', { server: 'third', config: { enabled: false } });
  await until('the end', () => said('/crit', 'third').length === 2);
  assert.deepEqual(said('/crit', 'third')[1], ['Ok', true]);
  assert.equal(said('/later', 'third').length, 1);
  // the other is dismissed: nobody is told
  await v.write('CloseAlert', { id: (await open('fourth')).id });
  await v.write('UpdateServer', { server: 'fourth', config: { enabled: false } });
  for (const name of ['later', 'quiet']) await v.write('UpdateNotificationChannel', { channel: name, config: { maintenance_windows: [] } });
  await until('the held end', () => said('/later', 'third').length === 2);
  await sleep(2500);
  assert.deepEqual([said('/quiet', 'third'), said('/quiet', 'fourth'), said('/crit', 'fourth').length], [[], [], 1]);
});

test('a browser channel nobody turned on says why with a code, so the page says it in its reader’s language', async () => {
  await channel('screens', 'Browser', {}, { alert_types: ['Custom'] });
  await v.run('TestNotificationChannel', { channel: 'screens' });
  const [d] = await v.read<any[]>('ListNotificationDeliveries', { channel: 'screens' });
  assert.deepEqual(d.error_said, { code: 'err.push.noBrowserYet' });
  assert.match(d.error, /^No browser has turned on this channel's notifications yet/);
});
