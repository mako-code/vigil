/**
 * The enrol-only screen: the security policy asks this person for two-step sign-in, they have none, and their time to
 * set it up is over. Their session may do nothing else (Core answers nothing else), so the app shows nothing else: the
 * sign-in page's ground, one column that says why, the two ways to set it up (an authenticator app, a passkey), and
 * Sign out. Setting either up gives this browser a full session, and the window opens (after the authenticator's
 * recovery codes are kept: they are shown once).
 */
import { Button } from '@/etro/ui/button';
import { LogOutIcon } from '@/etro/ui/icons';
import { auth } from '../lib/api';
import { signOut } from '../lib/sign-out';
import { store, useUser } from '../lib/store';
import type { AuthInfo } from '../lib/sign-in-info';
import { t } from '../i18n';
import { SignInAgain } from '../components/SignInAgain';
import { SignInFrame, useBrandTitle } from './sign-in-frame';
import { AuthenticatorCard, PasskeysCard } from './two-step-enrol';

export function EnrolGate({ info, onDone }: { info: AuthInfo; onDone: () => void }) {
  const me = useUser();
  useBrandTitle(info?.title, t('security.setUpTwoStep'));
  // either way finished: who am I now (a full session), then the window
  const check = async () => {
    const u = await auth.me().catch(() => null);
    if (!u) return store.setUser(null);
    store.setUser(u);
    if (!u.restricted) onDone();
  };
  // what counts as two-step for this person (the security policy's choice; every second step unless it says more)
  const counts = me?.two_step?.counts ?? 'any';
  const out = async () => {
    if (await signOut(() => void out())) store.setUser(null);
  };
  return (
    <SignInFrame info={info} wide>
      <div className="grid gap-6" data-enrol-gate="">
        <div className="flex flex-wrap items-start gap-4">
          <div className="grid min-w-0 flex-1 basis-72 gap-2">
            <h1 className="text-display text-2xl text-balance">{t('security.setUpTwoStep')}</h1>
            <p className="text-body text-pretty text-muted-foreground">
              {t('security.setUpTwoStepLine', { username: me?.username ?? '' })}
            </p>
          </div>
          <Button variant="ghost" onClick={() => void out()}>
            <LogOutIcon aria-hidden="true" />
            {t('security.signOut')}
          </Button>
        </div>
        {me ? (
          <>
            {/* an authenticator app is offered only where its code counts (the policy may ask for a key) */}
            {counts === 'any' ? <AuthenticatorCard user={me} onKept={() => void check()} /> : null}
            <PasskeysCard user={me} onAdded={() => void check()} />
          </>
        ) : null}
        <p className="text-ui text-muted-foreground" data-enrol-counts={counts}>
          {counts === 'device_bound'
            ? t('security.setUpTwoStepNoteBound')
            : counts === 'phishing_resistant'
              ? t('security.setUpTwoStepNoteKey')
              : t('security.setUpTwoStepNote')}
        </p>
        {/* an account with no password, asked to enrol long after it signed in, signs in again first */}
        <SignInAgain />
      </div>
    </SignInFrame>
  );
}
