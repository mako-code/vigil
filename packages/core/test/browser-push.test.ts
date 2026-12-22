/**
 * Browser notifications (Web Push): the encryption against RFC 8291's own test vector, the VAPID signature, and a
 * Browser alerter end to end: a local push service stand-in on loopback (never a real push service) checks the VAPID
 * JWT with Core's public key and decrypts each message with the browser's keys, as a browser would. A push service
 * that answers 410 loses its browser; a person who is not an admin may only give an https public address; nobody
 * sees another's browsers but an admin.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { createECDH, createPublicKey, verify, randomBytes, type ECDH } from 'node:crypto';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { b64u, decryptPush, encryptPush, fromB64u, makeVapid, vapidHeader } from '../src/webpush.ts';
import { pushContact } from '../src/config.ts';
import { RUN, startCore, type Vigil } from './helpers.ts';

// ---------------------------------------------------------------- pure
test('RFC 8291 Appendix A: the encryption gives the RFC’s own message, and decrypts back', () => {
  const as = createECDH('prime256v1');
  as.setPrivateKey(fromB64u('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'));
  assert.equal(b64u(as.getPublicKey()), 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8');
  const ua = createECDH('prime256v1');
  ua.setPrivateKey(fromB64u('q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94'));
  assert.equal(b64u(ua.getPublicKey()), 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4');
  const auth = fromB64u('BTBZMqHH6r4Tts7J_aSIgg');
  const body = encryptPush(Buffer.from('When I grow up, I want to be a watermelon'), ua.getPublicKey(), auth, {
    as,
    salt: fromB64u('DGv6ra1nlYgDCS1FRnbzlw'),
  });
  assert.equal(
    b64u(body),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  );
  assert.equal(decryptPush(body, ua, auth).toString(), 'When I grow up, I want to be a watermelon');
});

test('a fresh message decrypts, never repeats, and a payload over one record is refused', () => {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const auth = randomBytes(16);
  const a = encryptPush(Buffer.from('{"title":"x"}'), ua.getPublicKey(), auth);
  const b = encryptPush(Buffer.from('{"title":"x"}'), ua.getPublicKey(), auth);
  assert.notEqual(b64u(a), b64u(b), 'a new salt and key each time');
  assert.equal(decryptPush(a, ua, auth).toString(), '{"title":"x"}');
  assert.throws(() => encryptPush(Buffer.alloc(3994), ua.getPublicKey(), auth), /at most 3993/);
  assert.throws(() => encryptPush(Buffer.from('x'), Buffer.alloc(65), auth), /uncompressed/);
});

/** the JWT of a `vapid t=…, k=…` header, checked with the key it names: its claims, or throws */
function checkVapid(header: string, publicKey?: string) {
  const m = /^vapid t=([\w-]+\.[\w-]+\.[\w-]+), k=([\w-]+)$/.exec(header);
  assert.ok(m, header);
  const [h, c, s] = m![1]!.split('.');
  const k = fromB64u(m![2]!);
  if (publicKey) assert.equal(m![2], publicKey);
  const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(k.subarray(1, 33)), y: b64u(k.subarray(33)) }, format: 'jwk' });
  assert.ok(verify('sha256', Buffer.from(`${h}.${c}`), { key, dsaEncoding: 'ieee-p1363' }, fromB64u(s!)), 'the signature verifies with k');
  assert.deepEqual(JSON.parse(fromB64u(h!).toString()), { typ: 'JWT', alg: 'ES256' });
  return JSON.parse(fromB64u(c!).toString()) as { aud: string; exp: number; sub: string };
}

test('VAPID: an ES256 JWT for the push service’s origin, signed with the key it names, for 12 hours', () => {
  const v = makeVapid();
  assert.equal(fromB64u(v.publicKey).length, 65);
  const now = Date.now();
  const claims = checkVapid(vapidHeader('https://push.example.com/send/abc?x=1', v, 'mailto:ops@example.com', now), v.publicKey);
  assert.equal(claims.aud, 'https://push.example.com');
  assert.equal(claims.sub, 'mailto:ops@example.com');
  assert.equal(claims.exp, Math.floor(now / 1000) + 12 * 3600);
});

test('VIGIL_PUSH_CONTACT: an email or an https address; unset, the https public address or a mailto', () => {
  assert.equal(pushContact('ops@example.com', ''), 'mailto:ops@example.com');
  assert.equal(pushContact('mailto:ops@example.com', ''), 'mailto:ops@example.com');
  assert.equal(pushContact('https://vigil.example.com', ''), 'https://vigil.example.com');
  assert.equal(pushContact('', 'https://vigil.example.com/'), 'https://vigil.example.com');
  assert.equal(pushContact(undefined, 'http://localhost:8460'), 'mailto:admin@localhost');
  assert.throws(() => pushContact('http://example.com', ''), /VIGIL_PUSH_CONTACT/);
  assert.throws(() => pushContact('not an address', ''), /VIGIL_PUSH_CONTACT/);
});

