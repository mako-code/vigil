/**
 * The dialog that offers a fresh sign-in (lib/sign-in-again.ts): Core refused a change because this account has no
 * password and no code to confirm its person with, and its sign-in is more than ten minutes old. One button signs
 * out; the sign-in page is then drawn at this same address, so signing in lands back on the page the person was on
 * (through a provider too: the sign-in page hands it the address to come back to).
 */
import { useEffect, useState } from 'react';
import { Button } from '@/etro/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/etro/ui/dialog';
import { LogOutIcon } from '@/etro/ui/icons';
import { auth } from '../lib/api';
import { useValue } from '../lib/signal';
import { hostSignInAgain, signInAgain } from '../lib/sign-in-again';
import { store } from '../lib/store';
import { t } from '../i18n';

export function SignInAgain() {
  const ask = useValue(signInAgain);
  const [working, setWorking] = useState(false);
  useEffect(() => {
    return hostSignInAgain();
  }, []);
  // the words stay while the dialog closes (it is drawn a moment longer than `ask` is set)
  const [minutes, setMinutes] = useState(10);
  useEffect(() => {
    if (ask) setMinutes(ask.minutes);
  }, [ask]);
  const go = async () => {
    if (working) return;
    setWorking(true);
    // signed out even when Core cannot be told (the next sign-in makes a new session either way)
    await auth.logout().catch(() => {});
    setWorking(false);
    signInAgain.set(null);
    // nobody is signed in: the app draws the sign-in page, at this address
    store.setUser(null);
  };
  return (
    <Dialog open={!!ask} onOpenChange={(o) => !o && signInAgain.set(null)}>
      <DialogContent showCloseButton={false} data-sign-in-again="">
        <DialogHeader>
          <DialogTitle>{t('security.signInAgainTitle')}</DialogTitle>
          <DialogDescription>{t('security.signInAgainBody', { minutes })}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => signInAgain.set(null)}>
            {t('profile.cancel')}
          </Button>
          <Button type="button" working={working} onClick={() => void go()} data-sign-in-again="go">
            <LogOutIcon aria-hidden="true" />
            {t('security.signInAgainGo')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
