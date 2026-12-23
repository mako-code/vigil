/**
 * Browser notifications: the Browser notification channel's endpoint is the browsers people turn it on in. Each browser subscribes
 * with the Push API (its push service's address and its keys) and Core keeps that here, by alerter and by person;
 * an alert the alerter sends goes to each of them as Web Push (webpush.ts: RFC 8291 encryption, a VAPID signature with
 * Core's key pair, keys/vapid.json, made on first use).
 *
 * Who gets what: a browser gets an alert only while its person may read the alert's target (the alerts list's own
 * rule), so turning an alerter on shows nobody more than the Alerts page would. Anyone who may read the alerter turns
 * it on for their own browser; admins see and remove every browser.
 *
 * Where Core sends: a push service's address, given by the browser. A person who is not an admin may only give an
 * https address on a public host (never Core's network); an admin's may be anywhere an alerter may (a push service
 * of their own on the LAN). A push service that answers 404 or 410 has forgotten the browser: it is removed.
 */
import { createHash } from 'node:crypto';
import type { User } from '@vigil/shared';
import { coreText } from '@vigil/shared/i18n/core';
import { guardHost } from '../probe.ts';
import { GuardRefused, GuardUnresolved, guardedRequest } from '../guarded-request.ts';
import { read, write } from '../api.ts';
import { bus } from '../bus.ts';
import { core, writePrivateFile } from '../core.ts';
import { isAdmin, require_ } from '../permissions.ts';
import { getResource } from '../resources.ts';
import { recordWrite } from '../updates.ts';
import { getUser, HttpError } from '../users.ts';
import { MAX_PAYLOAD, encryptPush, fromB64u, loadVapid, vapidHeader, type PushTarget, type Vapid } from '../webpush.ts';

interface SubRow {
  id: string;
  alerter_id: string;
  user_id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  label: string;
  ts: number;
  last_ok_ts: number | null;
  last_error: string | null;
}

/** What a notification carries (the service worker shows it): never more than the alert's words and its link. */
export interface PushPayload {
  title: string;
  body: string;
  /** a path on Core (same origin as the worker): the alert's page */
  url: string;
  /** one notification per alert: a later word on it replaces the earlier */
  tag: string;
  level: string;
  resolved: boolean;
}

let vapid: Vapid | undefined;
/** Core's VAPID key pair: keys/vapid.json, made the first time anything asks */
const vapidKeys = () => (vapid ??= loadVapid(core.config.data_dir, writePrivateFile));

/** a browser's id: its push address hashed (the address itself is a credential of sorts, never shown) */
const subscriptionId = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex').slice(0, 32);

const TIMEOUT = 15_000;

function parseSubscription(s: unknown): PushTarget {
  const o = s as Partial<PushTarget> | undefined;
  const endpoint = String(o?.endpoint ?? '');
  const p256dh = String(o?.keys?.p256dh ?? '');
  const auth = String(o?.keys?.auth ?? '');
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new HttpError(400, { code: 'err.browserPush.theSubscriptionHasNoPushAddress' });
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new HttpError(400, { code: 'err.browserPush.aPushAddressIsAnHttp' });
  if (endpoint.length > 2048) throw new HttpError(400, { code: 'err.browserPush.thePushAddressIsTooLong' });
  if (fromB64u(p256dh).length !== 65 || fromB64u(auth).length !== 16)
    throw new HttpError(400, { code: 'err.browserPush.theSubscriptionSKeysAreNot' });
  return { endpoint, keys: { p256dh, auth } };
}

/** Where a person may have Core send: an admin anywhere a notification channel may; anyone else an https public host only. */
async function checkAddress(endpoint: string, user: User) {
  const url = new URL(endpoint);
  const admin = isAdmin(user);
  if (!admin && url.protocol !== 'https:') throw new HttpError(400, { code: 'err.browserPush.aPushAddressMustBeHttps' });
  try {
    await guardHost(url.hostname, { publicOnly: !admin });
  } catch (e) {
    throw new HttpError(400, {
      code: 'err.browserPush.vigilSendsNothingToHostError',
      params: { host: url.host, error: (e as Error).message },
    });
  }
}

const rows = (alerterId: string) => core.db.all<SubRow>('SELECT * FROM push_subscriptions WHERE alerter_id = ? ORDER BY ts', alerterId);
const drop = (r: SubRow) => core.db.run('DELETE FROM push_subscriptions WHERE alerter_id = ? AND id = ?', r.alerter_id, r.id);

/** How many browsers a notification channel sends to (its list facts). */
export const browserCount = (alerterId: string) =>
  core.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM push_subscriptions WHERE alerter_id = ?', alerterId)?.n ?? 0;

