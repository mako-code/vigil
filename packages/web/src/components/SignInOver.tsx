/**
 * The sign-in page over the window, when a session ends while it is open: the page under it waits as it was, with what
 * was typed on it, for the same person to come back. It covers the window whole and takes the keys, and cannot be put
 * away. A sign-in provider opens in a window of its own (lib/sign-in-window.ts). (Someone else signing in gets a window of their own: App draws the shell anew for another account.)
 */
import { useEffect } from 'react';
import { Dialog } from '@base-ui/react/dialog';
import type { User } from '@vigil/shared';
import type { AuthInfo } from '../lib/sign-in-info';
import { closeSignIn } from '../lib/sign-in-window';
import { Login } from '../pages/Login';
import { t } from '../i18n';

export function SignInOver({ info, onIn }: { info: AuthInfo; onIn: (user: User) => void | Promise<void> }) {
  // the sign-in page names the tab after itself, and Vigil as it goes: the page under it has its name back
  useEffect(() => {
    const title = document.title;
    return () => {
      closeSignIn();
      setTimeout(() => (document.title = title), 0);
    };
  }, []);
  return (
    <Dialog.Root open onOpenChange={() => {}} disablePointerDismissal>
      <Dialog.Portal>
        <Dialog.Popup
          aria-label={t('login.signIn')}
          data-sign-in-over=""
          className="fixed inset-0 z-[90] overflow-y-auto bg-background outline-none"
        >
          {/* above the page on a phone, where it is two lines and the page starts high; in the page's own space at the top otherwise */}
          <p role="status" className="inset-x-0 top-0 z-10 px-4 py-3 text-center text-ui text-foreground sm:absolute">
            {t('app.sessionEnded')}
          </p>
          <Login info={info} onIn={onIn} over />
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
