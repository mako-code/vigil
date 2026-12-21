/**
 * The watch workstream end to end: alerters in every endpoint's shape (against a local recorder and a fake
 * SMTP server), server alerts that open, send and resolve, maintenance windows, container and app state
 * alerts on dind, SendAlert / CloseAlert / ListAlerts, and the git webhook listener.
 */
import { DIND } from './dind.ts';
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type IncomingMessage } from 'node:http';
import { createServer as createTcpServer, type AddressInfo } from 'node:net';
import { createHmac } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { RUN, startCore, type Vigil } from './helpers.ts';

const PORT = 9433;

// ------------------------------------------------------------------ a recorder for HTTP endpoints
interface Rec {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: string;
  at: number;
}
const reqs: Rec[] = [];
const recorder = createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    reqs.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers, body, at: Date.now() });
    if (req.url?.startsWith('/fail')) {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end('nope');
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
});

// ------------------------------------------------------------------ a fake SMTP server
interface Mail {
  from: string;
  to: string[];
  data: string;
}
const mails: Mail[] = [];
const smtp = createTcpServer((sock) => {
  sock.setEncoding('utf8');
  let buf = '';
  let inData = false;
  let cur: Mail = { from: '', to: [], data: '' };
  sock.write('220 fake.local ESMTP\r\n');
  sock.on('data', (chunk: string) => {
    buf += chunk;
    for (;;) {
      if (inData) {
        const end = buf.indexOf('\r\n.\r\n');
        if (end < 0) return;
        cur.data = buf.slice(0, end);
        buf = buf.slice(end + 5);
        inData = false;
        mails.push(cur);
        cur = { from: '', to: [], data: '' };
        sock.write('250 2.0.0 queued\r\n');
        continue;
      }
      const i = buf.indexOf('\r\n');
      if (i < 0) return;
      const line = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const cmd = line.slice(0, 4).toUpperCase();
      if (cmd === 'EHLO') sock.write('250-fake.local\r\n250 8BITMIME\r\n');
      else if (cmd === 'HELO') sock.write('250 fake.local\r\n');
      else if (cmd === 'MAIL') {
        cur.from = line;
        sock.write('250 OK\r\n');
      } else if (cmd === 'RCPT') {
        cur.to.push(line);
        sock.write('250 OK\r\n');
      } else if (cmd === 'DATA') {
        inData = true;
        sock.write('354 go ahead\r\n');
      } else if (cmd === 'QUIT') {
        sock.write('221 bye\r\n');
        sock.end();
      } else if (cmd === 'RSET' || cmd === 'NOOP') sock.write('250 OK\r\n');
      else sock.write('502 not here\r\n');
    }
  });
  sock.on('error', () => {});
});

