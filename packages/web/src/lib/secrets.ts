/**
 * The secrets password as the web sees it (Core: secrets-lock.ts). Once an admin set one, Core shows secrets as typed
 * only to a session that proved it (UnlockSecrets: a grant of a few minutes). `unlockSecrets()` asks for it once per
 * grant (the dialog is SecretsUnlock, mounted by the pages that reveal); `secretsEpoch()` changes whenever what this
 * session may see changes (unlocked, locked, run out), so a page that shows secrets reads them again.
 */
import { signal } from './signal';
import { read, write } from './api';

interface SecretsStatus {
  password_set: boolean;
  min_length: number;
  grant_seconds: number;
  sees_secrets: boolean;
  unlocked: boolean;
  expires_at?: number;
  set_at?: number;
  changed_at?: number;
  recovery_key_made_at?: number;
}

const status = signal<SecretsStatus | undefined>(undefined);
const epoch = signal(0);
const asking = signal<{ origin?: () => Element | undefined; done: (ok: boolean) => void } | null>(null);
const s = { status, setStatus: status.set, epoch, setEpoch: epoch.set, asking, setAsking: asking.set };

export const secretsStatus = s.status;
export const secretsEpoch = s.epoch;
/** the unlock dialog's request, while one is open */
export const unlockAsked = s.asking;

let expiry: ReturnType<typeof setTimeout> | undefined;
/** Read the status again; a grant that runs out reads it again then (and bumps the epoch). */
export async function refreshSecretsStatus(): Promise<SecretsStatus | undefined> {
  const st = await read('GetSecretsStatus').catch(() => undefined);
  const before = s.status();
  s.setStatus(st);
  if (before && st && before.sees_secrets !== st.sees_secrets) {
    s.setEpoch((n) => n + 1);
    if (!st.sees_secrets) forgetSecrets();
  }
  clearTimeout(expiry);
  if (st?.expires_at) expiry = setTimeout(() => void refreshSecretsStatus(), Math.max(st.expires_at - Date.now() + 250, 1000));
  return st;
}

/**
 * Secrets shown as typed from now on, for this session: true at once when they already are (or no secrets password is
 * set); otherwise the password is asked for, and false when the person cancels.
 */
export async function unlockSecrets(origin?: () => Element | undefined): Promise<boolean> {
  const st = s.status() ?? (await refreshSecretsStatus());
  if (!st || st.sees_secrets) return true;
  if (!st.password_set) return true;
  return new Promise<boolean>((done) => s.setAsking({ origin, done }));
}

/** The unlock dialog's answer: the password tried; an error's words when it was refused. */
export async function tryUnlock(password: string): Promise<string | undefined> {
  try {
    await write('UnlockSecrets', { password });
  } catch (e) {
    return (e as Error).message;
  }
  await refreshSecretsStatus();
  s.setEpoch((n) => n + 1);
  const a = s.asking();
  s.setAsking(null);
  a?.done(true);
  return undefined;
}
export function cancelUnlock() {
  const a = s.asking();
  s.setAsking(null);
  a?.done(false);
}

/**
 * Counts up when what was revealed has to go from the page: the grant ended, or the session did. Apart from
 * `secretsEpoch`, which has pages read their record again: under a sign-in that would take the draft with it.
 */
export const secretsHidden = signal(0);
/** The session is over: nothing it was shown stays on the page under the sign-in. */
export const forgetSecrets = () => secretsHidden.set((n) => n + 1);

/** This session's grant ends now. */
export async function lockSecrets() {
  await write('LockSecrets', {}).catch(() => undefined);
  await refreshSecretsStatus();
  s.setEpoch((n) => n + 1);
  forgetSecrets();
}

/** After a set, change or reset (every grant ends on Core). */
export async function secretsChanged() {
  await refreshSecretsStatus();
  s.setEpoch((n) => n + 1);
  forgetSecrets();
}