// ---------------------------------------------------------------- end to end
let v: Vigil;
let push: Server;
let base = '';
/** what the stand-in push service took: the path, the headers, the plaintext (decrypted as the browser would) */
const got: { path: string; headers: Record<string, string | string[] | undefined>; text: string; claims: { aud: string; sub: string } }[] =
  [];
/** a browser: its ECDH key pair and auth secret, by the id in its push address */
const browsers = new Map<string, { ua: ECDH; auth: Buffer }>();
let corePublicKey = '';

const browser = (id: string, path = 'push') => {
  const ua = createECDH('prime256v1');
  ua.generateKeys();
  const auth = randomBytes(16);
  browsers.set(id, { ua, auth });
  return { endpoint: `${base}/${path}/${id}`, keys: { p256dh: b64u(ua.getPublicKey()), auth: b64u(auth) } };
};

before(async () => {
  push = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (d: Buffer) => chunks.push(d));
    req.on('end', () => {
      const [, kind, id] = (req.url ?? '').split('/');
      if (kind === 'gone') return void res.writeHead(410).end();
      const b = browsers.get(id ?? '');
      if (!b || req.method !== 'POST') return void res.writeHead(404).end();
      try {
        const claims = checkVapid(String(req.headers.authorization ?? ''), corePublicKey || undefined);
        const text = decryptPush(Buffer.concat(chunks), b.ua, b.auth).toString();
        got.push({ path: req.url ?? '', headers: req.headers, text, claims });
        res.writeHead(201).end();
      } catch (e) {
        res.writeHead(400).end(String(e));
      }
    });
  });
  await new Promise<void>((r) => push.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(push.address() as { port: number }).port}`;
  v = await startCore({ port: 9431, env: { VIGIL_PUSH_CONTACT: 'ops@example.com' } });
});
after(async () => {
  await v?.stop();
  push?.close();
});

test('a Browser alerter sends Web Push that the browser decrypts; a gone browser is removed', async () => {
  const key = await v.read<{ public_key: string }>('GetPushKey');
  corePublicKey = key.public_key;
  assert.equal(fromB64u(key.public_key).length, 65);
  assert.equal((await v.read('GetPushKey')).public_key, key.public_key, 'made once, kept');
  const file = join(v.dataDir, 'keys', 'vapid.json');
  assert.equal(statSync(file).mode & 0o777, 0o600, 'keys/vapid.json is Core’s alone');

  const a = await v.write<{ id: string; name: string }>('CreateNotificationChannel', {
    name: `pwa-browser-${RUN}`,
    config: { endpoint: { type: 'Browser', params: {} } },
  });
  // no browser yet: the test says what to do
  await assert.rejects(
    v.run('TestNotificationChannel', { channel: a.id }, 30_000).then((u) => (u.success ? u : Promise.reject(new Error(v.logsOf(u))))),
    /No browser has turned on this channel's notifications yet/,
  );

  const mine = browser('admin-laptop');
  const r = await v.write<{ id: string }>('AddPushSubscription', { channel: a.id, subscription: mine, label: 'Chrome on macOS' });
  assert.match(r.id, /^[0-9a-f]{32}$/);
  const list = await v.read<any[]>('ListPushSubscriptions', { channel: a.id });
  assert.equal(list.length, 1);
  assert.equal(list[0].label, 'Chrome on macOS');
  assert.equal(list[0].mine, true);
  assert.ok(
    !JSON.stringify(list).includes(mine.keys.auth) && !JSON.stringify(list).includes('/push/admin-laptop'),
    'never the keys or the push address',
  );

  const u = await v.run('TestNotificationChannel', { channel: a.id }, 30_000);
  assert.ok(u.success, v.logsOf(u));
  assert.equal(got.length, 1);
  const msg = JSON.parse(got[0]!.text);
  assert.equal(msg.title, `Test alert from ${a.name}`);
  assert.equal(msg.url, `/alerts/channels/${a.id}`, 'pressing it opens the channel directly');
  assert.equal(msg.level, 'Ok');
  assert.equal(got[0]!.headers['content-encoding'], 'aes128gcm');
  assert.equal(got[0]!.headers.urgency, 'low');
  assert.ok(Number(got[0]!.headers.ttl) > 0);
  assert.equal(got[0]!.claims.aud, base);
  assert.equal(got[0]!.claims.sub, 'mailto:ops@example.com');

  // a real alert (SendAlert raises a Custom one): the level in the title, high urgency
  const s = await v.run('SendAlert', { level: 'Critical', message: 'Disk on web-1 is full', channels: [a.id] }, 30_000);
  assert.ok(s.success, v.logsOf(s));
  assert.equal(got.length, 2);
  const crit = JSON.parse(got[1]!.text);
  assert.equal(crit.url, `/alerts?tab=history&alert=${crit.tag}`, 'the notification keeps the query for this alert');
  const record = await v.read<{ link: string }>('GetAlert', { id: crit.tag });
  assert.ok(record.link.endsWith(crit.url));
  assert.match(crit.title, /^Critical: /);
  assert.match(`${crit.title} ${crit.body}`, /Disk on web-1 is full/);
  assert.equal(got[1]!.headers.urgency, 'high');

  // a browser its push service has forgotten (410): removed at the next send, the others still get it
  await v.write('AddPushSubscription', { channel: a.id, subscription: browser('old-phone', 'gone'), label: 'Old phone' });
  assert.equal((await v.read<any[]>('ListPushSubscriptions', { channel: a.id })).length, 2);
  const again = await v.run('TestNotificationChannel', { channel: a.id }, 30_000);
  assert.ok(again.success, v.logsOf(again));
  assert.equal(got.length, 3);
  const left = await v.read<any[]>('ListPushSubscriptions', { channel: a.id });
  assert.deepEqual(
    left.map((x) => x.label),
    ['Chrome on macOS'],
  );
  assert.ok(left[0].last_ok_ts > 0);

  // the deliveries list keeps how it went, as for every alerter
  const del = await v.read<any[]>('ListNotificationDeliveries', { channel: a.id });
  assert.ok(del.some((d) => d.ok) && del.some((d) => !d.ok));

  // turned off: nothing more is sent there
  await v.write('RemovePushSubscription', { channel: a.id, id: r.id });
  assert.equal((await v.read<any[]>('ListPushSubscriptions', { channel: a.id })).length, 0);
});

test('who may turn a browser on, and where Core sends for them', async () => {
  const a = await v.write<{ id: string }>('CreateNotificationChannel', {
    name: `pwa-perm-${RUN}`,
    config: { endpoint: { type: 'Browser', params: {} } },
  });
  const other = await v.write<{ id: string }>('CreateNotificationChannel', {
    name: `pwa-slack-${RUN}`,
    config: { endpoint: { type: 'Slack', params: { url: 'https://hooks.slack.com/services/x' } } },
  });
  const adminSub = await v.write<{ id: string }>('AddPushSubscription', {
    channel: a.id,
    subscription: browser('admin-2'),
    label: 'Admin',
  });
  await assert.rejects(v.read('ListPushSubscriptions', { channel: other.id }), /not to browsers/);

  const name = `pwa-reader-${RUN}`;
  await v.as(name, 'pwa-reader-password');
  const id = (await v.read<any[]>('ListUsers')).find((x) => x.username === name).id;
  await v.write('UpdateUserCreateRights', { user: id, enabled: true });
  const reader = await v.as(name, 'pwa-reader-password');
  // without View on the alerter: nothing
  await assert.rejects(reader.read('ListPushSubscriptions', { channel: a.id }), /403/);
  await v.write('GrantOnResource', {
    user_target: { type: 'User', id },
    resource_target: { type: 'NotificationChannel', id: a.id },
    permission: 'View',
  });
  // with View: their own browsers only
  assert.deepEqual(await reader.read('ListPushSubscriptions', { channel: a.id }), []);
  // a push address that is not https on a public host is refused for someone who is not an admin
  await assert.rejects(
    reader.write('AddPushSubscription', { channel: a.id, subscription: browser('reader-1'), label: 'Reader' }),
    /must be https/,
  );
  await assert.rejects(
    reader.write('AddPushSubscription', {
      channel: a.id,
      subscription: { ...browser('reader-2'), endpoint: 'https://127.0.0.1:1/push/reader-2' },
      label: 'Reader',
    }),
    /sends nothing to 127\.0\.0\.1/,
  );
  await assert.rejects(
    reader.write('AddPushSubscription', { channel: a.id, subscription: { ...browser('reader-3'), endpoint: 'https://169.254.169.254/x' } }),
    /sends nothing/,
  );
  // keys that are not a browser's
  await assert.rejects(
    v.write('AddPushSubscription', { channel: a.id, subscription: { endpoint: `${base}/push/x`, keys: { p256dh: 'AAAA', auth: 'AAAA' } } }),
    /not a browser/,
  );
  // another's browser is not theirs to turn off
  await assert.rejects(reader.write('RemovePushSubscription', { channel: a.id, id: adminSub.id }), /403/);
  assert.equal((await v.read<any[]>('ListPushSubscriptions', { channel: a.id })).length, 1);
  // a deleted alerter forgets its browsers
  await v.write('DeleteNotificationChannel', { channel: a.id });
  await v.write('DeleteNotificationChannel', { channel: other.id });
});