/** One push to one browser; the push service's status, or throws with the reason in words. */
async function pushTo(
  target: PushTarget,
  payload: PushPayload,
  o: { urgency?: 'high' | 'normal' | 'low'; ttl?: number; guard?: { publicOnly: boolean } } = {},
): Promise<number> {
  const url = new URL(target.endpoint);
  let text = JSON.stringify(payload);
  // the body is the words, cut to fit one record (a long error is the part that goes)
  if (Buffer.byteLength(text) > MAX_PAYLOAD)
    text = JSON.stringify({
      ...payload,
      body: `${payload.body.slice(0, Math.max(0, payload.body.length - (Buffer.byteLength(text) - MAX_PAYLOAD) - 8))}…`,
    });
  const body = encryptPush(Buffer.from(text), fromB64u(target.keys.p256dh), fromB64u(target.keys.auth));
  // checked and connected in one step, to the address that was checked (guarded-request.ts). A person
  // who is not an admin names this address themselves: it is never resolved a second time
  let r: { status: number; statusText: string };
  try {
    r = await guardedRequest(target.endpoint, {
      method: 'POST',
      timeoutMs: TIMEOUT,
      publicOnly: o.guard?.publicOnly,
      headers: {
        authorization: vapidHeader(target.endpoint, vapidKeys(), core.config.push_contact),
        'content-encoding': 'aes128gcm',
        'content-type': 'application/octet-stream',
        ttl: String(o.ttl ?? 86_400),
        urgency: o.urgency ?? 'normal',
        topic: payload.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'vigil',
      },
      body,
    });
  } catch (e) {
    if (e instanceof GuardRefused)
      throw Object.assign(new Error(`${url.host} is ${e.message}: Vigil sends nothing there`), { refused: true });
    if (e instanceof GuardUnresolved) throw new Error(`Could not reach ${url.host}: ${e.message}`);
    const err = e as Error & { code?: string; cause?: { code?: string } };
    throw new Error(
      `Could not reach ${url.host}: ${err.name === 'TimeoutError' ? `no answer in ${TIMEOUT / 1000} s` : (err.code ?? err.cause?.code ?? err.message)}`,
    );
  }
  if (r.status < 200 || r.status >= 300)
    throw Object.assign(new Error(`${url.host} answered ${r.status}${r.statusText ? ` ${r.statusText}` : ''}`), { status: r.status });
  return r.status;
}

/** Vigil's own reason for sending nothing: in English, and as the code the page says in its reader's language. */
const refusal = (code: string) => Object.assign(new Error(coreText(code)), { refused: true, said: { code } });
/**
 * Send one alert to every browser of a Browser notification channel whose person may see it (`canSee`). Resolves with how it went;
 * throws (a sentence) when nothing arrived: no browser, none allowed, or every send failed.
 */
export async function pushToNotificationChannel(
  alerterId: string,
  payload: PushPayload,
  canSee: (u: User) => boolean,
  urgency: 'high' | 'normal' | 'low',
): Promise<{ status: number; sent: number; failed: string[] }> {
  const subs = rows(alerterId);
  if (!subs.length) throw refusal('err.push.noBrowserYet');
  let sent = 0;
  let status = 0;
  const failed: string[] = [];
  let allowed = 0;
  await Promise.all(
    subs.map(async (r) => {
      const u = getUser(r.user_id);
      if (!u) return void drop(r);
      if (!u.enabled || !canSee(u)) return;
      allowed++;
      try {
        status = await pushTo({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }, payload, {
          urgency,
          guard: { publicOnly: !isAdmin(u) },
        });
        sent++;
        core.db.run(
          'UPDATE push_subscriptions SET last_ok_ts = ?, last_error = NULL WHERE alerter_id = ? AND id = ?',
          Date.now(),
          r.alerter_id,
          r.id,
        );
      } catch (e) {
        const st = (e as { status?: number }).status;
        // the push service has forgotten this browser (unsubscribed, or the browser data cleared)
        if (st === 404 || st === 410) {
          drop(r);
          failed.push(`${r.label || 'a browser'} of ${u.username} is gone (its push service answered ${st}); it was removed`);
          return;
        }
        core.db.run(
          'UPDATE push_subscriptions SET last_error = ? WHERE alerter_id = ? AND id = ?',
          (e as Error).message,
          r.alerter_id,
          r.id,
        );
        failed.push(`${r.label || 'a browser'} of ${u.username}: ${(e as Error).message}`);
      }
    }),
  );
  if (!allowed) throw refusal('err.push.noneMayRead');
  if (!sent) throw new Error(failed.join('; '));
  return { status, sent, failed };
}