let v: Vigil;
let base = '';
let smtpPort = 0;
let serverId = '';
const alerters: Record<string, { id: string; name: string }> = {};
const apps: string[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(
  what: string,
  fn: () => Promise<T | undefined | false | null> | T | undefined | false | null,
  ms = 40_000,
): Promise<T> {
  const t0 = Date.now();
  for (;;) {
    const x = await fn();
    if (x) return x;
    if (Date.now() - t0 > ms) throw new Error(`Timed out waiting for ${what}`);
    await sleep(400);
  }
}
const jsonOf = (r: Rec) => JSON.parse(r.body);
const customAlerts = () => reqs.filter((r) => r.path === '/custom').map(jsonOf);

before(async () => {
  await new Promise<void>((r) => recorder.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(recorder.address() as AddressInfo).port}`;
  await new Promise<void>((r) => smtp.listen(0, '127.0.0.1', r));
  smtpPort = (smtp.address() as AddressInfo).port;
  v = await startCore({ port: PORT });
  serverId = (await v.read<any[]>('ListServers'))[0].id;
  // this host's real load must not raise alerts the tests did not ask for
  await v.write('UpdateServer', { server: serverId, config: QUIET });
});
const QUIET = {
  // Even a saturated host is below the five-point recovery band.
  cpu_warn_at: 106,
  cpu_critical_at: 107,
  memory_warn_at: 100,
  memory_critical_at: 100,
  disk_warn_at: 100,
  disk_critical_at: 100,
};

after(async () => {
  for (const id of apps) await v.run('DestroyApp', { app: id, remove_orphans: true }, 60_000).catch(() => {});
  await v?.stop();
  recorder.close();
  smtp.close();
});

// ------------------------------------------------------------------ alerters
test('every endpoint type delivers a test alert in its own shape', async () => {
  const mk = async (type: string, params: Record<string, unknown>) => {
    const a = await v.write('CreateNotificationChannel', { name: `ww-${type.toLowerCase()}`, config: { endpoint: { type, params } } });
    alerters[type] = a;
    return a;
  };
  await mk('Custom', { url: `${base}/custom` });
  await mk('Slack', { url: `${base}/slack/T000/B000/XXXX` });
  await mk('Discord', { url: `${base}/discord/123/abc` });
  await mk('Ntfy', { url: `${base}/ntfy/vigil-alerts`, email: 'ops@example.com' });
  await mk('Teams', { url: `${base}/teams/webhook` });
  await mk('Gotify', { url: `${base}/gotify`, token: 'gotify-app-token' });
  await mk('Matrix', { url: `${base}/matrix`, token: 'matrix-access-token', chat_id: '!room:example.org' });
  await mk('Telegram', { url: `${base}/telegram`, token: '123456:telegram-bot-token', chat_id: '-100200300' });
  await mk('Pushover', { url: `${base}/pushover/1/messages.json`, token: 'pushover-app-token', chat_id: 'pushover-user-key' });
  await mk('Email', {
    smtp_host: '127.0.0.1',
    smtp_port: smtpPort,
    smtp_tls: false,
    email: 'ops@example.com, oncall@example.com',
    smtp_from: 'vigil@example.com',
  });

  for (const [type, a] of Object.entries(alerters)) {
    const u = await v.run('TestNotificationChannel', { channel: a.id }, 30_000);
    assert.ok(u.success, `${type}: ${v.logsOf(u)}`);
    assert.equal(u.operation, 'TestNotificationChannel');
  }

  const one = (prefix: string) => {
    const r = reqs.find((x) => x.path.startsWith(prefix) && /Test( |\+|%20)alert/.test(x.body));
    assert.ok(r, `nothing arrived at ${prefix}`);
    return r!;
  };
  // Custom: the Alert shape, with Vigil's words and a link
  const custom = jsonOf(one('/custom'));
  assert.equal(custom.version, 1);
  assert.equal(custom.type, 'Test');
  assert.equal(custom.data.type, undefined, "data is the alert's own data, not { type, data }");
  assert.equal(custom.target.type, 'NotificationChannel');
  assert.equal(custom.link, `${v.url}/alerts/channels/${alerters.Custom.id}`);
  assert.match(custom.title, /Test alert from ww-custom/);
  // Slack: text and blocks
  const slack = one('/slack/T000/B000/XXXX');
  assert.equal(slack.method, 'POST');
  const sb = jsonOf(slack);
  assert.match(sb.text, /Test alert from ww-slack/);
  assert.equal(sb.blocks[0].type, 'header');
  assert.equal(sb.blocks[1].type, 'section');
  assert.ok(sb.blocks[2].elements[0].text.includes(`<${v.url}/alerts/channels/${alerters.Slack.id}|`));
  // Discord: an embed
  const db = jsonOf(one('/discord/123/abc'));
  assert.match(db.embeds[0].title, /Test alert from ww-discord/);
  assert.equal(db.embeds[0].url, `${v.url}/alerts/channels/${alerters.Discord.id}`);
  assert.equal(typeof db.embeds[0].color, 'number');
  // ntfy: plain text, title/priority/email/click headers
  const nt = one('/ntfy/vigil-alerts');
  assert.match(nt.body, /Test alert from ww-ntfy/);
  assert.match(String(nt.headers['x-title']), /Test alert/);
  assert.equal(nt.headers['x-priority'], '3');
  assert.equal(nt.headers['x-email'], 'ops@example.com');
  assert.equal(nt.headers['x-click'], `${v.url}/alerts/channels/${alerters.Ntfy.id}`);
  // Teams: an adaptive card
  const tb = jsonOf(one('/teams/webhook'));
  assert.equal(tb.type, 'message');
  assert.equal(tb.attachments[0].contentType, 'application/vnd.microsoft.card.adaptive');
  assert.equal(tb.attachments[0].content.type, 'AdaptiveCard');
  assert.equal(tb.attachments[0].content.actions[0].type, 'Action.OpenUrl');
  // Gotify: /message with the app token header
  const go = one('/gotify/message');
  assert.equal(go.headers['x-gotify-key'], 'gotify-app-token');
  const gb = jsonOf(go);
  assert.match(gb.title, /Test alert from ww-gotify/);
  assert.equal(typeof gb.priority, 'number');
  // Matrix: PUT a room message with a bearer token
  const mx = one('/matrix/_matrix/client/v3/rooms/');
  assert.equal(mx.method, 'PUT');
  assert.ok(mx.path.includes(encodeURIComponent('!room:example.org')), mx.path);
  assert.match(mx.path, /\/send\/m\.room\.message\//);
  assert.equal(mx.headers.authorization, 'Bearer matrix-access-token');
  const mb = jsonOf(mx);
  assert.equal(mb.msgtype, 'm.text');
  assert.equal(mb.format, 'org.matrix.custom.html');
  // Telegram: the bot API, via the configured base URL
  const tg = one('/telegram/bot123456:telegram-bot-token/sendMessage');
  const tgb = jsonOf(tg);
  assert.equal(tgb.chat_id, '-100200300');
  assert.equal(tgb.parse_mode, 'HTML');
  assert.match(tgb.text, /Test alert from ww-telegram/);
  // Pushover: a form with token, user and message
  const po = new URLSearchParams(one('/pushover/1/messages.json').body);
  assert.equal(po.get('token'), 'pushover-app-token');
  assert.equal(po.get('user'), 'pushover-user-key');
  assert.match(po.get('message') ?? '', /Test alert from ww-pushover/);
  // Email: one message to both recipients
  const mail = await until('the test email', () => mails.find((m) => /Test alert from ww-email/.test(m.data)));
  assert.equal(mail.to.length, 2);
  assert.match(mail.from, /vigil@example\.com/);
  assert.match(mail.data, /Subject: \[Ok\] Test alert from ww-email/);

  // deliveries are kept per alerter
  const del = await v.read<any[]>('ListNotificationDeliveries', { channel: alerters.Custom.id });
  assert.equal(del[0].type, 'Test');
  assert.equal(del[0].ok, true);
  const list = await v.read<any[]>('ListNotificationChannels');
  const item = list.find((x) => x.id === alerters.Custom.id);
  assert.equal(item.state, 'Enabled');
  assert.equal(item.info.endpoint_type, 'Custom');
  assert.equal(item.info.last_delivery_ok, true);
  const summary = await v.read('CountNotificationChannels');
  assert.ok(summary.total >= 10);
});

test('a failing endpoint fails the test, keeps the error, and never shows the secret URL', async () => {
  const a = await v.write('CreateNotificationChannel', {
    name: 'ww-failing',
    config: { endpoint: { type: 'Slack', params: { url: `${base}/fail/T999/B999/super-secret-hook-token` } } },
  });
  const u = await v.run('TestNotificationChannel', { channel: a.id }, 30_000);
  assert.equal(u.success, false);
  const logs = v.logsOf(u);
  assert.match(logs, /answered 500/);
  assert.ok(!logs.includes('super-secret-hook-token'), logs);
  const del = await v.read<any[]>('ListNotificationDeliveries', { channel: a.id });
  assert.equal(del[0].ok, false);
  assert.equal(del[0].status, 500);
  assert.ok(!JSON.stringify(del).includes('super-secret-hook-token'));
  // a turned-off alerter says so
  await v.write('UpdateNotificationChannel', { channel: a.id, config: { enabled: false } });
  const off = await v.run('TestNotificationChannel', { channel: a.id }, 30_000);
  assert.equal(off.success, false);
  assert.match(v.logsOf(off), /turned off/);
  assert.equal((await v.read('GetNotificationChannel', { channel: a.id })).state, 'Disabled');
  await v.write('DeleteNotificationChannel', { channel: a.id });
});

test('an alerter in a maintenance window holds its test', async () => {
  const now = new Date();
  const w = {
    name: 'now',
    schedule_type: 'Daily',
    hour: now.getUTCHours(),
    minute: now.getUTCMinutes(),
    duration_minutes: 30,
    timezone: 'UTC',
    enabled: true,
  };
  const a = await v.write('CreateNotificationChannel', {
    name: 'ww-held',
    config: { endpoint: { type: 'Custom', params: { url: `${base}/held` } }, maintenance_windows: [w] },
  });
  const u = await v.run('TestNotificationChannel', { channel: a.id }, 30_000);
  assert.equal(u.success, false);
  assert.match(v.logsOf(u), /maintenance window/);
  assert.ok(!reqs.some((r) => r.path === '/held'));
  await v.write('DeleteNotificationChannel', { channel: a.id });
});

// ------------------------------------------------------------------ server alerts
test('ServerCpu opens and sends past the threshold, then resolves (and sends) when it is restored', async () => {
  const sent0 = customAlerts().length;
  await v.write('UpdateServer', { server: serverId, config: { cpu_warn_at: 0, cpu_critical_at: 101 } });
  const open = await until(
    'an open ServerCpu alert',
    async () => (await v.read<any[]>('ListAlerts', { query: { resolved: false, type: 'ServerCpu' } }))[0],
  );
  assert.equal(open.level, 'Warning');
  assert.equal(open.target.id, serverId);
  assert.equal(open.target_name, 'local');
  const sent = await until('the ServerCpu alert at the endpoint', () =>
    customAlerts()
      .slice(sent0)
      .find((a) => a.type === 'ServerCpu' && !a.resolved),
  );
  assert.match(sent.title, /^CPU at .*% on local/);
  assert.match(sent.link, new RegExp(`/servers/${serverId}$`));
  // one open alert per server and type, however many polls see it
  await sleep(4500);
  assert.equal((await v.read<any[]>('ListAlerts', { query: { resolved: false, type: 'ServerCpu' } })).length, 1);
  assert.equal(customAlerts().filter((a) => a.type === 'ServerCpu' && !a.resolved).length, 1);

  await v.write('UpdateServer', { server: serverId, config: QUIET });
  const gone = await until('the ServerCpu alert resolved', async () => {
    const a = await v.read('GetAlert', { id: open.id });
    return a.resolved ? a : undefined;
  });
  assert.ok(gone.resolved_ts >= gone.ts);
  const res = await until('the resolution at the endpoint', () =>
    customAlerts().find((a) => a.type === 'ServerCpu' && a.resolved && a.id === open.id),
  );
  assert.equal(res.level, 'Ok');
  assert.match(res.title, /^CPU back to/);
});

test("a server's maintenance window holds sending but not recording; CloseAlert closes; it sends again after", async () => {
  const now = new Date();
  // a window that opened five minutes ago, read in UTC (Daily, so midnight does not matter)
  const start = new Date(now.getTime() - 5 * 60_000);
  const w = {
    name: 'patching',
    schedule_type: 'Daily',
    hour: start.getUTCHours(),
    minute: start.getUTCMinutes(),
    duration_minutes: 60,
    timezone: 'UTC',
    enabled: true,
  };
  try {
    await v.write('UpdateServer', { server: serverId, config: { maintenance_windows: [w], memory_warn_at: 0, memory_critical_at: 100 } });
    const open = await until(
      'an open ServerMem alert',
      async () => (await v.read<any[]>('ListAlerts', { query: { resolved: false, type: 'ServerMem' } }))[0],
    );
    assert.ok(open.ts >= now.getTime() - 1000, 'a fresh alert');
    await sleep(3000);
    assert.ok(!customAlerts().some((a) => a.type === 'ServerMem' && a.id === open.id), 'sent during maintenance');

    // the window ends with the alert still open: that same alert goes out then
    await v.write('UpdateServer', { server: serverId, config: { maintenance_windows: [] } });
    const sent = await until('the held ServerMem alert sent after the window', () =>
      customAlerts().find((a) => a.type === 'ServerMem' && !a.resolved && a.id === open.id),
    );
    assert.match(sent.title, /^Memory at .*% on local/);
    assert.equal(customAlerts().filter((a) => a.id === open.id && !a.resolved).length, 1);

    const closed = await v.write('CloseAlert', { id: open.id });
    assert.equal(closed.resolved, true);
    assert.equal(closed.data.closed_by, 'admin');
    assert.equal((await v.read('GetAlert', { id: open.id })).resolved, true);
    await v.write('UpdateServer', { server: serverId, config: QUIET });
    await until(
      'ServerMem resolved',
      async () => !(await v.read<any[]>('ListAlerts', { query: { resolved: false, type: 'ServerMem' } })).length,
    );
  } finally {
    await v.write('UpdateServer', { server: serverId, config: { ...QUIET, maintenance_windows: [] } });
  }
});

test('a server that cannot be reached opens ServerUnreachable; disabling it resolves it', async () => {
  const s = await v.write('CreateServer', { name: 'ww-gone', config: { address: 'ws://127.0.0.1:9', enabled: true } });
  const a = await until(
    'ServerUnreachable',
    async () =>
      (
        await v.read<any[]>('ListAlerts', { query: { resolved: false, type: 'ServerUnreachable', target: { type: 'Server', id: s.id } } })
      )[0],
    60_000,
  );
  assert.equal(a.level, 'Critical');
  // the dialer's words never reach a person: the body is plain ("Nothing answers at 127.0.0.1:9."), the raw cause a detail
  assert.equal(a.body, 'Nothing answers at 127.0.0.1:9.');
  assert.match(a.detail, /ECONNREFUSED 127\.0\.0\.1:9/);
  assert.doesNotMatch(a.body, /ECONN|connect /);
  const sent = await until('ServerUnreachable at the endpoint', () =>
    customAlerts().find((x) => x.type === 'ServerUnreachable' && x.target.id === s.id && !x.resolved),
  );
  // what the alerter sends reads the same as the alert's page
  assert.equal(sent.message, `${a.title}\nNothing answers at 127.0.0.1:9.`);
  // a deploy on it fails: its alert says why in plain words where the words stand, and never "Error failed:"
  const d = await v.write('CreateApp', {
    name: 'ww-gone-dep',
    config: { server_id: s.id, source: 'image', service: { image: 'busybox:1.37' } },
  });
  await v.run('DeployApp', { app: d.id }, 30_000).catch(() => {});
  const df = await until(
    'AppDeployFailed',
    async () =>
      (await v.read<any[]>('ListAlerts', { query: { resolved: false, type: 'AppDeployFailed', target: { type: 'App', id: d.id } } }))[0],
    30_000,
  );
  assert.match(df.body, /nothing answers at 127\.0\.0\.1:9/i, df.body);
  assert.doesNotMatch(df.body, /ECONN|Error failed|unknown now/, df.body);
  assert.match(df.detail, /ECONNREFUSED/);
  await v.write('DeleteApp', { app: d.id });
  await v.write('UpdateServer', { server: s.id, config: { enabled: false } });
  await until('ServerUnreachable resolved', async () => (await v.read('GetAlert', { id: a.id })).resolved);
  await v.write('DeleteServer', { server: s.id });
});

// ------------------------------------------------------------------ containers
test('stopping a container of a deployed app raises ContainerStateChange and AppStateChange', async () => {
  const s = await v.write('CreateApp', {
    name: `ww-${RUN}-watch-ctr`,
    config: {
      server_id: serverId,
      compose: 'services:\n  web:\n    image: busybox:1.37\n    command: ["sh","-c","trap \'exit 0\' TERM; sleep 3600 & wait"]\n',
    },
  });
  apps.push(s.id);
  const u = await v.run('DeployApp', { app: s.id });
  assert.ok(u.success, v.logsOf(u));
  await until('the app running', async () => (await v.read<any[]>('ListApps')).find((x) => x.id === s.id)?.state === 'Running');
  await sleep(2500); // a poll or two with the app running
  const ids = execFileSync('docker', ['-H', DIND, 'ps', '-q', '--filter', `label=com.docker.compose.project=ww-${RUN}-watch-ctr`], {
    encoding: 'utf8',
  })
    .trim()
    .split('\n')
    .filter(Boolean);
  assert.equal(ids.length, 1);
  execFileSync('docker', ['-H', DIND, 'stop', '-t', '2', ids[0]]);
  const ctr = await until('ContainerStateChange', async () =>
    (await v.read<any[]>('ListAlerts', { query: { type: 'ContainerStateChange', target: { type: 'App', id: s.id } } })).find(
      (a) => a.data.to === 'exited',
    ),
  );
  assert.equal(ctr.data.service, 'web');
  assert.equal(ctr.data.from, 'running');
  assert.equal(ctr.level, 'Warning');
  assert.equal(ctr.resolved, true);
  const st = await until(
    'AppStateChange',
    async () => (await v.read<any[]>('ListAlerts', { query: { type: 'AppStateChange', target: { type: 'App', id: s.id } } }))[0],
  );
  assert.equal(st.data.from, 'Running');
  assert.equal(st.data.to, 'Stopped');
  const sent = await until('the container alert at the endpoint', () =>
    customAlerts().find((a) => a.type === 'ContainerStateChange' && a.target.id === s.id),
  );
  assert.equal(sent.title, `web in app ww-${RUN}-watch-ctr is exited (was running)`);
  assert.match(sent.link, new RegExp(`/apps/${s.id}$`));
});

// ------------------------------------------------------------------ SendAlert, ListAlerts
test('SendAlert records a Custom alert and sends it; ListAlerts filters and pages', async () => {
  const u = await v.run('SendAlert', { level: 'Warning', message: 'Disk swap tonight', details: 'At 02:00 UTC, about 10 minutes.' });
  assert.ok(u.success, v.logsOf(u));
  const sent = await until('the custom alert', () => customAlerts().find((a) => a.type === 'Custom'));
  assert.equal(sent.level, 'Warning');
  assert.equal(sent.title, 'Disk swap tonight');
  assert.match(sent.message, /At 02:00 UTC/);
  const mine = await v.read<any[]>('ListAlerts', { query: { type: 'Custom' } });
  assert.equal(mine.length, 1);
  assert.equal(mine[0].resolved, true);
  assert.equal(mine[0].data.sent_by, 'admin');

  const all = await v.read<any[]>('ListAlerts', { limit: 500 });
  assert.ok(all.length >= 3);
  assert.ok(
    all.every((a, i) => i === 0 || all[i - 1].ts >= a.ts),
    'newest first',
  );
  const p0 = await v.read<any[]>('ListAlerts', { limit: 2, page: 0 });
  const p1 = await v.read<any[]>('ListAlerts', { limit: 2, page: 1 });
  assert.deepEqual(
    [...p0, ...p1].map((a) => a.id),
    all.slice(0, 4).map((a) => a.id),
  );
  const warnings = await v.read<any[]>('ListAlerts', { query: { level: 'Warning' } });
  assert.ok(warnings.length && warnings.every((a) => a.level === 'Warning'));
  // dotted query keys work too
  const dotted = await v.read<any[]>('ListAlerts', { query: { 'data.type': 'Custom' } });
  assert.equal(dotted.length, 1);
  // with no alerter taking Custom, SendAlert says so
  await assert.rejects(v.execute('SendAlert', { message: 'x', channels: ['no-such-alerter'] }), /No notification channel/);
});

test('a non-admin cannot close an alert they may not write', async () => {
  const other = await v.as('ww-reader', 'ww-reader-password');
  const [a] = await v.read<any[]>('ListAlerts', { query: { type: 'Custom' } });
  await assert.rejects(other.write('CloseAlert', { id: a.id }));
});

// ------------------------------------------------------------------ webhooks
const sign = (secret: string, body: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
// each post is a delivery of its own with a body of its own (a resource takes one signed body once,
// whatever its delivery id): push() made for a post, its body and its signature, carries that post's number
let deliverySeq = 0;
const post = (path: string, body: string, headers: Record<string, string>) => {
  deliverySeq++;
  return fetch(`${v.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body }).then(
    async (r) => ({ status: r.status, json: (await r.json()) as any }),
  );
};
const push = (branch: string) =>
  JSON.stringify({ ref: `refs/heads/${branch}`, after: 'abc123', repository: { full_name: 'acme/app' }, delivery: deliverySeq });

test('webhooks: a signed push deploys if changed; bad signatures, other branches and missing secrets are turned away', async () => {
  const compose = 'services:\n  web:\n    image: busybox:1.37\n    command: ["sh","-c","trap \'exit 0\' TERM; sleep 3600 & wait"]\n';
  const s = await v.write('CreateApp', {
    name: `ww-${RUN}-hook`,
    config: { server_id: serverId, compose: compose, webhook_secret: 'ww-hook-secret', branch: 'main' },
  });
  apps.push(s.id);
  const bare = await v.write('CreateApp', { name: 'ww-hook-nosecret', config: { server_id: serverId, compose: compose } });

  const urls = await v.read('GetWebhookUrls', { target: { type: 'App', id: s.id } });
  assert.equal(urls.secret, 'resource');
  assert.equal(urls.accepting, true);
  for (const p of ['github', 'gitlab', 'gitea', 'forgejo', 'bitbucket']) {
    assert.equal(urls.providers[p].deploy, `${v.url}/listener/${p}/app/${s.id}/deploy`);
    assert.equal(urls.providers[p].refresh, `${v.url}/listener/${p}/app/${s.id}/refresh`);
  }
  assert.equal(urls.headers.github, 'X-Hub-Signature-256');
  const proc = await v.read('GetWebhookUrls', { target: { type: 'App', id: bare.id } });
  assert.equal(proc.secret, 'none');
  assert.equal(proc.accepting, false);

  const deployPath = `/listener/github/app/${s.id}/deploy`;
  // no secret anywhere: refused exactly as a bad signature is (the app's page says a secret is missing)
  const nos = await post(`/listener/github/app/${bare.id}/deploy`, push('main'), { 'x-hub-signature-256': sign('anything', push('main')) });
  assert.equal(nos.status, 401);
  assert.match(nos.json.error, /secret/);
  const unknown = await post('/listener/github/app/no-such-app/deploy', push('main'), {
    'x-hub-signature-256': sign('anything', push('main')),
  });
  assert.deepEqual(unknown.json, nos.json, 'an unknown app and one without a secret must answer alike');
  // a wrong signature
  const bad = await post(deployPath, push('main'), { 'x-hub-signature-256': sign('not-the-secret', push('main')) });
  assert.equal(bad.status, 401);
  const none = await post(deployPath, push('main'), {});
  assert.equal(none.status, 401);
  // another branch: answered, ignored
  const dev = await post(deployPath, push('dev'), { 'x-hub-signature-256': sign('ww-hook-secret', push('dev')) });
  assert.equal(dev.status, 200);
  assert.equal(dev.json.ignored, true);
  assert.match(dev.json.reason, /dev/);
  // GitHub's ping when the hook is saved
  const ping = await post(deployPath, '{"zen":"hi"}', {
    'x-hub-signature-256': sign('ww-hook-secret', '{"zen":"hi"}'),
    'x-github-event': 'ping',
  });
  assert.equal(ping.status, 200);
  assert.equal(ping.json.pong, true);
  // the real thing
  const ok = await post(deployPath, push('main'), {
    'x-hub-signature-256': sign('ww-hook-secret', push('main')),
    'x-github-event': 'push',
  });
  assert.equal(ok.status, 202, JSON.stringify(ok.json));
  assert.equal(ok.json.operation, 'DeployApp');
  const u = await v.waitUpdate(ok.json.run_id);
  assert.equal(u.operation, 'DeployApp');
  assert.equal(u.operator, 'System');
  assert.ok(u.success, v.logsOf(u));
  assert.ok(
    u.logs.some((l: any) => /compose|up/i.test(`${l.stage} ${l.command}`)),
    'it deployed',
  );
  // the same push again (a new delivery: a replay of the same one is refused): nothing changed, so it skips
  const again = await post(deployPath, push('main'), {
    'x-hub-signature-256': sign('ww-hook-secret', push('main')),
    'x-github-delivery': 'ww-hook-again',
  });
  assert.equal(again.status, 202);
  if (again.json.run_id) {
    const u2 = await v.waitUpdate(again.json.run_id);
    assert.match(v.logsOf(u2), /Nothing changed/);
  }

  // GitLab's token and Gitea's / Forgejo's / Bitbucket's signatures, on refresh
  const refresh = `/listener/gitlab/app/${s.id}/refresh`;
  assert.equal((await post(refresh, push('main'), { 'x-gitlab-token': 'nope' })).status, 401);
  const gl = await post(refresh, push('main'), { 'x-gitlab-token': 'ww-hook-secret' });
  assert.equal(gl.status, 202);
  assert.equal(gl.json.operation, 'RefreshApp');
  const gt = await post(`/listener/gitea/app/${s.id}/refresh`, push('main'), {
    'x-gitea-signature': sign('ww-hook-secret', push('main')).slice(7),
  });
  assert.equal(gt.status, 202);
  const fj = await post(`/listener/forgejo/app/${s.id}/refresh`, push('main'), {
    'x-forgejo-signature': sign('ww-hook-secret', push('main')).slice(7),
  });
  assert.equal(fj.status, 202);
  const bbBody = JSON.stringify({ push: { changes: [{ new: { type: 'branch', name: 'main' } }] } });
  const bb = await post(`/listener/bitbucket/app/${s.id}/refresh`, bbBody, { 'x-hub-signature': sign('ww-hook-secret', bbBody) });
  assert.equal(bb.status, 202);
  const bbDev = JSON.stringify({ push: { changes: [{ new: { type: 'branch', name: 'dev' } }] } });
  assert.equal(
    (await post(`/listener/bitbucket/app/${s.id}/refresh`, bbDev, { 'x-hub-signature': sign('ww-hook-secret', bbDev) })).json.ignored,
    true,
  );

  // names that need encoding route to the right action
  const odd = await v.write('CreateApp', {
    name: 'ww hook 50%',
    config: { server_id: serverId, compose: compose, webhook_secret: 'ww-hook-secret' },
  });
  const oddRefresh = await post(`/listener/github/app/${encodeURIComponent(odd.name)}/refresh`, push('main'), {
    'x-hub-signature-256': sign('ww-hook-secret', push('main')),
  });
  assert.equal(oddRefresh.status, 202, JSON.stringify(oddRefresh.json));
  assert.equal(oddRefresh.json.operation, 'RefreshApp');
  assert.equal(oddRefresh.json.resource, 'ww hook 50%');
  await v.write('DeleteApp', { app: odd.id });

  // bad actions and unknown things are clear
  // a bad action is told only to a caller who can sign
  assert.equal((await post(`/listener/github/app/${s.id}/explode`, push('main'), {})).status, 401);
  assert.equal(
    (await post(`/listener/github/app/${s.id}/explode`, push('main'), { 'x-hub-signature-256': sign('ww-hook-secret', push('main')) }))
      .status,
    400,
  );
  assert.equal(
    (await post(`/listener/github/app/no-such-app/deploy`, push('main'), {})).status,
    401,
    'an unknown resource answers like a bad signature',
  );
  assert.equal((await post(`/listener/svn/app/${s.id}/deploy`, push('main'), {})).status, 404);

  // turned off: answered, ignored
  await v.write('UpdateApp', { app: s.id, config: { webhook_enabled: false } });
  const offr = await post(deployPath, push('main'), { 'x-hub-signature-256': sign('ww-hook-secret', push('main')) });
  assert.equal(offr.status, 200);
  assert.equal(offr.json.ignored, true);
  await v.write('DeleteApp', { app: bare.id });
});

test('webhooks run workflows on a named branch or __ANY__', async () => {
  const p = await v.write('CreateWorkflow', {
    name: 'ww-hook-wf',
    config: { webhook_enabled: true, webhook_secret: 'ww-wf-secret', steps: [] },
  });
  const body = push('release/2026');
  const named = await post(`/listener/github/workflow/${p.id}/release/2026`, body, { 'x-hub-signature-256': sign('ww-wf-secret', body) });
  const any = await post(`/listener/github/workflow/${p.id}/__ANY__`, body, { 'x-hub-signature-256': sign('ww-wf-secret', body) });
  const other = await post(`/listener/github/workflow/${p.id}/main`, body, { 'x-hub-signature-256': sign('ww-wf-secret', body) });
  assert.equal(other.status, 200);
  assert.equal(other.json.ignored, true);
  assert.equal(named.status, 202, JSON.stringify(named.json));
  assert.equal(any.status, 202, JSON.stringify(any.json));
  // the branch may also arrive encoded (a delivery of its own: the same one again is a replay)
  const encBody = push('release/2026');
  const enc = await post(`/listener/github/workflow/${p.id}/release%2F2026`, encBody, {
    'x-hub-signature-256': sign('ww-wf-secret', encBody),
    'x-github-delivery': 'ww-wf-encoded',
  });
  assert.equal(enc.status, 202, JSON.stringify(enc.json));
  const urls = await v.read('GetWebhookUrls', { target: { type: 'Workflow', id: p.id } });
  assert.equal(urls.providers.github.__ANY__, `${v.url}/listener/github/workflow/${p.id}/__ANY__`);
  // a workflow's webhook is off until it is turned on
  const off = await v.write('CreateWorkflow', { name: 'ww-hook-off', config: { webhook_secret: 'ww-wf-secret', steps: [] } });
  const offBody = push('main');
  const offr = await post(`/listener/github/workflow/${off.id}/__ANY__`, offBody, { 'x-hub-signature-256': sign('ww-wf-secret', offBody) });
  assert.equal(offr.json.ignored, true);
});

test('a failed workflow raises WorkflowFailed, recorded and sent once', async () => {
  const p = await v.write('CreateWorkflow', {
    name: 'ww-failing-wf',
    config: { steps: [{ kind: 'call', name: 'Boom', call: 'DeployApp', params: { app: 'ww-no-such-app' } }] },
  });
  const u = await v.run('RunWorkflow', { workflow: p.id }, 60_000);
  assert.equal(u.success, false);
  const a = await until(
    'WorkflowFailed',
    async () => (await v.read<any[]>('ListAlerts', { query: { type: 'WorkflowFailed', target: { type: 'Workflow', id: p.id } } }))[0],
  );
  assert.equal(a.level, 'Warning');
  await until('the update id on it', async () => (await v.read('GetAlert', { id: a.id })).data.run_id === u.id);
  await sleep(1000);
  assert.equal(
    (await v.read<any[]>('ListAlerts', { query: { type: 'WorkflowFailed', target: { type: 'Workflow', id: p.id } } })).length,
    1,
  );
  if (alerters.Custom) assert.equal(customAlerts().filter((x) => x.type === 'WorkflowFailed' && x.target.id === p.id).length, 1);
});
