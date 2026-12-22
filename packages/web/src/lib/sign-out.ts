/**
 * Ending this browser's session. True once Core has ended it. When Core did not hear it (it is restarting, the network
 * is away) the person is still signed in: that is said, with a way to try again, and the page stays.
 */
import { auth, errorText } from './api';
import { hangUp, reconnectNow } from './live';
import { failed, succeeded } from './outcome';
import { t } from '../i18n';

export async function signOut(again: () => void): Promise<boolean> {
  hangUp();
  try {
    await auth.logout();
    succeeded('sign-out');
    return true;
  } catch (e) {
    // only the answer may have been lost on its way
    if ((await auth.me().catch(() => undefined)) === null) return true;
    reconnectNow();
    failed('sign-out', {
      title: t('shell.stillSignedIn'),
      body: errorText(e),
      action: { label: t('app.tryAgain'), onClick: again },
    });
    return false;
  }
}
