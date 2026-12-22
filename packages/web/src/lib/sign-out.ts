/**
 * Ending this browser's session. True once Core has ended it. When Core did not hear it (it is restarting, the network
 * is away) the person is still signed in: that is said, with a way to try again, and the page stays.
 */
import { auth, errorText } from './api';
import { hangUp, reconnectNow } from './live';
import { failed, succeeded } from './outcome';
import { t } from '../i18n';

/** a Core that takes a request and never answers it is waited for this long */
const ANSWER_MS = 10_000;
const within = <T>(answer: Promise<T>, ms: number): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, refuse) => (timer = setTimeout(() => refuse(new Error(t('parts.readUnreachable'))), ms)));
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
};

export async function signOut(again: () => void): Promise<boolean> {
  hangUp();
  try {
    await within(auth.logout(), ANSWER_MS);
    succeeded('sign-out');
    return true;
  } catch (e) {
    // only the answer may have been lost on its way
    if ((await within(auth.me(), 2000).catch(() => undefined)) === null) return true;
    reconnectNow();
    failed('sign-out', {
      title: t('shell.stillSignedIn'),
      body: errorText(e),
      action: { label: t('app.tryAgain'), onClick: again },
    });
    return false;
  }
}
