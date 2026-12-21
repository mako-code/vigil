/**
 * Vigil as an app (docs: Installing Vigil as an app): the service worker (pwa/sw.js, built into dist/sw.js), the
 * "A new version of Vigil is ready" snackbar when a new build's worker waits, the browser's install offer (kept for
 * Settings › Appearance, never shown on its own), and this browser's push subscription for a Browser alerter.
 */
import { signal } from './signal';
import { read, write } from './api';
import { reloadDocument } from './early';
import { go } from './router';
import { toast } from '@/etro/ui/toast';
import { t } from '../i18n';

// ---------------------------------------------------------------- the worker
let reloading = false;
/** the new build is offered once */
let offered = false;

/** Reloading under the old worker would serve the same cached shell and request the same missing files. */
async function applyUpdate(signal: AbortSignal) {
  const reg = await navigator.serviceWorker.getRegistration('/');
  if (!reg || signal.aborted) return;
  if (!reg.waiting && !reg.installing) await reg.update();
  const worker = reg.waiting ?? reg.installing;
  if (!worker || signal.aborted) return;
  await new Promise<void>((finish) => {
    const changed = () => {
      if (worker.state === 'installed') worker.postMessage({ t: 'skip-waiting' });
      if (worker.state === 'activated' || worker.state === 'redundant') finish();
    };
    worker.addEventListener('statechange', changed, { signal });
    changed();
  });
}

export async function reloadApp() {
  if (reloading) return;
  reloading = true;
  try {
    if (navigator.serviceWorker?.controller) {
      const signal = AbortSignal.timeout(6000);
      await Promise.race([applyUpdate(signal), new Promise((done) => signal.addEventListener('abort', done, { once: true }))]);
    }
  } catch {
    // A blocked or offline update must still let the person reload.
  }
  try {
    await reloadDocument();
  } finally {
    // A user with unsaved edits may cancel the browser's leave-page prompt.
    reloading = false;
  }
}

/** Register the worker (a built app on https or localhost only), and offer a waiting new build once. */
export function startWorker() {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator) || !window.isSecureContext) return;
  const sw = navigator.serviceWorker;
  // a notification pressed while Vigil is open: go to its page here, without a reload
  sw.addEventListener('message', (e) => {
    const d = e.data as { t?: string; url?: string } | undefined;
    if (d?.t === 'open' && d.url) {
      const u = new URL(d.url, location.origin);
      if (u.origin === location.origin) go(`${u.pathname}${u.search}`);
    }
  });
  void sw.register('/sw.js', { scope: '/' }).then(
    // a browser that blocks service workers (a policy, an automated one) can answer with no registration at all
    (reg: ServiceWorkerRegistration | undefined) => {
      if (!reg) return;
      const offer = (w: ServiceWorker | null) => {
        // only an update: the first worker has nothing to replace
        if (!w || !sw.controller) return;
        if (offered || reloading) return;
        offered = true;
        toast(t('app.aNewVersionOfVigil'), {
          timeout: 0,
          action: {
            label: t('app.reload'),
            onClick: reloadApp,
          },
        });
      };
      if (reg.waiting) offer(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const w = reg.installing;
        w?.addEventListener('statechange', () => w.state === 'installed' && offer(w));
      });
      // look for a new build when the person comes back to the window, and every half hour
      const check = () => void reg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
      setInterval(check, 30 * 60_000);
    },
    () => {},
  );
}

// ---------------------------------------------------------------- the install offer
interface InstallPrompt extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
const offer = signal<InstallPrompt | undefined>(undefined);
const setOffer = offer.set;
const standalone = () =>
  window.matchMedia?.('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
const installed = signal(standalone());
const setInstalled = installed.set;
if (typeof window !== 'undefined') {
  // the browser's own banner never shows: the offer waits on Settings › Appearance
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    setOffer(e as InstallPrompt);
  });
  window.addEventListener('appinstalled', () => {
    setOffer(undefined);
    setInstalled(true);
  });
}
/** this browser offers to install Vigil now */
export const installOffer = () => !!offer() && !installed();
/** Vigil is open as an installed app */
export const runningAsApp = installed;
/** iOS and iPadOS Safari install by hand (Share, then Add to Home Screen): no offer comes */
export const installByHand = () =>
  !installed() && /iPad|iPhone|iPod/.test(navigator.userAgent) && !(window as { MSStream?: unknown }).MSStream;