export function registerBrowserPush() {
  core.db.sql.exec(`
    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT NOT NULL, alerter_id TEXT NOT NULL, user_id TEXT NOT NULL, endpoint TEXT NOT NULL, p256dh TEXT NOT NULL,
      auth TEXT NOT NULL, label TEXT NOT NULL DEFAULT '', ts INTEGER NOT NULL, last_ok_ts INTEGER, last_error TEXT,
      PRIMARY KEY (alerter_id, id)
    );
    CREATE INDEX IF NOT EXISTS push_subscriptions_user ON push_subscriptions(user_id);
  `);

  const browserNotificationChannel = (p: { channel?: string }, user: User) => {
    const a = getResource('NotificationChannel', String(p.channel ?? ''));
    require_(user, { type: 'NotificationChannel', id: a.id }, 'View');
    if (a.config.endpoint.type !== 'Browser')
      throw new HttpError(400, { code: 'err.browserPush.nameSendsToTypeNotTo', params: { name: a.name, type: a.config.endpoint.type } });
    return a;
  };

  read('GetPushKey', () => ({ public_key: vapidKeys().publicKey }), {
    summary: 'Core’s VAPID public key (base64url), for a browser’s PushManager.subscribe',
  });

  read(
    'ListPushSubscriptions',
    (p: { channel: string }, ctx) => {
      const a = browserNotificationChannel(p, ctx.user);
      const admin = isAdmin(ctx.user);
      return rows(a.id)
        .filter((r) => admin || r.user_id === ctx.user.id)
        .map((r) => ({
          id: r.id,
          label: r.label,
          host: new URL(r.endpoint).host,
          username: getUser(r.user_id)?.username ?? '',
          mine: r.user_id === ctx.user.id,
          ts: r.ts,
          last_ok_ts: r.last_ok_ts ?? undefined,
          last_error: r.last_error ?? undefined,
        }));
    },
    {
      summary:
        'The browsers a Browser notification channel sends to: yours, or every one for an admin (never their keys or push addresses)',
    },
  );

  write(
    'AddPushSubscription',
    async (p: { channel: string; subscription: unknown; label?: string }, ctx) => {
      const a = browserNotificationChannel(p, ctx.user);
      const s = parseSubscription(p.subscription);
      await checkAddress(s.endpoint, ctx.user);
      const id = subscriptionId(s.endpoint);
      const label =
        String(p.label ?? '')
          .replace(/[\u0000-\u001f]/g, '')
          .trim()
          .slice(0, 80) || 'A browser';
      const had = core.db.get<SubRow>('SELECT * FROM push_subscriptions WHERE alerter_id = ? AND id = ?', a.id, id);
      if (had && had.user_id !== ctx.user.id && !isAdmin(ctx.user))
        throw new HttpError(403, { code: 'err.browserPush.thisBrowserIsTurnedOnFor' });
      core.db.run(
        `INSERT INTO push_subscriptions (id, alerter_id, user_id, endpoint, p256dh, auth, label, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (alerter_id, id) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label, last_error = NULL`,
        id,
        a.id,
        ctx.user.id,
        s.endpoint,
        s.keys.p256dh,
        s.keys.auth,
        label,
        Date.now(),
      );
      recordWrite('AddPushSubscription', { type: 'NotificationChannel', id: a.id }, ctx.user, `Notifications turned on in ${label}`);
      return { id };
    },
    { summary: 'Turn a Browser notification channel on in this browser: { channel, subscription (PushSubscription.toJSON()), label }' },
  );

  write(
    'RemovePushSubscription',
    (p: { channel: string; id: string }, ctx) => {
      const a = browserNotificationChannel(p, ctx.user);
      const r = core.db.get<SubRow>('SELECT * FROM push_subscriptions WHERE alerter_id = ? AND id = ?', a.id, String(p.id ?? ''));
      if (!r) return { removed: false };
      if (r.user_id !== ctx.user.id && !isAdmin(ctx.user)) throw new HttpError(403, { code: 'err.browserPush.onlyItsPersonOrAnAdmin' });
      drop(r);
      recordWrite(
        'RemovePushSubscription',
        { type: 'NotificationChannel', id: a.id },
        ctx.user,
        `Notifications turned off in ${r.label || 'a browser'}`,
      );
      return { removed: true };
    },
    { summary: 'Turn a Browser notification channel off in a browser: { channel, id } (your own, or any for an admin)' },
  );

  // an alerter that goes away forgets its browsers (a person who goes is forgotten at the next send)
  bus.on((e) => {
    if (e.type === 'resource' && e.target.type === 'NotificationChannel' && e.deleted)
      core.db.run('DELETE FROM push_subscriptions WHERE alerter_id = ?', e.target.id);
  });
}