export async function install(): Promise<boolean> {
  const p = offer();
  if (!p) return false;
  await p.prompt();
  const { outcome } = await p.userChoice;
  setOffer(undefined);
  return outcome === 'accepted';
}

// ---------------------------------------------------------------- push
/** why this browser cannot take notifications, in words, or undefined when it can */
export function pushBlocked(): string | undefined {
  if (!window.isSecureContext) return t('app.browserNotificationsNeedHttpsOr', { protocol: location.protocol, host: location.host });
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return installByHand() ? t('app.onAnIphoneOrIpad') : t('app.thisBrowserDoesNotTake');
  }
  if (!import.meta.env.PROD) return t('app.notificationsComeFromTheBuilt');
  if (Notification.permission === 'denied') return t('app.notificationsFromThisSiteAre');
  return undefined;
}

/** the same, short enough for a list row's second line */
export function pushBlockedShort(): string | undefined {
  if (!pushBlocked()) return undefined;
  if (!window.isSecureContext) return t('app.needsHttpsOrLocalhostThis', { replace: location.protocol.replace(':', '') });
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
    return installByHand() ? t('app.installVigilAsAnApp') : t('app.thisBrowserHasNoWeb');
  if (!import.meta.env.PROD) return t('app.onlyInTheBuiltApp');
  return t('app.blockedInThisBrowserS');
}

const b64u = (s: string) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};

/** this browser's push subscription, if it has one */
export async function currentSubscription(): Promise<PushSubscription | null> {
  if (pushBlocked()) return null;
  const reg = await navigator.serviceWorker.getRegistration('/');
  return (await reg?.pushManager.getSubscription()) ?? null;
}

/** the id Core keeps this browser under (the first 32 hex of SHA-256 of its push address) */
export async function subscriptionIdOf(s: PushSubscription | null): Promise<string | undefined> {
  if (!s) return undefined;
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s.endpoint)));
  return [...h]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, 32);
}

/** a name for this browser on the alerter's list: "Chrome on macOS" */
export function browserLabel(): string {
  const ua = navigator.userAgent;
  const b = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : t('parts.aBrowser');
  const os = /iPhone/.test(ua)
    ? 'iPhone'
    : /iPad/.test(ua)
      ? 'iPad'
      : /Android/.test(ua)
        ? 'Android'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : /Windows/.test(ua)
            ? 'Windows'
            : /Linux/.test(ua)
              ? 'Linux'
              : '';
  return `${b}${os ? ' ' + t('app.onOs', { os }) : ''}${runningAsApp() ? ` (${t('app.theAppLower')})` : ''}`;
}

/** Ask for permission, subscribe this browser with Core's key, and give it to the alerter. Throws a sentence. */
export async function turnOnHere(alerter: string): Promise<string> {
  const why = pushBlocked();
  if (why) throw new Error(why);
  const permission = await Notification.requestPermission();
  if (permission !== 'granted')
    throw new Error(
      permission === 'denied'
        ? 'Notifications were blocked. Allow them in the site’s settings, then try again.'
        : 'Notifications were not allowed.',
    );
  const reg = await navigator.serviceWorker.ready;
  const { public_key } = await read('GetPushKey');
  let sub = await reg.pushManager.getSubscription();
  // a subscription made with another key (Core's keys made again) cannot be used: make a new one
  const key = sub?.options.applicationServerKey;
  if (sub && key && b64uOf(new Uint8Array(key)) !== public_key) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64u(public_key) });
  const r = await write('AddPushSubscription', { channel: alerter, subscription: sub.toJSON(), label: browserLabel() });
  return r.id;
}
const b64uOf = (b: Uint8Array) =>
  btoa(String.fromCharCode(...b))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** Take this browser off the alerter (its subscription stays for other Browser alerters). */
export async function turnOffHere(alerter: string, id: string) {
  await write('RemovePushSubscription', { channel: alerter, id });
}
